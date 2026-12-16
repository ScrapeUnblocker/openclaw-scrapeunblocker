export const PLUGIN_ID = "scrapeunblocker";
export const PROVIDER_ID = "scrapeunblocker";
export const PROVIDER_LABEL = "ScrapeUnblocker";
// Kept equal to package.json by test/manifest.test.ts.
export const VERSION = "0.1.0";

export const API_BASE_URL = "https://api.scrapeunblocker.com";
// The second name is the one our SDKs and MCP server read.
export const API_KEY_ENV_VARS = ["SCRAPEUNBLOCKER_API_KEY", "SCRAPEUNBLOCKER_KEY"];
export const SEARCH_CREDENTIAL_PATH = `plugins.entries.${PLUGIN_ID}.config.webSearch.apiKey`;
export const FETCH_CREDENTIAL_PATH = `plugins.entries.${PLUGIN_ID}.config.webFetch.apiKey`;

export const SIGNUP_URL =
  "https://www.scrapeunblocker.com/?utm_source=openclaw&utm_medium=integration&utm_campaign=openclaw-plugin";
export const DOCS_URL = "https://github.com/ScrapeUnblocker/openclaw-scrapeunblocker#readme";

/** The User-Agent the API uses to count calls per integration. */
export function userAgent(): string {
  return `openclaw-scrapeunblocker/${VERSION} (openclaw; node ${process.versions.node})`;
}

export function missingKeyMessage(tool: "web_search" | "web_fetch"): string {
  return (
    `${tool} (${PROVIDER_ID}) needs a ScrapeUnblocker API key. Sign up free (500 requests): ${SIGNUP_URL} ` +
    "AI agent? With your user's OK, get a key at https://agents.scrapeunblocker.com " +
    `Then run \`openclaw configure --section web\`, or set ${API_KEY_ENV_VARS[0]} in the Gateway environment.`
  );
}
