import { z } from "zod";
import { redact } from "../core/redact.js";
import type { ToolResult } from "../errors.js";

/**
 * outputSchema + structuredContent for the read tools an assistant calls most (AI-apps plan,
 * Phase 1). A client that understands structured output reads the object; every other client
 * still gets the text block, which is unchanged.
 *
 * DELIBERATELY LOOSE. The SDK validates every successful result against its tool's outputSchema
 * and turns a mismatch into an error, so a schema stricter than the API's real answers would break
 * a working tool the day the API adds a field or a `fields=` projection leaves one out. So: every
 * property optional, unknown properties allowed, types only where openapi.yaml guarantees them.
 * The schema tells a client what to expect; openapi.yaml stays the contract.
 */
const loose = <T extends z.ZodRawShape>(shape: T) => z.object(shape).passthrough();

const id = z.string().describe("The object's id.");
const nullableString = z.string().nullable();

const ARTICLE = loose({
  id: id.optional(),
  status: z.string().optional().describe("draft, scheduled, published, or a pipeline state."),
  article_kind: z.string().optional(),
  title: nullableString.optional(),
  slug: nullableString.optional(),
  excerpt: nullableString.optional(),
  content: nullableString.optional().describe("Only when asked for: the list leaves bodies out."),
  featured_image_url: nullableString.optional(),
  category_id: nullableString.optional(),
  author_id: nullableString.optional(),
  published_at: nullableString.optional(),
  scheduled_publish_at: nullableString.optional(),
  created_at: z.string().optional(),
  updated_at: z.string().optional(),
});

const SITE = loose({
  id: id.optional(),
  name: z.string().optional(),
  domain: nullableString.optional(),
  blog_base_url: nullableString.optional(),
  locale: nullableString.optional(),
  timezone: nullableString.optional(),
  pipeline_enabled: z.boolean().optional(),
});

/** Raw shapes keyed by tool name. Each becomes an object schema with passthrough. */
export const STRUCTURED_OUTPUTS: Record<string, z.ZodTypeAny> = {
  list_articles: loose({
    items: z.array(ARTICLE).optional().describe("This page of articles, newest updated first."),
    next_cursor: nullableString.optional().describe("Pass as cursor for the next page; null on the last page."),
  }),
  get_article: ARTICLE,
  get_site_info: SITE,
  get_usage: loose({
    plan: z.unknown().optional(),
    period: z.unknown().optional(),
    limits: z.unknown().optional(),
    features: z.unknown().optional(),
    credits: z.unknown().optional(),
    spend_cap: z.unknown().optional(),
  }),
  get_pipeline_status: loose({
    id: id.optional(),
    stage: z.string().optional(),
    status: z.string().optional().describe("running, succeeded, partial or failed."),
    started_at: z.string().optional(),
    finished_at: nullableString.optional(),
    items_processed: z.number().nullable().optional(),
    items_succeeded: z.number().nullable().optional(),
    items_failed: z.number().nullable().optional(),
    error_summary: z.unknown().optional(),
  }),
  list_sites: loose({
    sites: z
      .array(
        loose({
          id: z.string().optional(),
          name: z.string().optional(),
          domain: nullableString.optional(),
          default: z.boolean().optional(),
          available: z.boolean().optional(),
          note: z.string().optional(),
        }),
      )
      .optional(),
  }),
};

export const STRUCTURED_TOOL_NAMES = Object.keys(STRUCTURED_OUTPUTS);

/**
 * The structured half of a result: the API's `data` when it is an object, passed through the same
 * redactor as every text block (a key can never leave in either half). Anything else (no body, a
 * bare array) is wrapped so the result is always an object, as MCP requires.
 */
export function structuredOf(data: unknown): Record<string, unknown> {
  if (data === undefined || data === null) return {};
  const value = JSON.parse(redact(JSON.stringify(data))) as unknown;
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : { value };
}

/**
 * A tool with an outputSchema must return structuredContent on every result that is not an
 * error, or the SDK refuses the result. Successful calls carry the API's object; the rare success
 * without one (a confirmation question, an empty answer) carries an empty object, which every
 * schema above accepts.
 */
export function ensureStructured(result: ToolResult): ToolResult {
  if (result.isError || result.structuredContent !== undefined) return result;
  return { ...result, structuredContent: {} };
}
