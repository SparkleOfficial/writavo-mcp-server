/**
 * OpenAI's file hosts: where ChatGPT puts a file the person attached, as the temporary signed link
 * (`download_url`) it hands a tool that declares `_meta["openai/fileParams"]` (src/files/openai-file.ts).
 *
 * ONE list, read by every Writavo fetcher of an attachment: upload_media and import_content in the
 * core, and the hosted Worker's import Durable Object (workers/mcp/src/jobs.ts addFromUrl), which
 * imports it from here. Nothing else keeps a copy.
 *
 * It is not a general "fetch any URL" door: only OpenAI's own file hosts are taken, so a prompt
 * injected into a document cannot use `file` to make the server fetch somewhere else. A file on any
 * other host is refused BEFORE any request is made, and the refusal is logged with the host only
 * ("file host refused", never the signed link), so a new OpenAI host shows up in the Worker's logs.
 *
 * Where the list comes from. OpenAI's Apps SDK reference (developers.openai.com/apps-sdk/reference,
 * "openai/fileParams", read 21 Dec 2026) gives the file object's shape but names NO host. These are
 * the hosts ChatGPT attachment links were seen on in production by a sister product (Oct to Dec 2026),
 * each resolved again in DNS from this machine on 21 Dec 2026. They are EXACT names, never a prefix:
 * anyone can create an Azure storage account, so a pattern like "oaisdmntpr*.blob.core.windows.net"
 * would admit a name nobody holds yet. Five more plausible region names (swedencentral,
 * francecentral, canadacentral, westeurope, uksouth) did not resolve on 21 Dec 2026 and are left out.
 * ChatGPT picks the storage account per upload, so this list can fall behind: when the log shows a
 * refused OpenAI-looking host, check it resolves and add it here (one line, one test).
 *
 * The one pattern is on OpenAI's own domain (`sdmntpr<region>.oaiusercontent.com`), which only
 * OpenAI can create names under.
 *
 * Pure, no imports.
 */
export const OPENAI_FILE_HOSTS: readonly string[] = [
  "files.oaiusercontent.com",
  "files.openai.com",
  "oaisdmntprseasia.blob.core.windows.net",
  "oaisdmntprindiasocentral.blob.core.windows.net",
  "oaisdmntpreastus.blob.core.windows.net",
  "oaisdmntpreastus2.blob.core.windows.net",
  "oaisdmntprwestus.blob.core.windows.net",
  "oaisdmntprwestus2.blob.core.windows.net",
  "oaisdmntprwestus3.blob.core.windows.net",
  "oaisdmntprwestus3x01.blob.core.windows.net",
  "oaisdmntprcentralus.blob.core.windows.net",
  "oaisdmntprsouthcentralus.blob.core.windows.net",
  "oaisdmntprnorthcentralus.blob.core.windows.net",
  "oaisdmntprwestcentralus.blob.core.windows.net",
  "oaisdmntprnortheurope.blob.core.windows.net",
  "oaisdmntprukwest.blob.core.windows.net",
  "oaisdmntprjapaneast.blob.core.windows.net",
  "oaisdmntpraustraliaeast.blob.core.windows.net",
  "oaisdmntprbrazilsouth.blob.core.windows.net",
  "oaisdmntprkoreacentral.blob.core.windows.net",
  "oaisdmntprcentralindia.blob.core.windows.net",
  "oaisdmntprpolandcentral.blob.core.windows.net",
  "oaisdmntpritalynorth.blob.core.windows.net",
  "oaisdmntprdenmarkeast.blob.core.windows.net",
];

/** Regional hosts on OpenAI's own oaiusercontent domain. */
const OPENAI_REGIONAL_FILE_HOST = /^sdmntpr[a-z0-9-]{1,40}\.oaiusercontent\.com$/;

/** A bare, lower-case host name (no port, no trailing dot) on OpenAI's file hosts. */
export function isOpenAIFileHost(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  return OPENAI_FILE_HOSTS.includes(h) || OPENAI_REGIONAL_FILE_HOST.test(h);
}

/**
 * An https link on an OpenAI file host, with no user name, password or port, judged on the PARSED
 * host name (so "https://files.oaiusercontent.com.evil.example/" and "https://evil@files..." fail).
 */
export function isOpenAIFileUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && !u.username && !u.password && !u.port && isOpenAIFileHost(u.hostname);
  } catch {
    return false;
  }
}

/** The host of a link for a log line (never the link itself: it is a signed credential), or "none". */
export function linkHostForLog(raw: string): string {
  try {
    return new URL(raw).hostname.toLowerCase().slice(0, 80) || "none";
  } catch {
    return "none";
  }
}
