import { z } from "zod";

/**
 * A file the person attaches with + in Claude, sent to Writavo by Claude itself (AI-apps plan,
 * Phase 4), through the MCP extension `io.modelcontextprotocol/files`.
 *
 * Sources (read 21 Dec 2026): Claude's developer page claude.com/docs/connectors/building/files
 * ("File transfers use an experimental MCP extension ... Expect breaking changes"), and the draft at
 * github.com/modelcontextprotocol/experimental-ext-file-uploads (specification/draft/file-uploads.md,
 * "Status: Draft", for protocol revision 2026-07-28 and later).
 *
 * The flow:
 *   1. The tool marks one top-level argument with `x-mcp-file`. Claude's first call carries only the
 *      file's details there: id, name, mimeType, size, maybe a digest. No bytes.
 *   2. The server answers the tools/call with `resultType: "input_required"`, a `requestState`, and
 *      `_meta["io.modelcontextprotocol/files"].uploads` (one target: fileId, url, method, headers,
 *      credentials "omit"). The older spelling `upload_required` is also accepted by Claude; this
 *      server sends the current one.
 *   3. Anthropic's servers PUT the whole file to the target, then Claude calls again with the same
 *      arguments plus `requestState` beside `name` in the params.
 *   4. The server checks the state (ours, unexpired, the same tool, arguments and person), checks the
 *      bytes arrived at the declared size, and runs the tool.
 * Errors the page names: -32021 when the call does not declare it can upload (and the file has a
 * size and no inline data); -32602 when requestState fails a check.
 *
 * Behind a switch (HostFlags.claudeFileTransfer, the Worker var CLAUDE_FILE_TRANSFER): Claude only
 * sends files to hosts Anthropic approved for the listing, so this stays off until mcp.writavo.com is
 * approved as the upload host. Off, nothing here changes anything for anyone.
 *
 * Where the bytes go: never through the model, and never to a shared storage host (Claude refuses
 * those). Both targets are on this server's own origin: an image goes to a file stage
 * (FileStageStore, a Durable Object on the hosted Worker) and is registered in the media library on
 * the second call; an import document goes to the import's one-time upload link, exactly as
 * `upload: true` would send it.
 *
 * requestState needs no storage: it is the transfer's facts, signed with an HMAC whose key is derived
 * from the connection's own Writavo key, so only this connection can redeem it, and it carries an
 * expiry and the hash of the call's arguments.
 */

export const FILES_EXTENSION = "io.modelcontextprotocol/files";
/** The MCP revision the extension needs: a call of an older one declares nothing. */
export const FILES_PROTOCOL_VERSION = "2026-07-28";

export const MISSING_CLIENT_CAPABILITY = -32021;
export const INVALID_REQUEST_STATE = -32602;

/** requestState lives this long; Claude's page: about an hour for one target. */
export const REQUEST_STATE_MS = 2 * 60 * 60 * 1000;
/** A file stage lives as long as a requestState can still redeem it. */
export const STAGE_MS = REQUEST_STATE_MS;

export type FileKind = "image" | "import";

/** What Claude's picker may offer for each tool (the type is checked again on our side). */
export const FILE_ACCEPT: Record<FileKind, readonly string[]> = {
  image: ["image/webp", "image/png", "image/jpeg", "image/gif", "image/avif"],
  import: ["application/json", ".json", "application/xml", "text/xml", ".xml"],
};

/**
 * The file object exactly as Claude's page gives it (properties and required copied), with
 * `x-mcp-file` on it. Claude's page: "If you change them, Claude might not recognize the argument".
 * The tools/list answer carries THIS (src/core/server.ts patches it in), not what zod would print.
 */
export function claudeFileProperty(kind: FileKind, maxSize: number, description: string): Record<string, unknown> {
  return {
    type: "object",
    description,
    "x-mcp-file": { accept: [...FILE_ACCEPT[kind]], maxSize },
    properties: {
      id: { type: "string", minLength: 1, maxLength: 128 },
      name: { type: "string" },
      mimeType: { type: "string" },
      size: { type: "integer", minimum: 0 },
      digest: {
        type: "object",
        properties: { algorithm: { const: "sha-256" }, value: { type: "string" } },
        required: ["algorithm", "value"],
      },
    },
    required: ["id", "mimeType", "size"],
  };
}

/** What the SDK validates the argument with: loose, so an inline `data` reaches our refusal. */
export function claudeFileZod(description: string) {
  return z
    .object({
      id: z.string().min(1).max(128),
      name: z.string().optional(),
      mimeType: z.string(),
      size: z.number().int().min(0),
    })
    .passthrough()
    .optional()
    .describe(description);
}

/** One FileInput as the extension defines it, or null when the argument is not one. */
export interface FileInput {
  id: string;
  name: string | null;
  mimeType: string;
  size: number;
  /** The call carried the bytes inside it (`data`): Writavo takes an attached file only by upload. */
  inline: boolean;
}

export function fileInputOf(value: unknown): FileInput | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const id = typeof v.id === "string" ? v.id : "";
  if (id.length < 1 || id.length > 128) return null;
  if (typeof v.mimeType !== "string") return null;
  const size = v.size;
  if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) return null;
  const name = typeof v.name === "string" && v.name.trim() ? v.name.trim() : null;
  return { id, name, mimeType: v.mimeType.toLowerCase(), size, inline: "data" in v };
}

/** Whether a type or file name is one the tool takes (FILE_ACCEPT). */
export function accepts(kind: FileKind, file: Pick<FileInput, "mimeType" | "name">): boolean {
  const list = FILE_ACCEPT[kind];
  if (list.includes(file.mimeType)) return true;
  const ext = file.name?.match(/\.[a-z0-9]+$/i)?.[0]?.toLowerCase();
  return Boolean(ext && list.includes(ext));
}

/** Whether this tools/call declares it can upload (params._meta, revision 2026-07-28 only). */
export function declaresUpload(params: Record<string, unknown> | undefined, protocolVersion: string | null | undefined): boolean {
  const meta = params?._meta;
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return false;
  const m = meta as Record<string, unknown>;
  const version = typeof m["io.modelcontextprotocol/protocolVersion"] === "string" ? m["io.modelcontextprotocol/protocolVersion"] : protocolVersion;
  if (version !== FILES_PROTOCOL_VERSION) return false;
  const caps = m["io.modelcontextprotocol/clientCapabilities"] as { extensions?: Record<string, unknown> } | undefined;
  const settings = caps?.extensions?.[FILES_EXTENSION];
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) return false;
  // "A peer that receives a revision it does not know SHOULD NOT enable the extension": we know none.
  if ("revision" in (settings as Record<string, unknown>)) return false;
  const upload = (settings as Record<string, unknown>).upload;
  return Boolean(upload) && typeof upload === "object" && !Array.isArray(upload);
}

// ---- requestState ---------------------------------------------------------------------------

/** Where the bytes were sent, as the second call needs it. */
export type StagedFile = { kind: "image"; stage: string } | { kind: "import"; import_id: string };

interface StatePayload {
  v: 1;
  /** The tool. */
  t: string;
  /** SHA-256 of the call's arguments as JSON values (canonicalJson). */
  c: string;
  /** The FileInput id. */
  f: string;
  /** The declared size. */
  s: number;
  /** Expiry, ms since the epoch. */
  x: number;
  p: StagedFile;
}

/** JSON with every object's members sorted: arguments compared as JSON values. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v === undefined ? null : v)).join(",")}]`;
  if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

const enc = new TextEncoder();

function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64url(text: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) return null;
  try {
    const bin = atob(text.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(text.length / 4) * 4, "="));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

async function sha256Hex(text: string): Promise<string> {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(text)));
  return Array.from(h, (x) => x.toString(16).padStart(2, "0")).join("");
}

export function callHashOf(tool: string, args: unknown): Promise<string> {
  return sha256Hex(canonicalJson({ tool, args: args ?? {} }));
}

async function hmacKey(apiKey: string): ReturnType<typeof crypto.subtle.importKey> {
  return crypto.subtle.importKey("raw", enc.encode(`writavo-request-state/v1:${apiKey}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

/** A signed requestState for this connection. */
export async function signRequestState(
  apiKey: string,
  input: { tool: string; args: unknown; file: FileInput; staged: StagedFile; now?: number },
): Promise<string> {
  const payload: StatePayload = {
    v: 1,
    t: input.tool,
    c: await callHashOf(input.tool, input.args),
    f: input.file.id,
    s: input.file.size,
    x: (input.now ?? Date.now()) + REQUEST_STATE_MS,
    p: input.staged,
  };
  const body = b64url(enc.encode(JSON.stringify(payload)));
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(apiKey), enc.encode(body)));
  return `${body}.${b64url(mac)}`;
}

/** The staged file a requestState names, when it is ours, unexpired and for exactly this call. */
export async function verifyRequestState(
  apiKey: string,
  state: string,
  input: { tool: string; args: unknown; file: FileInput; now?: number },
): Promise<StagedFile | null> {
  if (state.length > 4000) return null;
  const [body, mac, extra] = state.split(".");
  if (!body || !mac || extra !== undefined) return null;
  const macBytes = fromB64url(mac);
  if (!macBytes) return null;
  const ok = await crypto.subtle.verify("HMAC", await hmacKey(apiKey), macBytes, enc.encode(body));
  if (!ok) return null;
  let payload: StatePayload;
  try {
    payload = JSON.parse(new TextDecoder().decode(fromB64url(body) ?? new Uint8Array())) as StatePayload;
  } catch {
    return null;
  }
  if (payload?.v !== 1 || payload.t !== input.tool || payload.f !== input.file.id || payload.s !== input.file.size) return null;
  if (typeof payload.x !== "number" || payload.x < (input.now ?? Date.now())) return null;
  if (payload.c !== (await callHashOf(input.tool, input.args))) return null;
  const p = payload.p;
  if (p?.kind === "image" && typeof p.stage === "string") return { kind: "image", stage: p.stage };
  if (p?.kind === "import" && typeof p.import_id === "string") return { kind: "import", import_id: p.import_id };
  return null;
}

// ---- The answer ------------------------------------------------------------------------------

export interface UploadTarget {
  url: string;
  headers: Record<string, string>;
}

/** The extension's upload request (a tools/call RESULT, never tool content). */
export function inputRequired(fileId: string, target: UploadTarget, requestState: string): Record<string, unknown> {
  return {
    resultType: "input_required",
    requestState,
    _meta: {
      [FILES_EXTENSION]: {
        uploads: [{ fileId, url: target.url, method: "PUT", headers: target.headers, credentials: "omit" }],
      },
    },
  };
}

// ---- File stages (where an image waits between the two calls) --------------------------------

/**
 * Where an attached image waits between Claude's two calls. The hosted Worker's is a Durable
 * Object behind PUT /uploads/<id> on its own origin (workers/mcp/src/stage.ts); the tests use
 * memoryFileStages. A stage takes one upload of exactly the declared size, once, before it expires,
 * and gives its bytes back once.
 */
export interface FileStageStore {
  create(input: { size: number; mimeType: string }): Promise<{ id: string; url: string; token: string; expires_at: string }>;
  /** The bytes that arrived (and the stage is emptied), or null when none did. */
  take(id: string): Promise<Uint8Array | null>;
}

export const STAGE_ID_RE = /^stg_[A-Za-z0-9_-]{22}$/;

export function newStageId(): string {
  return `stg_${b64url(crypto.getRandomValues(new Uint8Array(16)))}`;
}

export function newStageToken(): string {
  return b64url(crypto.getRandomValues(new Uint8Array(32)));
}

/** An in-process FileStageStore, for tests and a local host. `accept` plays the PUT. */
export function memoryFileStages(origin: string): FileStageStore & {
  accept(url: string, authorization: string | null, bytes: Uint8Array): number;
} {
  const stages = new Map<string, { token: string; size: number; expires: number; bytes: Uint8Array | null; used: boolean }>();
  return {
    async create({ size }) {
      const id = newStageId();
      const token = newStageToken();
      const expires = Date.now() + STAGE_MS;
      stages.set(id, { token, size, expires, bytes: null, used: false });
      return { id, url: `${origin}/uploads/${id}`, token, expires_at: new Date(expires).toISOString() };
    },
    async take(id) {
      const s = stages.get(id);
      if (!s || !s.bytes || s.expires < Date.now()) return null;
      stages.delete(id);
      return s.bytes;
    },
    accept(url, authorization, bytes) {
      const id = url.slice(url.lastIndexOf("/") + 1);
      const s = stages.get(id);
      if (!s || s.used || s.expires < Date.now() || authorization !== `Bearer ${s.token}`) return 401;
      s.used = true;
      if (bytes.byteLength !== s.size) return 400;
      s.bytes = bytes;
      return 200;
    },
  };
}

// ---- Words -------------------------------------------------------------------------------------

export const NO_UPLOAD_DECLARED_TEXT =
  "This app cannot send files to Writavo, so the tool did not run. For an image, call upload_media with url (a public https link) or base64; for an import, call import_content with url, data or upload: true.";

export const INLINE_FILE_TEXT =
  "Nothing was changed: Writavo takes a file attached in this chat only when Claude uploads it, not inside the call. Call the tool again with the attached file, or use url for a file that is already online.";

export const REQUEST_STATE_TEXT =
  "That upload request is not valid for this call (it expired, or it was made for other arguments or another connection), so nothing was changed. Call the tool again with the attached file.";

export function notArrivedText(name: string | null): string {
  return `${name ? `"${name}"` : "The attached file"} did not reach Writavo, so nothing was changed. Call the tool again with the attached file to send it again.`;
}

export function wrongSizeText(name: string | null): string {
  return `${name ? `"${name}"` : "The attached file"} reached Writavo at a different size than Claude said, so nothing was changed. Call the tool again with the attached file.`;
}
