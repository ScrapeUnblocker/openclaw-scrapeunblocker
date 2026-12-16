import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beforeEach, test } from "node:test";
import { publicUrl, run as read } from "../skills/scrapeunblocker-web-search/scripts/read.mjs";
import { buildQuery, formatResults, run as search } from "../skills/scrapeunblocker-web-search/scripts/search.mjs";

const respond = (body, init = {}) => async (url, options) => {
  respond.last = { url: new URL(url), options };
  return new Response(body, init);
};
const markdown = { headers: { "content-type": "text/markdown; charset=utf-8" } };

beforeEach(() => {
  process.env.SCRAPEUNBLOCKER_API_KEY = "key-1";
});

test("the skill's version is the package's", () => {
  const { version } = JSON.parse(readFileSync("package.json", "utf8"));
  const dir = "skills/scrapeunblocker-web-search";
  assert.match(readFileSync(`${dir}/SKILL.md`, "utf8"), new RegExp(`^version: ${version}$`, "m"));
  assert.match(readFileSync(`${dir}/scripts/api.mjs`, "utf8"), new RegExp(`VERSION = "${version}"`));
});

test("options become Google operators", () => {
  const now = new Date("2026-12-16T10:00:00Z");
  assert.equal(buildQuery("cats", { freshness: "day", site: "a.com,www.b.org,-c.net" }, now),
    "cats (site:a.com OR site:b.org) -site:c.net after:2026-12-15");
  assert.equal(buildQuery("cats", { after: "2026-01-01", before: "2026-02-01" }), "cats after:2026-01-01 before:2026-02-01");
  assert.throws(() => buildQuery("cats", { freshness: "day", after: "2026-01-01" }), /not both/);
  assert.throws(() => buildQuery("cats", { after: "2026-02-31" }), /must be a date/);
  assert.throws(() => buildQuery("cats", { site: "a b" }), /takes domains/);
});

test("results are printed short and off-site ones dropped", () => {
  const organic = [
    { title: "A", url: "https://a.com/x", date: "5 days ago", description: "About A" },
    { title: "Z", url: "https://z.com/" },
    { title: "B", url: "https://docs.a.com/y" },
  ];
  assert.equal(formatResults({ organic }, 5, "a.com"),
    "1. A\n   https://a.com/x\n   5 days ago - About A\n\n2. B\n   https://docs.a.com/y");
  assert.equal(formatResults({ organic: [] }, 5), "No results.");
});

test("search sends the key in a header and asks for page URLs", async () => {
  await search(["cats", "--country", "uk", "--language", "en"], { fetchImpl: respond('{"organic":[]}') });
  const { url, options } = respond.last;
  assert.deepEqual(Object.fromEntries(url.searchParams), { keyword: "cats", full_urls: "true", proxy_country: "GB", language: "en" });
  assert.equal(options.headers["X-ScrapeUnblocker-Key"], "key-1");
  assert.ok(!url.href.includes("key-1"));
});

test("read prints Markdown, cuts long pages and explains failures", async () => {
  const url = "https://example.com/a";
  assert.equal(await read([url], { fetchImpl: respond("# Hi", markdown) }), "# Hi");
  assert.match(await read([url, "--max-chars", "3"], { fetchImpl: respond("abcdef", markdown) }), /^abc\n\n\[Cut at 3 of 6/);
  await read([url, "--fields"], { fetchImpl: respond("{}", { headers: { "content-type": "application/json" } }) });
  assert.equal(respond.last.url.searchParams.get("parsed_data"), "true");
  const gone = respond("gone", { status: 404, headers: { "x-origin-status": "404" } });
  await assert.rejects(read([url], { fetchImpl: gone }), /HTTP 404 from the site itself/);
  await assert.rejects(read([url], { fetchImpl: respond("%PDF", { headers: { "content-type": "application/pdf" } }) }), /is a file/);
  await assert.rejects(read([url], { fetchImpl: respond("", { status: 403 }) }), /not billed/);
});

test("a full plan is retried once", async () => {
  const answers = [new Response("", { status: 429 }), new Response("ok", markdown)];
  assert.equal(await read(["https://example.com"], { fetchImpl: async () => answers.shift(), retryDelayMs: 1 }), "ok");
});

test("only public websites are read", () => {
  assert.equal(publicUrl("https://example.com"), "https://example.com/");
  for (const bad of ["http://localhost:3000", "http://10.0.0.1/", "http://[::1]/", "http://nas.local/", "file:///etc/passwd", ""]) {
    assert.throws(() => publicUrl(bad), bad);
  }
});

test("without a key the user learns how to get one", async () => {
  delete process.env.SCRAPEUNBLOCKER_API_KEY;
  delete process.env.SCRAPEUNBLOCKER_KEY;
  await assert.rejects(search(["cats"], { fetchImpl: () => assert.fail("sent") }), /Sign up free/);
});
