import { createHash } from "node:crypto";
import type { OpenClawConfig, OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";
import {
  buildSearchCacheKey,
  externalContentStamp,
  readCachedSearchPayload,
  resolveSearchCacheTtlMs,
  resolveSearchTimeoutSeconds,
  resolveSiteName,
  writeCachedSearchPayload,
} from "openclaw/plugin-sdk/provider-web-search";
import {
  createWebSearchProviderContractFields,
  enablePluginInConfig,
  WEB_SEARCH_QUERY_COUNT_PROPERTIES,
} from "openclaw/plugin-sdk/provider-web-search-contract";
import { wrapWebContent } from "openclaw/plugin-sdk/security-runtime";
import {
  API_KEY_ENV_VAR,
  DOCS_URL,
  PLUGIN_ID,
  PiloterrError,
  SIGNUP_URL,
  credentialPath,
  missingKeyMessage,
  piloterrGet,
  readOptionalInteger,
  readOptionalString,
  resolveApiKey,
  resolveScopeConfig,
} from "./client.js";

export type WebSearchProviderPlugin = Parameters<OpenClawPluginApi["registerWebSearchProvider"]>[0];
type WebSearchToolDefinition = NonNullable<ReturnType<WebSearchProviderPlugin["createTool"]>>;

export const SEARCH_TYPES = ["web", "news"] as const;
export type SearchType = (typeof SEARCH_TYPES)[number];
export const FRESHNESS_VALUES = ["hour", "day", "week", "month", "year"] as const;
export type Freshness = (typeof FRESHNESS_VALUES)[number];

const FRESHNESS_TO_TBS: Record<Freshness, string> = {
  hour: "qdr:h",
  day: "qdr:d",
  week: "qdr:w",
  month: "qdr:m",
  year: "qdr:y",
};
const SEARCH_PATHS: Record<SearchType, string> = {
  web: "/v2/google/search",
  news: "/v2/google/news",
};
const DEFAULT_COUNT = 5;
const MAX_COUNT = 100;
const MAX_URL_CHARS = 2_048;
const MAX_TEXT_CHARS = 1_000;
const PROVIDER_CREDENTIAL_PATH = credentialPath("webSearch");

export type PiloterrSearchParams = {
  apiKey: string;
  query: string;
  type?: SearchType;
  count?: number;
  page?: number;
  country?: string;
  language?: string;
  location?: string;
  freshness?: Freshness;
  timeoutSeconds: number;
  cacheTtlMs: number;
  signal?: AbortSignal;
};

export type PiloterrSearchResult = {
  title: string;
  url: string;
  description: string;
  position?: number;
  date?: string;
  source?: string;
  siteName?: string;
};

function normalizeResultUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > MAX_URL_CHARS) {
    return undefined;
  }
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : undefined;
  } catch {
    return undefined;
  }
}

function shortText(value: unknown, max = MAX_TEXT_CHARS): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

export function parseFreshness(value: string | undefined): Freshness | undefined {
  if (!value) {
    return undefined;
  }
  const normalized = value.trim().toLowerCase();
  if ((FRESHNESS_VALUES as readonly string[]).includes(normalized)) {
    return normalized as Freshness;
  }
  throw new PiloterrError(`freshness must be one of: ${FRESHNESS_VALUES.join(", ")}.`);
}

export function parseSearchType(value: string | undefined): SearchType {
  if (!value) {
    return "web";
  }
  const normalized = value.trim().toLowerCase();
  if ((SEARCH_TYPES as readonly string[]).includes(normalized)) {
    return normalized as SearchType;
  }
  throw new PiloterrError(`type must be one of: ${SEARCH_TYPES.join(", ")}.`);
}

/** Google results through Piloterr, normalized to the OpenClaw web_search payload shape. */
export async function runPiloterrSearch(params: PiloterrSearchParams): Promise<Record<string, unknown>> {
  params.signal?.throwIfAborted();
  const query = params.query.trim();
  if (!query) {
    throw new PiloterrError("query must not be empty.");
  }
  const type = params.type ?? "web";
  const count = Math.min(MAX_COUNT, Math.max(1, Math.floor(params.count ?? DEFAULT_COUNT)));
  const country = params.country?.trim().toLowerCase() || undefined;
  const language = params.language?.trim() || undefined;
  const location = params.location?.trim() || undefined;
  const page = params.page && params.page > 1 ? Math.floor(params.page) : undefined;
  const tbs = type === "web" && params.freshness ? FRESHNESS_TO_TBS[params.freshness] : undefined;

  const cacheKey = buildSearchCacheKey([
    PLUGIN_ID,
    createHash("sha256").update(params.apiKey).digest("hex"),
    type,
    query,
    count,
    page,
    country,
    language,
    location,
    tbs,
  ]);
  const cached = readCachedSearchPayload(cacheKey, params.cacheTtlMs);
  if (cached) {
    return cached;
  }

  const start = Date.now();
  const body = await piloterrGet({
    apiKey: params.apiKey,
    path: SEARCH_PATHS[type],
    params: {
      query,
      gl: country,
      hl: language,
      location,
      page,
      tbs,
      num: count > 10 ? count : undefined,
    },
    timeoutSeconds: params.timeoutSeconds,
    signal: params.signal,
  });
  params.signal?.throwIfAborted();
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new PiloterrError("Piloterr returned an unexpected search response.");
  }
  const rows = (body as { organic_results?: unknown }).organic_results;
  const results: PiloterrSearchResult[] = [];
  if (Array.isArray(rows)) {
    for (const row of rows) {
      if (results.length >= count) {
        break;
      }
      if (!row || typeof row !== "object") {
        continue;
      }
      const entry = row as Record<string, unknown>;
      const url = normalizeResultUrl(entry.link);
      if (!url) {
        continue;
      }
      const title = shortText(entry.title);
      const description = shortText(entry.snippet);
      const date = shortText(entry.date, 64);
      const source = shortText(entry.source, 120);
      results.push({
        title: title ? wrapWebContent(title, "web_search") : "",
        url,
        description: description ? wrapWebContent(description, "web_search") : "",
        ...(typeof entry.position === "number" ? { position: entry.position } : {}),
        ...(date ? { date: wrapWebContent(date, "web_search") } : {}),
        ...(source ? { source: wrapWebContent(source, "web_search") } : {}),
        ...(resolveSiteName(url) ? { siteName: resolveSiteName(url)?.replace(/^www\./, "") } : {}),
      });
    }
  }

  const payload: Record<string, unknown> = {
    query,
    provider: PLUGIN_ID,
    type,
    count: results.length,
    tookMs: Date.now() - start,
    externalContent: externalContentStamp(PLUGIN_ID),
    results,
    ...(page ? { page } : {}),
    ...(type === "news" && params.freshness
      ? { note: "freshness applies to web searches only; news results are already recent." }
      : {}),
  };
  writeCachedSearchPayload(cacheKey, payload, params.cacheTtlMs);
  return payload;
}

const ProviderSearchSchema = {
  type: "object",
  properties: {
    ...WEB_SEARCH_QUERY_COUNT_PROPERTIES,
    country: {
      type: "string",
      description: "Two-letter country code to search from, for example 'us', 'fr' or 'de'.",
    },
    language: {
      type: "string",
      description: "Language code for the results, for example 'en', 'fr' or 'en-gb'.",
    },
    freshness: {
      type: "string",
      enum: [...FRESHNESS_VALUES],
      description: "Only results from the last hour, day, week, month or year.",
    },
  },
  required: ["query"],
  additionalProperties: false,
} as const;

function readSearchDefaults(cfg: OpenClawConfig | undefined) {
  const scope = resolveScopeConfig(cfg, "webSearch");
  const read = (name: string) => {
    const value = scope?.[name];
    return typeof value === "string" && value.trim() ? value.trim() : undefined;
  };
  return { country: read("country"), language: read("language"), location: read("location") };
}

export function createPiloterrWebSearchProvider(): WebSearchProviderPlugin {
  return {
    id: PLUGIN_ID,
    label: "Piloterr (Google)",
    hint: "Google results with country, language and location targeting",
    onboardingScopes: ["text-inference"],
    credentialLabel: "Piloterr API key",
    envVars: [API_KEY_ENV_VAR],
    placeholder: "Piloterr API key",
    signupUrl: SIGNUP_URL,
    docsUrl: DOCS_URL,
    autoDetectOrder: 80,
    credentialPath: PROVIDER_CREDENTIAL_PATH,
    ...createWebSearchProviderContractFields({
      credentialPath: PROVIDER_CREDENTIAL_PATH,
      searchCredential: { type: "scoped", scopeId: PLUGIN_ID },
      configuredCredential: { pluginId: PLUGIN_ID },
    }),
    getConfiguredCredentialFallback: (config) => {
      const value = resolveScopeConfig(config, "webFetch")?.apiKey;
      return value === undefined ? undefined : { path: credentialPath("webFetch"), value };
    },
    applySelectionConfig: (config) => enablePluginInConfig(config, PLUGIN_ID).config,
    createTool: (ctx) => {
      const searchConfig = ctx.searchConfig;
      const tool: WebSearchToolDefinition = {
        description:
          "Search Google through Piloterr. Returns titles, URLs and snippets. Supports country, language and time filters.",
        parameters: ProviderSearchSchema as unknown as WebSearchToolDefinition["parameters"],
        execute: async (args, context) => {
          context?.signal?.throwIfAborted();
          const scoped = searchConfig?.[PLUGIN_ID];
          const apiKey = resolveApiKey(ctx.config, "webSearch", [
            {
              value:
                scoped && typeof scoped === "object"
                  ? (scoped as Record<string, unknown>).apiKey
                  : undefined,
              path: `tools.web.search.${PLUGIN_ID}.apiKey`,
            },
          ]);
          if (!apiKey) {
            return {
              error: "missing_piloterr_api_key",
              message: missingKeyMessage("web_search (piloterr)"),
              docs: DOCS_URL,
            };
          }
          const defaults = readSearchDefaults(ctx.config);
          const maxResults =
            typeof searchConfig?.maxResults === "number"
              ? Math.min(10, Math.max(1, Math.floor(searchConfig.maxResults)))
              : undefined;
          return await runPiloterrSearch({
            apiKey,
            query: readOptionalString(args, "query") ?? "",
            count: readOptionalInteger(args, "count", { min: 1, max: 10 }) ?? maxResults,
            country: readOptionalString(args, "country") ?? defaults.country,
            language: readOptionalString(args, "language") ?? defaults.language,
            location: defaults.location,
            freshness: parseFreshness(readOptionalString(args, "freshness")),
            timeoutSeconds: resolveSearchTimeoutSeconds(searchConfig),
            cacheTtlMs: resolveSearchCacheTtlMs(searchConfig),
            ...(context?.signal ? { signal: context.signal } : {}),
          });
        },
      };
      return tool;
    },
  };
}
