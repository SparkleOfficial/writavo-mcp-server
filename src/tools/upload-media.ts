import { z } from "zod";
import {
  ACCEPTED_TYPES,
  MAX_IMAGE_BYTES,
  MediaError,
  contentTypeFor,
  extensionFor,
  fetchImage,
  safeFileName,
  uploadImage,
} from "../api/media.js";
import { forTool, hasKey, keyKindOf, type ToolContext } from "../core/context.js";
import { formatApiError, publishableKeyRefusal, text, toolError, type ToolResult } from "../errors.js";
import { withFacts } from "../core/screen-facts.js";
import type { ToolArgs } from "./call.js";
import { openAiFileOf, openAiFileRefusal } from "../files/openai-file.js";
import { isOpenAIFileHost } from "../files/openai-hosts.js";
import { accepts, fileInputOf, notArrivedText, wrongSizeText } from "../files/claude-files.js";
import type { FileCall } from "../files/file-call.js";

/**
 * THE ONLY GROUPED TOOL (API-6 §2). Uploading is a three step handshake across two endpoints and
 * a presigned PUT that must carry no authorization header. A model asked to orchestrate that gets
 * it wrong in ways that leave reserved uploads and orphaned objects behind, so the three steps are
 * one tool. Both endpoints it uses are recorded as refusals in the generated table, with this tool
 * named as the reason, so nothing has silently gone missing from the surface.
 *
 * The bytes come from a public `url` or from `base64` in the call. The tool never reads a disk:
 * the hosted server has none, so a local image is read by the assistant and sent as base64.
 */

const NAME = "upload_media";

function inputSchema(): Record<string, z.ZodTypeAny> {
  const sources = "Give exactly one of url or base64.";
  return {
    url: z.string().optional().describe(`Public https URL to fetch the image from. ${sources}`),
    base64: z
      .string()
      .optional()
      .describe(`The image bytes, base64 encoded, at most 10 MB decoded. Needs filename. ${sources}`),
    filename: z
      .string()
      .optional()
      .describe("The filename to store it under, for example hero.png. Required with base64; taken from the URL otherwise."),
    content_type: z
      .enum(["image/webp", "image/png", "image/jpeg", "image/gif", "image/avif"])
      .optional()
      .describe(
        "The image type. Guessed from the filename when omitted. It is a hint either way: the API reads the real type from the bytes and refuses anything that is not an allowed image.",
      ),
    alt_text: z
      .string()
      .optional()
      .describe(
        "Accessibility text. Worth sending. It is what screen readers announce and what search engines read, and there is no way to generate it for you.",
      ),
    bucket: z
      .enum(["blog-images", "author-avatars"])
      .optional()
      .describe("Which library the asset belongs to. Defaults to blog-images."),
  };
}

/** The tool as the server registers it. */
export const UPLOAD_MEDIA = {
  name: NAME,
  description: `Upload an image to the Site's media library and return the asset with a usable url, which you can then set as an article's featured_image_url. Give it a public https url, or the bytes as base64 with a filename. It drives the whole three step upload for you: reserve, transfer the bytes, register the asset. Changes content on the customer's Site. Nothing becomes public: an asset is only visible where you attach it. Needs a secret key (wv_sk_) carrying the media:write scope.`,
  scope: "media:write",
  entitlement: "none",
  inputSchema: inputSchema(),
};

/** Standard or URL-safe base64, whitespace tolerated, a data: URL prefix stripped. Null when it is not base64. */
export function decodeBase64(input: string): Uint8Array | null {
  const body = input.replace(/^data:[^,]*;base64,/i, "").replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
  if (body.length === 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(body)) return null;
  const padded = body.padEnd(Math.ceil(body.length / 4) * 4, "=");
  let binary: string;
  try {
    binary = atob(padded);
  } catch {
    return null;
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export async function handleUploadMedia(ctx: ToolContext, rawArgs: ToolArgs, fileCall: FileCall | null = null): Promise<ToolResult> {
  const args = (rawArgs ?? {}) as {
    url?: string;
    base64?: string;
    /** A file attached in the chat (src/files/): ChatGPT's file object or Claude's FileInput. */
    file?: unknown;
    filename?: string;
    content_type?: string;
    alt_text?: string;
    bucket?: string;
  };

  if (!hasKey(ctx)) return toolError(ctx.notSignedIn());
  if (keyKindOf(ctx) === "publishable") return publishableKeyRefusal(NAME, "media:write");

  const hasFile = args.file !== undefined && args.file !== null;
  const given = [args.url, args.base64].filter((v) => typeof v === "string" && v.length > 0).length + (hasFile ? 1 : 0);
  const choices = hasFile ? "url (a public https URL), base64 with filename, or file" : "url (a public https URL) or base64 with filename";
  if (given === 0) return toolError(`upload_media needs one of ${choices}.`);
  if (given > 1) return toolError(`upload_media takes one of ${choices}, not several.`);

  let bytes: Uint8Array;
  let derivedName: string;
  let fetchedType: string | undefined;

  if (hasFile) {
    const attached = await attachedImage(args.file, fileCall);
    if ("result" in attached) return attached.result;
    bytes = attached.bytes;
    derivedName = attached.name;
    fetchedType = attached.type;
  } else if (args.base64) {
    if (!args.filename) return toolError("upload_media needs filename with base64, for example hero.png, so the image is stored under a sensible name.");
    const decoded = decodeBase64(args.base64);
    if (!decoded || decoded.byteLength === 0) return toolError("base64 is not valid base64 image data.");
    if (decoded.byteLength > MAX_IMAGE_BYTES) {
      return toolError(`The image is ${decoded.byteLength} bytes and the limit is ${MAX_IMAGE_BYTES}. Resize it and try again.`);
    }
    bytes = decoded;
    derivedName = args.filename;
  } else {
    try {
      const fetched = await fetchImage(args.url as string);
      bytes = fetched.bytes;
      derivedName = fetched.fileName;
      fetchedType = fetched.contentType;
    } catch (err) {
      return toolError(`Could not fetch url: ${err instanceof Error ? err.message : String(err)}.`);
    }
  }

  let fileName = safeFileName(args.filename ?? derivedName);
  const contentType = args.content_type ?? contentTypeFor(fileName) ?? fetchedType;
  if (!contentType) {
    return toolError(
      `Cannot tell what kind of image ${fileName} is. Pass content_type explicitly. Accepted: ${ACCEPTED_TYPES.join(", ")}.`,
    );
  }
  if (!contentTypeFor(fileName) && extensionFor(contentType)) fileName = `${fileName}.${extensionFor(contentType)}`;

  try {
    const asset = await uploadImage(forTool(ctx, NAME), {
      bytes,
      fileName,
      contentType,
      altText: args.alt_text,
      bucket: args.bucket as "blog-images" | "author-avatars" | undefined,
    });
    return withFacts(
      text(
        [
          `Uploaded ${fileName} (${bytes.byteLength} bytes) and registered it in the media library.`,
          "",
          JSON.stringify(asset, null, 2),
        ].join("\n"),
      ),
      // The Media view's new tile (src/core/screen-facts.ts); the text above is unchanged.
      { kind: "uploaded", asset: asset as unknown as Record<string, unknown> },
    );
  } catch (err) {
    if (err instanceof MediaError) return toolError(`upload_media failed: ${err.message}`);
    return formatApiError(err, { tool: NAME, scope: "media:write", entitlement: "none" });
  }
}

/**
 * The bytes of an image attached in the chat (AI-apps plan, Phase 4), or the reply to give instead.
 *   - ChatGPT's file object: download_url must be on OpenAI's file hosts, checked BEFORE any request
 *     (src/files/openai-hosts.ts), then fetched with every hop held to those hosts and to 10 MB.
 *   - Claude's FileInput, first call: the size and type are checked, a stage is made, and the
 *     handler asks for the upload (src/files/file-call.ts answers input_required). Second call: the
 *     stage's bytes, which must have arrived at the declared size.
 */
async function attachedImage(
  value: unknown,
  fileCall: FileCall | null,
): Promise<{ bytes: Uint8Array; name: string; type: string | undefined } | { result: ToolResult }> {
  const openAi = openAiFileOf(value);
  if (openAi) {
    const refusal = openAiFileRefusal(NAME, openAi);
    if (refusal) return { result: toolError(refusal) };
    try {
      const fetched = await fetchImage(openAi.download_url, MAX_IMAGE_BYTES, 30_000, isOpenAIFileHost);
      const hinted = openAi.mime_type && ACCEPTED_TYPES.includes(openAi.mime_type.toLowerCase()) ? openAi.mime_type.toLowerCase() : undefined;
      return { bytes: fetched.bytes, name: openAi.file_name ?? fetched.fileName, type: hinted ?? fetched.contentType };
    } catch (err) {
      return { result: toolError(`Could not fetch the attached file: ${err instanceof Error ? err.message : String(err)}. Nothing was uploaded.`) };
    }
  }

  const input = fileInputOf(value);
  if (!input || !fileCall) {
    return { result: toolError("file is not a file attached in this chat. Use url (a public https URL) or base64 with filename instead.") };
  }
  if (fileCall.staged) {
    if (fileCall.staged.kind !== "image" || !fileCall.stages) return { result: toolError(notArrivedText(input.name)) };
    const bytes = await fileCall.stages.take(fileCall.staged.stage);
    if (!bytes) return { result: toolError(notArrivedText(input.name)) };
    if (bytes.byteLength !== input.size) return { result: toolError(wrongSizeText(input.name)) };
    return { bytes, name: input.name ?? "image", type: ACCEPTED_TYPES.includes(input.mimeType) ? input.mimeType : undefined };
  }
  if (input.size === 0) return { result: toolError("The attached file is empty, so nothing was uploaded.") };
  if (input.size > MAX_IMAGE_BYTES) {
    return { result: toolError(`The attached image is ${input.size} bytes and the limit is ${MAX_IMAGE_BYTES} (10 MB), so nothing was uploaded. Resize it and attach it again.`) };
  }
  if (!accepts("image", input)) {
    return { result: toolError(`The attached file is ${input.mimeType}, which is not an image Writavo takes, so nothing was uploaded. Accepted: ${ACCEPTED_TYPES.join(", ")}.`) };
  }
  if (!fileCall.stages || !fileCall.requestUpload) {
    return { result: toolError("This server cannot take an attached image right now. Use url (a public https URL) or base64 with filename instead.") };
  }
  const stage = await fileCall.stages.create({ size: input.size, mimeType: input.mimeType });
  fileCall.requestUpload(
    { url: stage.url, headers: { Authorization: `Bearer ${stage.token}`, "Content-Type": input.mimeType } },
    { kind: "image", stage: stage.id },
  );
  // What a client that ignores input_required would read; Claude gets the upload request instead.
  return { result: text(`Waiting for ${input.name ?? "the attached image"} to be sent to Writavo. Nothing has been uploaded yet.`) };
}
