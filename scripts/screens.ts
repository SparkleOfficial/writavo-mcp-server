/**
 * Writavo MCP server, in-chat screens (MCP Apps, AI-apps plan Phase 3a).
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

/** A stub of the four endpoints the screen tools call. */
async function stubApi(): Promise<{ base: string; close: () => Promise<void> }> {
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.headers.authorization !== `Bearer ${KEY}`) return send(401, { error: { code: "INVALID_API_KEY", message: "no" } });
    const url = new URL(req.url ?? "/", "http://x");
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

async function connect(host: keyof typeof USER_AGENTS, apiBase: string, mediaOrigins: readonly string[] = [MEDIA]) {
  const server = core.createWritavoMcpServer({
    apiKey: () => KEY,
    apiBase,
    userAgent: "writavo-mcp-screens-test",
    host: "remote",
    ...(USER_AGENTS[host] ? { client: { userAgent: USER_AGENTS[host] } } : {}),
    screens: { mediaOrigins },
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
        check("exactly the screen tools link to the screen", JSON.stringify(linked) === JSON.stringify([...SCREEN_TOOL_NAMES].sort()), linked.join(", "));
        for (const name of SCREEN_TOOL_NAMES) {
          const meta = tools.find((t) => t.name === name)?._meta as Record<string, unknown> | undefined;
          check(`${name}: _meta is the screen's`, JSON.stringify(meta) === JSON.stringify(screenToolMeta(name)));
          const lines = [meta?.["openai/toolInvocation/invoking"], meta?.["openai/toolInvocation/invoked"]];
          check(`${name}: status lines are 1-64 characters, no dash`, lines.every((l) => typeof l === "string" && l.length > 0 && l.length <= 64 && !DASHES.test(l)));
        }
        check("no other tool carries _meta", tools.filter((t) => !SCREEN_TOOL_NAMES.includes(t.name)).every((t) => t._meta === undefined));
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
          check(`${label}: card facts in _meta`, card?.dashboard_url === "https://app.writavo.com" && JSON.stringify(card?.media_origins) === JSON.stringify([MEDIA]));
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
