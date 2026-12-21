/**
 * WHICH AI APP IS CALLING (AI-apps plan, Phase 2), told from the request itself.
 *
 * The hosted server is stateless: every request builds a fresh server (workers/mcp/src/mcp.ts), so
 * the app is read from THIS request, never from a stored row. Another product on the same pattern learnt that the hard way:
 * a connection's stored User-Agent follows whichever app made its last request, and once misclassed
 * ChatGPT as Codex.
 *
 * Two kinds of signal, and only one of them decides what an app is SHOWN:
 *
 *   - The User-Agent header is on every request (initialize, tools/list, tools/call). It alone
 *     decides the two apps whose directories review what they are shown, Claude and ChatGPT, so an
 *     app gets the same shaping on its initialize, its tools/list and its tools/call:
 *       claude    ^Claude-User (Anthropic's servers, for the Claude apps and the claude.ai
 *                 connector in Claude Code), ^claude-code/ (Claude Code connecting itself, as the
 *                 plugin's .mcp.json does)
 *       chatgpt   ^openai-mcp (ChatGPT, Codex and OpenAI's own scan of a submitted app)
 *   - clientInfo (initialize, or a 2026-07-28 request's _meta) and the capabilities are only on
 *     some requests. They tell the apps that are identified for the call log and get no shaping
 *     of their own yet (Antigravity, Cursor, VS Code, Gemini CLI). An app we cannot tell is null.
 *
 * ONLY A POSITIVE IDENTIFICATION CHANGES ANYTHING: null, and every host without a row in
 * src/core/host-surface.ts, gets exactly the surface every client got before this file existed
 * (scripts/hosts.ts proves it against a snapshot taken before host shaping was written).
 *
 * Pure, no imports: the Worker calls it for its log line, the core for its surface.
 */

export type AppHost =
  | "claude"
  | "chatgpt"
  | "antigravity-chat"
  | "antigravity-cli"
  | "antigravity-remote"
  | "cursor"
  | "vscode"
  | "gemini-cli";

export const APP_HOSTS: readonly AppHost[] = [
  "claude",
  "chatgpt",
  "antigravity-chat",
  "antigravity-cli",
  "antigravity-remote",
  "cursor",
  "vscode",
  "gemini-cli",
];

/** What the request itself says about the app that sent it. Every field may be missing. */
export interface ClientSignals {
  /** The request's own User-Agent header. */
  userAgent?: string | null;
  /** initialize's params.clientInfo, or a 2026-07-28 request's _meta clientInfo. */
  clientInfo?: { name?: unknown; version?: unknown } | null;
  /** initialize's params.capabilities, or a 2026-07-28 request's _meta client capabilities. */
  capabilities?: unknown;
}

/** The MCP Apps extension (in-chat screens), as a client declares it. */
export const UI_EXTENSION = "io.modelcontextprotocol/ui";

const str = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

/** The apps whose surface is shaped, from the User-Agent alone (see the header). */
export function shapedHostOfUserAgent(userAgent: unknown): "claude" | "chatgpt" | null {
  const ua = str(userAgent);
  if (/^(Claude-User\b|claude-code\/)/i.test(ua)) return "claude";
  if (/^openai-mcp\b/i.test(ua)) return "chatgpt";
  return null;
}

/**
 * Whether the request says it draws MCP Apps screens: "yes", "no", or null when it says nothing
 * (a tools/call carries no capabilities). Read for the log now; the screens of Phase 3 use it.
 */
export function screensOf(capabilities: unknown): "yes" | "no" | null {
  if (!capabilities || typeof capabilities !== "object") return null;
  const caps = capabilities as Record<string, unknown>;
  const extensions = caps.extensions && typeof caps.extensions === "object" ? (caps.extensions as Record<string, unknown>) : {};
  const experimental = caps.experimental && typeof caps.experimental === "object" ? (caps.experimental as Record<string, unknown>) : {};
  return UI_EXTENSION in extensions || UI_EXTENSION in experimental || UI_EXTENSION in caps ? "yes" : "no";
}

/**
 * The app, or null when the request does not say for certain. Order matters: the User-Agent's
 * Claude and ChatGPT come first (they decide shaping), then Antigravity (its own header), then the
 * names other clients give themselves.
 */
export function appHostOf(signals: ClientSignals | null | undefined): AppHost | null {
  if (!signals) return null;
  const ua = str(signals.userAgent);
  const shaped = shapedHostOfUserAgent(ua);
  if (shaped) return shaped;

  const name = str(signals.clientInfo?.name);
  // Antigravity (as observed on a sister product's server, 20 Dec 2026): the desktop app sends
  // antigravity-client/2.x, the CLI 1.x; Remote Agents in Google's cloud send exactly "Google"
  // with clientInfo "mcp 0.1.0". Older app builds send Go-http-client with the app's clientInfo.
  if (/^antigravity-client\/2\./i.test(ua)) return "antigravity-chat";
  if (/^antigravity-client\/1\./i.test(ua)) return "antigravity-cli";
  if (ua === "Google") return "antigravity-remote";
  if (/antigravity/i.test(name)) return screensOf(signals.capabilities) === "yes" ? "antigravity-chat" : "antigravity-cli";

  if (/^cursor/i.test(name) || /\bCursor\/\d/.test(ua)) return "cursor";
  if (/^(visual studio code|vscode)/i.test(name) || /^vscode\//i.test(ua)) return "vscode";
  if (/gemini[-_ ]?cli/i.test(name) || /gemini[-_ ]?cli/i.test(ua)) return "gemini-cli";
  return null;
}

/** One line for the Worker's log: what the request said and what it was taken for. Never a key. */
export function clientLogFields(signals: ClientSignals | null | undefined): Record<string, string | null> {
  const name = str(signals?.clientInfo?.name).slice(0, 80);
  const version = str(signals?.clientInfo?.version).slice(0, 40);
  return {
    host: appHostOf(signals),
    user_agent: str(signals?.userAgent).replace(/[^\x20-\x7E]+/g, " ").trim().slice(0, 200) || null,
    client: name ? `${name}${version ? ` ${version}` : ""}` : null,
    screens: screensOf(signals?.capabilities),
  };
}
