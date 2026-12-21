/**
 * Files from every app (AI-apps plan, Phase 4): `pnpm --filter @writavo/mcp-server test:files`.
 *
 *   1. OpenAI's file hosts and the shared fetch rules (src/files/openai-hosts.ts, safe-fetch.ts).
 *   2. ChatGPT attachments (`openai/fileParams`): a host not on the list is refused BEFORE any
 *      request; a redirect off the list is refused; an oversized file is refused; a good one lands.
 *   3. Claude's file transfers (io.modelcontextprotocol/files) through the SDK's in-memory client:
 *      the exact x-mcp-file property, input_required, the PUT, the retry with requestState, and every
 *      refusal (-32021, -32602, inline, oversized, a replay, a short upload), for an image and an import.
 *   4. Apps that are not offered `file` are unchanged, and every per-app file edit still matches.
 *
 * No network: fetch is stubbed, and every request the code makes is recorded, so "nothing was
 * fetched" is checked, not assumed.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpError } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { createWritavoMcpServer, INSTRUCTIONS } from "../src/core/server.js";
import { HOST_FILE_EDITS, type HostFlags } from "../src/core/host-surface.js";
import { OPENAI_FILE_HOSTS, isOpenAIFileUrl } from "../src/files/openai-hosts.js";
import { refusalOf } from "../src/files/safe-fetch.js";
import { memoryFileStages, FILES_EXTENSION } from "../src/files/claude-files.js";
import type { ImportJobStore, StoredRun } from "../src/import/jobs.js";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail?: unknown): void {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`  ${ok ? "ok  " : "FAIL"} ${name}${!ok && detail !== undefined ? `\n         ${typeof detail === "string" ? detail : JSON.stringify(detail)}`.slice(0, 600) : ""}`);
}

// ---- A stubbed network -----------------------------------------------------------------------

const API = "https://api.files.test/v1";
const KEY = "wv_sk_filestest000000000000000000000000000000";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(600).fill(7)]);
const ELEVEN_MB = 11 * 1024 * 1024;

interface Seen {
  method: string;
  url: string;
  bytes?: number;
  /** A JSON request body, as sent. */
  text?: string;
}
const seen: Seen[] = [];
const hosts = () => seen.map((s) => new URL(s.url).hostname);
const realFetch = globalThis.fetch;

globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const method = (init?.method ?? "GET").toUpperCase();
  const body = init?.body;
  const bytes = body instanceof Uint8Array ? body.byteLength : typeof body === "string" ? body.length : undefined;
  seen.push({ method, url, ...(bytes !== undefined ? { bytes } : {}), ...(typeof body === "string" ? { text: body } : {}) });
  const u = new URL(url);
  const json = (status: number, value: unknown) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });

  if (url === `${API}/media/upload-url` && method === "POST") {
    return json(201, { data: { upload_id: "up_1", upload_url: "https://storage.files.test/put/up_1", method: "PUT", expires_at: "2099-01-01T00:00:00Z" } });
  }
  if (u.hostname === "storage.files.test" && method === "PUT") return new Response(null, { status: 200 });
  if (url === `${API}/media` && method === "POST") return json(201, { data: { id: "med_1", url: "https://cdn.files.test/hero.png", alt_text: null } });

  if (u.hostname === "files.oaiusercontent.com") {
    if (u.pathname === "/ok.png") return new Response(PNG, { headers: { "Content-Type": "image/png" } });
    if (u.pathname === "/big.png") return new Response(PNG, { headers: { "Content-Type": "image/png", "Content-Length": String(ELEVEN_MB) } });
    if (u.pathname === "/stream-big.png") {
      let sent = 0;
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (sent > ELEVEN_MB) return controller.close();
          sent += 1024 * 1024;
          controller.enqueue(new Uint8Array(1024 * 1024));
        },
      });
      return new Response(stream, { headers: { "Content-Type": "image/png" } });
    }
    if (u.pathname === "/to-elsewhere") return new Response(null, { status: 302, headers: { Location: "https://elsewhere.files.test/x.png" } });
    if (u.pathname === "/to-azure") return new Response(null, { status: 302, headers: { Location: "https://oaisdmntpreastus.blob.core.windows.net/f/ok.png?sig=abc" } });
  }
  if (u.hostname === "oaisdmntpreastus.blob.core.windows.net" && u.pathname === "/f/ok.png") return new Response(PNG, { headers: { "Content-Type": "image/png" } });
  return new Response("not stubbed", { status: 599 });
}) as typeof fetch;

// ---- Servers and clients -----------------------------------------------------------------------

const UA = { chatgpt: "openai-mcp/1.0.0", claude: "Claude-User", other: null } as const;

/** A remote-style import store (as the hosted Worker's Durable Object behaves), recording every call. */
function importStore() {
  const calls: string[] = [];
  const docs = new Map<string, string | null>();
  let n = 0;
  const runs: { id: string; run: StoredRun }[] = [];
  const store: ImportJobStore = {
    async create() {
      calls.push("create");
      const id = `imp_${String(++n).padStart(22, "0")}`;
      docs.set(id, null);
      return id;
    },
    async info(id) {
      calls.push(`info:${id}`);
      if (!docs.has(id)) return null;
      return { status: docs.get(id) === null ? "awaiting_upload" : "ready", bytes: docs.get(id)?.length ?? 0, created_at: "", updated_at: "" };
    },
    async getDocument(id) {
      return docs.get(id) ?? null;
    },
    async putDocument(id, json) {
      docs.set(id, json);
    },
    async readProgress() {
      return null;
    },
    async writeProgress() {},
    async acquire() {
      return { ok: true, until: null };
    },
    async release() {},
    async createUpload(id) {
      calls.push(`createUpload:${id}`);
      return { url: `https://mcp.files.test/imports/${id}`, token: "U".repeat(43), expires_at: "2099-01-01T00:00:00Z" };
    },
    async addPart(id) {
      calls.push(`addPart:${id}`);
      return { ok: true, bytes: 1, articles: 1 };
    },
    async addFromUrl(id, url, hostsFlag) {
      calls.push(`addFromUrl:${id}:${hostsFlag ?? "any"}:${new URL(url).hostname}`);
      docs.set(id, "{}");
      return { ok: true, bytes: 2, articles: 1 };
    },
    async runStored(id, run) {
      calls.push(`runStored:${id}`);
      runs.push({ id, run });
      return { text: `Dry run of ${id}: 1 article would be created.`, isError: false };
    },
  };
  return { store, calls, runs, docs };
}

async function connect(opts: {
  ua: string | null;
  flags?: HostFlags;
  stages?: ReturnType<typeof memoryFileStages>;
  jobs?: ImportJobStore;
  key?: string | null;
}) {
  const server = createWritavoMcpServer({
    apiKey: () => (opts.key === undefined ? KEY : opts.key),
    apiBase: API,
    userAgent: "files-test",
    host: "remote",
    client: { userAgent: opts.ua, clientInfo: null, capabilities: null },
    ...(opts.flags ? { hostFlags: opts.flags } : {}),
    ...(opts.jobs ? { importJobs: opts.jobs } : {}),
    ...(opts.stages ? { files: { stages: opts.stages, protocolVersion: null } } : {}),
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "files-test", version: "1" });
  await Promise.all([server.connect(b), client.connect(a)]);
  const any = z.object({}).passthrough();
  return {
    client,
    async list() {
      return ((await client.request({ method: "tools/list", params: {} }, any)) as { tools: { name: string; inputSchema: Record<string, any>; _meta?: Record<string, unknown> }[] }).tools;
    },
    /** A raw tools/call: params as given (requestState, _meta), the result unparsed. */
    async call(name: string, args: Record<string, unknown>, extra: Record<string, unknown> = {}): Promise<Record<string, any>> {
      return (await client.request({ method: "tools/call", params: { name, arguments: args, ...extra } } as never, any)) as Record<string, any>;
    },
    async close() {
      await client.close().catch(() => undefined);
      await server.close().catch(() => undefined);
    },
  };
}

const textOf = (r: Record<string, any>): string => (r.content ?? []).map((c: { text?: string }) => c.text ?? "").join("\n");
/** What Claude puts in _meta to say it can upload (Claude's page and the extension draft). */
const DECLARES = {
  _meta: {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientCapabilities": { extensions: { [FILES_EXTENSION]: { upload: {}, download: {} } } },
  },
};

async function rpcError(run: () => Promise<unknown>): Promise<{ code: number; message: string; data?: unknown } | null> {
  try {
    await run();
    return null;
  } catch (err) {
    return err instanceof McpError ? { code: err.code, message: err.message, data: err.data } : { code: 0, message: String(err) };
  }
}

async function main(): Promise<void> {
  // -- 1 ------------------------------------------------------------------------------------------
  console.log("\n[ 1. OpenAI's file hosts and the shared fetch rules ]");
  check("the list holds exact host names only (no wildcard, no scheme, no path)", OPENAI_FILE_HOSTS.every((h) => /^[a-z0-9.-]+$/.test(h)) && OPENAI_FILE_HOSTS.length >= 20);
  check("files.oaiusercontent.com and a listed Azure account are taken", isOpenAIFileUrl("https://files.oaiusercontent.com/file-1?se=1&sig=x") && isOpenAIFileUrl("https://oaisdmntprwestus3x01.blob.core.windows.net/a/b"));
  check("a regional sdmntpr host on OpenAI's own domain is taken", isOpenAIFileUrl("https://sdmntprnorthcentralus.oaiusercontent.com/files/x"));
  for (const bad of [
    "http://files.oaiusercontent.com/x",
    "https://files.oaiusercontent.com.evil.test/x",
    "https://evil.test/files.oaiusercontent.com/x",
    "https://user:pw@files.oaiusercontent.com/x",
    "https://files.oaiusercontent.com:8443/x",
    "https://oaisdmntprnewregion.blob.core.windows.net/x",
    "https://evil.blob.core.windows.net/x",
    "https://sdmntprx.oaiusercontent.com.evil.test/x",
    "not a url",
  ]) {
    check(`refused: ${bad}`, !isOpenAIFileUrl(bad));
  }
  for (const [link, refused] of [
    ["https://example.com/a.png", false],
    ["http://example.com/a.png", true],
    ["https://127.0.0.1/a", true],
    ["https://[::1]/a", true],
    ["https://10.1.2.3/a", true],
    ["https://169.254.169.254/latest", true],
    ["https://localhost/a", true],
    ["https://db.internal/a", true],
    ["https://intranet/a", true],
    ["https://u:p@example.com/a", true],
    ["https://8.8.8.8/a", false],
  ] as const) {
    check(`fetch rules: ${link} ${refused ? "refused" : "allowed"}`, (refusalOf(link) !== null) === refused, refusalOf(link));
  }

  // -- 2 ------------------------------------------------------------------------------------------
  console.log("\n[ 2. ChatGPT attachments (openai/fileParams) ]");
  const logs: string[] = [];
  const warn = console.warn;
  console.warn = (line: unknown) => logs.push(String(line));
  try {
    const jobs = importStore();
    const gpt = await connect({ ua: UA.chatgpt, jobs: jobs.store });
    const tools = await gpt.list();
    const media = tools.find((t) => t.name === "upload_media")!;
    const imp = tools.find((t) => t.name === "import_content")!;
    check("upload_media and import_content list file in _meta[\"openai/fileParams\"]", JSON.stringify(media._meta?.["openai/fileParams"]) === '["file"]' && JSON.stringify(imp._meta?.["openai/fileParams"]) === '["file"]');
    const fileSchema = media.inputSchema.properties.file;
    check(
      "the file schema is OpenAI's: four properties, download_url and file_id required, nothing else",
      Object.keys(fileSchema.properties).sort().join(",") === "download_url,file_id,file_name,mime_type" && JSON.stringify(fileSchema.required) === '["download_url","file_id"]',
      fileSchema,
    );

    // A host not on the list: refused before ANY request.
    for (const [tool, link] of [
      ["upload_media", "https://elsewhere.files.test/secret.png?token=abc"],
      ["upload_media", "https://files.oaiusercontent.com.evil.test/x.png"],
      ["import_content", "https://elsewhere.files.test/export.json?token=abc"],
    ] as const) {
      seen.length = 0;
      logs.length = 0;
      jobs.calls.length = 0;
      const r = await gpt.call(tool, { file: { download_url: link, file_id: "file_1", mime_type: "image/png", file_name: "x.png" } });
      check(`${tool}: a file on ${new URL(link).hostname} is refused`, r.isError === true && /did not fetch it/.test(textOf(r)), textOf(r));
      check(`${tool}: nothing was fetched and no API or import store was called`, seen.length === 0 && jobs.calls.length === 0, { seen, calls: jobs.calls });
      const line = logs.map((l) => JSON.parse(l)).find((l) => l.event === "file_host_refused");
      check(`${tool}: logged as file_host_refused with the host only, never the signed link`, line?.host === new URL(link).hostname && !logs.join("").includes("token=abc"), logs);
    }

    seen.length = 0;
    const ok = await gpt.call("upload_media", { file: { download_url: "https://files.oaiusercontent.com/ok.png", file_id: "file_2", mime_type: "image/png", file_name: "hero.png" } });
    check("upload_media: an attachment on OpenAI's host is fetched and registered", ok.isError !== true && /Uploaded hero\.png \(608 bytes\)/.test(textOf(ok)), textOf(ok));
    check(
      "the bytes went: OpenAI's host, then reserve, presigned PUT (608 bytes), register",
      JSON.stringify(seen.map((s) => `${s.method} ${new URL(s.url).hostname}`)) ===
        JSON.stringify(["GET files.oaiusercontent.com", "POST api.files.test", "PUT storage.files.test", "POST api.files.test"]) && seen[2]?.bytes === PNG.byteLength,
      seen,
    );

    seen.length = 0;
    const hop = await gpt.call("upload_media", { file: { download_url: "https://files.oaiusercontent.com/to-elsewhere", file_id: "file_3" } });
    check("a redirect from OpenAI's host to any other host is refused, and that host is never fetched", hop.isError === true && !hosts().includes("elsewhere.files.test") && /redirected/.test(textOf(hop)), { text: textOf(hop), seen });
    seen.length = 0;
    const hopOk = await gpt.call("upload_media", { file: { download_url: "https://files.oaiusercontent.com/to-azure", file_id: "file_4", file_name: "a.png" } });
    check("a redirect from one OpenAI host to another listed one is followed", hopOk.isError !== true && hosts()[1] === "oaisdmntpreastus.blob.core.windows.net", { text: textOf(hopOk), seen });

    seen.length = 0;
    const big = await gpt.call("upload_media", { file: { download_url: "https://files.oaiusercontent.com/big.png", file_id: "file_5" } });
    check("an oversized attachment (Content-Length over 10 MB) is refused, and nothing reaches the API", big.isError === true && /limit/.test(textOf(big)) && !hosts().includes("api.files.test"), { text: textOf(big), seen });
    seen.length = 0;
    const streamed = await gpt.call("upload_media", { file: { download_url: "https://files.oaiusercontent.com/stream-big.png", file_id: "file_6" } });
    check("an oversized attachment with no Content-Length is cut off past 10 MB, and nothing reaches the API", streamed.isError === true && /limit/.test(textOf(streamed)) && !hosts().includes("api.files.test"), textOf(streamed));

    jobs.calls.length = 0;
    const doc = await gpt.call("import_content", { file: { download_url: "https://files.oaiusercontent.com/export.json?sig=1", file_id: "file_7", file_name: "export.json" } });
    check(
      "import_content: an attachment goes to the import store held to OpenAI's hosts, then the dry run",
      doc.isError !== true && jobs.calls.some((c) => /^addFromUrl:imp_\d+:openai:files\.oaiusercontent\.com$/.test(c)) && /Dry run of imp_/.test(textOf(doc)),
      { calls: jobs.calls, text: textOf(doc) },
    );
    const both = await gpt.call("import_content", { url: "https://example.com/x.json", file: { download_url: "https://files.oaiusercontent.com/x.json", file_id: "f" } });
    check("import_content takes one of url or file, not both", both.isError === true && /not several/.test(textOf(both)), textOf(both));
    await gpt.close();
  } finally {
    console.warn = warn;
  }

  // -- 3 ------------------------------------------------------------------------------------------
  console.log("\n[ 3. Claude's file transfers (io.modelcontextprotocol/files), through the in-memory client ]");
  const stages = memoryFileStages("https://mcp.files.test");
  let stagesMade = 0;
  const countingStages = { ...stages, async create(input: { size: number; mimeType: string }) { stagesMade += 1; return stages.create(input); } };
  const jobs = importStore();
  const claude = await connect({ ua: UA.claude, flags: { claudeFileTransfer: true }, stages: countingStages as typeof stages, jobs: jobs.store });
  const ctools = await claude.list();
  const cm = ctools.find((t) => t.name === "upload_media")!;
  const ci = ctools.find((t) => t.name === "import_content")!;
  check(
    "upload_media's file is Claude's exact property: x-mcp-file (images, 10 MB), required id, mimeType, size",
    cm.inputSchema.properties.file?.["x-mcp-file"]?.maxSize === 10 * 1024 * 1024 && JSON.stringify(cm.inputSchema.properties.file?.required) === '["id","mimeType","size"]' &&
      cm.inputSchema.properties.file?.properties?.digest?.properties?.algorithm?.const === "sha-256",
    cm.inputSchema.properties.file,
  );
  check("import_content's file takes .json and .xml up to 100 MB", ci.inputSchema.properties.file?.["x-mcp-file"]?.accept?.includes(".xml") && ci.inputSchema.properties.file?.["x-mcp-file"]?.maxSize === 100 * 1024 * 1024);
  check(
    "no root keyword Claude's page warns about on those tools (additionalProperties, $schema, anyOf, oneOf, allOf)",
    [cm, ci].every((t) => !["additionalProperties", "$schema", "anyOf", "oneOf", "allOf", "x-mcp-file"].some((k) => k in t.inputSchema)),
  );
  check("no ChatGPT openai/fileParams for Claude", !cm._meta?.["openai/fileParams"]);
  check("the server says it takes uploads (capabilities.extensions)", JSON.stringify((claude.client.getServerCapabilities() as Record<string, any>)?.extensions?.[FILES_EXTENSION]) === '{"upload":{}}');

  const file = { id: "file_abc", name: "hero.png", mimeType: "image/png", size: PNG.byteLength };
  const args = { file, alt_text: "A hero image" };

  // -32021: a call that does not say it can upload.
  const undeclared = await rpcError(() => claude.call("upload_media", args));
  check("a first call that does not declare uploads: JSON-RPC -32021, nothing staged", undeclared?.code === -32021 && stagesMade === 0, undeclared);

  // Inline bytes are refused.
  const inline = await claude.call("upload_media", { file: { ...file, data: "iVBORw0KGgo=" } }, DECLARES);
  check("a file sent inline (data) is refused, nothing staged", inline.isError === true && /only when Claude uploads it/.test(textOf(inline)) && stagesMade === 0, textOf(inline));

  // Oversized: refused before any stage is made.
  const tooBig = await claude.call("upload_media", { file: { ...file, size: ELEVEN_MB } }, DECLARES);
  check("an oversized attached image (11 MB) is refused, with no stage and no upload request", tooBig.isError === true && /limit/.test(textOf(tooBig)) && tooBig.resultType !== "input_required" && stagesMade === 0, textOf(tooBig));
  const notImage = await claude.call("upload_media", { file: { ...file, name: "notes.pdf", mimeType: "application/pdf" } }, DECLARES);
  check("a file that is not an image is refused, with no stage", notImage.isError === true && /not an image/.test(textOf(notImage)) && stagesMade === 0, textOf(notImage));

  // The round trip.
  seen.length = 0;
  const first = await claude.call("upload_media", args, DECLARES);
  const upload = first._meta?.[FILES_EXTENSION]?.uploads?.[0];
  check(
    "first call: resultType input_required with one upload target on this server's origin",
    first.resultType === "input_required" && typeof first.requestState === "string" && upload?.fileId === "file_abc" && /^https:\/\/mcp\.files\.test\/uploads\/stg_/.test(upload?.url ?? "") &&
      upload?.method === "PUT" && upload?.credentials === "omit" && upload?.headers?.["Content-Type"] === "image/png" && /^Bearer /.test(upload?.headers?.Authorization ?? ""),
    first,
  );
  check("the upload address is never in tool content or structuredContent", !("content" in first && textOf(first).includes(upload?.url ?? "@@")) && !JSON.stringify(first.structuredContent ?? {}).includes("uploads/"));
  check("nothing reached the Writavo API before the file arrived", seen.length === 0, seen);

  // The second call before the file arrived: it did not reach Writavo.
  const early = await claude.call("upload_media", args, { requestState: first.requestState, ...DECLARES });
  check("a second call before the upload: the file did not reach Writavo, nothing uploaded", early.isError === true && /did not reach Writavo/.test(textOf(early)) && seen.length === 0, textOf(early));

  // A fresh first call, the PUT, then the retry.
  const again = await claude.call("upload_media", args, DECLARES);
  const target = again._meta[FILES_EXTENSION].uploads[0];
  check("the PUT without the token is refused", stages.accept(target.url, null, PNG) === 401);
  const put = stages.accept(target.url, target.headers.Authorization, PNG);
  check("Anthropic's PUT of the bytes is taken (200)", put === 200);
  check("the token works once", stages.accept(target.url, target.headers.Authorization, PNG) === 401);

  const tampered = await rpcError(() => claude.call("upload_media", args, { requestState: `${again.requestState.slice(0, -2)}xx`, ...DECLARES }));
  check("a tampered requestState: JSON-RPC -32602", tampered?.code === -32602, tampered);
  const otherArgs = await rpcError(() => claude.call("upload_media", { ...args, alt_text: "Something else" }, { requestState: again.requestState, ...DECLARES }));
  check("a requestState for other arguments: JSON-RPC -32602", otherArgs?.code === -32602, otherArgs);
  const notString = await rpcError(() => claude.call("upload_media", args, { requestState: 42, ...DECLARES }));
  check("a requestState that is not a string: JSON-RPC -32602", notString?.code === -32602, notString);
  const otherKey = await connect({ ua: UA.claude, flags: { claudeFileTransfer: true }, stages, key: "wv_sk_someoneelse00000000000000000000000000000" });
  const stolen = await rpcError(() => otherKey.call("upload_media", args, { requestState: again.requestState, ...DECLARES }));
  check("another connection's key cannot redeem it: JSON-RPC -32602", stolen?.code === -32602, stolen);
  await otherKey.close();

  seen.length = 0;
  const done = await claude.call("upload_media", args, { requestState: again.requestState, ...DECLARES });
  check("second call: the image is registered in the media library", done.isError !== true && /Uploaded hero\.png \(608 bytes\)/.test(textOf(done)), textOf(done));
  check(
    "the bytes went to Writavo's storage through the API's own three steps, 608 bytes",
    JSON.stringify(seen.map((s) => `${s.method} ${new URL(s.url).hostname}`)) === JSON.stringify(["POST api.files.test", "PUT storage.files.test", "POST api.files.test"]) && seen[1]?.bytes === PNG.byteLength,
    seen,
  );
  check("the alt text from the arguments was registered with it", JSON.parse(seen[2]?.text ?? "{}").alt_text === "A hero image" && JSON.parse(seen[2]?.text ?? "{}").upload_id === "up_1", seen[2]);
  const replay = await claude.call("upload_media", args, { requestState: again.requestState, ...DECLARES });
  check("a replay of the same requestState finds nothing (the stage is taken once)", replay.isError === true && /did not reach Writavo/.test(textOf(replay)), textOf(replay));

  const short = await claude.call("upload_media", args, DECLARES);
  const shortTarget = short._meta[FILES_EXTENSION].uploads[0];
  check("an upload of another size than announced is refused at the PUT (400)", stages.accept(shortTarget.url, shortTarget.headers.Authorization, PNG.slice(0, 10)) === 400);
  const shortRetry = await claude.call("upload_media", args, { requestState: short.requestState, ...DECLARES });
  check("...and the second call says it did not reach Writavo", shortRetry.isError === true && /did not reach Writavo/.test(textOf(shortRetry)), textOf(shortRetry));

  // An import document.
  jobs.calls.length = 0;
  const docFile = { id: "file_doc", name: "export.xml", mimeType: "application/xml", size: 52_000 };
  const bigDoc = await claude.call("import_content", { file: { ...docFile, name: "export.json", mimeType: "application/json", size: ELEVEN_MB } }, DECLARES);
  check("import_content: an 11 MB JSON document is refused (10 MB), no import made", bigDoc.isError === true && /at most/.test(textOf(bigDoc)) && !jobs.calls.includes("create"), textOf(bigDoc));
  const firstImport = await claude.call("import_content", { file: docFile }, DECLARES);
  const importTarget = firstImport._meta?.[FILES_EXTENSION]?.uploads?.[0];
  const importId = /imports\/(imp_\d+)$/.exec(importTarget?.url ?? "")?.[1];
  check(
    "import_content first call: input_required, the target is that import's one-time upload link",
    firstImport.resultType === "input_required" && Boolean(importId) && importTarget?.headers?.Authorization === `Bearer ${"U".repeat(43)}` && jobs.calls.includes(`createUpload:${importId}`),
    firstImport,
  );
  const earlyImport = await claude.call("import_content", { file: docFile }, { requestState: firstImport.requestState, ...DECLARES });
  check("before the upload, the second call says the file did not reach Writavo, and runs nothing", earlyImport.isError === true && /did not reach Writavo/.test(textOf(earlyImport)) && jobs.runs.length === 0, textOf(earlyImport));
  jobs.docs.set(importId!, "{}"); // Anthropic's PUT to /imports/<id> (the Worker's upload route stores the document)
  const importDone = await claude.call("import_content", { file: docFile }, { requestState: firstImport.requestState, ...DECLARES });
  check(
    "second call: the import goes on as its import_id, a dry run (nothing written)",
    importDone.isError !== true && jobs.runs.length === 1 && jobs.runs[0]!.id === importId && jobs.runs[0]!.run.dryRun === true && new RegExp(`Dry run of ${importId}`).test(textOf(importDone)),
    { text: textOf(importDone), runs: jobs.runs },
  );
  const crossTool = await rpcError(() => claude.call("upload_media", { file: docFile }, { requestState: firstImport.requestState, ...DECLARES }));
  check("an import's requestState cannot be redeemed on upload_media: JSON-RPC -32602", crossTool?.code === -32602, crossTool);
  await claude.close();

  // -- 4 ------------------------------------------------------------------------------------------
  console.log("\n[ 4. Apps without file, and the per-app edits ]");
  for (const [label, ua, flags] of [
    ["Claude without the switch", UA.claude, {}],
    ["an app it cannot tell", UA.other, { claudeFileTransfer: true }],
    ["Cursor", "Cursor/1.7", { claudeFileTransfer: true }],
  ] as const) {
    const c = await connect({ ua, flags, stages, jobs: importStore().store });
    const t = await c.list();
    const noFile = t.every((x) => !x.inputSchema?.properties?.file && !x._meta?.["openai/fileParams"]);
    check(`${label}: no tool takes file`, noFile);
    check(`${label}: does not advertise uploads`, !(c.client.getServerCapabilities() as Record<string, any>)?.extensions?.[FILES_EXTENSION]);
    seen.length = 0;
    const r = await c.call("upload_media", { file: { download_url: "https://files.oaiusercontent.com/ok.png", file_id: "f" } });
    check(`${label}: a file argument is dropped by the schema, and nothing is fetched`, r.isError === true && seen.length === 0, textOf(r));
    await c.close();
  }

  const base = await connect({ ua: UA.other, jobs: importStore().store });
  const baseTools = await base.list();
  await base.close();
  for (const host of ["claude", "chatgpt"] as const) {
    const edits = HOST_FILE_EDITS[host];
    for (const [from] of edits.instructions) check(`${host}: the instructions edit still matches`, INSTRUCTIONS.includes(from), from);
    for (const [tool, list] of Object.entries(edits.descriptions)) {
      const d = (baseTools.find((t) => t.name === tool) as { description?: string } | undefined)?.description ?? "";
      for (const [from] of list) check(`${host}: ${tool} description edit still matches`, d.includes(from), from);
    }
    for (const [tool, argsEdits] of Object.entries(edits.arguments)) {
      const props = baseTools.find((t) => t.name === tool)?.inputSchema?.properties ?? {};
      for (const [arg, list] of Object.entries(argsEdits)) for (const [from] of list) check(`${host}: ${tool}.${arg} edit still matches`, String(props[arg]?.description ?? "").includes(from), from);
    }
  }

  const shipped = [JSON.stringify(HOST_FILE_EDITS), JSON.stringify(ctools.filter((t) => t.name === "upload_media" || t.name === "import_content"))].join("");
  check("no dash in the new shipped copy", !/[\u2013\u2014]/.test(shipped));

  globalThis.fetch = realFetch;
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
