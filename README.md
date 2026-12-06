# Piloterr for OpenClaw

[Piloterr](https://www.piloterr.com) is a web scraping API. This plugin gives OpenClaw agents Google results and the content of web pages, fetched on Piloterr's infrastructure, including pages that need JavaScript or sit behind anti-bot protection.

**Publisher:** piloterr · **Source:** https://github.com/piloterr/openclaw-piloterr · **Contact:** contact@piloterr.com

## What it adds

| Kind | Id | What it does |
| --- | --- | --- |
| `web_search` provider | `piloterr` | Google organic results (title, URL, snippet) for OpenClaw's built-in `web_search` tool, with country, language and time filters. |
| `web_fetch` provider | `piloterr` | Reads pages for OpenClaw's built-in `web_fetch` tool and returns Markdown or text. |
| Tool | `piloterr_search` | Google Search or Google News with country, language, location, page and time filters. |
| Tool | `piloterr_scrape` | Reads a page with a chosen engine: `crawler` (plain HTTP), `rendering` (headless browser, with wait and ad blocking options) or `webunlocker` (anti-bot protected sites on Piloterr's allowed list). Returns Markdown, text or the page HTML. |

Page content and search snippets are marked as untrusted external content before they reach the model. Private and internal hosts (localhost, private IP ranges) are refused before any request is made.

## Install

```bash
openclaw plugins install @piloterr/openclaw-piloterr
```

Requires OpenClaw 2026.12.3 or later.

## Setup

1. Create an account and copy your API key at [app.piloterr.com](https://app.piloterr.com).
2. Give OpenClaw the key, either as an environment variable for the Gateway:

   ```bash
   export PILOTERR_API_KEY="your-piloterr-api-key"
   ```

   or in the plugin config (a SecretRef such as `{ "source": "env", "id": "PILOTERR_API_KEY" }` also works):

   ```json5
   {
     plugins: {
       entries: {
         piloterr: {
           enabled: true,
           config: {
             webSearch: { apiKey: "your-piloterr-api-key", country: "us", language: "en" },
             webFetch: { engine: "crawler" },
           },
         },
       },
     },
   }
   ```

   One key serves both search and fetch: each scope falls back to the other, then to `PILOTERR_API_KEY`.

3. Optional: make Piloterr the provider behind the built-in tools.

   ```json5
   {
     tools: {
       web: {
         search: { provider: "piloterr" },
         fetch: { provider: "piloterr" },
       },
     },
   }
   ```

   `openclaw configure --section web` offers the same choice interactively.

## Configuration

| Key | Default | Meaning |
| --- | --- | --- |
| `webSearch.apiKey` | none | Piloterr API key for search. |
| `webSearch.country` | Google's default | Two-letter country code searches run from, for example `us` or `fr`. |
| `webSearch.language` | Google's default | Language code, for example `en` or `fr`. |
| `webSearch.location` | none | City or region searches run from, for example `Paris, France`. |
| `webFetch.apiKey` | none | Piloterr API key for page fetching. |
| `webFetch.engine` | `crawler` | Engine for `web_fetch`: `crawler`, `rendering` or `webunlocker`. |
| `webFetch.onlyMainContent` | `true` | Keep only the `<main>` or `<article>` element when the page has one. |
| `webFetch.timeoutSeconds` | 60 / 90 / 120 | Timeout for one fetch; the default depends on the engine. |

`web_search` also honors OpenClaw's `tools.web.search.maxResults`, `timeoutSeconds` and `cacheTtlMinutes`. Repeated searches within the cache window cost no credits.

## Credits

Every call uses Piloterr credits: 1 per Google search, 1 per crawler fetch, 2 per rendering fetch and 3 per web unlocker fetch. See [docs.piloterr.com](https://docs.piloterr.com) for plans and limits. Errors such as an invalid key, missing credits or a rate limit come back as a readable message, and the API key never appears in it.

## Privacy

Search queries and page URLs are sent to `api.piloterr.com` with your API key in the `x-api-key` header. Nothing else leaves the Gateway. See [piloterr.com](https://www.piloterr.com) for Piloterr's privacy policy.

## Development

```bash
npm install
npm run typecheck
npm run build
npm test
```

Tests mock `fetch` and never call the live API. `npm run build` writes `dist/`, which the package entry (`openclaw.extensions`) points at.

Publish to ClawHub from a clean, built checkout:

```bash
npx clawhub package validate .
npx clawhub package publish . --family code-plugin --owner piloterr --dry-run
npx clawhub package publish . --family code-plugin --owner piloterr
```

## License

MIT
