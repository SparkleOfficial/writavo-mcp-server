/**
 * SCREEN-ONLY TOOLS (MCP Apps visibility ["app"], AI-apps plan Phase 3b): the calls the in-chat
 * screen makes for itself, which the model never sees and cannot use.
 *
 *   card_page          the next page of a list the card shows (articles or images), with its
 *                      filter and search. The answer is data for the card and one short line, so
 *                      paging through a library does not pour every row into the chat's context.
 *   card_preview_link  a shareable preview of an unpublished article. The address carries a secret
 *                      token, so it goes to the card only (in the result's _meta), never to the model.
 *   card_approval      whether a person has decided an approval the card is showing.
 *
 * How the model is kept out: the host lists these to the screen and not to the model
 * (src/apps/screens.ts screenOnlyToolMeta). An app that ignores that could still show them, so every
 * call must also carry the card key (screens.ts cardKeyOf), which reaches the screen in a result's
 * _meta and the model never. Without it the answer is one plain sentence and nothing is done.
 *
 * Each goes through callOperation like every other tool: the same key, permissions, Site
 * resolution, confirmations and approvals; nothing here is a side door.
 */
import { z } from "zod";
import { ACTIONS, OPERATIONS, type McpOperation } from "../generated/operations.js";
import { callOperation, type ToolArgs } from "../tools/call.js";
import { hasKey, type ToolContext } from "../core/context.js";
import { text, toolError, type ToolResult } from "../errors.js";
import { CARD_META_KEY } from "./screens.js";

export const CARD_TOOL_NAMES = ["card_page", "card_preview_link", "card_approval"] as const;
export type CardToolName = (typeof CARD_TOOL_NAMES)[number];

const CARD_KEY_ARG = z.string().max(64).optional().describe("Screen-only: the card key from the screen's tool result.");

const ARTICLE_STATUSES = [
  "draft",
  "scheduled",
  "published",
  "discovered",
  "scored",
  "scraped",
  "generated",
  "needs_improvement",
  "needs_images",
  "queued",
  "skipped",
  "rejected",
  "failed",
] as const;

export interface CardToolDef {
  name: CardToolName;
  title: string;
  description: string;
  inputSchema: Record<string, z.ZodTypeAny>;
  annotations: { title: string; readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean };
}

export const CARD_TOOLS: readonly CardToolDef[] = [
  {
    name: "card_page",
    title: "Next page in the Writavo card",
    description:
      "Screen-only: the Writavo card in the chat calls this to page through the list it shows (articles or images). Not for the assistant: use list_articles or list_media.",
    inputSchema: {
      card_key: CARD_KEY_ARG,
      list: z.enum(["articles", "media"]).describe("Which list."),
      cursor: z.string().max(200).optional().describe("The next_cursor from the previous page."),
      limit: z.number().int().min(1).max(50).optional().describe("How many, 1 to 50."),
      status: z.array(z.enum(ARTICLE_STATUSES)).max(13).optional().describe("Articles only: these statuses."),
      q: z.string().max(200).optional().describe("Articles only: words in the title."),
    },
    annotations: { title: "Next page in the Writavo card", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "card_preview_link",
    title: "Preview link for the Writavo card",
    description:
      "Screen-only: the Writavo card makes a shareable preview link of an unpublished article when the person presses its Preview button, and shows the link to them only. Not for the assistant.",
    inputSchema: {
      card_key: CARD_KEY_ARG,
      id: z.string().uuid().describe("The article's id."),
    },
    // It makes a preview link row (nothing becomes public; the link expires and can be revoked).
    annotations: { title: "Preview link for the Writavo card", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "card_approval",
    title: "Approval state for the Writavo card",
    description:
      "Screen-only: the Writavo card checks whether a person has decided the approval it shows. Not for the assistant: use wait_for_approval.",
    inputSchema: {
      card_key: CARD_KEY_ARG,
      approval_id: z.string().uuid().describe("The approval's id."),
    },
    annotations: { title: "Approval state for the Writavo card", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
];

/** What a model hears if it calls one anyway: what the tool is for, and what to use instead. Nothing was done. */
export const CARD_TOOL_REFUSALS: Readonly<Record<CardToolName, string>> = Object.freeze({
  card_page:
    "card_page is used by the Writavo card in the chat, not by the assistant, so nothing was done. To read articles use list_articles; for images use list_media.",
  card_preview_link:
    'card_preview_link is used by the Writavo card in the chat when the person presses its Preview button, so nothing was done. If the person asks you for a preview link, find the action with search_writavo_actions ("preview link").',
  card_approval:
    "card_approval is used by the Writavo card in the chat, not by the assistant, so nothing was done. To wait for an approval, call wait_for_approval with its approval_id.",
});

function operationById(id: string): McpOperation {
  const op = OPERATIONS.find((o) => o.operationId === id) ?? ACTIONS.find((o) => o.operationId === id);
  if (!op) throw new Error(`The card tools need the operation ${id}, which is not in the generated table.`);
  return op;
}

/** Whether this call is the card's: the card key it carries is the one this connection's key gives. */
export function isCardCall(args: ToolArgs, cardKey: string | null): boolean {
  const given = typeof args.card_key === "string" ? args.card_key : "";
  if (!cardKey || given.length !== cardKey.length) return false;
  let diff = 0;
  for (let i = 0; i < given.length; i += 1) diff |= given.charCodeAt(i) ^ cardKey.charCodeAt(i);
  return diff === 0;
}

/** Runs one screen-only tool. `cardKey` is this connection's (screens.ts cardKeyOf); `site` was already resolved into ctx. */
export async function handleCardTool(name: CardToolName, ctx: ToolContext, rawArgs: ToolArgs, cardKey: string | null): Promise<ToolResult> {
  const args = rawArgs ?? {};
  // The screen-only refusal comes first: a model calling this gets the same plain sentence signed in or not.
  if (!isCardCall(args, cardKey)) return toolError(CARD_TOOL_REFUSALS[name]);
  if (!hasKey(ctx)) return toolError(ctx.notSignedIn());
  const { card_key, ...rest } = args;
  void card_key;

  if (name === "card_page") {
    const list = rest.list === "media" ? "media" : "articles";
    const operation = operationById(list === "media" ? "listMedia" : "listArticles");
    const query: ToolArgs = {};
    if (typeof rest.limit === "number") query.limit = rest.limit;
    if (typeof rest.cursor === "string" && rest.cursor) query.cursor = rest.cursor;
    if (list === "articles") {
      if (Array.isArray(rest.status) && rest.status.length > 0) query.status = rest.status;
      if (typeof rest.q === "string" && rest.q.trim()) query.q = rest.q.trim();
    }
    const result = await callOperation(ctx, operation, query, undefined, true);
    if (result.isError) return result;
    const s = (result.structuredContent ?? {}) as Record<string, unknown>;
    const items = Array.isArray(s.items) ? s.items : [];
    return {
      ...text(`A page of ${items.length} ${list === "media" ? "images" : "articles"} for the Writavo card.`),
      structuredContent: { list, items, next_cursor: typeof s.next_cursor === "string" ? s.next_cursor : null },
    };
  }

  if (name === "card_preview_link") {
    const result = await callOperation(ctx, operationById("createArticlePreviewLink"), { id: rest.id }, undefined, true);
    if (result.isError) return result;
    const s = (result.structuredContent ?? {}) as Record<string, unknown>;
    const url = typeof s.url === "string" ? s.url : null;
    // url is null until the Site's blog has a verified address (the link exists but has nowhere to open).
    if (!url) return toolError("This Site's blog has no address yet, so a preview cannot be opened. Set up where the blog is served in Writavo first.");
    const expires = typeof s.expires_at === "string" ? s.expires_at : null;
    return {
      ...text(`A preview link was made for the article and shown to the person in the Writavo card${expires ? `; it works until ${expires}` : ""}.`),
      structuredContent: { id: typeof s.id === "string" ? s.id : null, expires_at: expires },
      // The address carries the link's secret token: the card shows it, the model never reads it.
      _meta: { [CARD_META_KEY]: { preview_url: url } },
    };
  }

  // card_approval
  const result = await callOperation(ctx, operationById("getApprovalStatus"), { id: rest.approval_id }, undefined, true);
  if (result.isError) return result;
  const s = (result.structuredContent ?? {}) as Record<string, unknown>;
  const status = typeof s.status === "string" ? s.status : "pending";
  return {
    ...text(`The approval is ${status}.`),
    structuredContent: { id: rest.approval_id, status, expires_at: typeof s.expires_at === "string" ? s.expires_at : null },
  };
}
