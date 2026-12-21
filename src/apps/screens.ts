/**
 * IN-CHAT SCREENS (MCP Apps, AI-apps plan Phase 3a): the one screen document this server offers, the
 * tools that open it, and what each result carries for it.
 *
 * Spec used: MCP Apps 2026-01-26 (Stable), extension id io.modelcontextprotocol/ui, read 21 Dec 2026 at
 * https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx; the
 * screen is built against @modelcontextprotocol/ext-apps 2.2.0. OpenAI's Apps SDK reference
 * (https://developers.openai.com/apps-sdk/reference, read the same day) for the openai/* aliases.
 *
 *   - ONE document serves every view. It is built from apps/mcp-screens in the Writavo monorepo into
 *     one self-contained HTML file and inlined into ./generated.ts (scripts/build-mcp-screens.mjs,
 *     whose --check runs before the MCP tests). The tool that opened the screen says which view to
 *     draw with structuredContent.view, so the libraries ship once rather than per view.
 *   - The URI carries the build's version (ui://writavo/app-<SCREEN_VERSION>), because hosts cache a
 *     screen by its URI: a fixed URI keeps serving an old screen after a deploy. An older version's
 *     URI still answers with the current screen, so a chat opened before a deploy keeps working.
 *   - The text block of every tool is unchanged. A client without screens reads exactly what it read
 *     before; the screen is an addition, never a replacement.
 *   - Whatever only the screen needs goes in the result's _meta["writavo/card"], which hosts hand to
 *     the screen and not to the model.
 *
 * Pure: no network, no environment. The Worker passes the media origins in (CoreOptions.screens).
 */
import { SCREEN_HTML } from "./generated.js";
import { SCREEN_VERSION } from "./screen-version.js";
import { DASHBOARD_URL } from "../core/constants.js";
import type { ToolResult } from "../errors.js";

/** The MCP Apps resource MIME type (spec 2026-01-26: resources/read MUST return exactly this). */
export const MCP_APP_MIME_TYPE = "text/html;profile=mcp-app";

export const SCREEN_URI_PREFIX = "ui://writavo/app";
export const SCREEN_URI = `${SCREEN_URI_PREFIX}-${SCREEN_VERSION}`;
/** Any build's URI, this one or an earlier one. */
export const SCREEN_URI_RE = /^ui:\/\/writavo\/app(?:-[0-9a-f]{16})?$/;

/** ChatGPT runs a screen under its own origin per app and asks each app with UI to name one (openai/widgetDomain). */
export const OPENAI_WIDGET_DOMAIN = "https://mcp.writavo.com";

/**
 * Claude's own font. Claude hands the screen its style variables, whose @font-face files come from
 * this origin, so the CSP must allow it (Claude's MCP Apps guidance, "Match Claude's theme"). Listed
 * for Claude only; every other app's screen falls back to the system font.
 */
export const CLAUDE_FONT_ORIGIN = "https://assets.claude.ai";

export type ScreenView = "article" | "library";

/** The tools that open a screen, and the view each opens. */
export const SCREEN_TOOLS: Readonly<Record<string, ScreenView>> = Object.freeze({
  list_articles: "library",
  get_article: "article",
  create_article: "article",
  update_article: "article",
});

export const SCREEN_TOOL_NAMES: readonly string[] = Object.keys(SCREEN_TOOLS);

/** The short status lines ChatGPT shows while a screen tool runs (64 characters at most). */
const INVOCATION: Readonly<Record<string, readonly [string, string]>> = {
  list_articles: ["Loading articles", "Articles loaded"],
  get_article: ["Opening the article", "Article opened"],
  create_article: ["Saving the draft", "Draft saved"],
  update_article: ["Saving the article", "Article saved"],
};

/** Whether a screen was built into this package. Without one, no tool links to a screen and nothing is listed. */
export function hasScreen(): boolean {
  return typeof SCREEN_HTML === "string" && SCREEN_HTML.length > 0;
}

/** The _meta a screen tool carries in tools/list, or undefined for every other tool. */
export function screenToolMeta(tool: string): Record<string, unknown> | undefined {
  if (!hasScreen() || !Object.hasOwn(SCREEN_TOOLS, tool)) return undefined;
  const [invoking, invoked] = INVOCATION[tool] ?? ["Working", "Done"];
  return {
    ui: { resourceUri: SCREEN_URI },
    // ChatGPT's aliases (it prefers ui.resourceUri; the template alias is for older ChatGPT builds).
    "openai/outputTemplate": SCREEN_URI,
    "openai/toolInvocation/invoking": invoking,
    "openai/toolInvocation/invoked": invoked,
    // The screen calls list_articles and get_article itself (filters, pages, opening a row).
    "openai/widgetAccessible": true,
  };
}

// ---------------------------------------------------------------------------------------------
// Where the screen may load from (CSP)
// ---------------------------------------------------------------------------------------------

/** An exact origin: scheme, host and optional port; no path, no wildcard. Loopback http only for the local harness. */
const EXACT_HTTPS_ORIGIN = /^https:\/\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+(?::\d{1,5})?$/;
const LOOPBACK_ORIGIN = /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d{1,5})?$/;

/** Whether a value is an origin the screen's CSP may list. Wildcards, paths and plain http are refused. */
export function isExactOrigin(value: unknown): value is string {
  return typeof value === "string" && (EXACT_HTTPS_ORIGIN.test(value) || LOOPBACK_ORIGIN.test(value));
}

/** The media origins as given, kept only where each is an exact origin, deduplicated, in order. */
export function exactOrigins(values: readonly unknown[] | undefined): string[] {
  const out: string[] = [];
  for (const v of values ?? []) {
    const origin = typeof v === "string" ? v.trim().toLowerCase() : v;
    if (isExactOrigin(origin) && !out.includes(origin)) out.push(origin);
  }
  return out;
}

export interface ScreenCsp {
  connectDomains: string[];
  resourceDomains: string[];
}

/**
 * The screen's CSP, EXACT HOSTS ONLY (OpenAI's review refused a sister product's screens while its list
 * held a wildcard). What each entry is for:
 *
 *   connectDomains   NONE. The screen fetches nothing itself: every read goes through the host as a
 *                    tool call (list_articles, get_article), so a card showing hostile text (a title,
 *                    an excerpt) has nowhere to send it.
 *   resourceDomains  the Site's media origin(s): the featured images in the Article and Library views.
 *                    In production that is the Supabase project that stores media
 *                    (CoreOptions.screens.mediaOrigins, from the Worker's SCREEN_MEDIA_ORIGINS). An
 *                    article whose image lives anywhere else (an imported post that still links to its
 *                    old host) shows a plain tile instead; the screen never asks for it.
 *                    Claude only: CLAUDE_FONT_ORIGIN, for the font in Claude's style variables.
 *
 * No frameDomains (nothing is embedded) and no baseUriDomains.
 */
export function screenCsp(host: string | null, mediaOrigins: readonly string[]): ScreenCsp {
  const media = exactOrigins(mediaOrigins);
  return {
    connectDomains: [],
    resourceDomains: host === "claude" ? [...media, CLAUDE_FONT_ORIGIN] : media,
  };
}

/** resources/read for the screen, or null for a URI that is not one of its builds. */
export function readScreen(uri: string, host: string | null, mediaOrigins: readonly string[]) {
  if (!hasScreen() || !SCREEN_URI_RE.test(uri)) return null;
  const csp = screenCsp(host, mediaOrigins);
  // Claude: no host frame around the card (Claude's guidance: "set prefersBorder: false" so the host
  // does not wrap the screen in its own bordered card); the card draws its own hairline there. Other
  // apps draw their standard frame and the card goes flat inside it.
  const prefersBorder = host !== "claude";
  return {
    contents: [
      {
        uri,
        mimeType: MCP_APP_MIME_TYPE,
        text: SCREEN_HTML as string,
        _meta: {
          // No ui.domain: each host defines its own format for it, and nothing here allow-lists the
          // screen's origin, so it is left to the host.
          ui: { csp, prefersBorder },
          "openai/widgetDomain": OPENAI_WIDGET_DOMAIN,
          "openai/widgetCSP": { connect_domains: csp.connectDomains, resource_domains: csp.resourceDomains },
          "openai/widgetPrefersBorder": prefersBorder,
          "openai/widgetDescription": SCREEN_DESCRIPTION,
        },
      },
    ],
  };
}

export const SCREEN_TITLE = "Writavo";
export const SCREEN_DESCRIPTION =
  "A Site's articles in the chat: the article card (status, image, excerpt and search fields) and the article list with filters, search and pages.";

// ---------------------------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------------------------

/** What only the screen reads, in the result's _meta. Never shown to the model. */
export const CARD_META_KEY = "writavo/card";

export interface CardMeta {
  /** Where "Open in Writavo" goes: the dashboard. */
  dashboard_url: string;
  /** The origins the card may load images from: the same list as the CSP, so it never asks for a blocked one. */
  media_origins: string[];
}

/**
 * A screen tool's result with what its screen needs: structuredContent.view (the view to draw) on a
 * result that holds what that view shows, and the card's own facts in _meta. The text block and every
 * other field are untouched. A result that is not for a view (an error, a confirmation question)
 * carries no view, and the card shows a short notice instead.
 */
export function withScreen(tool: string, result: ToolResult, mediaOrigins: readonly string[]): ToolResult {
  const view = Object.hasOwn(SCREEN_TOOLS, tool) ? SCREEN_TOOLS[tool] : undefined;
  if (!view || !hasScreen()) return result;
  const card: CardMeta = { dashboard_url: DASHBOARD_URL, media_origins: exactOrigins(mediaOrigins) };
  const meta = { ...((result._meta as Record<string, unknown> | undefined) ?? {}), [CARD_META_KEY]: card };
  const structured = result.structuredContent as Record<string, unknown> | undefined;
  const holdsView =
    !result.isError &&
    !!structured &&
    (view === "library" ? Array.isArray(structured.items) : typeof structured.id === "string" && structured.id.length > 0);
  return holdsView ? { ...result, structuredContent: { ...structured, view }, _meta: meta } : { ...result, _meta: meta };
}
