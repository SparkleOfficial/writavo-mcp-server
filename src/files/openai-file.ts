import { z } from "zod";
import { isOpenAIFileUrl, linkHostForLog } from "./openai-hosts.js";

/**
 * A file the person attached in ChatGPT (AI-apps plan, Phase 4). A tool lists its file argument in
 * `_meta["openai/fileParams"]`, and ChatGPT fills that argument with a file object instead of
 * whatever the model would have written.
 *
 * The shape, from OpenAI's Apps SDK reference (developers.openai.com/apps-sdk/reference, the
 * `_meta` table row "openai/fileParams" and its "File params" schema; read 21 Dec 2026, the page
 * carries no version or date):
 *   - "List of top-level input fields that represent files. Each field receives
 *     { download_url, file_id, mime_type?, file_name? }."
 *   - Scan Tools and plugin submission "reject a file schema that omits any of the four properties,
 *     does not require download_url and file_id, marks either optional property as required, or
 *     requires a property other than download_url or file_id."
 *   - "ChatGPT always includes download_url and file_id; it may omit mime_type and file_name."
 * The same page gives no host, lifetime or size limit for download_url: the hosts are in
 * src/files/openai-hosts.ts, and the size limit is each tool's own (10 MB for an image or an import).
 *
 * The bytes never pass through the model: the server fetches download_url itself, from OpenAI's
 * file hosts only, and refuses any other host before a request is made.
 */

/** The `_meta` key, and the argument it names on upload_media and import_content. */
export const OPENAI_FILE_PARAMS = "openai/fileParams";
export const FILE_ARGUMENT = "file";

/** The four fields, exactly as OpenAI's reference gives them (two required, no others). */
export function openAiFileSchema(description: string) {
  return z
    .object({
      download_url: z.string(),
      file_id: z.string(),
      mime_type: z.string().optional(),
      file_name: z.string().optional(),
    })
    .strict()
    .optional()
    .describe(description);
}

export interface OpenAiFile {
  download_url: string;
  file_id: string;
  mime_type?: string;
  file_name?: string;
}

/** The ChatGPT file object in an argument, or null when it is not one. */
export function openAiFileOf(value: unknown): OpenAiFile | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (typeof v.download_url !== "string" || typeof v.file_id !== "string") return null;
  return {
    download_url: v.download_url,
    file_id: v.file_id,
    ...(typeof v.mime_type === "string" && v.mime_type ? { mime_type: v.mime_type } : {}),
    ...(typeof v.file_name === "string" && v.file_name.trim() ? { file_name: v.file_name.trim() } : {}),
  };
}

/**
 * Null when download_url is on OpenAI's file hosts; otherwise the refusal, said before any request
 * is made, and logged as "file host refused" with the host alone (the signed link is a credential).
 */
export function openAiFileRefusal(tool: string, file: OpenAiFile, log: (line: string) => void = console.warn): string | null {
  if (isOpenAIFileUrl(file.download_url)) return null;
  log(JSON.stringify({ event: "file_host_refused", tool, host: linkHostForLog(file.download_url) }));
  return `The attached file did not come from ChatGPT's own file storage (its link is on ${linkHostForLog(file.download_url)}), so Writavo did not fetch it and nothing was changed. Ask the person to attach the file again with + in this chat. For a file that is already online, use url instead.`;
}
