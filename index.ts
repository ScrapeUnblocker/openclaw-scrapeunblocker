import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";
import { PLUGIN_ID, PROVIDER_LABEL } from "./src/constants.js";
import { createScrapeUnblockerWebFetchProvider } from "./src/fetch-provider.js";
import { createScrapeUnblockerWebSearchProvider } from "./src/search-provider.js";

export default definePluginEntry({
  id: PLUGIN_ID,
  name: PROVIDER_LABEL,
  description: "web_search and web_fetch providers backed by the ScrapeUnblocker API",
  register(api) {
    api.registerWebSearchProvider(createScrapeUnblockerWebSearchProvider());
    api.registerWebFetchProvider(createScrapeUnblockerWebFetchProvider());
  },
});
