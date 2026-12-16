import assert from "node:assert/strict";
import { test } from "node:test";
import type { ApiResponse } from "../src/client.js";
import { executeFetch, targetProblem, wantedUrl, type PageFn } from "../src/fetch-provider.js";
import { markdownToText } from "../src/markdown.js";

const config = (webFetch: Record<string, unknown> = {}, webSearch: Record<string, unknown> = {}) =>
  ({ plugins: { entries: { scrapeunblocker: { config: { webFetch, webSearch } } } } }) as never;
const page = (text: string, status = 200, headers: Record<string, string> = {}): ApiResponse => ({
  status,
  text,
  headers: new Headers(headers),
});
const url = "https://example.com/a";

test("a page comes back as Markdown with its title and final URL", async () => {
  const result = await executeFetch(config({ apiKey: "k" }), { url }, { sourceMaxChars: 1000 }, async () =>
    page("# [Hello](https://example.com/)\n\nText", 200, { "x-destination-url": "https://www.example.com/a" }),
  );
  assert.equal(result.text, "# [Hello](https://example.com/)\n\nText");
  assert.equal(result.title, "Hello");
  assert.equal(result.finalUrl, "https://www.example.com/a");
  assert.equal(result.truncated, false);
});

test("the search key and the settings are used", async () => {
  const sent: unknown[] = [];
  const fetchPage: PageFn = async (key, params) => (sent.push([key, params]), page("text"));
  await executeFetch(config({ country: "de", mainContentOnly: false }, { apiKey: "search-key" }), { url }, {}, fetchPage);
  assert.deepEqual(sent, [
    ["search-key", { url, markdown: "true", main_content_only: "false", proxy_country: "DE" }],
  ]);
});

test("called directly, the text is wrapped as untrusted and cut to maxChars", async () => {
  const result = await executeFetch(config({ apiKey: "k" }), { url, maxChars: 100 }, {}, async () => page("x".repeat(500)));
  assert.equal(result.truncated, true);
  assert.match(String(result.text), /EXTERNAL_UNTRUSTED_CONTENT/);
});

test("every failure is thrown, so it is never read as an empty page", async () => {
  const run = (response: ApiResponse, key = "k") => executeFetch(config({ apiKey: key }), { url }, {}, async () => response);
  await assert.rejects(run(page("<gone>", 404, { "x-origin-status": "404" })), /answered HTTP 404/);
  await assert.rejects(run(page("gone", 200, { "x-origin-status": "410" })), /answered HTTP 410/);
  await assert.rejects(run(page("", 403)), /not billed/);
  await assert.rejects(run(page("  \n")), /no content/);
  await assert.rejects(run(page("%PDF-1.4", 200, { "content-type": "application/pdf" })), /is a file \(application\/pdf\)/);
  delete process.env.SCRAPEUNBLOCKER_API_KEY;
  delete process.env.SCRAPEUNBLOCKER_KEY;
  await assert.rejects(run(page("x"), ""), /needs a ScrapeUnblocker API key/);
});

test("private addresses and other schemes are never sent", async () => {
  for (const bad of ["http://localhost/", "http://127.0.0.1/", "http://192.168.1.1/a", "file:///etc/passwd", "nope"]) {
    assert.ok(targetProblem(bad), bad);
    await assert.rejects(executeFetch(config({ apiKey: "k" }), { url: bad }, {}, async () => assert.fail("sent")));
  }
  assert.equal(targetProblem(url), undefined);
});

test("a block page's address is turned back into the page that was asked for", () => {
  const blocked = (path: string) => `https://www.walmart.com/blocked?url=${Buffer.from(path).toString("base64")}&uuid=1`;
  assert.equal(wantedUrl(blocked("/search?q=lamp")), "https://www.walmart.com/search?q=lamp");
  for (const same of ["https://www.walmart.com/ip/1", "https://example.com/blocked?url=L2E=", blocked("//evil.example/x")]) {
    assert.equal(wantedUrl(same), same);
  }
});

test("text mode drops the markup and keeps code", () => {
  const markdown = "# Title\n\nA **bold** [link](https://a.com/x) and ![image](i.png).\n\n```js\nconst a = **b**;\n```\n\n> quote";
  assert.equal(markdownToText(markdown), "Title\n\nA bold link and image.\n\nconst a = **b**;\n\nquote");
});
