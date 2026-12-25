/**
 * Writavo MCP server, per-host surfaces (AI-apps plan, Phase 2).
 * =================================================================================
 *
 * The server shapes what it shows to the AI app that calls it (src/core/hosts.ts and
 * src/core/host-surface.ts). This script reads that surface the way each app reads it, through a
 * real MCP client over an in-memory pair, and holds it still:
 *
 *   - UNKNOWN APPS GET EXACTLY TODAY'S SURFACE. scripts/fixtures/hosts/unknown.json was written
 *     from the code BEFORE any host shaping existed (21 Dec 2026, packages/mcp 435e871). Every
 *     unknown app's surface (no User-Agent, curl, a made-up client) must equal it byte for byte.
 *     Nobody regenerates that file: if it has to change, the surface changed for everyone.
 *     It was rewritten once, on 25 Dec 2026, when the SEO suite (API 1.10.0) was merged in and did
 *     change the surface for everyone: delete it, run with --baseline, and review the whole diff.
 *   - Claude's and ChatGPT's surfaces are byte-stable: they must equal their committed snapshots
 *     (scripts/fixtures/hosts/claude.json, chatgpt.json). A change is made with --write, on purpose,
 *     and shows in review as a diff of what that app sees.
 *   - Every per-host edit still matches the text it edits (an edit that no longer matches would
 *     silently stop applying): checked by hostEditProblems().
 *   - HOSTS.md, the table of tools and actions per app, is generated from the same surfaces.
 *
 *   pnpm --filter @writavo/mcp-server test:hosts            check (CI)
 *   pnpm --filter @writavo/mcp-server test:hosts --write    rewrite claude.json, chatgpt.json, HOSTS.md
 *
 * Offline: every probe either needs no key or is refused before any request is made; a stub
 * apiBase that nothing may reach makes sure of it.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  CallToolResultSchema,
  GetPromptResultSchema,
  ListToolsResultSchema,
  ReadResourceResultSchema,
} from "@modelcontextprotocol/sdk/types.js";
import * as core from "../src/core/server.js";
import { appHostOf, clientLogFields, screensOf, type ClientSignals } from "../src/core/hosts.js";
import {
  ACTION_TOOLS,
  CHATGPT_DIRECT_ACTIONS,
  HOST_ANNOTATION_ADDS,
  HOST_ARGUMENT_EDITS,
  HOST_DESCRIPTION_EDITS,
  HOST_DOC_EDITS,
  HOST_IMPORT_RESULT_EDITS,
  HOST_INSTRUCTION_EDITS,
  HOST_NEVER_EDITS,
  HOST_PROMPT_EDITS,
  HOST_REFUSED_TOOLS,
  HOST_RESULT_EDITS,
  HOST_UNUSABLE_ACTIONS,
  HOST_UNUSABLE_TOOLS,
  INTERNAL_LINE,
  PRICING_URL,
  SHAPED_HOSTS,
  UPGRADE_SUFFIX,
  docsFor,
  scrubInternal,
  shapeResult,
  type ShapedHost,
} from "../src/core/host-surface.js";
import { ACTIONS, NEVER_ACTIONS } from "../src/generated/operations.js";
import { SCREEN_TOOL_NAMES, SCREEN_URI, screenOnlyToolMeta, screenToolMeta } from "../src/apps/screens.js";
import { CARD_TOOL_NAMES } from "../src/apps/card-tools.js";
import { ERRORS_BY_CODE } from "../src/generated/errors.js";
import { referenceSection } from "../src/generated/reference.js";
import { readErrorCodes } from "../src/resources/index.js";
import { formatApiError } from "../src/errors.js";
import { WritavoApiError } from "../src/api/client.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(HERE, "fixtures", "hosts");
const HOSTS_MD = join(HERE, "..", "HOSTS.md");

/** The calls every snapshot makes, in this order. */
const SEARCHES = [
  "buy credits",
  "credit pack",
  "top up balance",
  "auto refill",
  "change plan",
  "keep plan",
  "billing links",
  "invoices",
  "credit cap",
  "billing summary",
  "custom domain",
  "invite a team member",
];

/** The calls that are refused for some app, before any request. No key in the probe. */
const REFUSAL_PROBES: { tool: string; args: Record<string, unknown> }[] = [
  { tool: "start_plan_purchase", args: {} },
  { tool: "run_writavo_action", args: { operation_id: "startWalletTopup", arguments: { amount_usd: 20 } } },
  { tool: "run_writavo_action", args: { operation_id: "startCreditPurchase", arguments: { key: "small" } } },
  { tool: "run_writavo_action", args: { operation_id: "updateAutorefill", arguments: {} } },
  { tool: "read_writavo_action", args: { operation_id: "listCreditPacks" } },
];

/**
 * A stand-in for the Worker's import store, so import_content is listed exactly as the hosted
 * server lists it (upload, url, background) and its upload reply can be read. Nothing is stored.
 */
function stubImportJobs(): Record<string, unknown> {
  const id = "imp_hostsprobe000000000000";
  const never = async (): Promise<never> => {
    throw new Error("the host probe stores nothing");
  };
  return {
    create: async () => id,
    info: async () => ({ status: "waiting" }),
    getDocument: async () => null,
    putDocument: never,
    readProgress: async () => null,
    writeProgress: never,
    acquire: never,
    release: never,
    createUpload: async () => ({ url: "https://mcp.writavo.com/imports/upload/probe", token: "probe-token", expires_at: "2026-12-21T12:00:00.000Z" }),
    startBackground: never,
    status: async () => null,
    cancel: async () => null,
    addPart: never,
    addFromUrl: never,
    addFromWordPress: never,
    runStored: never,
  };
}

export interface Probe {
  /** The request's User-Agent. */
  userAgent?: string;
  clientInfo?: { name: string; version: string };
  capabilities?: Record<string, unknown>;
}

const sha = (value: string): string => createHash("sha256").update(value).digest("hex").slice(0, 16);

interface CallOut {
  isError: boolean;
  text: string;
}

function textOf(result: { content?: unknown; isError?: unknown }): CallOut {
  const content = Array.isArray(result.content) ? (result.content as { type: string; text?: string }[]) : [];
  return { isError: result.isError === true, text: content.map((c) => c.text ?? "").join("\n") };
}

/** One app's whole surface, as that app reads it. */
export async function surfaceOf(probe: Probe | null, extra: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const options: Record<string, unknown> = {
    apiKey: () => null,
    // Nothing listens here: a probe that reached the API would fail loudly instead of passing.
    apiBase: "http://127.0.0.1:9/v1",
    userAgent: "writavo-mcp-hosts-test",
    host: "remote",
    importJobs: stubImportJobs(),
    ...extra,
  };
  if (probe) options.client = { userAgent: probe.userAgent ?? null, clientInfo: probe.clientInfo ?? null, capabilities: probe.capabilities ?? null };
  const server = core.createWritavoMcpServer(options as unknown as Parameters<typeof core.createWritavoMcpServer>[0]);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client(probe?.clientInfo ?? { name: "writavo-hosts-test", version: "1" }, {
    capabilities: (probe?.capabilities ?? {}) as never,
  });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  try {
    const tools = await client.request({ method: "tools/list", params: {} }, ListToolsResultSchema);
    const resources = await client.listResources();
    const prompts = await client.listPrompts();
    const call = async (name: string, args: Record<string, unknown>): Promise<CallOut> =>
      textOf(await client.request({ method: "tools/call", params: { name, arguments: args } }, CallToolResultSchema));
    const searches: Record<string, CallOut> = {};
    for (const q of SEARCHES) searches[q] = await call("search_writavo_actions", { query: q });
    searches["area:billing"] = await call("search_writavo_actions", { query: "", area: "billing", limit: 20 });
    const refusals: Record<string, CallOut> = {};
    for (const p of REFUSAL_PROBES) {
      const key = `${p.tool}:${typeof p.args.operation_id === "string" ? p.args.operation_id : ""}`;
      refusals[key] = await call(p.tool, p.args);
    }
    const docsTools = await call("get_api_docs", { section: "tools" });
    // import_content's upload reply needs a key; the stub store answers it without any request.
    const signedIn = await uploadReply(options);
    const docsAll = await call("get_api_docs", { section: "all" });
    const reference = await client.request({ method: "resources/read", params: { uri: "writavo://api-reference" } }, ReadResourceResultSchema);
    const migrate = await client.request({ method: "prompts/get", params: { name: "migrate-content", arguments: {} } }, GetPromptResultSchema);
    const referenceText = reference.contents.map((c) => ("text" in c ? String(c.text) : "")).join("\n");
    return {
      serverInfo: client.getServerVersion(),
      instructions: client.getInstructions() ?? "",
      capabilities: client.getServerCapabilities() ?? {},
      tools: tools.tools,
      resources: resources.resources,
      prompts: prompts.prompts,
      migratePrompt: migrate.messages,
      searches,
      refusals,
      docsTools,
      uploadReply: signedIn,
      docsAll: { isError: docsAll.isError, sha: sha(docsAll.text), length: docsAll.text.length },
      apiReference: { sha: sha(referenceText), length: referenceText.length },
    };
  } finally {
    await client.close().catch(() => undefined);
    await server.close().catch(() => undefined);
  }
}

/** import_content upload: true, on a second server that has a key (and still no reachable API). */
async function uploadReply(options: Record<string, unknown>): Promise<CallOut> {
  const server = core.createWritavoMcpServer({ ...options, apiKey: () => "wv_sk_hostsprobe0000000000000000000000000000" } as unknown as Parameters<typeof core.createWritavoMcpServer>[0]);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "writavo-hosts-test", version: "1" });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  try {
    return textOf(await client.request({ method: "tools/call", params: { name: "import_content", arguments: { upload: true } } }, CallToolResultSchema));
  } finally {
    await client.close().catch(() => undefined);
    await server.close().catch(() => undefined);
  }
}

/** Snapshot text. The screen's URI is written without its build version, so a screen rebuild alone changes no snapshot. */
const stable = (value: unknown): string => `${JSON.stringify(value, null, 2).split(SCREEN_URI).join("ui://writavo/app-<SCREEN_VERSION>")}\n`;

/**
 * The surface with EXACTLY what the in-chat screens added (AI-apps plan Phases 3a and 3b) taken out:
 * the screen tools' _meta, the screen-only tools, and the one ui:// resource. The screens are an addition for every app, so
 * unknown.json (written before host shaping, never regenerated) is compared with this. Anything
 * else that changed, or a screen addition that is not exactly the expected one, still fails.
 */
export function withoutScreens(surface: Record<string, unknown>): { surface: Record<string, unknown>; problems: string[] } {
  const problems: string[] = [];
  const listed = surface.tools as { name: string; _meta?: Record<string, unknown> }[];
  // Phase 3b: the screen-only tools (visibility ["app"]) are part of the screens' addition, exactly as declared.
  for (const name of CARD_TOOL_NAMES) {
    const t = listed.find((x) => x.name === name);
    if (!t) problems.push(`${name}: the screen-only tool is not listed`);
    else if (JSON.stringify(t._meta) !== JSON.stringify(screenOnlyToolMeta())) problems.push(`${name}: _meta is not exactly the screen-only tools'`);
  }
  const tools = listed
    .filter((t) => !(CARD_TOOL_NAMES as readonly string[]).includes(t.name))
    .map((t) => {
      if (!SCREEN_TOOL_NAMES.includes(t.name)) return t;
      if (JSON.stringify(t._meta) !== JSON.stringify(screenToolMeta(t.name))) problems.push(`${t.name}: _meta is not exactly the screen's`);
      const { _meta, ...rest } = t;
      void _meta;
      return rest;
    });
  const resources = surface.resources as { uri: string }[];
  const screens = resources.filter((r) => r.uri.startsWith("ui://"));
  if (screens.length !== 1 || screens[0]!.uri !== SCREEN_URI) problems.push(`expected one screen resource ${SCREEN_URI}, got ${screens.map((r) => r.uri).join(", ") || "none"}`);
  return { surface: { ...surface, tools, resources: resources.filter((r) => !r.uri.startsWith("ui://")) }, problems };
}

// ---------------------------------------------------------------------------------------------
// The apps, as their requests look
// ---------------------------------------------------------------------------------------------

/** Requests from apps that must get exactly the baseline (unknown.json). */
const UNSHAPED: Record<string, Probe | null> = {
  "no client signals": null,
  "no User-Agent": { clientInfo: { name: "writavo-hosts-test", version: "1" } },
  curl: { userAgent: "curl/8.5.0" },
  "MCP Inspector": { userAgent: "node", clientInfo: { name: "mcp-inspector", version: "0.17.2" } },
  Cursor: { userAgent: "Cursor/2.1.0", clientInfo: { name: "cursor-vscode", version: "1.0.0" } },
  "VS Code": { userAgent: "node", clientInfo: { name: "Visual Studio Code", version: "1.107.0" } },
  "Gemini CLI": { userAgent: "node", clientInfo: { name: "gemini-cli-mcp-client", version: "0.1.0" } },
  "Antigravity app": {
    userAgent: "antigravity-client/2.42.0",
    clientInfo: { name: "antigravity-client", version: "1.0.0" },
    capabilities: { extensions: { "io.modelcontextprotocol/ui": {} } },
  },
  "Antigravity CLI": { userAgent: "antigravity-client/1.6.1", clientInfo: { name: "antigravity-client", version: "1.0.0" } },
  "Antigravity Remote Agents": { userAgent: "Google", clientInfo: { name: "mcp", version: "0.1.0" } },
  // A name that claims Claude without Claude's User-Agent is not Claude (the header decides).
  "claude-code name, other header": { userAgent: "node", clientInfo: { name: "claude-code", version: "2.1.352" } },
};

const SHAPED_PROBES: Record<ShapedHost, Record<string, Probe>> = {
  claude: {
    "Claude apps (Claude-User)": { userAgent: "Claude-User", clientInfo: { name: "claude-ai", version: "0.1.0" }, capabilities: { extensions: { "io.modelcontextprotocol/ui": {} } } },
    "Claude Code (its own header)": { userAgent: "claude-code/2.1.352 (cli)", clientInfo: { name: "claude-code", version: "2.1.352" } },
  },
  chatgpt: {
    ChatGPT: { userAgent: "openai-mcp/1.0.0", clientInfo: { name: "openai-mcp", version: "1.0.0" } },
    Codex: { userAgent: "openai-mcp/1.0.0 (Codex)", clientInfo: { name: "codex-mcp-client", version: "0.77.0" } },
  },
};

// ---------------------------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------------------------

const failures: string[] = [];
let passed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  if (ok) passed += 1;
  else failures.push(`${name}${detail ? `\n      ${detail}` : ""}`);
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${name}${ok || !detail ? "" : `\n          ${detail}`}`);
}

const DASHES = /[\u2013\u2014]/;

function hiddenNamesOf(host: ShapedHost): string[] {
  return [...HOST_UNUSABLE_TOOLS[host], ...HOST_UNUSABLE_ACTIONS[host]];
}
const names = (s: Record<string, unknown>): string[] => (s.tools as { name: string }[]).map((t) => t.name);

/** Every edit still matches the text it edits. */
function hostEditProblems(baseline: Record<string, unknown>): string[] {
  const problems: string[] = [];
  const instructions = baseline.instructions as string;
  const tools = baseline.tools as { name: string; description: string; inputSchema: { properties?: Record<string, { description?: string }> } }[];
  const prompt = JSON.stringify(baseline.migratePrompt);
  const errorCorpus = [
    ...Object.values(ERRORS_BY_CODE).flatMap((e) => [e.action ?? "", ...(e.links ?? []).map((l) => `\n- ${l.label}: ${l.url}`)]),
    UPGRADE_SUFFIX,
  ].join("\n");
  const importSource = readFileSync(join(HERE, "..", "src", "tools", "import-content.ts"), "utf8");
  const docs = `${referenceSection("all")}\n${readErrorCodes().contents.map((c) => c.text).join("\n")}`;
  const toolNames = new Set(tools.map((t) => t.name));
  for (const host of SHAPED_HOSTS) {
    for (const [from] of HOST_INSTRUCTION_EDITS[host]) if (!instructions.includes(from)) problems.push(`${host} instruction edit no longer matches: ${from.slice(0, 80)}`);
    for (const [tool, edits] of Object.entries(HOST_DESCRIPTION_EDITS[host])) {
      const base = tools.find((t) => t.name === tool)?.description ?? "";
      for (const [from] of edits) if (!base.includes(from)) problems.push(`${host} description edit of ${tool} no longer matches: ${from.slice(0, 80)}`);
    }
    for (const [tool, args] of Object.entries(HOST_ARGUMENT_EDITS[host])) {
      const props = tools.find((t) => t.name === tool)?.inputSchema.properties ?? {};
      for (const [arg, edits] of Object.entries(args)) {
        for (const [from] of edits) if (!(props[arg]?.description ?? "").includes(from)) problems.push(`${host} argument edit of ${tool}.${arg} no longer matches: ${from.slice(0, 80)}`);
      }
    }
    for (const [, edits] of Object.entries(HOST_PROMPT_EDITS[host])) {
      for (const [from] of edits) if (!prompt.includes(JSON.stringify(from).slice(1, -1))) problems.push(`${host} prompt edit no longer matches: ${from.slice(0, 80)}`);
    }
    for (const [from] of HOST_RESULT_EDITS[host]) if (!errorCorpus.includes(from)) problems.push(`${host} result edit no longer matches the error guidance: ${from.slice(0, 80)}`);
    for (const [from] of HOST_DOC_EDITS[host]) if (!docs.includes(from)) problems.push(`${host} reference edit no longer matches: ${from.slice(0, 80)}`);
    for (const what of Object.keys(HOST_NEVER_EDITS[host])) if (!NEVER_ACTIONS.some((n) => n.what === what)) problems.push(`${host} NEVER edit names no entry: ${what}`);
    for (const id of HOST_UNUSABLE_ACTIONS[host]) if (!ACTIONS.some((a) => a.operationId === id)) problems.push(`${host} hides an action that does not exist: ${id}`);
    for (const t of [...HOST_UNUSABLE_TOOLS[host], ...Object.keys(HOST_REFUSED_TOOLS[host]), ...Object.keys(HOST_ANNOTATION_ADDS[host])]) {
      if (!toolNames.has(t)) problems.push(`${host} names a tool that does not exist: ${t}`);
    }
  }
  for (const [from] of HOST_IMPORT_RESULT_EDITS) if (!importSource.includes(from)) problems.push(`import result edit no longer matches src/tools/import-content.ts: ${from}`);
  for (const id of CHATGPT_DIRECT_ACTIONS) {
    const op = ACTIONS.find((a) => a.operationId === id);
    if (!op) problems.push(`CHATGPT_DIRECT_ACTIONS names no action: ${id}`);
    else if (HOST_UNUSABLE_ACTIONS.chatgpt.has(id)) problems.push(`CHATGPT_DIRECT_ACTIONS names an action ChatGPT may not run: ${id}`);
    else if (toolNames.has(op.tool)) problems.push(`CHATGPT_DIRECT_ACTIONS ${id} would collide with the tool ${op.tool}`);
  }
  return problems;
}

function textsOf(surface: Record<string, unknown>): string[] {
  const tools = surface.tools as { description: string; inputSchema: unknown }[];
  const calls = [
    ...Object.values(surface.searches as Record<string, CallOut>),
    ...Object.values(surface.refusals as Record<string, CallOut>),
    surface.docsTools as CallOut,
    surface.uploadReply as CallOut,
  ].map((c) => c.text);
  return [surface.instructions as string, ...tools.map((t) => `${t.description}\n${JSON.stringify(t.inputSchema)}`), JSON.stringify(surface.migratePrompt), ...calls];
}

/** What every shaped surface must hold, whatever its snapshot says. */
function checkShaped(host: ShapedHost, surface: Record<string, unknown>, label: string): void {
  const hidden = hiddenNamesOf(host);
  const listed = names(surface);
  check(`${label}: no hidden tool is listed`, ![...HOST_UNUSABLE_TOOLS[host]].some((t) => listed.includes(t)), listed.join(", "));
  const refusals = surface.refusals as Record<string, CallOut>;
  check(`${label}: start_plan_purchase answers the app's sentence`, refusals["start_plan_purchase:"]!.isError && refusals["start_plan_purchase:"]!.text === HOST_REFUSED_TOOLS[host].start_plan_purchase);
  for (const [key, out] of Object.entries(refusals)) {
    const id = key.split(":")[1] ?? "";
    if (id && HOST_UNUSABLE_ACTIONS[host].has(id)) check(`${label}: ${key} is refused before anything runs`, out.isError && /Nothing was done\.$/.test(out.text) && !/sign/i.test(out.text), out.text.slice(0, 160));
  }
  const searchText = Object.values(surface.searches as Record<string, CallOut>).map((c) => c.text).join("\n");
  const foundHidden = [...HOST_UNUSABLE_ACTIONS[host]].filter((id) => searchText.includes(`"operation_id":"${id}"`));
  check(`${label}: search never returns a hidden action`, foundHidden.length === 0, foundHidden.join(", "));
  check(`${label}: search never points at start_plan_purchase`, !searchText.includes("start_plan_purchase"));
  const docsText = docsFor(host, referenceSection("all")!);
  const inDocs = hidden.filter((n) => new RegExp(`\\b${n}\\b`).test(docsText) || new RegExp(`\\b${n}\\b`).test((surface.docsTools as CallOut).text));
  check(`${label}: the API reference names no hidden tool or action`, inDocs.length === 0, inDocs.join(", "));
  const instructions = surface.instructions as string;
  check(`${label}: instructions name no hidden tool`, !hidden.some((n) => instructions.includes(n)));
  check(`${label}: no instruction or reply hands back a command to run`, !/curl|run the .*command it returns/i.test(instructions) && !/curl/i.test((surface.uploadReply as CallOut).text), (surface.uploadReply as CallOut).text.slice(0, 200));
  check(`${label}: the upload reply still gives the address and the import id`, /Upload address \(HTTP PUT\): https:\/\//.test((surface.uploadReply as CallOut).text) && /imp_hostsprobe/.test((surface.uploadReply as CallOut).text));
  const tools = surface.tools as { name: string; annotations?: Record<string, unknown> }[];
  const notDestructive = Object.keys(HOST_ANNOTATION_ADDS[host]).filter((t) => tools.find((x) => x.name === t)?.annotations?.destructiveHint !== true);
  check(`${label}: every update, publish, schedule, cancel and overwrite is destructiveHint: true`, notDestructive.length === 0, notDestructive.join(", "));
  // By name as well as by the list, so a tool added later cannot be left off it unnoticed.
  const CREATES_ONLY = new Set(["save_report_template"]);
  const unlisted = tools
    .filter((t) => /^(update|delete|remove|set|pin|publish|unpublish|schedule|cancel|save|submit)_/.test(t.name) && !CREATES_ONLY.has(t.name))
    .filter((t) => t.annotations?.readOnlyHint !== true && t.annotations?.destructiveHint !== true)
    .map((t) => t.name);
  check(`${label}: no overwriting, removing or sending tool is missing destructiveHint`, unlisted.length === 0, unlisted.join(", "));
  const unannotated = tools.filter((t) => ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"].some((k) => typeof t.annotations?.[k] !== "boolean"));
  check(`${label}: every tool carries all four annotation hints`, unannotated.length === 0, unannotated.map((t) => t.name).join(", "));
  const dashed = textsOf(surface).filter((t) => DASHES.test(t));
  check(`${label}: no em-dash or en-dash in anything the app reads`, dashed.length === 0, dashed.map((t) => t.slice(0, 80)).join(" | "));
  if (host === "chatgpt") {
    check(`${label}: instructions sell nothing`, !/auto-refill|keeping the plan|credit pack|top up|upgrade|in Billing\./i.test(instructions));
    const billingArea = (surface.searches as Record<string, CallOut>)["area:billing"]!.text;
    check(`${label}: the billing area lists only the person's own state`, ["getBillingSummary", "listBillingActivity"].every((id) => billingArea.includes(id)) && !/checkout|credit-packs/.test(billingArea), billingArea.slice(0, 200));
  }
}

function checkDetection(): void {
  const cases: [ClientSignals | null, string | null][] = [
    [null, null],
    [{ userAgent: "Claude-User" }, "claude"],
    [{ userAgent: "claude-code/2.1.308 (cli)" }, "claude"],
    [{ userAgent: "openai-mcp/1.0.0" }, "chatgpt"],
    [{ userAgent: "openai-mcp/1.0.0 (Codex)" }, "chatgpt"],
    [{ userAgent: "antigravity-client/2.42.0" }, "antigravity-chat"],
    [{ userAgent: "antigravity-client/1.6.1" }, "antigravity-cli"],
    [{ userAgent: "Google", clientInfo: { name: "mcp", version: "0.1.0" } }, "antigravity-remote"],
    [{ userAgent: "Go-http-client/2.0", clientInfo: { name: "antigravity-client" }, capabilities: { extensions: { "io.modelcontextprotocol/ui": {} } } }, "antigravity-chat"],
    [{ userAgent: "Go-http-client/2.0", clientInfo: { name: "antigravity-client" }, capabilities: {} }, "antigravity-cli"],
    [{ userAgent: "Cursor/2.1.0" }, "cursor"],
    [{ clientInfo: { name: "cursor-vscode" } }, "cursor"],
    [{ clientInfo: { name: "Visual Studio Code" } }, "vscode"],
    [{ clientInfo: { name: "gemini-cli-mcp-client" } }, "gemini-cli"],
    // Only the header decides Claude and ChatGPT: a name alone never does.
    [{ userAgent: "node", clientInfo: { name: "claude-code" } }, null],
    [{ userAgent: "python-httpx/0.28", clientInfo: { name: "openai-mcp" } }, null],
    [{ userAgent: "Mozilla/5.0 Claude-User" }, null],
    [{ userAgent: "curl/8.5.0" }, null],
  ];
  for (const [signals, want] of cases) check(`appHostOf ${JSON.stringify(signals)} = ${want}`, appHostOf(signals) === want, String(appHostOf(signals)));
  check("screensOf reads the MCP Apps extension", screensOf({ extensions: { "io.modelcontextprotocol/ui": {} } }) === "yes" && screensOf({}) === "no" && screensOf(undefined) === null);
  const log = clientLogFields({ userAgent: "openai-mcp/1.0.0\u0007", clientInfo: { name: "openai-mcp", version: "1.0.0" } });
  check("the log line is printable and short", log.host === "chatgpt" && log.user_agent === "openai-mcp/1.0.0" && log.client === "openai-mcp 1.0.0");
}

function checkResults(): void {
  const notEntitled = formatApiError(new WritavoApiError("NOT_ENTITLED", "Your plan does not include ai.article_generation.", 402, undefined, "req_hosts1"), {
    tool: "trigger_pipeline_run",
    entitlement: "ai.article_generation",
  });
  const noCredits = formatApiError(new WritavoApiError("INSUFFICIENT_CREDITS", "Not enough credits.", 402), { tool: "trigger_pipeline_run" });
  const chat = shapeResult("chatgpt", notEntitled);
  const chatText = chat.content.map((c) => c.text).join("\n");
  check("ChatGPT: a NOT_ENTITLED answer explains the limit and sells nothing", !/upgrad|app\.writavo\.com\/billing|top up/i.test(chatText) && chatText.includes("ai.article_generation") && chatText.includes("req_hosts1"), chatText);
  check("ChatGPT: no pricing link while the switch is off", !chatText.includes(PRICING_URL));
  const withLink = shapeResult("chatgpt", notEntitled, { chatgptPricingLink: true });
  check("ChatGPT: one plain pricing link at a limit moment with the switch on", withLink.content.at(-1)?.text === `See plans: ${PRICING_URL}` && withLink.content.filter((c) => c.text?.includes(PRICING_URL)).length === 1);
  const creditsLink = shapeResult("chatgpt", noCredits, { chatgptPricingLink: true }).content.map((c) => c.text).join("\n");
  check("ChatGPT: an INSUFFICIENT_CREDITS answer says top up nowhere", !/top up/i.test(creditsLink) && creditsLink.endsWith(`See plans: ${PRICING_URL}`), creditsLink);
  const ordinary = shapeResult("chatgpt", { content: [{ type: "text", text: "list_articles: done." }] }, { chatgptPricingLink: true });
  check("ChatGPT: no pricing link on an ordinary answer", ordinary.content.length === 1);
  check("Claude: a NOT_ENTITLED answer keeps its words", JSON.stringify(shapeResult("claude", notEntitled)) === JSON.stringify(notEntitled));
  check("Unknown app: a NOT_ENTITLED answer is untouched", shapeResult(null, notEntitled) === notEntitled);

  // The SEO suite's refusals (0187): the API's own sentences name plans and prices links.
  const SEO_REFUSALS: [string, string, number][] = [
    ["LIMIT_REACHED", "This plan's keyword searches for the month are used (50 of 50). More on 1 Jan, or a person upgrades the plan with start_plan_purchase.", 429],
    ["LIMIT_REACHED", "You have used 50 of 50 keyword searches this month. More on 1 Jan, or upgrade your plan.", 429],
    ["LIMIT_REACHED", "Your plan tracks 100 keywords. Remove some, or upgrade your plan for more.", 429],
    ["LIMIT_REACHED", "Claude and Perplexity are included on the Scale plan. Remove them, or upgrade your plan.", 429],
    ["NOT_ENTITLED", "SEO through the API and AI agents is available on Growth. A person can upgrade at https://app.writavo.com/billing", 403],
    ["NOT_ENTITLED", "Mobile and city rank tracking is available on Growth. Upgrade on Billing.", 403],
    ["NOT_ENTITLED", "Your plan does not include AI article generation; Starter does. A person can compare plans with start_plan_purchase.", 402],
  ];
  const asText = (r: { content: { text?: string }[] }) => r.content.map((c) => c.text).join("\n");
  for (const [code, message, status] of SEO_REFUSALS) {
    const answer = formatApiError(new WritavoApiError(code, message, status, undefined, "req_hosts2"), { tool: "research_keywords" });
    const chatgpt = asText(shapeResult("chatgpt", answer));
    check(`ChatGPT: "${message.slice(0, 48)}..." sells nothing`, !/upgrad|larger plan|cheapest plan|available_on|compares? plans|start_plan_purchase|writavo\.com\/billing|\b(?:Starter|Growth|Scale)\b/i.test(chatgpt) && chatgpt.includes("req_hosts2"), chatgpt);
    const claude = asText(shapeResult("claude", answer));
    check(`Claude: "${message.slice(0, 48)}..." names no hidden tool`, !claude.includes("start_plan_purchase"), claude);
  }

  const leaky = 'list_articles failed: duplicate key value violates unique constraint "articles_slug_key"\n\nQuote this if you contact support: req_9';
  const scrubbed = scrubInternal(leaky);
  check("internal error text is replaced, the request id kept", scrubbed.startsWith(INTERNAL_LINE) && scrubbed.endsWith("req_9") && !/duplicate key/.test(scrubbed), scrubbed);
  check("a stack frame is replaced", !scrubInternal("x failed unexpectedly: TypeError: Cannot read properties of undefined\n    at run (file:///a/b.js:1:2)").includes("Cannot read"));
  for (const host of SHAPED_HOSTS) {
    check(`${host}: internal error text never reaches the app`, !shapeResult(host, { content: [{ type: "text", text: leaky }], isError: true }).content[0]!.text!.includes("duplicate key"));
  }
  check("unknown app: an answer is never scrubbed", shapeResult(null, { content: [{ type: "text", text: leaky }] }).content[0]!.text === leaky);
  const reference = referenceSection("all")!;
  check("the scrubber has no false positive in the whole API reference", scrubInternal(reference) === reference);
}

/** A committed snapshot, read as LF whatever the checkout's line endings. */
function snapshotText(file: string): string | null {
  return existsSync(file) ? readFileSync(file, "utf8").replace(/\r\n/g, "\n") : null;
}

// ---------------------------------------------------------------------------------------------
// HOSTS.md
// ---------------------------------------------------------------------------------------------

function hostsMarkdown(surfaces: Record<string, Record<string, unknown>>): string {
  const cols = ["unknown", "claude", "chatgpt", "chatgpt-direct"] as const;
  const label: Record<string, string> = { unknown: "Every other app", claude: "Claude", chatgpt: "ChatGPT", "chatgpt-direct": "ChatGPT, direct-actions switch on" };
  const all = new Set<string>();
  for (const c of cols) for (const n of names(surfaces[c]!)) all.add(n);
  const ann = (c: string, tool: string): Record<string, unknown> | undefined =>
    (surfaces[c]!.tools as { name: string; annotations?: Record<string, unknown> }[]).find((t) => t.name === tool)?.annotations;
  const screenOnly = (tool: string) => (CARD_TOOL_NAMES as readonly string[]).includes(tool);
  /** What a model is offered: the screen-only tools are listed to the in-chat screen alone (visibility ["app"]). */
  const modelNames = (c: string) => names(surfaces[c]!).filter((n) => !screenOnly(n));
  const cell = (c: string, tool: string): string => {
    if (screenOnly(tool)) return "screen only";
    const a = ann(c, tool);
    if (!a) {
      const host = c === "unknown" ? null : c === "claude" ? "claude" : "chatgpt";
      return host && (HOST_REFUSED_TOOLS[host][tool] || (c === "chatgpt-direct" && (ACTION_TOOLS as readonly string[]).includes(tool))) ? "hidden, refused" : "not offered";
    }
    const base = ann("unknown", tool);
    return base && a.destructiveHint !== base.destructiveHint ? "listed, destructive" : "listed";
  };
  const lines = [
    "# What each AI app is shown",
    "",
    "GENERATED by `pnpm --filter @writavo/mcp-server test:hosts --write` from the live server (scripts/hosts.ts). Do not edit.",
    "The rules and why each exists: src/core/host-surface.ts. Which app a request is: src/core/hosts.ts (Claude and ChatGPT by",
    "User-Agent only; an app it cannot tell gets exactly the surface of every other app).",
    "",
    "| | " + cols.map((c) => label[c]).join(" | ") + " |",
    "|---|" + cols.map(() => "---").join("|") + "|",
    "| Tools a model is offered | " + cols.map((c) => String(modelNames(c).length)).join(" | ") + " |",
    "| Screen-only tools (MCP Apps visibility app; listed to the in-chat screen, never the model) | " + cols.map(() => String(CARD_TOOL_NAMES.length)).join(" | ") + " |",
    "| Actions search can return | " +
      cols
        .map((c) => (c === "chatgpt-direct" ? `${CHATGPT_DIRECT_ACTIONS.length} (as tools)` : String(ACTIONS.length - (c === "unknown" ? 0 : HOST_UNUSABLE_ACTIONS[c === "claude" ? "claude" : "chatgpt"].size))))
        .join(" | ") +
      " |",
    "| Instructions (characters) | " + cols.map((c) => String((surfaces[c]!.instructions as string).length)).join(" | ") + " |",
    "",
    "## Tools",
    "",
    "| Tool | " + cols.map((c) => label[c]).join(" | ") + " |",
    "|---|" + cols.map(() => "---").join("|") + "|",
    ...[...all].sort().map((tool) => `| \`${tool}\` | ${cols.map((c) => cell(c, tool)).join(" | ")} |`),
    "",
    "## Actions hidden from search and refused by both runners",
    "",
    "| Action | Claude | ChatGPT |",
    "|---|---|---|",
    ...[...new Set([...HOST_UNUSABLE_ACTIONS.claude, ...HOST_UNUSABLE_ACTIONS.chatgpt])]
      .sort()
      .map((id) => `| \`${id}\` | ${HOST_UNUSABLE_ACTIONS.claude.has(id) ? "refused" : "offered"} | ${HOST_UNUSABLE_ACTIONS.chatgpt.has(id) ? "refused" : "offered"} |`),
    "",
    "## Edits to the words",
    "",
    ...SHAPED_HOSTS.flatMap((host) => [
      `### ${host === "claude" ? "Claude" : "ChatGPT"}`,
      "",
      `- Instructions: ${HOST_INSTRUCTION_EDITS[host].length} edits.`,
      `- Arguments: ${Object.entries(HOST_ARGUMENT_EDITS[host]).map(([t, a]) => `${t} (${Object.keys(a).join(", ")})`).join("; ") || "none"}.`,
      `- Prompts: ${Object.keys(HOST_PROMPT_EDITS[host]).join(", ") || "none"}.`,
      `- Tool results: ${HOST_RESULT_EDITS[host].length} billing edits${host === "chatgpt" ? " (no upgrade, top-up or billing link; one pricing link behind the switch)" : ""}, the import upload replies give an address and a header (never a command), and internal error text is withheld.`,
      `- API reference: ${HOST_DOC_EDITS[host].length} edits, and every section or line naming a hidden tool or action is left out.`,
      "",
    ]),
  ];
  return `${lines.join("\n").trimEnd()}\n`;
}

// ---------------------------------------------------------------------------------------------

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2));
  mkdirSync(FIXTURES, { recursive: true });

  if (args.has("--baseline")) {
    // Run ONCE, against the code from before host shaping (see the header). Refuses to overwrite.
    const file = join(FIXTURES, "unknown.json");
    if (existsSync(file)) throw new Error(`${file} exists. The baseline is written once and never regenerated.`);
    // The screens are taken out: section 3 compares every unshaped app without them.
    writeFileSync(file, stable(withoutScreens(await surfaceOf(null)).surface));
    console.log(`wrote ${file}`);
    return;
  }

  const write = args.has("--write");
  console.log("Writavo MCP: what each AI app is shown");
  const baselineText = snapshotText(join(FIXTURES, "unknown.json"));
  if (!baselineText) throw new Error("scripts/fixtures/hosts/unknown.json is missing: it is the baseline and is never regenerated.");
  const baseline = JSON.parse(baselineText) as Record<string, unknown>;

  console.log("\n1  which app a request is");
  checkDetection();

  console.log("\n2  every edit still matches what it edits");
  const problems = hostEditProblems(baseline);
  check("hostEditProblems() finds nothing", problems.length === 0, problems.join("\n      "));

  console.log("\n3  unknown apps: exactly the surface from before host shaping, plus the screens (Phases 3a and 3b)");
  for (const [label, probe] of Object.entries(UNSHAPED)) {
    const screened = withoutScreens(await surfaceOf(probe));
    check(`${label}: the screens added exactly their tool _meta and one resource`, screened.problems.length === 0, screened.problems.join("; "));
    const got = stable(screened.surface);
    check(`${label} (${appHostOf(probe) ?? "unknown"}) equals unknown.json byte for byte`, got === baselineText, firstDifference(got, baselineText));
  }

  console.log("\n4  Claude and ChatGPT: what they must hold, and their snapshots");
  const surfaces: Record<string, Record<string, unknown>> = { unknown: baseline };
  for (const host of SHAPED_HOSTS) {
    let first: string | null = null;
    for (const [label, probe] of Object.entries(SHAPED_PROBES[host])) {
      const surface = await surfaceOf(probe);
      const text = stable(surface);
      checkShaped(host, surface, label);
      if (first === null) {
        first = text;
        surfaces[host] = surface;
      } else {
        check(`${label} gets the same surface as the other ${host} requests`, text === first, firstDifference(text, first));
      }
    }
    const file = join(FIXTURES, `${host}.json`);
    if (write) writeFileSync(file, first!);
    else check(`${host}.json is byte-stable`, snapshotText(file) === first, firstDifference(first!, snapshotText(file) ?? ""));
  }
  const directProbe = SHAPED_PROBES.chatgpt.ChatGPT!;
  const direct = await surfaceOf(directProbe, { hostFlags: { chatgptDirectActions: true } });
  surfaces["chatgpt-direct"] = direct;
  const directNames = names(direct);
  check("ChatGPT direct-actions switch: the three generic tools are hidden", !ACTION_TOOLS.some((t) => directNames.includes(t)));
  check(
    "ChatGPT direct-actions switch: each chosen action is a tool of its own",
    CHATGPT_DIRECT_ACTIONS.every((id) => directNames.includes(ACTIONS.find((a) => a.operationId === id)!.tool)),
  );
  check("ChatGPT direct-actions switch: the instructions no longer send it to search", !(direct.instructions as string).includes("search_writavo_actions"));
  const directFile = join(FIXTURES, "chatgpt-direct.json");
  const directText = stable(direct);
  if (write) writeFileSync(directFile, directText);
  else check("chatgpt-direct.json is byte-stable", snapshotText(directFile) === directText, firstDifference(directText, snapshotText(directFile) ?? ""));

  console.log("\n5  tool results");
  checkResults();

  console.log("\n6  HOSTS.md");
  const md = hostsMarkdown(surfaces);
  if (write) writeFileSync(HOSTS_MD, md);
  else check("HOSTS.md is up to date", snapshotText(HOSTS_MD) === md, "run test:hosts --write and commit the result");

  console.log("\nTools listed per app:");
  for (const [key, s] of Object.entries(surfaces)) console.log(`  ${key.padEnd(16)} ${names(s).length}`);
  console.log(`\n${passed} passed, ${failures.length} failed${write ? " (snapshots and HOSTS.md written)" : ""}`);
  if (failures.length > 0) process.exit(1);
}

function firstDifference(a: string, b: string): string {
  if (a === b) return "";
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
  return `first difference at character ${i}: got ${JSON.stringify(a.slice(Math.max(0, i - 60), i + 60))} expected ${JSON.stringify(b.slice(Math.max(0, i - 60), i + 60))}`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
