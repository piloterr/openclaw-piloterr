import { definePluginEntry, type AnyAgentTool } from "openclaw/plugin-sdk/plugin-entry";
import {
  resolveSearchCacheTtlMs,
  resolveSearchTimeoutSeconds,
} from "openclaw/plugin-sdk/provider-web-search";
import {
  DOCS_URL,
  PLUGIN_ID,
  missingKeyMessage,
  readOptionalBoolean,
  readOptionalInteger,
  readOptionalString,
  resolveApiKey,
  resolveScopeConfig,
} from "./client.js";
import {
  ENGINES,
  EXTRACT_MODES,
  createPiloterrWebFetchProvider,
  parseEngine,
  parseExtractMode,
  runPiloterrScrape,
} from "./fetch.js";
import {
  FRESHNESS_VALUES,
  SEARCH_TYPES,
  createPiloterrWebSearchProvider,
  parseFreshness,
  parseSearchType,
  runPiloterrSearch,
} from "./search.js";

// Plain JSON Schema: no runtime schema library, so the plugin has no dependencies.
const str = (description: string) => ({ type: "string", description });
const int = (description: string, minimum: number, maximum?: number) => ({
  type: "integer",
  description,
  minimum,
  ...(maximum !== undefined ? { maximum } : {}),
});
const bool = (description: string) => ({ type: "boolean", description });
const oneOf = (values: readonly string[], description: string) => ({
  type: "string",
  enum: [...values],
  description,
});

const PiloterrSearchSchema = {
  type: "object",
  properties: {
    query: str("Google search query. Operators such as site: and quotes work."),
    type: oneOf(SEARCH_TYPES, 'Result type: "web" (default) or "news".'),
    count: int(
      "Number of results to return, 1-100. Google returns about 10 per page; use page for more.",
      1,
      100,
    ),
    page: int("Result page, starting at 1.", 1, 10),
    country: str("Two-letter country code to search from, for example 'us' or 'fr'."),
    language: str("Language code, optionally with a region, for example 'en' or 'en-gb'."),
    location: str("City or region to search from, for example 'Paris, France'."),
    freshness: oneOf(
      FRESHNESS_VALUES,
      "Web results only: limit to the last hour, day, week, month or year.",
    ),
  },
  required: ["query"],
  additionalProperties: false,
};

const PiloterrScrapeSchema = {
  type: "object",
  properties: {
    url: str("Public http(s) URL of the page to read."),
    engine: oneOf(
      ENGINES,
      'Fetch engine: "crawler" (default, plain HTTP, 1 credit), "rendering" (headless browser for JavaScript pages, 2 credits) or "webunlocker" (anti-bot protected sites on Piloterr\'s allowed list, 3 credits).',
    ),
    extractMode: oneOf(
      EXTRACT_MODES,
      'Output format: "markdown" (default), "text" or "html" (the page source).',
    ),
    onlyMainContent: bool(
      "Keep only the <main> or <article> content when the page has one. Default: true.",
    ),
    maxChars: int("Maximum characters to return. Default: 50000.", 100),
    waitSeconds: int("Rendering engine only: seconds to wait after the page loads, 0-30.", 0, 30),
    waitFor: str("Rendering engine only: CSS or XPath selector to wait for."),
    blockAds: bool("Rendering engine only: block ad requests while rendering."),
    timeoutSeconds: int("Request timeout in seconds.", 5, 300),
  },
  required: ["url"],
  additionalProperties: false,
};

function jsonResult(payload: Record<string, unknown>) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(payload) }],
    details: payload,
  };
}

export default definePluginEntry({
  id: PLUGIN_ID,
  name: "Piloterr",
  description: "Google search and web page fetching through the Piloterr web scraping API.",
  register(api) {
    api.registerWebSearchProvider(createPiloterrWebSearchProvider());
    api.registerWebFetchProvider(createPiloterrWebFetchProvider());

    api.registerTool({
      name: "piloterr_search",
      label: "Piloterr Search",
      resultContentSource: "network" as const,
      description:
        "Search Google or Google News through Piloterr. Supports country, language, location, page and time filters. Returns titles, URLs, snippets and dates.",
      parameters: PiloterrSearchSchema,
      execute: async (_toolCallId: string, rawParams: Record<string, unknown>, signal?: AbortSignal) => {
        signal?.throwIfAborted();
        const apiKey = resolveApiKey(api.config, "webSearch");
        if (!apiKey) {
          return jsonResult({
            error: "missing_piloterr_api_key",
            message: missingKeyMessage("piloterr_search"),
            docs: DOCS_URL,
          });
        }
        const defaults = resolveScopeConfig(api.config, "webSearch");
        const searchConfig = (
          api.config as { tools?: { web?: { search?: Record<string, unknown> } } } | undefined
        )?.tools?.web?.search;
        const fallback = (name: string) =>
          typeof defaults?.[name] === "string" ? (defaults[name] as string) : undefined;
        return jsonResult(
          await runPiloterrSearch({
            apiKey,
            query: readOptionalString(rawParams, "query") ?? "",
            type: parseSearchType(readOptionalString(rawParams, "type")),
            count: readOptionalInteger(rawParams, "count", { min: 1, max: 100 }) ?? 10,
            page: readOptionalInteger(rawParams, "page", { min: 1, max: 10 }),
            country: readOptionalString(rawParams, "country") ?? fallback("country"),
            language: readOptionalString(rawParams, "language") ?? fallback("language"),
            location: readOptionalString(rawParams, "location") ?? fallback("location"),
            freshness: parseFreshness(readOptionalString(rawParams, "freshness")),
            timeoutSeconds: resolveSearchTimeoutSeconds(searchConfig),
            cacheTtlMs: resolveSearchCacheTtlMs(searchConfig),
            ...(signal ? { signal } : {}),
          }),
        );
      },
    } as AnyAgentTool);

    api.registerTool({
      name: "piloterr_scrape",
      label: "Piloterr Scrape",
      resultContentSource: "network" as const,
      description:
        "Read a web page through Piloterr. Use engine rendering for JavaScript-heavy pages and webunlocker for anti-bot protected pages where a plain fetch fails.",
      parameters: PiloterrScrapeSchema,
      execute: async (_toolCallId: string, rawParams: Record<string, unknown>, signal?: AbortSignal) => {
        signal?.throwIfAborted();
        return jsonResult(
          await runPiloterrScrape({
            cfg: api.config,
            url: readOptionalString(rawParams, "url") ?? "",
            engine: parseEngine(
              rawParams.engine,
              parseEngine(resolveScopeConfig(api.config, "webFetch")?.engine),
            ),
            extractMode: parseExtractMode(rawParams.extractMode),
            onlyMainContent: readOptionalBoolean(rawParams, "onlyMainContent"),
            maxChars: readOptionalInteger(rawParams, "maxChars", { min: 100, max: 1_000_000 }),
            waitSeconds: readOptionalInteger(rawParams, "waitSeconds", { min: 0, max: 30 }),
            waitFor: readOptionalString(rawParams, "waitFor"),
            blockAds: readOptionalBoolean(rawParams, "blockAds"),
            timeoutSeconds: readOptionalInteger(rawParams, "timeoutSeconds", { min: 5, max: 300 }),
            ...(signal ? { signal } : {}),
          }),
        );
      },
    } as AnyAgentTool);
  },
});
