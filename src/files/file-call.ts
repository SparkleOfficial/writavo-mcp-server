import { McpError } from "@modelcontextprotocol/sdk/types.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  FILES_EXTENSION,
  INLINE_FILE_TEXT,
  INVALID_REQUEST_STATE,
  MISSING_CLIENT_CAPABILITY,
  NO_UPLOAD_DECLARED_TEXT,
  REQUEST_STATE_TEXT,
  declaresUpload,
  fileInputOf,
  inputRequired,
  signRequestState,
  verifyRequestState,
  type FileStageStore,
  type StagedFile,
  type UploadTarget,
} from "./claude-files.js";

/**
 * What a tool handler knows about the file in THIS call (AI-apps plan, Phase 4). Set per request by
 * the tools/call wrapper below and read back by the handler through the SDK's `extra` object, which
 * the SDK passes to the tool callback unchanged. A WeakMap, so nothing outlives the request and
 * nothing a client sends can set it.
 */
export interface FileCall {
  /** Claude's second call: where the bytes were sent, from a verified requestState. */
  staged?: StagedFile;
  /** Claude's first call: the handler asks for the upload; the answer becomes input_required. */
  requestUpload?: (target: UploadTarget, staged: StagedFile) => void;
  /** Where an attached image waits between the two calls (the host's; absent: images not taken). */
  stages?: FileStageStore;
}

const calls = new WeakMap<object, FileCall>();

export function fileCallOf(extra: unknown): FileCall | null {
  return extra && typeof extra === "object" ? calls.get(extra) ?? null : null;
}

type RawHandler = (request: unknown, extra: unknown) => Promise<unknown>;

function handlersOf(server: McpServer): Map<string, RawHandler> {
  const handlers = (server.server as unknown as { _requestHandlers?: Map<string, RawHandler> })._requestHandlers;
  if (!handlers) throw new Error("The MCP SDK's request handlers were not found (src/files/file-call.ts).");
  return handlers;
}

/**
 * Claude's file transfers on tools/call, for the tools in `tools`. It sits in front of the SDK's own
 * handler, where the raw request (with `requestState`, which the SDK's parse drops) is still in
 * hand, and where a JSON-RPC error can be thrown (inside a tool, the SDK turns every error into a
 * tool result). Any other call goes to the SDK untouched.
 *   - a file sent inline: a tool error, nothing runs;
 *   - a first call that does not declare it can upload: -32021, nothing runs;
 *   - a first call that does: the handler checks the file and asks for the upload, and this answers
 *     input_required with a signed requestState (a handler that refuses answers as usual);
 *   - a second call: requestState must be ours, unexpired, for this tool, these arguments and this
 *     connection (else -32602), and the handler gets where the bytes went.
 */
export function withClaudeFileTransfers(
  server: McpServer,
  opts: { tools: ReadonlySet<string>; apiKey: () => string | null; protocolVersion: string | null; stages?: FileStageStore },
): void {
  const handlers = handlersOf(server);
  const original = handlers.get("tools/call");
  if (!original) throw new Error("The MCP SDK's tools/call handler was not found (src/files/file-call.ts).");
  handlers.set("tools/call", async (request, extra) => {
    const params = ((request as { params?: Record<string, unknown> }).params ?? {}) as Record<string, unknown>;
    const name = typeof params.name === "string" ? params.name : "";
    const args = (params.arguments ?? {}) as Record<string, unknown>;
    if (!opts.tools.has(name) || args.file === undefined || args.file === null) return original(request, extra);
    const file = fileInputOf(args.file);
    // Not a Claude file object: the SDK's validation, then the handler, say what is wrong.
    if (!file) return original(request, extra);
    if (file.inline) return { content: [{ type: "text", text: INLINE_FILE_TEXT }], isError: true };
    const key = opts.apiKey();
    const state = params.requestState;

    if (state === undefined) {
      if (file.size > 0 && !declaresUpload(params, opts.protocolVersion)) {
        throw new McpError(MISSING_CLIENT_CAPABILITY, NO_UPLOAD_DECLARED_TEXT, {
          requiredCapabilities: { extensions: { [FILES_EXTENSION]: { upload: {} } } },
        });
      }
      let pending: { target: UploadTarget; staged: StagedFile } | null = null;
      calls.set(extra as object, {
        ...(opts.stages ? { stages: opts.stages } : {}),
        requestUpload: (target, staged) => {
          pending = { target, staged };
        },
      });
      const result = await original(request, extra);
      const asked = pending as { target: UploadTarget; staged: StagedFile } | null;
      if (!asked || !key) return result;
      const requestState = await signRequestState(key, { tool: name, args, file, staged: asked.staged });
      return inputRequired(file.id, asked.target, requestState);
    }

    if (typeof state !== "string" || !key) throw new McpError(INVALID_REQUEST_STATE, REQUEST_STATE_TEXT);
    const staged = await verifyRequestState(key, state, { tool: name, args, file });
    if (!staged) throw new McpError(INVALID_REQUEST_STATE, REQUEST_STATE_TEXT);
    calls.set(extra as object, { staged, ...(opts.stages ? { stages: opts.stages } : {}) });
    return original(request, extra);
  });
}

/**
 * The tools/list answer with each named tool's `file` property replaced by the exact JSON Claude's
 * page gives (zod cannot print `x-mcp-file`), and the root keywords Claude's page warns about taken
 * off those tools ("Other root keywords ... can stop file transfers"). Other tools are untouched.
 */
export function withListedFileProperties(server: McpServer, properties: ReadonlyMap<string, Record<string, unknown>>): void {
  const handlers = handlersOf(server);
  const original = handlers.get("tools/list");
  if (!original) throw new Error("The MCP SDK's tools/list handler was not found (src/files/file-call.ts).");
  handlers.set("tools/list", async (request, extra) => {
    const result = (await original(request, extra)) as { tools: { name: string; inputSchema?: Record<string, unknown> }[] };
    return {
      ...result,
      tools: result.tools.map((tool) => {
        const property = properties.get(tool.name);
        const schema = tool.inputSchema;
        if (!property || !schema) return tool;
        const { additionalProperties: _a, $schema: _s, ...root } = schema;
        const props = { ...((root.properties as Record<string, unknown> | undefined) ?? {}), file: property };
        return { ...tool, inputSchema: { ...root, properties: props } };
      }),
    };
  });
}
