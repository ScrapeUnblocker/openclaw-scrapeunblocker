import { createHash } from "node:crypto";
import type { OpenClawConfig } from "openclaw/plugin-sdk/plugin-entry";
import { wrapWebContent } from "openclaw/plugin-sdk/security-runtime";
import { cacheTtlMs, TtlCache } from "./cache.js";
import { callApi, describeApiError, ScrapeUnblockerError, type CallOptions } from "./client.js";
import { credentialFields, parseCountry, pluginConfig, resolveApiKey, type WebSearchProvider } from "./config.js";
import {
  API_KEY_ENV_VARS,
  DOCS_URL,
  missingKeyMessage,
  PROVIDER_ID,
  PROVIDER_LABEL,
  SIGNUP_URL,
} from "./constants.js";

// One Google results page, which is one billed request. OpenClaw shows the model at most this many.
const MAX_RESULTS = 10;
const DEFAULT_RESULTS = 5;
// Waiting for Google to give out every result's link can take up to about 50 s.
const MIN_TIMEOUT_SECONDS = 100;
const LANGUAGE_CODE = /^[a-z]{2,3}(?:-[a-z0-9]{2,4})?$/i;
const HOSTNAME = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*$/i;
const FRESHNESS_DAYS: Record<string, number> = { day: 1, week: 7, month: 30, year: 365 };

const SearchSchema = {
  type: "object",
  required: ["query"],
  additionalProperties: false,
  properties: {
    query: { type: "string", description: "Search query. Google operators such as site: and \"exact phrase\" work." },
    count: { type: "integer", minimum: 1, maximum: MAX_RESULTS, description: `Number of results (1-${MAX_RESULTS}).` },
    country: { type: "string", description: "Two-letter country code to search from, e.g. US or DE." },
    language: { type: "string", description: "Language code for results, e.g. en, de or pt-BR." },
    freshness: { type: "string", description: "Only recent results: day, week, month or year." },
    date_after: { type: "string", description: "Only results published after this date (YYYY-MM-DD)." },
    date_before: { type: "string", description: "Only results published before this date (YYYY-MM-DD)." },
    domain_filter: {
      type: "array",
      items: { type: "string" },
      description: "Only these domains, e.g. [\"example.com\"]. Prefix a domain with - to leave it out instead.",
    },
  },
} satisfies Record<string, unknown>;

export type SearchHit = { title: string; url: string; description: string; siteName: string };
type SearchError = { error: string; message: string; docs: string };
export type SearchRequest = { keyword: string; country?: string; language?: string; fullUrls: boolean };
export type SearchFn = (apiKey: string, request: SearchRequest, options: CallOptions) => Promise<SearchHit[]>;

const cache = new TtlCache<SearchHit[]>();

function failure(error: string, message: string): SearchError {
  return { error, message, docs: DOCS_URL };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Whether a result's `url` stands in for a page Google has not given out yet: the site's root
 * (or a Google redirect) while the breadcrumb under the title still names the deeper page.
 */
function isUnresolved(url: URL, displayedUrl: string): boolean {
  if (/^(?:www\.)?google\.com$/.test(url.hostname) && /^\/(?:goto|url)$/.test(url.pathname)) return true;
  return url.pathname === "/" && !url.search && displayedUrl.includes("›");
}

/** Google's organic results from a `/serpApi` response. */
export function organicHits(serp: unknown): SearchHit[] {
  const items = isRecord(serp) && Array.isArray(serp.organic) ? serp.organic : [];
  const hits = new Map<string, SearchHit>();
  for (const item of items) {
    if (!isRecord(item)) continue;
    const url = URL.parse(text(item.url));
    if (!url || !/^https?:$/.test(url.protocol)) continue;
    const displayedUrl = text(item.displayedUrl);
    const unresolved = isUnresolved(url, displayedUrl);
    // Several unresolved results of one site share its root URL, so they are told apart by breadcrumb.
    const key = unresolved ? `${url.href} ${displayedUrl}` : url.href;
    if (hits.has(key)) continue;
    const parts = [
      [text(item.date), text(item.description)].filter(Boolean).join(" - "),
      unresolved ? `(Google shows this result as ${displayedUrl}; the URL is only its site.)` : "",
    ];
    const siteName = text(item.source) || url.hostname;
    hits.set(key, {
      title: text(item.title) || url.hostname,
      url: url.href,
      description: parts.filter(Boolean).join(" "),
      siteName,
    });
  }
  return [...hits.values()];
}

export const searchGoogle: SearchFn = async (apiKey, request, options) => {
  const response = await callApi(
    "/serpApi",
    {
      keyword: request.keyword,
      ...(request.country ? { proxy_country: request.country } : {}),
      ...(request.language ? { language: request.language } : {}),
      ...(request.fullUrls ? { full_urls: "true" } : {}),
    },
    apiKey,
    options,
  );
  if (response.status !== 200) {
    throw new ScrapeUnblockerError(
      describeApiError(response.status, response.headers, response.text),
      response.status,
    );
  }
  try {
    return organicHits(JSON.parse(response.text));
  } catch {
    throw new ScrapeUnblockerError("ScrapeUnblocker search returned a response that is not JSON.", 502);
  }
};

export type DomainFilter = { include: string[]; exclude: string[] };

/** The tool call's domain filter, or null when an entry is not a domain. */
export function parseDomainFilter(filter: unknown): DomainFilter | null {
  const domains: DomainFilter = { include: [], exclude: [] };
  if (filter === undefined || filter === null) return domains;
  if (!Array.isArray(filter)) return null;
  for (const entry of filter) {
    const value = text(entry).toLowerCase();
    const domain = value
      .replace(/^-/, "")
      .replace(/^https?:\/\//, "")
      .replace(/\/.*$/, "")
      .replace(/^www\./, "");
    if (!HOSTNAME.test(domain)) return null;
    (value.startsWith("-") ? domains.exclude : domains.include).push(domain);
  }
  return domains;
}

function domainOperators({ include, exclude }: DomainFilter): string[] {
  const sites = include.map((domain) => `site:${domain}`);
  return [
    ...(sites.length > 1 ? [`(${sites.join(" OR ")})`] : sites),
    ...exclude.map((domain) => `-site:${domain}`),
  ];
}

/** Whether a result obeys the filter. Google itself ignores `site:` in some answers. */
export function matchesDomains(url: string, { include, exclude }: DomainFilter): boolean {
  const host = URL.parse(url)?.hostname ?? "";
  const isOn = (domain: string) => host === domain || host.endsWith(`.${domain}`);
  return !exclude.some(isOn) && (include.length === 0 || include.some(isOn));
}

function daysAgo(days: number, now: Date): string {
  return new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10);
}

function isoDate(value: string): string | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value) ? value : undefined;
}

/** The Google query for a tool call, with its date and domain filters as search operators. */
export function buildKeyword(args: Record<string, unknown>, now = new Date()): { keyword: string; domains: DomainFilter } | SearchError {
  const query = text(args.query);
  if (!query) return failure("missing_query", "query must be a non-empty string.");

  const freshness = text(args.freshness).toLowerCase();
  const rawAfter = text(args.date_after);
  const rawBefore = text(args.date_before);
  if (freshness && !FRESHNESS_DAYS[freshness]) {
    return failure("invalid_freshness", "freshness must be day, week, month or year.");
  }
  if (freshness && (rawAfter || rawBefore)) {
    return failure("conflicting_time_filters", "Use either freshness or date_after/date_before, not both.");
  }
  const after = freshness ? daysAgo(FRESHNESS_DAYS[freshness]!, now) : isoDate(rawAfter);
  const before = isoDate(rawBefore);
  if ((rawAfter && !after) || (rawBefore && !before)) {
    return failure("invalid_date", "date_after and date_before must be dates in YYYY-MM-DD format.");
  }
  if (after && before && after > before) {
    return failure("invalid_date_range", "date_after must be before date_before.");
  }

  const domains = parseDomainFilter(args.domain_filter);
  if (!domains) {
    return failure("invalid_domain_filter", "domain_filter must be a list of domains, e.g. [\"example.com\"].");
  }
  return {
    domains,
    keyword: [
      query,
      ...domainOperators(domains),
      ...(after ? [`after:${after}`] : []),
      ...(before ? [`before:${before}`] : []),
    ].join(" "),
  };
}

function resolveCount(...candidates: unknown[]): number {
  const count = candidates.find((value) => typeof value === "number" && Number.isInteger(value) && value >= 1);
  return Math.min((count as number | undefined) ?? DEFAULT_RESULTS, MAX_RESULTS);
}

export async function executeSearch(
  ctx: { config?: OpenClawConfig; searchConfig?: Record<string, unknown> },
  args: Record<string, unknown>,
  signal?: AbortSignal,
  search: SearchFn = searchGoogle,
): Promise<Record<string, unknown>> {
  const apiKey = resolveApiKey(ctx.config, "webSearch");
  // OpenClaw recognises `missing_*_api_key` and tells the agent that search is not set up.
  if (!apiKey) return failure("missing_scrapeunblocker_api_key", missingKeyMessage("web_search"));

  const built = buildKeyword(args);
  if ("error" in built) return built;
  const own = pluginConfig(ctx.config).webSearch;
  const country = parseCountry(args.country ?? own?.country);
  if (country === null) {
    return failure("invalid_country", "country must be a two-letter country code, e.g. US or DE.");
  }
  const language = text(args.language ?? own?.language) || undefined;
  if (language && !LANGUAGE_CODE.test(language)) {
    return failure("invalid_language", "language must be a language code, e.g. en, de or pt-BR.");
  }
  const request: SearchRequest = {
    keyword: built.keyword,
    ...(country ? { country } : {}),
    ...(language ? { language } : {}),
    fullUrls: own?.fullUrls !== false,
  };
  // The cache holds the whole results page, so asking for another count is not a second request.
  const cacheKey = createHash("sha256").update(JSON.stringify([apiKey, request])).digest("hex");
  const ttlMs = cacheTtlMs(ctx.searchConfig?.cacheTtlMinutes);
  const start = Date.now();
  const cached = cache.get(cacheKey, ttlMs);
  let hits = cached;
  if (!hits) {
    try {
      hits = await search(apiKey, request, {
        timeoutSeconds: Math.max(MIN_TIMEOUT_SECONDS, Number(ctx.searchConfig?.timeoutSeconds) || 0),
        ...(signal ? { signal } : {}),
      });
    } catch (error) {
      signal?.throwIfAborted();
      // OpenClaw replaces the text of a thrown error with a generic one, so ours is returned instead.
      if (error instanceof ScrapeUnblockerError) return failure("scrapeunblocker_error", error.message);
      throw error;
    }
    signal?.throwIfAborted();
    cache.set(cacheKey, hits);
  }
  const count = resolveCount(args.count, ctx.searchConfig?.maxResults);
  const matching = hits.filter((hit) => matchesDomains(hit.url, built.domains));
  const results = matching.slice(0, count).map((hit) => ({
    title: wrapWebContent(hit.title, "web_search"),
    url: hit.url,
    description: hit.description ? wrapWebContent(hit.description, "web_search") : "",
    siteName: wrapWebContent(hit.siteName, "web_search"),
  }));
  return {
    query: text(args.query),
    provider: PROVIDER_ID,
    count: results.length,
    tookMs: Date.now() - start,
    externalContent: { untrusted: true, source: "web_search", provider: PROVIDER_ID, wrapped: true },
    results,
    ...(cached ? { cached: true } : {}),
  };
}

export function createScrapeUnblockerWebSearchProvider(): WebSearchProvider {
  return {
    id: PROVIDER_ID,
    label: PROVIDER_LABEL,
    hint: "Google results from any country, with date and domain filters",
    onboardingScopes: ["text-inference"],
    credentialLabel: "ScrapeUnblocker API key",
    envVars: API_KEY_ENV_VARS,
    placeholder: "your-api-key",
    signupUrl: SIGNUP_URL,
    docsUrl: DOCS_URL,
    autoDetectOrder: 75,
    ...credentialFields("webSearch"),
    createTool: (ctx) => ({
      description:
        "Search Google through ScrapeUnblocker. Returns titles, page URLs and snippets. Supports country, language, freshness or date range, and domain filters.",
      parameters: SearchSchema,
      execute: async (args, context) => {
        context?.signal?.throwIfAborted();
        return await executeSearch(ctx, args, context?.signal);
      },
    }),
  };
}
