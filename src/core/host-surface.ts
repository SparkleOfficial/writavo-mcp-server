/**
 * WHAT EACH AI APP IS SHOWN (AI-apps plan, Phase 2): every per-app difference, in one file of
 * tables, each tested by scripts/hosts.ts.
 *
 * Two apps are shaped, because their directories review what they are shown:
 *
 *   claude   Anthropic's connector directory. Its review of a sister product asked for purchase tools to come
 *            out (6 Nov 2026), and its submission form has the operator acknowledge that the
 *            connector makes no financial transactions. So nothing that buys, tops up or turns on
 *            automatic charges is reachable; reading prices and balances is.
 *   chatgpt  OpenAI's app directory. Its commerce rules allow no selling of plans or credits,
 *            directly or through upsells, and no displaying of plans or promoting of upgrades;
 *            explaining a limit is allowed. Owner decision D5 (21 Dec 2026, option A): ChatGPT is
 *            served the CMS and the pipeline with no selling, so plan purchase, credit packs, wallet
 *            top-up, auto-refill and every billing action are hidden and refused, and one plain
 *            pricing link is allowed only at a limit moment, behind a switch that is off.
 *            OpenAI's rule 6.3 (as its review has applied it): an update, rename, move,
 *            settings write, send, overwrite or cancel is destructiveHint: true, "can be undone"
 *            notwithstanding.
 *
 * Every other app, and every app we cannot tell (src/core/hosts.ts), gets the surface exactly as
 * it was before this file existed: none of these tables has a row for it.
 *
 * Rules for an edit: each is [text, replacement] and the text must occur in what it edits, or
 * hostEditProblems() reports it and `pnpm --filter @writavo/mcp-server test:hosts` fails. An edit
 * that silently stopped matching would quietly put back what it took out. Shipped copy: no
 * em-dashes, British spelling, "Site".
 */
import type { NeverAction } from "../generated/operations.js";
import type { AppHost } from "./hosts.js";

export type ShapedHost = "claude" | "chatgpt";
export const SHAPED_HOSTS: readonly ShapedHost[] = ["claude", "chatgpt"];

/** The app's row in these tables, or null for every app that gets the surface unchanged. */
export function shapedHost(host: AppHost | null | undefined): ShapedHost | null {
  return host === "claude" || host === "chatgpt" ? host : null;
}

/**
 * Switches the host sets (workers/mcp: env vars), all off unless set. Each changes ChatGPT only.
 *   chatgptPricingLink    D5: one plain "See plans" link in ChatGPT's answer at a limit moment
 *                         (NOT_ENTITLED, INSUFFICIENT_CREDITS). Off: ChatGPT gets no link at all.
 *   chatgptDirectActions  The fallback for "one tool = one operation" (see
 *                         integrations/submissions/reviewer-notes.md): ChatGPT gets the
 *                         CHATGPT_DIRECT_ACTIONS below as tools of their own, and not the three
 *                         generic action tools. Only if OpenAI's review refuses the runner.
 *   claudeFileTransfer    Phase 4: Claude may send a file attached in the chat to upload_media and
 *                         import_content itself (src/files/claude-files.ts). Off until Anthropic
 *                         approves mcp.writavo.com as the upload host for the listing. Claude only.
 */
export interface HostFlags {
  chatgptPricingLink?: boolean;
  chatgptDirectActions?: boolean;
  claudeFileTransfer?: boolean;
}

export type Edit = readonly [string, string];

/** The plain pricing page, the one link D5 allows in ChatGPT. */
export const PRICING_URL = "https://writavo.com/pricing";

// ---------------------------------------------------------------------------------------------
// Tools hidden from an app, and the sentence a call gets anyway
// ---------------------------------------------------------------------------------------------

const CLAUDE_NO_CHECKOUT =
  "Plans and credits are bought by a person in the Writavo dashboard (https://app.writavo.com/billing), not from here. Nothing was done.";
const CHATGPT_NO_COMMERCE =
  "Nothing can be bought or changed about plans, credits or billing in ChatGPT. The person manages them in the Writavo dashboard. Nothing was done.";

/**
 * Left out of an app's tools/list. A call is still answered, with the sentence in
 * HOST_REFUSED_TOOLS, so what an app's review sees is everything it can reach.
 */
export const HOST_UNUSABLE_TOOLS: Record<ShapedHost, ReadonlySet<string>> = {
  // Anthropic's directory review (6 Nov 2026, a sister product) asked for purchase tools to be left out for Claude.
  claude: new Set(["start_plan_purchase"]),
  // D5 and OpenAI's commerce rules: a plan purchase link is selling.
  chatgpt: new Set(["start_plan_purchase"]),
};

export const HOST_REFUSED_TOOLS: Record<ShapedHost, Readonly<Record<string, string>>> = {
  claude: { start_plan_purchase: CLAUDE_NO_CHECKOUT },
  chatgpt: { start_plan_purchase: CHATGPT_NO_COMMERCE },
};

/** The three generic action tools, which the direct-actions fallback replaces for ChatGPT. */
export const ACTION_TOOLS = ["search_writavo_actions", "read_writavo_action", "run_writavo_action"] as const;
const CHATGPT_DIRECT_REFUSAL =
  "This tool is not offered here: each Writavo action this connection can run is a tool of its own. Use the tool named for what you want to do. Nothing was done.";

/** The tools an app is not shown, switches included. */
export function hiddenTools(host: ShapedHost | null, flags: HostFlags = {}): ReadonlySet<string> {
  if (!host) return new Set();
  const out = new Set(HOST_UNUSABLE_TOOLS[host]);
  if (host === "chatgpt" && flags.chatgptDirectActions) for (const t of ACTION_TOOLS) out.add(t);
  return out;
}

/** The sentence a hidden tool answers with when it is called anyway, or null. */
export function toolRefusal(host: ShapedHost | null, tool: string, flags: HostFlags = {}): string | null {
  if (!host) return null;
  const fixed = HOST_REFUSED_TOOLS[host][tool];
  if (fixed) return fixed;
  if (host === "chatgpt" && flags.chatgptDirectActions && (ACTION_TOOLS as readonly string[]).includes(tool)) return CHATGPT_DIRECT_REFUSAL;
  return null;
}

// ---------------------------------------------------------------------------------------------
// Actions left out of search_writavo_actions and refused by both runners
// ---------------------------------------------------------------------------------------------

/**
 * By operationId (the runners also accept the snake-case name; both are refused).
 * Claude: every action that buys, tops up or charges a card by itself. Reading prices, balances
 * and invoices stays; so does a Site's credit cap (it limits spending; raising it needs approval).
 * ChatGPT (D5): every billing action and every billing read that shows something for sale or a
 * payment link: credit packs and their prices, the checkout links, the billing page links, the
 * invoices (each carries a hosted invoice link to pay). What stays is the state the person
 * already has: the billing summary (plan, balance, allowances) and the balance activity, which
 * explain a limit.
 */
export const HOST_UNUSABLE_ACTIONS: Record<ShapedHost, ReadonlySet<string>> = {
  claude: new Set(["startCreditPurchase", "buyCreditPackWithBalance", "startWalletTopup", "keepCurrentPlan", "updateAutorefill"]),
  chatgpt: new Set([
    "listCreditPacks",
    "startCreditPurchase",
    "buyCreditPackWithBalance",
    "startWalletTopup",
    "getBillingLinks",
    "listInvoices",
    "keepCurrentPlan",
    "updateAutorefill",
    "updateSiteCreditCap",
  ]),
};

const ACTION_REFUSAL: Record<ShapedHost, string> = {
  claude: CLAUDE_NO_CHECKOUT,
  chatgpt: CHATGPT_NO_COMMERCE,
};

/** The sentence an action answers with in this app, or null when the app may run it. */
export function actionRefusal(host: ShapedHost | null, operationId: string, toolName?: string): string | null {
  if (!host) return null;
  const hidden = HOST_UNUSABLE_ACTIONS[host];
  return hidden.has(operationId) || (toolName !== undefined && hidden.has(toolName)) ? ACTION_REFUSAL[host] : null;
}

/** The NEVER list as an app reads it (its "Change the plan" entry named start_plan_purchase). */
export const HOST_NEVER_EDITS: Record<ShapedHost, Readonly<Record<string, Partial<Pick<NeverAction, "why" | "next_step">>>>> = {
  claude: {
    "Change the plan": { next_step: "A person changes the plan at https://app.writavo.com/billing." },
  },
  chatgpt: {
    "Change the plan": {
      why: "A plan change is something the person does themselves, outside this chat.",
      next_step: "A person changes the plan in the Writavo dashboard, not from here.",
    },
    "Enter or change payment details": { next_step: "A person adds or changes a card in the Writavo dashboard, never through an AI assistant." },
  },
};

export function neverFor(host: ShapedHost | null, never: readonly NeverAction[]): readonly NeverAction[] {
  if (!host) return never;
  const edits = HOST_NEVER_EDITS[host];
  return never.map((entry) => (edits[entry.what] ? { ...entry, ...edits[entry.what] } : entry));
}

// ---------------------------------------------------------------------------------------------
// The direct-actions fallback (ChatGPT, switch off)
// ---------------------------------------------------------------------------------------------

/**
 * The actions ChatGPT gets as tools of their own when chatgptDirectActions is on, in place of the
 * generic runner. Chosen 21 Dec 2026 without call-log data (the API's agent call log is read only
 * through the dashboard): the settings, plan, SEO, analytics and comment reads and writes an
 * assistant uses around the content tools. Replace them with the call log's 20 most used before
 * switching the fallback on. None is a billing write (D5).
 */
export const CHATGPT_DIRECT_ACTIONS: readonly string[] = [
  "getSiteSettings",
  "updateSiteSettings",
  "getKnowledgeProfile",
  "updateKnowledgeProfile",
  "getPipelineConfig",
  "updatePipelineConfig",
  "createPlanItem",
  "getDelivery",
  "getSeoOverview",
  "listTrackedKeywords",
  "trackKeyword",
  "listContentGaps",
  "getBillingSummary",
  "getSiteOverview",
  "getAnalyticsSetup",
  "getVisitorAnalytics",
  "listComments",
  "updateComment",
  "createRedirect",
  "listTeamMembers",
];

// ---------------------------------------------------------------------------------------------
// Server instructions
// ---------------------------------------------------------------------------------------------

/**
 * Lesson A4.2 of the plan: the Claude directory refused a sister product's skill for telling the model
 * to "run the curl command it returns" (shell text a server hands back). For the reviewed apps the
 * server hands back an address and a header, and the model writes its own request.
 */
const FILES_EDIT: Edit = [
  "upload: true and run the curl command it returns (up to 10 MB, never through this conversation)",
  "upload: true, then PUT the file to the address it returns if you can run commands (up to 10 MB, never through this conversation)",
];
const NEVER_PLAN_EDIT: Edit = ["plan changes (use start_plan_purchase)", "plan changes"];

export const HOST_INSTRUCTION_EDITS: Record<ShapedHost, readonly Edit[]> = {
  claude: [
    FILES_EDIT,
    NEVER_PLAN_EDIT,
    // Auto-refill and keeping the plan are not offered to Claude (HOST_UNUSABLE_ACTIONS).
    ["CMS connections and pushes, auto-refill, raising a credit cap and keeping the plan always do.", "CMS connections and pushes, and raising a credit cap always do."],
  ],
  chatgpt: [
    FILES_EDIT,
    NEVER_PLAN_EDIT,
    // No billing write is offered to ChatGPT (D5).
    ["publishing the hosted site, CMS connections and pushes, auto-refill, raising a credit cap and keeping the plan always do.", "publishing the hosted site, and CMS connections and pushes always do."],
    // Explaining a limit is allowed; pointing at somewhere to pay is not.
    [
      "PAYMENT_METHOD_REQUIRED, NOT_ENTITLED, INSUFFICIENT_CREDITS, SPEND_CAP_REACHED: report it; only the person can fix it, in Billing.",
      "PAYMENT_METHOD_REQUIRED, NOT_ENTITLED, INSUFFICIENT_CREDITS, SPEND_CAP_REACHED: say which limit was reached; only the person can change it, outside this chat.",
    ],
  ],
};

/** The ACTIONS paragraph when ChatGPT has direct tools instead of the runner. */
const CHATGPT_DIRECT_ACTIONS_EDIT: Edit = [
  "Call search_writavo_actions with a few words (and an area if you know it), then the runner each result names: read_writavo_action for reads, run_writavo_action for changes, with the operation_id and arguments it returned. Read the current state before you change a setting. If a search returns a never_through_an_agent result, stop and give the person its next_step.",
  "Here the actions this connection can run are tools of their own (Site settings and the knowledge profile, the pipeline configuration and content plan, delivery, SEO keywords and content gaps, the billing summary, the Site overview, visitor analytics, comments, redirects and the team list); anything else is done by a person in the Writavo dashboard. Read the current state before you change a setting.",
];

function applyEdits(text: string, edits: readonly Edit[]): string {
  return edits.reduce((t, [from, to]) => t.split(from).join(to), text);
}

export function instructionsFor(base: string, host: ShapedHost | null, flags: HostFlags = {}): string {
  if (!host) return base;
  const edited = applyEdits(applyEdits(base, HOST_INSTRUCTION_EDITS[host]), filesFor(host, flags) ? HOST_FILE_EDITS[host].instructions : []);
  return host === "chatgpt" && flags.chatgptDirectActions ? applyEdits(edited, [CHATGPT_DIRECT_ACTIONS_EDIT]) : edited;
}

// ---------------------------------------------------------------------------------------------
// Tool descriptions, argument descriptions, annotations, prompts
// ---------------------------------------------------------------------------------------------

/** Edits to a tool's description (none today: the descriptions sell nothing). */
export const HOST_DESCRIPTION_EDITS: Record<ShapedHost, Readonly<Record<string, readonly Edit[]>>> = {
  claude: {},
  chatgpt: {},
};

const UPLOAD_ARG_EDIT: Edit = [
  "returns a one-time link and a curl command to PUT the document file straight to the server",
  "returns a one-time upload address and the header to PUT the document file straight to the server with",
];

/** Edits to one argument's description: tool -> argument -> edits. */
export const HOST_ARGUMENT_EDITS: Record<ShapedHost, Readonly<Record<string, Readonly<Record<string, readonly Edit[]>>>>> = {
  claude: { import_content: { upload: [UPLOAD_ARG_EDIT] } },
  chatgpt: { import_content: { upload: [UPLOAD_ARG_EDIT] } },
};

export function descriptionFor(host: ShapedHost | null, tool: string, base: string, flags: HostFlags = {}): string {
  if (!host) return base;
  const edited = applyEdits(base, HOST_DESCRIPTION_EDITS[host][tool] ?? []);
  return filesFor(host, flags) ? applyEdits(edited, HOST_FILE_EDITS[host].descriptions[tool] ?? []) : edited;
}

export function argumentEditsFor(host: ShapedHost | null, tool: string, flags: HostFlags = {}): Readonly<Record<string, readonly Edit[]>> {
  if (!host) return {};
  const base = HOST_ARGUMENT_EDITS[host][tool] ?? {};
  const files = filesFor(host, flags) ? HOST_FILE_EDITS[host].arguments[tool] ?? {} : {};
  const out: Record<string, readonly Edit[]> = { ...base };
  for (const [arg, edits] of Object.entries(files)) out[arg] = [...(out[arg] ?? []), ...edits];
  return out;
}

// ---------------------------------------------------------------------------------------------
// Files attached in the chat (AI-apps plan, Phase 4)
// ---------------------------------------------------------------------------------------------

/**
 * Whether this app is offered `file` on upload_media and import_content: ChatGPT always (its
 * attachments arrive as `openai/fileParams` file objects, src/files/openai-file.ts), Claude only
 * with the claudeFileTransfer switch (src/files/claude-files.ts). Every other app: never, and its
 * surface is unchanged.
 */
export function filesFor(host: ShapedHost | null, flags: HostFlags = {}): boolean {
  return host === "chatgpt" || (host === "claude" && flags.claudeFileTransfer === true);
}

const ONE_OF_MEDIA: Edit = ["Give exactly one of url or base64.", "Give exactly one of url, base64 or file."];
const MEDIA_DESCRIPTION: Edit = [
  "Give it a public https url, or the bytes as base64 with a filename.",
  "Give it a public https url, the bytes as base64 with a filename, or an image the person attached in this chat as file.",
];
const IMPORT_DESCRIPTION: Edit = [
  "Give the document one of three ways, and it is kept on the server as an import job with its own progress.",
  "A file the person attached in this chat goes in file: that is the best way, and the call then goes on as it would with that import's import_id. Otherwise give the document one of three ways, and it is kept on the server as an import job with its own progress.",
];
const ONE_OF_IMPORT: Edit = ["Give at most one of data, url or upload.", "Give at most one of data, url, upload or file."];
const filesInstruction = (who: string): Edit => [
  "upload_media takes an https URL or base64 (a local image: read it, send base64).",
  `A file the person attached in this chat goes in file, on import_content (an import document or a WordPress export) or upload_media (an image): ${who}, never through this conversation, so prefer it. Otherwise upload_media takes an https URL or base64 (a local image: read it, send base64).`,
];

/** The edits an app gets with `file` (filesFor): each must match the base text (scripts/hosts.ts). */
export const HOST_FILE_EDITS: Record<
  ShapedHost,
  { instructions: readonly Edit[]; descriptions: Readonly<Record<string, readonly Edit[]>>; arguments: Readonly<Record<string, Readonly<Record<string, readonly Edit[]>>>> }
> = {
  claude: {
    instructions: [filesInstruction("Claude sends it to Writavo itself after the first call")],
    descriptions: { upload_media: [MEDIA_DESCRIPTION], import_content: [IMPORT_DESCRIPTION] },
    arguments: { upload_media: { url: [ONE_OF_MEDIA], base64: [ONE_OF_MEDIA] }, import_content: { data: [ONE_OF_IMPORT] } },
  },
  chatgpt: {
    instructions: [filesInstruction("Writavo fetches it from ChatGPT itself")],
    descriptions: { upload_media: [MEDIA_DESCRIPTION], import_content: [IMPORT_DESCRIPTION] },
    arguments: { upload_media: { url: [ONE_OF_MEDIA], base64: [ONE_OF_MEDIA] }, import_content: { data: [ONE_OF_IMPORT] } },
  },
};

export { applyEdits };

/**
 * OpenAI's rule 6.3: an update, rename, move, settings write, send, overwrite or cancel is
 * destructive. Claude gets the same, because the MCP definition of destructiveHint ("may perform
 * destructive updates to its environment") covers an overwrite, and Anthropic's directory checks
 * that annotations are accurate. Unknown apps keep the generated annotations.
 *   update_*                  overwrites fields
 *   publish_*                 sends content to the public web (search engines copy it at once)
 *   schedule_*                a later publish, or a change to when it goes out
 *   cancel_article_schedule   a cancel
 *   import_content            an entry with the same ref, slug or external_id replaces the stored one
 *   remove_*, set_*, pin_*    a removal or a settings write
 *   save_*                    replaces what is stored when it already exists (save_report by report_id,
 *                             save_keywords with tag_mode: replace); save_report_template only creates
 *   submit_indexnow_urls      a send
 * The direct-action tools get the same rule from their method (directActionAnnotations).
 */
const OVERWRITES = [
  "update_article",
  "update_category",
  "update_tag",
  "update_author",
  "update_media",
  "update_entry",
  "publish_article",
  "publish_entry",
  "schedule_article",
  "schedule_entry",
  "cancel_article_schedule",
  "import_content",
  // The SEO suite (merged 25 Dec 2026): settings writes, removals, a replace-by-id and a send.
  "update_rank_tracker",
  "pin_rank_tracking_keywords",
  "remove_rank_tracking_keywords",
  "remove_saved_keywords",
  "save_ai_visibility_tracker",
  "set_ai_visibility_schedule",
  "update_site_context",
  "save_keywords",
  "save_report",
  "submit_indexnow_urls",
] as const;

export const HOST_ANNOTATION_ADDS: Record<ShapedHost, Readonly<Record<string, { destructiveHint?: boolean }>>> = {
  claude: Object.fromEntries(OVERWRITES.map((t) => [t, { destructiveHint: true }])),
  chatgpt: Object.fromEntries(OVERWRITES.map((t) => [t, { destructiveHint: true }])),
};

export function annotationsFor<A extends Record<string, unknown>>(host: ShapedHost | null, tool: string, base: A): A {
  const add = host ? HOST_ANNOTATION_ADDS[host][tool] : undefined;
  return add ? { ...base, ...add } : base;
}

/** A direct-action tool's annotations in a shaped app: anything but a read or a create is destructive. */
export function directActionAnnotations<A extends { destructiveHint: boolean; readOnlyHint: boolean }>(method: string, base: A): A {
  return method === "GET" || method === "POST" ? base : { ...base, destructiveHint: true };
}

export const HOST_PROMPT_EDITS: Record<ShapedHost, Readonly<Record<string, readonly Edit[]>>> = {
  claude: { "migrate-content": [["call import_content with upload: true and run the curl command\n   it returns", "call import_content with upload: true and PUT the file to the\n   upload address it returns"]] },
  chatgpt: { "migrate-content": [["call import_content with upload: true and run the curl command\n   it returns", "call import_content with upload: true and PUT the file to the\n   upload address it returns"]] },
};

// ---------------------------------------------------------------------------------------------
// Tool results: billing pointers (ChatGPT) and internal error text (both)
// ---------------------------------------------------------------------------------------------

/** errors.ts writes this after the entitlement a NOT_ENTITLED names. */
export const UPGRADE_SUFFIX = " Upgrade at https://app.writavo.com/billing.";

const CHATGPT_NOT_ENTITLED =
  "The organisation's plan does not include this capability. Nothing can be bought or changed from here: tell the person which capability it is; their plan is managed in the Writavo dashboard.";
const CHATGPT_NO_CREDITS =
  "The organisation's credit balance cannot cover the next unit of work. Nothing can be bought from here; the person manages credits in the Writavo dashboard.";

/** Each edit's text is generated error guidance (scripts/error-guidance.mjs) or a fixed reply. */
export const HOST_RESULT_EDITS: Record<ShapedHost, readonly Edit[]> = {
  claude: [],
  chatgpt: [
    ["Your plan does not include this capability. Upgrading is the only fix; topping up credits will not help.", CHATGPT_NOT_ENTITLED],
    ["The organisation cannot afford the next unit of work. Top up.", CHATGPT_NO_CREDITS],
    [UPGRADE_SUFFIX, "."],
    ["Raise the cap in the dashboard or wait for the period to reset.", "The person can raise the cap in the Writavo dashboard, or wait for the period to reset."],
    ["\n- Plans and upgrades: https://app.writavo.com/billing", ""],
    ["\n- Top up credits: https://app.writavo.com/billing", ""],
    ["\n- Your spend cap: https://app.writavo.com/billing", ""],
    ["\n- Add a payment method: https://app.writavo.com/billing", ""],
    // The SEO suite's plan quotas: say which limit and when it resets, never which plan is larger.
    [" On the SEO suite (every `/seo/...` route) it is a 403: the plan does not include SEO through the API and AI agents, and `error.data.available_on` names the cheapest plan that does. Tell the person; the dashboard's own SEO tools still work on their plan.", " On the SEO suite it means the plan does not include SEO through AI agents; the dashboard's own SEO tools still work."],
    ["Otherwise the fix is a larger plan: tell the person, who compares plans in Billing.", "Otherwise tell the person which limit was reached; nothing about it can be changed from here."],
    ["\n- Your plan's SEO quotas: https://app.writavo.com/billing", ""],
  ],
};

/**
 * The same for the sentences the API writes itself, which carry a plan's name or a link and so
 * cannot be matched as fixed text (supabase/functions/_shared/apiRouter.ts, seo-api/policy.ts,
 * seo/quota.ts, seo/features.ts). Claude is not offered start_plan_purchase, so it is given the
 * page instead; ChatGPT is told the limit and nothing about a larger plan (D5).
 */
export const HOST_RESULT_PATTERNS: Record<ShapedHost, readonly (readonly [RegExp, string])[]> = {
  claude: [[/\bwith start_plan_purchase\b/g, "at https://app.writavo.com/billing"]],
  chatgpt: [
    [/, or a person upgrades the plan with start_plan_purchase(?=\.)/g, ""],
    [/, or upgrade your plan(?: for more)?(?=\.)/g, ""],
    [/; [^.;\n]+ does\. A person can compare plans with start_plan_purchase\./g, "."],
    [/ A person can compare plans with start_plan_purchase\./g, ""],
    [/ is available on [^.\n]+\. (?:A person can upgrade at \S+|Upgrade on Billing\.)/g, " is not included in the organisation's plan."],
    [/ are included on the [^.\n]+ plan\./g, " are not included in the organisation's plan."],
  ],
};

/** Result edits in the import replies that point at a command the server handed back. */
export const HOST_IMPORT_RESULT_EDITS: readonly Edit[] = [
  ["Run the upload command that call returned (it PUTs the file to the server)", "Send the file to the upload address that call returned (an HTTP PUT)"],
  ["(a one-time curl command, up to 10 MB)", "(a one-time upload address, up to 10 MB)"],
  ["(a one-time curl command)", "(a one-time upload address)"],
];

/**
 * Text a person or a reviewer must never see in an answer: database errors, stack frames,
 * runtime exception names. The API is built not to send them; this is the second line, for the
 * reviewed apps. A matching line is replaced whole; the request id line after it stays.
 */
const INTERNAL =
  /(\bSQLSTATE\b|\bPGRST\d{3}\b|\bduplicate key value\b|\bviolates (?:foreign key|unique|check|not-null|exclusion) constraint\b|\bsyntax error at or near\b|\brelation "[^"]+" does not exist\b|\bcolumn "[^"]+"(?: of relation "[^"]+")? does not exist\b|\bpermission denied for (?:table|schema|function|relation|sequence)\b|\bfunction [\w."]+\([^)]*\) does not exist\b|\bat [\w.<>$ ]+ \((?:file:|https?:|node:)[^)]*:\d+:\d+\)|\b(?:TypeError|ReferenceError|RangeError|SyntaxError|EvalError|InternalError): )/i;

export const INTERNAL_LINE =
  "Writavo could not finish this because of an internal problem (the details are not shown here). Nothing more can be done from this chat: try again in a moment, and if it keeps failing the person can contact https://writavo.com/support.";

export function scrubInternal(text: string): string {
  if (!INTERNAL.test(text)) return text;
  const out: string[] = [];
  for (const line of text.split("\n")) {
    if (!INTERNAL.test(line)) out.push(line);
    else if (out[out.length - 1] !== INTERNAL_LINE) out.push(INTERNAL_LINE);
  }
  return out.join("\n");
}

interface TextResult {
  content: { type: string; text?: string }[];
  isError?: boolean;
  [key: string]: unknown;
}

/** One tool result as an app reads it. Structured content is the API's own object and is left as it is. */
export function shapeResult<R extends TextResult>(host: ShapedHost | null, result: R, flags: HostFlags = {}): R {
  if (!host || !Array.isArray(result.content)) return result;
  let limitMoment = false;
  const content = result.content.map((block) => {
    if (block.type !== "text" || typeof block.text !== "string") return block;
    let t = applyEdits(block.text, [...HOST_IMPORT_RESULT_EDITS, ...HOST_RESULT_EDITS[host]]);
    for (const [pattern, to] of HOST_RESULT_PATTERNS[host]) t = t.replace(pattern, to);
    t = scrubInternal(t);
    if (host === "chatgpt" && (t.includes(CHATGPT_NOT_ENTITLED) || t.includes(CHATGPT_NO_CREDITS))) limitMoment = true;
    return { ...block, text: t };
  });
  if (limitMoment && flags.chatgptPricingLink) content.push({ type: "text", text: `See plans: ${PRICING_URL}` });
  return { ...result, content };
}

// ---------------------------------------------------------------------------------------------
// The API reference (get_api_docs, writavo://api-reference, writavo://error-codes)
// ---------------------------------------------------------------------------------------------

/** Exact edits to the reference before hidden names are taken out. */
export const HOST_DOC_EDITS: Record<ShapedHost, readonly Edit[]> = {
  claude: [
    [
      "| Change the plan | Get the plan link (the MCP tool `start_plan_purchase`, or https://app.writavo.com/billing) and give it to the person. |",
      "| Change the plan | A person changes the plan at https://app.writavo.com/billing. |",
    ],
    ["Get the plan link with start_plan_purchase (or https://app.writavo.com/billing) and give it to the person.", "A person changes the plan at https://app.writavo.com/billing."],
  ],
  chatgpt: [
    [
      "| Change the plan | Get the plan link (the MCP tool `start_plan_purchase`, or https://app.writavo.com/billing) and give it to the person. |",
      "| Change the plan | A person changes the plan in the Writavo dashboard, not from here. |",
    ],
    [
      "A plan change is a purchase the person makes on Stripe's page. Get the plan link with start_plan_purchase (or https://app.writavo.com/billing) and give it to the person.",
      "A plan change is something the person does themselves, outside this chat. A person changes the plan in the Writavo dashboard, not from here.",
    ],
    [" For invoices and card payments use `listInvoices`.", ""],
    ["Your plan does not include this AI pipeline capability. Upgrade. CMS capabilities", "Your plan does not include this AI pipeline capability. CMS capabilities"],
    ["The plan, credits, USD balance, allowances, invoices, credit packs, auto-refill and credit cap.", "The plan, credits, USD balance and allowances."],
  ],
};

function hiddenNames(host: ShapedHost, flags: HostFlags): string[] {
  return [...hiddenTools(host, flags), ...HOST_UNUSABLE_ACTIONS[host]].filter((n) => !(ACTION_TOOLS as readonly string[]).includes(n));
}

const mentions = (line: string, names: readonly string[]): boolean => names.some((n) => new RegExp(`\\b${n}\\b`).test(line));

/**
 * The reference as an app reads it: its edits, then every endpoint section whose tool line names a
 * hidden action, then any remaining line that names a hidden tool or action (the tool lists).
 */
export function docsFor(host: ShapedHost | null, markdown: string, flags: HostFlags = {}): string {
  if (!host) return markdown;
  const names = hiddenNames(host, flags);
  let text = applyEdits(markdown, [...HOST_DOC_EDITS[host], ...HOST_RESULT_EDITS[host].filter(([from]) => !from.startsWith("\n"))]);
  const out: string[] = [];
  let dropping = false;
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^#{1,2} /.test(line)) {
      // An endpoint section: "## METHOD /path", then its summary, scope and tool lines.
      dropping = false;
      if (/^## (GET|POST|PUT|PATCH|DELETE) \//.test(line)) {
        const head = lines.slice(i, i + 6).join("\n");
        const tool = /operation_id "([A-Za-z0-9_]+)"/.exec(head);
        if (tool && names.includes(tool[1]!)) {
          dropping = true;
          continue;
        }
      }
    }
    if (dropping) continue;
    if (mentions(line, names)) continue;
    out.push(line);
  }
  text = out.join("\n");
  return text.replace(/\n{3,}/g, "\n\n");
}
