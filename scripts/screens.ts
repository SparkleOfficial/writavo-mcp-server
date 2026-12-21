/**
 * Writavo MCP server, in-chat screens (MCP Apps, AI-apps plan Phases 3a and 3b).
 * =================================================================================
 *
 * Offline, through a real MCP client over an in-memory pair, against a stub API on a loopback
 * port chosen by the OS:
 *
 *   1  the built screen is in the package: a self-contained document, its URI carries its version
 *   2  resources: listed once with the MCP Apps MIME type; read with an EXACT-HOST CSP (no wildcard,
 *      nothing to connect to, only the media origins, Claude's font origin for Claude only), the
 *      per-app border, and ChatGPT's aliases; an earlier build's URI still answers; garbage refused
 *   3  tools/list: exactly the screen tools link to the screen, in every app; their status lines
 *   4  results: structuredContent.view on what each view draws, the card facts in _meta, and the
 *      text block byte for byte what the same call gives without screens; errors carry no view
 *   5  media origins: only exact origins survive, whatever the host passes in
 *   6  3b views: publish, pipeline, approval, media and import results carry their view, with the
 *      facts an answer for the model holds (a yes to get, an approval, an import's state, an upload)
 *   7  screen-only tools: visibility ["app"], refused with a plain sentence without the card key
 *      (nothing reaches the API), working with it; a preview address only in _meta; hidden from
 *      tools/list when a request says it draws no screens; left out of discovery
 *
 *   pnpm --filter @writavo/mcp-server test:screens
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CallToolResultSchema, ListToolsResultSchema, ReadResourceResultSchema } from "@modelcontextprotocol/sdk/types.js";
import * as core from "../src/core/server.js";
import {
  CARD_META_KEY,
  CLAUDE_FONT_ORIGIN,
  MCP_APP_MIME_TYPE,
  OPENAI_WIDGET_DOMAIN,
  SCREEN_TOOL_NAMES,
  SCREEN_URI,
  exactOrigins,
  hasScreen,
  screenToolMeta,
} from "../src/apps/screens.js";
import { SCREEN_HTML, SCREEN_SOURCE_HASH } from "../src/apps/generated.js";
import { SCREEN_VERSION } from "../src/apps/screen-version.js";
import { callOperation } from "../src/tools/call.js";
import { CARD_TOOL_NAMES, CARD_TOOL_REFUSALS } from "../src/apps/card-tools.js";
import { LIBRARY_ENTRYPOINTS, cardKeyOf, screenOnlyToolMeta } from "../src/apps/screens.js";
import { describeServer } from "../src/core/discovery.js";
import type { ImportJobStore, BackgroundStatus } from "../src/import/jobs.js";
import { toolContext } from "../src/core/server.js";
import { OPERATIONS } from "../src/generated/operations.js";

const failures: string[] = [];
let passed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  if (ok) {
    passed += 1;
    console.log(`  ok   ${name}`);
  } else {
    failures.push(name);
    console.log(`  FAIL ${name}${detail ? `\n       ${detail}` : ""}`);
  }
}

const KEY = "wv_sk_screenstest000000000000000000000000000";
const MEDIA = "https://media.writavo-test.example";
const ARTICLE = {
  id: "7d3f9a1e-2c41-4b8e-9f10-5a6b7c8d9e01",
  status: "draft",
  title: "How to dial in espresso",
  slug: "dial-in-espresso",
  excerpt: "Four shots.",
  featured_image_url: `${MEDIA}/a.png`,
  seo_title: "Dial in espresso",
  updated_at: "2026-12-20T16:42:00.000Z",
};

const RUN_ID = "11111111-2222-4333-8444-555555555555";
const APPROVAL_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const ASSET = { id: "22222222-3333-4444-8555-666666666666", bucket: "blog-images", url: `${MEDIA}/hero.png`, file_name: "hero.png", mime_type: "image/png", size_bytes: 68, width: 1, height: 1, alt_text: null, created_at: "2026-12-21T10:00:00.000Z" };
const PREVIEW_URL = "https://blog.example.com/preview/SECRETTOKEN0123456789";
/** Every request the stub answered, for "nothing reached the API" checks. */
const seen: string[] = [];

/** A stub of the endpoints the screen tools and the screen-only tools call. */
async function stubApi(): Promise<{ base: string; close: () => Promise<void> }> {
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.headers.authorization !== `Bearer ${KEY}`) return send(401, { error: { code: "INVALID_API_KEY", message: "no" } });
    const url = new URL(req.url ?? "/", "http://x");
    seen.push(`${req.method} ${url.pathname}`);
    const needsApproval = (): true | null =>
      req.headers["writavo-approval"]
        ? null
        : (send(428, {
            error: {
              code: "APPROVAL_REQUIRED",
              message: "A person has to approve this.",
              approval: { id: APPROVAL_ID, url: `https://app.writavo.com/approvals/${APPROVAL_ID}`, expires_at: "2026-12-22T10:00:00.000Z", status: "pending" },
            },
          }),
          true);
    if (req.method === "POST" && url.pathname === `/v1/articles/${ARTICLE.id}/publish`)
      return send(200, { data: { ...ARTICLE, status: "published", published_at: "2026-12-21T10:00:00.000Z" } });
    if (req.method === "POST" && url.pathname === `/v1/articles/${ARTICLE.id}/schedule`)
      return send(200, { data: { ...ARTICLE, status: "scheduled", scheduled_publish_at: "2026-12-24T07:30:00.000Z" } });
    if (req.method === "POST" && url.pathname === `/v1/articles/${ARTICLE.id}/unpublish`) return needsApproval() || send(200, { data: { ...ARTICLE, status: "draft" } });
    if (req.method === "POST" && url.pathname === `/v1/articles/${ARTICLE.id}/cancel-schedule`) return send(200, { data: { ...ARTICLE, status: "draft" } });
    if (req.method === "POST" && url.pathname === `/v1/articles/${ARTICLE.id}/preview-links`)
      return send(201, { data: { id: "33333333-4444-4555-8666-777777777777", token: "SECRETTOKEN0123456789", url: PREVIEW_URL, expires_at: "2026-12-28T10:00:00.000Z" } });
    if (req.method === "POST" && url.pathname === "/v1/pipeline/runs") return needsApproval() || send(202, { data: { id: RUN_ID, status: "queued", requested_at: "2026-12-21T10:00:00.000Z" } });
    if (req.method === "GET" && url.pathname === `/v1/pipeline/runs/${RUN_ID}`)
      return send(200, { data: { id: RUN_ID, stage: "generate", status: "running", started_at: "2026-12-21T10:00:05.000Z", items_processed: 3, items_succeeded: 2, items_failed: 0, triggered_by: "api" } });
    if (req.method === "GET" && url.pathname === "/v1/media") return send(200, { data: { items: [ASSET], next_cursor: null } });
    if (req.method === "GET" && url.pathname === `/v1/approvals/${APPROVAL_ID}`) return send(200, { data: { id: APPROVAL_ID, action: "pipeline.run", status: "approved", expires_at: "2026-12-22T10:00:00.000Z" } });

    if (req.method === "GET" && url.pathname === "/v1/articles") return send(200, { data: { items: [ARTICLE], next_cursor: null } });
    if (req.method === "GET" && url.pathname === `/v1/articles/${ARTICLE.id}`) return send(200, { data: ARTICLE });
    if (req.method === "POST" && url.pathname === "/v1/articles") return send(201, { data: { ...ARTICLE, title: "New draft" } });
    if (req.method === "PATCH" && url.pathname === `/v1/articles/${ARTICLE.id}`) return send(200, { data: { ...ARTICLE, title: "Edited" } });
    return send(404, { error: { code: "NOT_FOUND", message: "No such article on this Site." } });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const { port } = server.address() as AddressInfo;
  return { base: `http://127.0.0.1:${port}/v1`, close: () => new Promise((r) => server.close(() => r())) };
}

const USER_AGENTS: Record<string, string | null> = { unknown: null, claude: "Claude-User", chatgpt: "openai-mcp/1.0.0" };

const IMPORT_ID = "imp_AAAAAAAAAAAAAAAAAAAAAA";
const IMPORT_IDLE = "imp_BBBBBBBBBBBBBBBBBBBBBB";
const RUNNING: BackgroundStatus = {
  state: "running",
  started_at: "2026-12-21T10:00:00.000Z",
  updated_at: "2026-12-21T10:01:00.000Z",
  finished_at: null,
  batches: 2,
  error: null,
  last_report: null,
  progress: { articles_total: 40, articles_done: 12, articles_failed: 1, articles_skipped: 0, images_copied: 9, images_failed: 0, categories_created: 3, tags_created: 5, authors_created: 1, work_units: 0 },
};
/** An import store that knows one running import and makes upload links (enough for import_content's own answers). */
const IMPORT_STORE = {
  create: async () => IMPORT_ID,
  info: async (id: string) =>
    id === IMPORT_ID || id === IMPORT_IDLE ? { status: "ready" as const, bytes: 10, created_at: "2026-12-21T10:00:00.000Z", updated_at: "2026-12-21T10:00:00.000Z" } : null,
  getDocument: async () => JSON.stringify({ articles: [] }),
  putDocument: async () => undefined,
  readProgress: async () => null,
  writeProgress: async () => undefined,
  acquire: async () => ({ ok: true, until: null }),
  release: async () => undefined,
  createUpload: async () => ({ url: "https://mcp.writavo.com/imports/upload/x", token: "UPLOADTOKEN123456", expires_at: "2026-12-21T10:30:00.000Z" }),
  startBackground: async () => RUNNING,
  status: async (id: string) => (id === IMPORT_ID ? RUNNING : id === IMPORT_IDLE ? { ...RUNNING, state: "idle", started_at: null } : null),
  cancel: async () => null,
} as unknown as ImportJobStore;

async function connect(
  host: keyof typeof USER_AGENTS,
  apiBase: string,
  mediaOrigins: readonly string[] = [MEDIA],
  extra: { capabilities?: Record<string, unknown> } = {},
) {
  const userAgent = USER_AGENTS[host];
  const server = core.createWritavoMcpServer({
    apiKey: () => KEY,
    apiBase,
    userAgent: "writavo-mcp-screens-test",
    host: "remote",
    ...(userAgent || extra.capabilities ? { client: { ...(userAgent ? { userAgent } : {}), ...(extra.capabilities ? { capabilities: extra.capabilities } : {}) } } : {}),
    screens: { mediaOrigins },
    importJobs: IMPORT_STORE,
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "writavo-screens-test", version: "1" });
  await Promise.all([server.connect(b), client.connect(a)]);
  return {
    client,
    close: async () => {
      await client.close().catch(() => undefined);
      await server.close().catch(() => undefined);
    },
  };
}

const DASHES = /[\u2013\u2014]/;

async function main(): Promise<void> {
  console.log("Writavo MCP: in-chat screens");
  const api = await stubApi();
  try {
    console.log("\n1  the built screen");
    check("a screen is built into the package", hasScreen());
    check("SCREEN_VERSION is the build's 16-hex source hash", /^[0-9a-f]{16}$/.test(SCREEN_VERSION) && SCREEN_VERSION === SCREEN_SOURCE_HASH);
    check("the URI carries the version", SCREEN_URI === `ui://writavo/app-${SCREEN_VERSION}`);
    const html = SCREEN_HTML ?? "";
    check("one self-contained document (no external script or stylesheet)", html.startsWith("<!doctype html>") && !/<script[^>]+src=|<link[^>]+href=/i.test(html));
    check("no em-dash or en-dash in the document", !DASHES.test(html));
    check("no fetch target hardcoded in the document (it connects to nothing)", !/https:\/\/api\.writavo\.com|supabase\.co/.test(html));

    console.log("\n2  resources");
    for (const host of ["unknown", "claude", "chatgpt"] as const) {
      const c = await connect(host, api.base, [MEDIA, "https://*.example.com", "http://evil.example", `${MEDIA}/path`, "  HTTPS://MEDIA.WRITAVO-TEST.EXAMPLE "]);
      try {
        const listed = (await c.client.listResources()).resources.filter((r) => r.uri.startsWith("ui://"));
        check(`${host}: one screen listed, with the MCP Apps MIME type`, listed.length === 1 && listed[0]!.uri === SCREEN_URI && listed[0]!.mimeType === MCP_APP_MIME_TYPE);
        const read = await c.client.request({ method: "resources/read", params: { uri: SCREEN_URI } }, ReadResourceResultSchema);
        const content = read.contents[0] as { uri: string; mimeType?: string; text?: string; _meta?: Record<string, any> };
        const ui = content._meta?.ui ?? {};
        check(`${host}: read returns the screen as ${MCP_APP_MIME_TYPE}`, content.mimeType === MCP_APP_MIME_TYPE && content.text === html);
        const wantResources = host === "claude" ? [MEDIA, CLAUDE_FONT_ORIGIN] : [MEDIA];
        check(`${host}: CSP connects nowhere`, Array.isArray(ui.csp?.connectDomains) && ui.csp.connectDomains.length === 0);
        check(
          `${host}: CSP resources are exactly ${wantResources.join(", ")}`,
          JSON.stringify(ui.csp?.resourceDomains) === JSON.stringify(wantResources),
          JSON.stringify(ui.csp),
        );
        check(`${host}: no frame or base-uri domains`, ui.csp?.frameDomains === undefined && ui.csp?.baseUriDomains === undefined);
        check(`${host}: no wildcard anywhere in the resource _meta`, !JSON.stringify(content._meta).includes("*"));
        check(`${host}: prefersBorder ${host !== "claude"}`, ui.prefersBorder === (host !== "claude") && content._meta?.["openai/widgetPrefersBorder"] === (host !== "claude"));
        check(
          `${host}: ChatGPT aliases mirror the CSP`,
          content._meta?.["openai/widgetDomain"] === OPENAI_WIDGET_DOMAIN &&
            JSON.stringify(content._meta?.["openai/widgetCSP"]) === JSON.stringify({ connect_domains: [], resource_domains: wantResources }),
        );
        check(`${host}: no ui.domain (each host has its own format)`, ui.domain === undefined);
        const earlier = await c.client.request({ method: "resources/read", params: { uri: "ui://writavo/app-0123456789abcdef" } }, ReadResourceResultSchema);
        check(`${host}: an earlier build's URI answers with the current screen`, (earlier.contents[0] as { text?: string }).text === html);
        let refused = false;
        try {
          await c.client.request({ method: "resources/read", params: { uri: "ui://writavo/app-notaversion" } }, ReadResourceResultSchema);
        } catch {
          refused = true;
        }
        check(`${host}: a URI that is no build is refused`, refused);

        if (host !== "unknown") continue;
        console.log("\n3  tools/list");
        const tools = (await c.client.request({ method: "tools/list", params: {} }, ListToolsResultSchema)).tools;
        const linked = tools.filter((t) => (t._meta as any)?.ui?.resourceUri).map((t) => t.name).sort();
        check(
          "exactly the screen tools and the screen-only tools link to the screen",
          JSON.stringify(linked) === JSON.stringify([...SCREEN_TOOL_NAMES, ...CARD_TOOL_NAMES].sort()),
          linked.join(", "),
        );
        for (const name of SCREEN_TOOL_NAMES) {
          const meta = tools.find((t) => t.name === name)?._meta as Record<string, unknown> | undefined;
          check(`${name}: _meta is the screen's`, JSON.stringify(meta) === JSON.stringify(screenToolMeta(name)));
          const lines = [meta?.["openai/toolInvocation/invoking"], meta?.["openai/toolInvocation/invoked"]];
          check(`${name}: status lines are 1-64 characters, no dash`, lines.every((l) => typeof l === "string" && l.length > 0 && l.length <= 64 && !DASHES.test(l)));
        }
        check(
          "list_articles opens from ChatGPT's sidebar and thread panel (openai/ui entrypoints)",
          JSON.stringify((tools.find((t) => t.name === "list_articles")?._meta as any)?.["openai/ui"]) === JSON.stringify({ entrypoints: [{ type: "global" }, { type: "thread" }] }) &&
            JSON.stringify(LIBRARY_ENTRYPOINTS) === JSON.stringify({ entrypoints: [{ type: "global" }, { type: "thread" }] }),
        );
        check(
          "no other screen tool carries entrypoints",
          tools.filter((t) => t.name !== "list_articles").every((t) => (t._meta as any)?.["openai/ui"] === undefined),
        );
        for (const name of CARD_TOOL_NAMES) {
          const t = tools.find((x) => x.name === name);
          const meta = t?._meta as Record<string, any> | undefined;
          check(
            `${name}: screen-only (ui.visibility ["app"], openai/visibility private)`,
            JSON.stringify(meta) === JSON.stringify(screenOnlyToolMeta()) && JSON.stringify(meta?.ui?.visibility) === JSON.stringify(["app"]) && meta?.["openai/visibility"] === "private",
          );
          check(`${name}: says it is screen-only, no dash`, /^Screen-only:/.test(t?.description ?? "") && !DASHES.test(t?.description ?? ""));
        }
        check(
          "no other tool carries _meta",
          tools.filter((t) => !SCREEN_TOOL_NAMES.includes(t.name) && !(CARD_TOOL_NAMES as readonly string[]).includes(t.name)).every((t) => t._meta === undefined),
        );
      } finally {
        await c.close();
      }
    }
    for (const host of ["claude", "chatgpt"] as const) {
      const c = await connect(host, api.base);
      try {
        const tools = (await c.client.request({ method: "tools/list", params: {} }, ListToolsResultSchema)).tools;
        check(`${host}: the screen tools link to the screen too`, SCREEN_TOOL_NAMES.every((n) => (tools.find((t) => t.name === n)?._meta as any)?.ui?.resourceUri === SCREEN_URI));
      } finally {
        await c.close();
      }
    }

    console.log("\n4  results");
    const plain = toolContext({ apiKey: () => KEY, apiBase: api.base, userAgent: "writavo-mcp-screens-test" });
    const calls: { tool: string; args: Record<string, unknown>; view: string | null }[] = [
      { tool: "list_articles", args: { limit: 5 }, view: "library" },
      { tool: "get_article", args: { id: ARTICLE.id }, view: "article" },
      { tool: "create_article", args: { title: "New draft", content: "Body." }, view: "article" },
      { tool: "update_article", args: { id: ARTICLE.id, title: "Edited" }, view: "article" },
      { tool: "get_article", args: { id: "00000000-0000-4000-8000-000000000000" }, view: null },
    ];
    for (const host of ["unknown", "claude"] as const) {
      const c = await connect(host, api.base);
      try {
        for (const call of calls) {
          const r = (await c.client.request({ method: "tools/call", params: { name: call.tool, arguments: call.args } }, CallToolResultSchema)) as Record<string, any>;
          const label = `${host}: ${call.tool}${call.view ? "" : " (not found)"}`;
          check(`${label}: view ${call.view ?? "none"}`, (r.structuredContent?.view ?? null) === call.view, JSON.stringify(r.structuredContent ?? null).slice(0, 200));
          const card = r._meta?.[CARD_META_KEY];
          check(
            `${label}: card facts in _meta (with this connection's card key)`,
            card?.dashboard_url === "https://app.writavo.com" && JSON.stringify(card?.media_origins) === JSON.stringify([MEDIA]) && card?.card_key === (await cardKeyOf(KEY)),
          );
          check(`${label}: the card facts never reach the text`, !JSON.stringify(r.content).includes("media_origins"));
          if (host === "unknown") {
            const operation = OPERATIONS.find((o) => o.tool === call.tool)!;
            const direct = await callOperation(plain, operation, call.args);
            check(`${label}: text block identical to the same call without screens`, JSON.stringify(r.content) === JSON.stringify(direct.content));
          }
          if (call.view === null) check(`${label}: an error stays an error`, r.isError === true);
        }
      } finally {
        await c.close();
      }
    }

    console.log("\n5  media origins");
    check(
      "only exact origins survive (no wildcard, path, plain http or duplicate)",
      JSON.stringify(exactOrigins(["https://a.example.com", "https://*.example.com", "https://a.example.com/x", "http://a.example.com", "https://A.EXAMPLE.COM", "http://127.0.0.1:3111", "https://b.example.com:8443", 7])) ===
        JSON.stringify(["https://a.example.com", "http://127.0.0.1:3111", "https://b.example.com:8443"]),
    );
    const none = await connect("unknown", api.base, []);
    try {
      const read = await none.client.request({ method: "resources/read", params: { uri: SCREEN_URI } }, ReadResourceResultSchema);
      check("no media origins: the CSP lists nothing at all", JSON.stringify((read.contents[0] as any)._meta.ui.csp) === JSON.stringify({ connectDomains: [], resourceDomains: [] }));
    } finally {
      await none.close();
    }

    console.log("\n6  3b views");
    const cardKey = await cardKeyOf(KEY);
    check("the card key is 32 hex characters and never the key itself", /^[0-9a-f]{32}$/.test(cardKey ?? "") && !KEY.includes(cardKey ?? "x"));
    check("another key gives another card key; no key, none", (await cardKeyOf(`${KEY}x`)) !== cardKey && (await cardKeyOf(null)) === null);
    for (const host of ["unknown", "claude", "chatgpt"] as const) {
      const c = await connect(host, api.base);
      const call = async (name: string, args: Record<string, unknown>) =>
        (await c.client.request({ method: "tools/call", params: { name, arguments: args } }, CallToolResultSchema)) as Record<string, any>;
      try {
        // Publish: the yes to get, then what happened.
        let r = await call("publish_article", { id: ARTICLE.id });
        check(
          `${host}: publish_article without confirm: view publish, state confirm, the article id and the consequence`,
          r.structuredContent?.view === "publish" && r.structuredContent?.state === "confirm" && r.structuredContent?.target_id === ARTICLE.id && r.structuredContent?.tool === "publish_article" &&
            typeof r.structuredContent?.consequence === "string" && r.structuredContent.consequence.length > 20 && /Nothing has been done/.test(r.content[0].text),
          JSON.stringify(r.structuredContent),
        );
        r = await call("publish_article", { id: ARTICLE.id, confirm: true });
        check(`${host}: publish_article: view publish, the article, opened_by`, r.structuredContent?.view === "publish" && r.structuredContent?.status === "published" && r.structuredContent?.opened_by === "publish_article");
        r = await call("schedule_article", { id: ARTICLE.id, scheduled_publish_at: "2026-12-24T07:30:00Z", confirm: true });
        check(`${host}: schedule_article: view publish, scheduled`, r.structuredContent?.view === "publish" && r.structuredContent?.status === "scheduled" && r.structuredContent?.opened_by === "schedule_article");
        r = await call("cancel_article_schedule", { id: ARTICLE.id });
        check(`${host}: cancel_article_schedule: view publish`, r.structuredContent?.view === "publish" && r.structuredContent?.opened_by === "cancel_article_schedule");
        // Approval: a parked call draws the Approval view, whatever its tool.
        r = await call("unpublish_article", { id: ARTICLE.id, confirm: true });
        check(
          `${host}: unpublish_article parked for approval: view approval with its id, link and expiry`,
          r.structuredContent?.view === "approval" && r.structuredContent?.tool === "unpublish_article" && r.structuredContent?.approval?.id === APPROVAL_ID &&
            r.structuredContent?.approval?.url === `https://app.writavo.com/approvals/${APPROVAL_ID}` && r.structuredContent?.pending === false && r.isError !== true,
          JSON.stringify(r.structuredContent),
        );
        r = await call("trigger_pipeline_run", { confirm: true });
        check(`${host}: trigger_pipeline_run parked for approval: view approval`, r.structuredContent?.view === "approval" && r.structuredContent?.tool === "trigger_pipeline_run");
        r = await call("trigger_pipeline_run", {});
        check(`${host}: trigger_pipeline_run without confirm: view pipeline, state confirm`, r.structuredContent?.view === "pipeline" && r.structuredContent?.state === "confirm");
        r = await call("trigger_pipeline_run", { confirm: true, approval_id: APPROVAL_ID });
        check(`${host}: trigger_pipeline_run approved: view pipeline, the queued run`, r.structuredContent?.view === "pipeline" && r.structuredContent?.id === RUN_ID && r.structuredContent?.status === "queued");
        r = await call("get_pipeline_status", { id: RUN_ID });
        check(`${host}: get_pipeline_status: view pipeline, the run`, r.structuredContent?.view === "pipeline" && r.structuredContent?.stage === "generate" && r.structuredContent?.items_succeeded === 2);
        // Media.
        r = await call("list_media", {});
        check(`${host}: list_media: view media, the items`, r.structuredContent?.view === "media" && r.structuredContent?.items?.[0]?.id === ASSET.id);
        // Import: its own answers bring their facts; no token reaches structuredContent.
        r = await call("import_content", { import_id: IMPORT_ID, status: true });
        check(
          `${host}: import_content status: view import, running, its progress`,
          r.structuredContent?.view === "import" && r.structuredContent?.stage === "running" && r.structuredContent?.import_id === IMPORT_ID && r.structuredContent?.progress?.articles_done === 12,
          JSON.stringify(r.structuredContent),
        );
        r = await call("import_content", { upload: true });
        check(
          `${host}: import_content upload: view import, waiting, and the upload token only in the text`,
          r.structuredContent?.view === "import" && r.structuredContent?.stage === "waiting" && !JSON.stringify(r.structuredContent).includes("UPLOADTOKEN") && JSON.stringify(r.content).includes("UPLOADTOKEN"),
        );
        r = await call("import_content", { import_id: IMPORT_ID, dry_run: false });
        check(`${host}: import_content apply while it runs: view import, still running (never a second start)`, r.structuredContent?.view === "import" && r.structuredContent?.stage === "running");
        r = await call("import_content", { import_id: IMPORT_IDLE, dry_run: false });
        check(`${host}: import_content apply that would publish, no confirm: view import, state confirm`, r.structuredContent?.view === "import" && r.structuredContent?.stage === "confirm");
        r = await call("import_content", {});
        check(`${host}: import_content with nothing (the format guide): no view`, r.structuredContent?.view === undefined && r._meta?.[CARD_META_KEY] !== undefined);
        if (host === "unknown") {
          // The text an app without screens reads is unchanged by the 3b views.
          for (const [tool, args] of [
            ["publish_article", { id: ARTICLE.id }],
            ["unpublish_article", { id: ARTICLE.id, confirm: true }],
            ["get_pipeline_status", { id: RUN_ID }],
            ["list_media", {}],
          ] as const) {
            const viaServer = await call(tool, args);
            const direct = await callOperation(plain, OPERATIONS.find((o) => o.tool === tool)!, { ...args });
            check(`unknown: ${tool}: text block identical to the same call without screens`, JSON.stringify(viaServer.content) === JSON.stringify(direct.content));
          }
        }
      } finally {
        await c.close();
      }
    }
    // upload_media's transfer needs an https storage URL, so its view is checked where the facts meet the screen.
    {
      const { withScreen } = await import("../src/apps/screens.js");
      const { withFacts } = await import("../src/core/screen-facts.js");
      const { text } = await import("../src/errors.js");
      const uploaded = withScreen("upload_media", withFacts(text("Uploaded hero.png"), { kind: "uploaded", asset: ASSET }), [MEDIA], cardKey);
      check("upload_media: view media with the uploaded asset, text untouched", (uploaded.structuredContent as any)?.view === "media" && (uploaded.structuredContent as any)?.uploaded?.id === ASSET.id && uploaded.content[0]!.text === "Uploaded hero.png");
      const err = withScreen("upload_media", { ...withFacts(text("x"), { kind: "uploaded", asset: ASSET }), isError: true }, [MEDIA], cardKey);
      check("an error carries no view, whatever facts it holds", err.structuredContent === undefined);
      check("facts never serialise into a result", !JSON.stringify(withFacts(text("x"), { kind: "uploaded", asset: ASSET })).includes("uploaded"));
    }

    console.log("\n7  screen-only tools");
    const c = await connect("unknown", api.base);
    const call = async (name: string, args: Record<string, unknown>) =>
      (await c.client.request({ method: "tools/call", params: { name, arguments: args } }, CallToolResultSchema)) as Record<string, any>;
    try {
      for (const name of CARD_TOOL_NAMES) {
        const args = name === "card_page" ? { list: "articles" } : name === "card_preview_link" ? { id: ARTICLE.id } : { approval_id: APPROVAL_ID };
        for (const [label, key] of [["no card key", undefined], ["a wrong card key", "0".repeat(32)], ["the API key itself", KEY]] as const) {
          const before = seen.length;
          const r = await call(name, key === undefined ? args : { ...args, card_key: key });
          check(
            `${name} with ${label}: refused with its plain sentence, nothing reached the API`,
            r.isError === true && r.content[0].text === CARD_TOOL_REFUSALS[name] && seen.length === before && !DASHES.test(r.content[0].text),
            r.content?.[0]?.text,
          );
        }
      }
      let r = await call("card_page", { card_key: cardKey, list: "articles", status: ["draft"], q: "espresso", limit: 5 });
      check(
        "card_page articles with the card key: the items as data and one short line of text",
        r.isError !== true && r.structuredContent?.list === "articles" && r.structuredContent?.items?.[0]?.id === ARTICLE.id && r.content[0].text === "A page of 1 articles for the Writavo card." && !r.content[0].text.includes(ARTICLE.title),
        JSON.stringify(r),
      );
      check("card_page passes the filter and search on", seen.some((x) => x === "GET /v1/articles"));
      r = await call("card_page", { card_key: cardKey, list: "media" });
      check("card_page media: the images", r.structuredContent?.list === "media" && r.structuredContent?.items?.[0]?.id === ASSET.id);
      r = await call("card_preview_link", { card_key: cardKey, id: ARTICLE.id });
      check(
        "card_preview_link: the address only in _meta for the card, never in the text or structuredContent",
        r._meta?.[CARD_META_KEY]?.preview_url === PREVIEW_URL && !JSON.stringify(r.content).includes("SECRETTOKEN") && !JSON.stringify(r.structuredContent).includes("SECRETTOKEN"),
        JSON.stringify(r),
      );
      r = await call("card_approval", { card_key: cardKey, approval_id: APPROVAL_ID });
      check("card_approval: the decision", r.structuredContent?.status === "approved" && r.content[0].text === "The approval is approved.");
    } finally {
      await c.close();
    }
    const noScreens = await connect("unknown", api.base, [MEDIA], { capabilities: {} });
    try {
      const names = (await noScreens.client.request({ method: "tools/list", params: {} }, ListToolsResultSchema)).tools.map((t) => t.name);
      check("a request that says it draws no screens is not listed the screen-only tools", CARD_TOOL_NAMES.every((n) => !names.includes(n)) && names.includes("list_articles"));
    } finally {
      await noScreens.close();
    }
    const live = await describeServer();
    check("discovery (describeServer) leaves the screen-only tools out", CARD_TOOL_NAMES.every((n) => !live.tools.some((t) => t.name === n)));
  } finally {
    await api.close();
  }

  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
