import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  ListToolsResultSchema,
  LATEST_PROTOCOL_VERSION as SDK_LATEST_PROTOCOL_VERSION,
  SUPPORTED_PROTOCOL_VERSIONS as SDK_PROTOCOL_VERSIONS,
  type Implementation,
  type Prompt,
  type Resource,
  type ServerCapabilities,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";
import { createWritavoMcpServer } from "./server.js";

/**
 * MCP protocol revisions.
 *
 * The SDK (1.30; 1.32.3 is the same, checked 21 Dec 2026) negotiates 2025-11-25 and older through
 * `initialize`. The stateless 2026-07-28 revision (no `initialize`: every request carries its
 * version, and `server/discover` says what the server speaks) is NOT in any SDK release yet, so
 * the hosted Worker answers it with a thin layer of its own (workers/mcp/src/protocol.ts): it
 * answers server/discover and passes 2026-07-28 requests to the SDK as 2025-11-25, adding the
 * fields that revision requires. This list is what the hosted server speaks, newest first.
 */
export const STATELESS_PROTOCOL_VERSION = "2026-07-28";
export const SDK_PROTOCOL_VERSION = SDK_LATEST_PROTOCOL_VERSION;
export const HOSTED_PROTOCOL_VERSIONS: readonly string[] = [STATELESS_PROTOCOL_VERSION, ...SDK_PROTOCOL_VERSIONS];

export interface ServerDescription {
  serverInfo: Implementation;
  instructions: string;
  capabilities: ServerCapabilities;
  /** What `initialize` negotiates with a client that asks for the newest version. */
  protocolVersion: string;
  tools: Tool[];
  resources: Resource[];
  prompts: Prompt[];
}

/**
 * The server exactly as a client sees it, read through a real MCP client over an in-memory pair:
 * the same `initialize`, `tools/list`, `resources/list` and `prompts/list` answers a connection
 * gets. Discovery documents and the generated docs are built from this, never from a hand list,
 * so they cannot claim a tool the server does not have (directories refuse listings whose text
 * "claims capabilities that do not match its behavior").
 *
 * No key and no API: listing makes no request. The result describes the code, not any person, so
 * one copy per isolate is kept (a promise, not a key: nothing tenant-specific is cached).
 */
let cached: Promise<ServerDescription> | null = null;

export function describeServer(): Promise<ServerDescription> {
  if (!cached) {
    cached = readDescription().catch((error) => {
      cached = null;
      throw error;
    });
  }
  return cached;
}

async function readDescription(): Promise<ServerDescription> {
  const server = createWritavoMcpServer({ apiKey: () => null, userAgent: "writavo-mcp-discovery", host: "remote" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "writavo-discovery", version: "1" });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  try {
    // client.request, not client.listTools(): listTools() also compiles every outputSchema into a
    // validator with Ajv, which generates code at run time, and a Cloudflare Worker forbids that
    // ("Error compiling schema"). Nothing here validates tool output, so the list is all we need.
    const [tools, resources, prompts] = await Promise.all([
      client.request({ method: "tools/list", params: {} }, ListToolsResultSchema),
      client.listResources(),
      client.listPrompts(),
    ]);
    return {
      serverInfo: client.getServerVersion()!,
      instructions: client.getInstructions() ?? "",
      capabilities: client.getServerCapabilities() ?? {},
      protocolVersion: SDK_PROTOCOL_VERSION,
      // What a model is offered: the screen-only tools (MCP Apps visibility ["app"], src/apps/card-tools.ts)
      // are the screen's own plumbing, so discovery documents and the docs leave them out.
      tools: tools.tools.filter((t) => !isScreenOnly(t)),
      resources: resources.resources,
      prompts: prompts.prompts,
    };
  } finally {
    await client.close().catch(() => undefined);
    await server.close().catch(() => undefined);
  }
}

/** A tool only an in-chat screen may call (MCP Apps visibility exactly ["app"]). */
export function isScreenOnly(tool: { _meta?: Record<string, unknown> }): boolean {
  const visibility = (tool._meta?.ui as { visibility?: unknown } | undefined)?.visibility;
  return Array.isArray(visibility) && visibility.length === 1 && visibility[0] === "app";
}
