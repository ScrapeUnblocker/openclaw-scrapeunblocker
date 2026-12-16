import assert from "node:assert/strict";
import { test } from "node:test";
import { ScrapeUnblockerError } from "../src/client.js";
import { buildKeyword, executeSearch, organicHits, type SearchFn, type SearchRequest } from "../src/search-provider.js";

const config = (webSearch: Record<string, unknown> = {}) =>
  ({ plugins: { entries: { scrapeunblocker: { config: { webSearch: { apiKey: "key-1", ...webSearch } } } } } }) as never;
const hit = (n: number) => ({ title: `Title ${n}`, url: `https://site${n}.com/a`, description: "text", siteName: "Site" });

test("organic results keep the page URL, date and site name", () => {
  const [first, ...rest] = organicHits({
    organic: [
      { title: "A", url: "https://a.com/page", description: "About A", date: "5 days ago", source: "A Inc" },
      { title: "A again", url: "https://a.com/page" },
      { title: "Bad", url: "javascript:alert(1)" },
      { url: null },
    ],
  });
  assert.deepEqual(first, {
    title: "A",
    url: "https://a.com/page",
    description: "5 days ago - About A",
    siteName: "A Inc",
  });
  assert.equal(rest.length, 0);
});

test("results whose page Google has not given out say so and are all kept", () => {
  const hits = organicHits({
    organic: [
      { title: "One", url: "https://github.com/", displayedUrl: "https://github.com › topics › one" },
      { title: "Two", url: "https://github.com/", displayedUrl: "https://github.com › topics › two" },
      { title: "Home", url: "https://example.com/", displayedUrl: "https://example.com" },
    ],
  });
  assert.equal(hits.length, 3);
  assert.match(hits[1]!.description, /topics › two; the URL is only its site/);
  assert.equal(hits[2]!.description, "");
});

test("a response without results is an empty list", () => {
  assert.deepEqual(organicHits({ organic: [] }), []);
  assert.deepEqual(organicHits(null), []);
});

test("filters become Google operators", () => {
  const now = new Date("2026-12-16T10:00:00Z");
  const keyword = (args: Record<string, unknown>) => {
    const built = buildKeyword({ query: "cats", ...args }, now);
    return "keyword" in built ? { keyword: built.keyword } : built;
  };
  assert.deepEqual(keyword({}), { keyword: "cats" });
  assert.deepEqual(keyword({ freshness: "week" }), { keyword: "cats after:2026-12-09" });
  assert.deepEqual(keyword({ date_after: "2026-01-01", date_before: "2026-02-01" }), {
    keyword: "cats after:2026-01-01 before:2026-02-01",
  });
  assert.deepEqual(keyword({ domain_filter: ["a.com", "https://b.org/x", "-c.net"] }), {
    keyword: "cats (site:a.com OR site:b.org) -site:c.net",
  });
});

test("results outside the domain filter are dropped, since Google sometimes ignores it", async () => {
  const urls = ["https://docs.a.com/x", "https://a.com/y", "https://nota.com/z", "https://old.a.com/w"];
  const search: SearchFn = async () => urls.map((url) => ({ ...hit(1), url }));
  const args = { query: "domains", domain_filter: ["www.a.com", "-old.a.com"] };
  const result = await executeSearch({ config: config() }, args, undefined, search);
  assert.deepEqual((result.results as { url: string }[]).map(({ url }) => url), urls.slice(0, 2));
  assert.equal(result.count, 2);
});

test("bad filters are refused before anything is sent", () => {
  const error = (args: Record<string, unknown>) => (buildKeyword({ query: "cats", ...args }) as { error: string }).error;
  assert.equal(error({ query: " " }), "missing_query");
  assert.equal(error({ freshness: "decade" }), "invalid_freshness");
  assert.equal(error({ freshness: "day", date_after: "2026-01-01" }), "conflicting_time_filters");
  assert.equal(error({ date_after: "2026-02-31" }), "invalid_date");
  assert.equal(error({ date_after: "2026-02-01", date_before: "2026-01-01" }), "invalid_date_range");
  assert.equal(error({ domain_filter: ["not a domain"] }), "invalid_domain_filter");
});

test("settings are defaults and call arguments win", async () => {
  const sent: SearchRequest[] = [];
  const search: SearchFn = async (_key, request) => (sent.push(request), [hit(1)]);
  const settings = { country: "de", language: "de", fullUrls: false };
  await executeSearch({ config: config(settings) }, { query: "defaults" }, undefined, search);
  await executeSearch({ config: config() }, { query: "args", country: "UK", language: "en" }, undefined, search);
  assert.deepEqual(sent, [
    { keyword: "defaults", country: "DE", language: "de", fullUrls: false },
    { keyword: "args", country: "GB", language: "en", fullUrls: true },
  ]);
});

test("a repeated search comes from the cache, whatever the count", async () => {
  let calls = 0;
  const search: SearchFn = async () => (calls++, [1, 2, 3, 4, 5, 6, 7].map(hit));
  const first = await executeSearch({ config: config() }, { query: "cached", count: 2 }, undefined, search);
  const second = await executeSearch({ config: config() }, { query: "cached", count: 7 }, undefined, search);
  assert.equal(first.count, 2);
  assert.equal(second.count, 7);
  assert.equal(second.cached, true);
  assert.equal(calls, 1);
  await executeSearch({ config: config(), searchConfig: { cacheTtlMinutes: 0 } }, { query: "cached" }, undefined, search);
  assert.equal(calls, 2);
});

test("an API error reaches the agent as text and is not cached", async () => {
  const fail: SearchFn = async () => {
    throw new ScrapeUnblockerError("plan limit reached", 402);
  };
  const failed = await executeSearch({ config: config() }, { query: "error" }, undefined, fail);
  assert.equal(failed.message, "plan limit reached");
  const worked = await executeSearch({ config: config() }, { query: "error" }, undefined, async () => [hit(1)]);
  assert.equal(worked.count, 1);
});

test("without a key nothing is sent and the agent learns how to get one", async () => {
  delete process.env.SCRAPEUNBLOCKER_API_KEY;
  delete process.env.SCRAPEUNBLOCKER_KEY;
  const search: SearchFn = async () => assert.fail("must not be called");
  const result = await executeSearch({}, { query: "x" }, undefined, search);
  assert.equal(result.error, "missing_scrapeunblocker_api_key");
  assert.match(String(result.message), /agents\.scrapeunblocker\.com/);
});
