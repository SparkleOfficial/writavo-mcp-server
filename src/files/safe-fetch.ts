/**
 * The server-side fetch every file door of the MCP core goes through: upload_media's `url`,
 * import_content's `url`, and a file attached in ChatGPT (src/files/openai-file.ts).
 *
 * The rules are the API's (supabase/functions/_shared/ssrf.ts), minus what a Worker cannot do:
 *   - https only, no user name or password in the link;
 *   - never a private, loopback, link-local, documentation or otherwise non-public IP literal, and
 *     never a name that only means "somewhere private" (localhost, *.local, *.internal, a single
 *     label);
 *   - redirects are NOT followed blindly: each hop is checked by the same rules (and by `allowHost`
 *     when the caller restricts hosts), at most MAX_REDIRECTS of them;
 *   - the body is counted as it streams and cut off past `maxBytes` (Content-Length is only a claim).
 * What it cannot do here: resolve a name and check its addresses (a Worker has no DNS API). The
 * hosted Worker runs with `global_fetch_strictly_public` (workers/mcp/wrangler.toml), so a name that
 * resolves to a private or Cloudflare-internal address is refused by the platform itself.
 *
 * Pure apart from `fetch`: runs in the Worker, a Durable Object and Node (the tests).
 */

export const MAX_REDIRECTS = 3;

/** Why a fetch was refused or failed, in words that finish "Could not fetch it: ...". */
export class SafeFetchError extends Error {
  constructor(
    message: string,
    /** "refused": a rule said no before or between requests; "failed": the far end did. */
    readonly kind: "refused" | "failed" | "too_large",
  ) {
    super(message);
    this.name = "SafeFetchError";
  }
}

const BLOCKED_NAMES = new Set(["localhost", "metadata.google.internal"]);
const BLOCKED_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa", ".localdomain"];

function parseIPv4(s: string): number[] | null {
  const m = s.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  const o = m.slice(1).map(Number);
  return o.every((n) => n >= 0 && n <= 255) ? o : null;
}

function parseIPv6(input: string): number[] | null {
  let s = input.toLowerCase();
  const zone = s.indexOf("%");
  if (zone >= 0) s = s.slice(0, zone);
  if (!s.includes(":")) return null;
  const lastColon = s.lastIndexOf(":");
  const tail = s.slice(lastColon + 1);
  if (tail.includes(".")) {
    const v4 = parseIPv4(tail);
    if (!v4) return null;
    s = `${s.slice(0, lastColon + 1)}${((v4[0]! << 8) | v4[1]!).toString(16)}:${((v4[2]! << 8) | v4[3]!).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const groups = (part: string): number[] | null => {
    if (part === "") return [];
    const out: number[] = [];
    for (const g of part.split(":")) {
      if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
      out.push(parseInt(g, 16));
    }
    return out;
  };
  const head = groups(halves[0]!);
  if (!head) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  const rest = groups(halves[1]!);
  if (!rest) return null;
  const fill = 8 - head.length - rest.length;
  if (fill < 1) return null;
  return [...head, ...new Array<number>(fill).fill(0), ...rest];
}

function blockedIPv4(o: number[]): boolean {
  const [a, b, c] = o as [number, number, number, number];
  return (
    a === 0 ||
    a === 10 ||
    (a === 100 && b >= 64 && b <= 127) ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 192 && b === 88 && c === 99) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  );
}

function blockedIPv6(g: number[]): boolean {
  const zero = (from: number, to: number) => g.slice(from, to).every((x) => x === 0);
  const v4 = (hi: number, lo: number) => [hi >> 8, hi & 0xff, lo >> 8, lo & 0xff];
  if (zero(0, 5) && g[5] === 0xffff) return blockedIPv4(v4(g[6]!, g[7]!));
  if (zero(0, 4) && g[4] === 0xffff && g[5] === 0) return blockedIPv4(v4(g[6]!, g[7]!));
  if (g[0] === 0x64 && g[1] === 0xff9b && zero(2, 6)) return blockedIPv4(v4(g[6]!, g[7]!));
  if (g[0] === 0x64 && g[1] === 0xff9b && g[2] === 1) return true;
  if (g[0] === 0x2002) return blockedIPv4(v4(g[1]!, g[2]!));
  if ((g[0]! & 0xe000) !== 0x2000) return true;
  if (g[0] === 0x2001 && g[1]! < 0x0200) return true;
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true;
  if (g[0] === 0x3fff && g[1]! < 0x1000) return true;
  return false;
}

/**
 * Why this URL may not be fetched, or null when it may. `allowHost`, when given, must also accept
 * the host (and then no explicit port is allowed either).
 */
export function refusalOf(raw: string, allowHost?: (host: string) => boolean): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "the link is not a valid URL";
  }
  if (url.protocol !== "https:") return "the link is not https";
  if (url.username || url.password) return "the link carries a user name or password";
  const host = url.hostname.toLowerCase().replace(/^\[/, "").replace(/\]$/, "").replace(/\.$/, "");
  if (!host) return "the link has no host";
  if (allowHost) return !url.port && allowHost(host) ? null : "the link's host is not one this tool may fetch from";
  if (BLOCKED_NAMES.has(host) || BLOCKED_SUFFIXES.some((s) => host.endsWith(s))) return "the link points at a private address";
  const v4 = parseIPv4(host);
  if (v4) return blockedIPv4(v4) ? "the link points at a private address" : null;
  const v6 = parseIPv6(host);
  if (v6) return blockedIPv6(v6) ? "the link points at a private address" : null;
  if (!host.includes(".")) return "the link points at a private address";
  return null;
}

export interface SafeGetOptions {
  maxBytes: number;
  timeoutMs?: number;
  headers?: Record<string, string>;
  /** Restrict every hop to these hosts (OpenAI's file hosts for an attachment). */
  allowHost?: (host: string) => boolean;
  maxRedirects?: number;
}

export interface SafeGetResult {
  bytes: Uint8Array;
  /** The response's media type, lower case, without parameters ("" when absent). */
  contentType: string;
  /** The URL the bytes finally came from. */
  url: URL;
}

/** GET with every hop checked, the time capped and the body cut off past maxBytes. */
export async function safeGet(raw: string, opts: SafeGetOptions): Promise<SafeGetResult> {
  const first = refusalOf(raw, opts.allowHost);
  if (first) throw new SafeFetchError(first, "refused");
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let url = new URL(raw);
    let response: Response;
    for (let hop = 0; ; hop += 1) {
      try {
        response = await fetch(url, { signal: controller.signal, redirect: "manual", ...(opts.headers ? { headers: opts.headers } : {}) });
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        throw new SafeFetchError(/abort/i.test(reason) ? `fetching it took longer than ${timeoutMs / 1000} seconds` : `it could not be fetched (${reason})`, "failed");
      }
      if (response.status < 300 || response.status >= 400) break;
      await response.body?.cancel().catch(() => undefined);
      const location = response.headers.get("location");
      if (!location) throw new SafeFetchError(`fetching it returned status ${response.status} with no address to follow`, "failed");
      if (hop >= (opts.maxRedirects ?? MAX_REDIRECTS)) throw new SafeFetchError("it redirected too many times", "refused");
      let next: URL;
      try {
        next = new URL(location, url);
      } catch {
        throw new SafeFetchError("it redirected to an address that is not valid", "refused");
      }
      const refused = refusalOf(next.toString(), opts.allowHost);
      if (refused) throw new SafeFetchError(`it redirected somewhere it may not go (${refused})`, "refused");
      url = next;
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new SafeFetchError(`fetching it returned status ${response.status}`, "failed");
    }
    const declared = Number(response.headers.get("content-length") ?? "");
    if (Number.isFinite(declared) && declared > opts.maxBytes) {
      await response.body?.cancel().catch(() => undefined);
      throw new SafeFetchError(`it is ${declared} bytes and the limit is ${opts.maxBytes}`, "too_large");
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    if (response.body) {
      const reader = response.body.getReader();
      for (;;) {
        let read: Awaited<ReturnType<typeof reader.read>>;
        try {
          read = await reader.read();
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err);
          throw new SafeFetchError(/abort/i.test(reason) ? `fetching it took longer than ${timeoutMs / 1000} seconds` : `reading it failed (${reason})`, "failed");
        }
        if (read.done) break;
        total += read.value.byteLength;
        if (total > opts.maxBytes) {
          await reader.cancel().catch(() => undefined);
          throw new SafeFetchError(`it is larger than the ${opts.maxBytes} byte limit`, "too_large");
        }
        chunks.push(read.value);
      }
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const contentType = (response.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    return { bytes, contentType, url };
  } finally {
    clearTimeout(timer);
  }
}
