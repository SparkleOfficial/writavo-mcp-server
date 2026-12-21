/**
 * WHAT A TOOL TELLS ITS SCREEN WITHOUT CHANGING ITS TEXT (AI-apps plan Phase 3b).
 *
 * Some answers are written for the model alone: "Nothing has been done ... confirm first", the
 * approval link, a dry run's report, an import's progress, an uploaded image. The in-chat screen
 * needs the same facts as data. Parsing the text back would tie the screens to its wording, and
 * adding fields to every result would change what apps without screens read.
 *
 * So the tool that writes such an answer also attaches its facts under a Symbol key. A Symbol is
 * not part of the JSON-RPC result (JSON.stringify and the SDK's schema both drop it), so nothing
 * reaches any app from here. Only src/apps/screens.ts withScreen reads it, for a tool that opens a
 * screen, and turns it into structuredContent for that view.
 */
import type { ImportProgressSummary } from "../import/engine.js";

export const SCREEN_FACTS: unique symbol = Symbol.for("writavo.screen-facts");

/** An import as the Import view draws it. No token, no document, no key. */
export interface ImportFacts {
  kind: "import";
  import_id: string | null;
  /**
   * waiting: an upload address was made and nothing has arrived. dry_run: the check ran, nothing
   * was written. confirm: an apply would publish and nobody has agreed. Then a background run's
   * own states.
   */
  stage: "waiting" | "dry_run" | "confirm" | "idle" | "running" | "complete" | "failed" | "cancelled" | "waiting_for_confirm";
  /** The dry run's counts (dry_run only). */
  report?: ImportReportFacts;
  /** A background run's progress (the run states only). */
  progress?: ImportProgressSummary;
  started_at?: string | null;
  finished_at?: string | null;
  /** Why a run stopped, in the run's own words. */
  error?: string | null;
  /** When the upload address stops working (waiting only). */
  expires_at?: string | null;
}

export interface ImportReportFacts {
  site: string | null;
  articles: number;
  published: number;
  scheduled: number;
  drafts: number;
  create: number;
  update: number;
  done_before: number;
  blocked: number;
  to_publish: number;
  to_schedule: number;
  categories_to_create: number;
  tags_to_create: number;
  authors_to_create: number;
  images_to_copy: number;
  problems: number;
  warnings: number;
  /** Whether an apply would write anything at all. */
  ready: boolean;
  /** Whether an apply needs the person's yes (it would publish or schedule). */
  needs_confirm: boolean;
  publish: boolean;
}

export type ScreenFacts =
  | {
      kind: "approval";
      /** The tool whose call is parked. */
      tool: string;
      pending: boolean;
      approval: { id: string; url: string; expires_at: string | null } | null;
    }
  | {
      kind: "confirm";
      tool: string;
      /** The object the call is about (an article id), when it has one. */
      target_id: string | null;
      /** What happens if the person agrees, in the words the model was given. */
      consequence: string;
    }
  | ImportFacts
  | { kind: "uploaded"; asset: Record<string, unknown> };

/** The facts on a result, if its tool attached any. */
export function factsOf(result: unknown): ScreenFacts | undefined {
  return result && typeof result === "object" ? ((result as Record<symbol, unknown>)[SCREEN_FACTS] as ScreenFacts | undefined) : undefined;
}

/** The same result with facts attached under the Symbol key (the result's own fields untouched). */
export function withFacts<R extends object>(result: R, facts: ScreenFacts): R {
  // Enumerable, so a spread copy of the result keeps it; JSON and the SDK's schema drop Symbol keys either way.
  (result as Record<symbol, unknown>)[SCREEN_FACTS] = facts;
  return result;
}
