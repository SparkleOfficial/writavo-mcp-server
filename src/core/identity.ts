import { VERSION } from "./version.js";

/**
 * Who this server says it is, everywhere it says it: the initialize answer (serverInfo), the
 * stateless server/discover answer, the server card and the registry's server.json. One module so
 * the four cannot disagree. Directories (Claude, ChatGPT, the MCP Registry and its copies) show
 * `title` and the icons; without them a listing shows the raw name.
 *
 * The icons are PNGs on writavo.com (apps/marketing/public/brand/, made from brand/logo by
 * scripts/gen-brand-icons.mjs): a host that cannot render SVG still gets the mark, and some
 * directories refuse SVG outright.
 */
export const SERVER_NAME = "writavo";
export const SERVER_TITLE = "Writavo";
export const WEBSITE_URL = "https://writavo.com";
export const ICON_SIZES = [64, 128, 512] as const;
export const ICON_BASE_URL = `${WEBSITE_URL}/brand`;

export interface ServerIcon {
  src: string;
  mimeType: "image/png";
  sizes: string[];
}

export const SERVER_ICONS: ServerIcon[] = ICON_SIZES.map((size) => ({
  src: `${ICON_BASE_URL}/writavo-icon-${size}.png`,
  mimeType: "image/png",
  sizes: [`${size}x${size}`],
}));

/**
 * One line for a listing, at most 100 characters (the MCP Registry's limit on server.json
 * `description`). The smoke test holds it to that and to server.json.
 */
export const SERVER_DESCRIPTION =
  "Your blog's CMS in any AI assistant: draft, edit, organise, schedule and publish a Writavo Site.";

/** The MCP Implementation object this server answers with. */
export function serverInfo(): {
  name: string;
  title: string;
  version: string;
  websiteUrl: string;
  icons: ServerIcon[];
} {
  return {
    name: SERVER_NAME,
    title: SERVER_TITLE,
    version: VERSION,
    websiteUrl: WEBSITE_URL,
    icons: SERVER_ICONS.map((icon) => ({ ...icon, sizes: [...icon.sizes] })),
  };
}
