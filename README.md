# ScrapeUnblocker for OpenClaw

Web search and page reading for [OpenClaw](https://openclaw.ai), backed by the
[ScrapeUnblocker](https://www.scrapeunblocker.com/?utm_source=openclaw&utm_medium=integration&utm_campaign=openclaw-plugin) API:

- **`web_search`**: Google results with real page URLs, from the country and in the language you choose,
  with date and domain filters.
- **`web_fetch`**: any public page as clean Markdown. Pages are loaded in a real browser, so
  JavaScript-heavy sites and sites that answer plain HTTP clients with `403` or `429` come back with
  their content.

Your agents keep calling the same two tools. Failed requests are free: a page that could not be loaded, a
timeout or an error on our side is not billed.

There are two ways to use it. Pick one:

| | Use it when |
|---|---|
| **[Plugin](#plugin)** | You want it behind OpenClaw's own `web_search` and `web_fetch` |
| **[Skill](#skill)** | You want two extra commands for the agent and your current search provider left alone |

## Plugin

```bash
openclaw plugins install clawhub:@scrapeunblocker/openclaw-scrapeunblocker
```

Get an API key: [sign up free](https://www.scrapeunblocker.com/?utm_source=openclaw&utm_medium=integration&utm_campaign=openclaw-plugin)
(500 requests to start). Then choose ScrapeUnblocker and paste the key:

```bash
openclaw configure --section web
```

or set it yourself:

```bash
openclaw config set plugins.entries.scrapeunblocker.config.webSearch.apiKey "your-key"
openclaw config set tools.web.search.provider scrapeunblocker
openclaw config set tools.web.fetch.provider scrapeunblocker
```

The key can also come from the `SCRAPEUNBLOCKER_API_KEY` environment variable of the Gateway. One key
serves both tools.

Check that it works:

```bash
openclaw infer web search --query "best espresso grinder" --json
openclaw infer web fetch --url https://www.g2.com/products/haproxy/reviews --json
```

Requires OpenClaw 2026.9.1 or later.

### When web_fetch uses ScrapeUnblocker

OpenClaw first loads a page itself, for free, and asks the provider only when that fails: the site
answers with an error such as `403`, or the page needs JavaScript. To send every page through
ScrapeUnblocker, turn that first step off:

```bash
openclaw config set tools.web.fetch.readability false
```

In sandboxed sessions OpenClaw allows only its own fetch providers; `web_search` works there as usual.

### Settings

All under `plugins.entries.scrapeunblocker.config`:

| Setting | Default | What it does |
|---|---|---|
| `webSearch.apiKey` | `SCRAPEUNBLOCKER_API_KEY` | API key, as a string or a SecretRef |
| `webSearch.country` | any | Two-letter country code to search from, e.g. `DE`. A country given in the call wins |
| `webSearch.language` | `en` | Language of the results, e.g. `de`. A language given in the call wins |
| `webSearch.fullUrls` | `true` | Wait until Google gives out every result's page URL. When off, some results carry their site's home page instead |
| `webFetch.apiKey` | the search key | A separate key for reading pages |
| `webFetch.country` | any | Country to load pages from, for local prices and availability |
| `webFetch.mainContentOnly` | `true` | Leave out navigation, header, footer and sidebars |
| `webFetch.timeoutSeconds` | `120` | How long one page may take, 10-300 |

### Search filters

The agent can pass these to `web_search`: `count` (1-10), `country`, `language`, `freshness` (`day`,
`week`, `month`, `year`), `date_after`, `date_before` and `domain_filter` (`["example.com"]`, or
`["-example.com"]` to leave a site out).

A search is one request and a page is one request. The same search repeated within 15 minutes comes from a
local cache (`tools.web.search.cacheTtlMinutes`).

## Skill

```bash
openclaw skills install @scrapeunblocker/scrapeunblocker-web-search
```

It adds two commands, `search` and `read`, that need only Node and a `SCRAPEUNBLOCKER_API_KEY`. Besides
Markdown, `read --fields` returns a product, listing or article page as structured JSON, and
`search --json` returns everything Google showed: ads, the AI overview, questions, news, videos and
shopping results. See [SKILL.md](skills/scrapeunblocker-web-search/SKILL.md).

## What is sent where

- Search queries and the URLs to read go to `api.scrapeunblocker.com` with your API key. ScrapeUnblocker
  loads the pages from its own servers.
- Requests carry a `User-Agent` naming this package and the Node version, so we can count calls per
  integration.
- Private and internal addresses are refused before anything is sent. ScrapeUnblocker does not load login
  pages, payment pages or government sites.
- No telemetry, no files written unless you ask (`--out`), no background processes.

## Development

```bash
npm ci --ignore-scripts
npm run check && npm test
npm pack                     # then: openclaw plugins install ./openclaw-scrapeunblocker-*.tgz --force
```

## Links

- [ScrapeUnblocker](https://www.scrapeunblocker.com/?utm_source=openclaw&utm_medium=integration&utm_campaign=openclaw-plugin)
  and [pricing](https://www.scrapeunblocker.com/pricing?utm_source=openclaw&utm_medium=integration&utm_campaign=openclaw-plugin)
- [API docs](https://docs.scrapeunblocker.com/?utm_source=openclaw&utm_medium=integration&utm_campaign=openclaw-plugin)
- [Issues](https://github.com/ScrapeUnblocker/openclaw-scrapeunblocker/issues)

MIT License. The skill is published on ClawHub under MIT-0, like every skill there.
