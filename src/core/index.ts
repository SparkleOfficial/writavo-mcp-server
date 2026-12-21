/**
 * @writavo/mcp-server/core: the runtime-agnostic tool set, for any host that can speak MCP.
 *
 *   import { createWritavoMcpServer } from "@writavo/mcp-server/core";
 *   const server = createWritavoMcpServer({
 *     apiKey: () => props.apiKey,
 *     userAgent: "writavo-mcp-worker/0.6.0",
 *     host: "remote",
 *   });
 *
 * The hosted server at mcp.writavo.com mounts exactly this, and it is the only Writavo MCP server:
 * the npm stdio package is discontinued (owner ruling 2026-09-28). Nothing in this package reads
 * process.env, touches a filesystem or keeps a key in module state; the smoke test walks the
 * import graph to hold that line.
 */
export { createWritavoMcpServer, toolContext, CORE_LOCAL_TOOL_NAMES, INSTRUCTIONS, hostOfOptions } from "./server.js";
export { appHostOf, clientLogFields, screensOf, shapedHostOfUserAgent, APP_HOSTS, UI_EXTENSION } from "./hosts.js";
export type { AppHost, ClientSignals } from "./hosts.js";
export { shapedHost, SHAPED_HOSTS, CHATGPT_DIRECT_ACTIONS, PRICING_URL } from "./host-surface.js";
export type { HostFlags, ShapedHost } from "./host-surface.js";
export { serverInfo, SERVER_NAME, SERVER_TITLE, SERVER_DESCRIPTION, SERVER_ICONS, ICON_SIZES, WEBSITE_URL } from "./identity.js";
export type { ServerIcon } from "./identity.js";
export {
  describeServer,
  isScreenOnly,
  HOSTED_PROTOCOL_VERSIONS,
  SDK_PROTOCOL_VERSION,
  STATELESS_PROTOCOL_VERSION,
} from "./discovery.js";
export type { ServerDescription } from "./discovery.js";
export { STRUCTURED_TOOL_NAMES } from "../tools/output-schemas.js";
export type { CoreOptions } from "./server.js";
export type { ToolContext } from "./context.js";
export type { ConnectionSite, SiteAccess, SiteRouter } from "./sites.js";
export { redact } from "./redact.js";
export { SCREEN_FACTS, factsOf, withFacts } from "./screen-facts.js";
export type { ScreenFacts, ImportFacts, ImportReportFacts } from "./screen-facts.js";
export { friendlyClientName, FALLBACK_CLIENT_NAME } from "./client-name.js";
export { VERSION } from "./version.js";
export { DEFAULT_API_BASE, REMOTE_MCP_URL } from "./constants.js";
export { OPERATIONS, REFUSALS, ACTIONS, ACTION_AREAS, TOOL_SURFACE_VERSION } from "../generated/operations.js";
export {
  IMPORT_ID_RE,
  JOB_TTL_DAYS,
  MAX_JOB_BYTES,
  UPLOAD_LINK_MINUTES,
  byteLength,
  fetchImportDocument,
  mergeImportDocuments,
} from "../import/jobs.js";
export type { ImportJobInfo, ImportJobStore, ImportUploadLink } from "../import/jobs.js";
export type { BackgroundRun, BackgroundStatus, PartOutcome, StoredRun, StoredRunResult } from "../import/jobs.js";
export { jobSource } from "../import/jobs.js";
export { runImport, summariseProgress } from "./import-runner.js";
export type { ImportResult, ImportRunStatus, ImportProgressSummary, ImportBudget } from "../import/engine.js";
export { readInlinePart, backgroundStatusText, MAX_INLINE_ARTICLES, MAX_INLINE_BYTES } from "../tools/import-content.js";
export { readImportBody, convertWxr, looksLikeWxr, MAX_WXR_BYTES, type ReadImportBody } from "../import/wordpress/index.js";
export { stageWxr, convertStaged, assembleStaged, clearStaged, readStageState, sniffBody, stagedOptions, type StageStore, type StageState } from "../import/wordpress/index.js";
export { probeSite, pullStep, setSiteName, type WordPressSite, type PullState } from "../import/wordpress/index.js";
export {
  MCP_APP_MIME_TYPE,
  SCREEN_URI,
  SCREEN_URI_PREFIX,
  SCREEN_TOOLS,
  SCREEN_TOOL_NAMES,
  CARD_META_KEY,
  CLAUDE_FONT_ORIGIN,
  OPENAI_WIDGET_DOMAIN,
  exactOrigins,
  isExactOrigin,
  hasScreen,
  screenCsp,
  screenOnlyToolMeta,
  cardKeyOf,
  LIBRARY_ENTRYPOINTS,
} from "../apps/screens.js";
export { CARD_TOOL_NAMES, CARD_TOOL_REFUSALS } from "../apps/card-tools.js";
export type { ScreenView, ScreenCsp, CardMeta } from "../apps/screens.js";
export { SCREEN_VERSION } from "../apps/screen-version.js";
// Files attached in the chat (AI-apps plan, Phase 4): src/files/.
export { OPENAI_FILE_HOSTS, isOpenAIFileHost, isOpenAIFileUrl, linkHostForLog } from "../files/openai-hosts.js";
export { OPENAI_FILE_PARAMS, FILE_ARGUMENT, openAiFileOf } from "../files/openai-file.js";
export {
  FILES_EXTENSION,
  FILES_PROTOCOL_VERSION,
  MISSING_CLIENT_CAPABILITY,
  INVALID_REQUEST_STATE,
  STAGE_MS,
  STAGE_ID_RE,
  newStageId,
  newStageToken,
  memoryFileStages,
} from "../files/claude-files.js";
export type { FileStageStore, StagedFile } from "../files/claude-files.js";
export { safeGet, refusalOf, SafeFetchError } from "../files/safe-fetch.js";
export { MAX_IMAGE_BYTES } from "../api/media.js";
export { filesFor } from "./host-surface.js";
