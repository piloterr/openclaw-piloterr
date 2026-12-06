import type { OpenClawConfig, OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";
import { enablePluginInConfig } from "openclaw/plugin-sdk/provider-web-fetch-contract";
import {
  truncateSanitizedExternalContent,
  wrapExternalContent,
} from "openclaw/plugin-sdk/security-runtime";
import { isBlockedHostnameOrIp } from "openclaw/plugin-sdk/ssrf-runtime";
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
  resolveApiKey,
  resolveScopeConfig,
} from "./client.js";
import { htmlToMarkdown, looksLikeHtml, markdownToText } from "./html.js";

export type WebFetchProviderPlugin = Parameters<OpenClawPluginApi["registerWebFetchProvider"]>[0];
type WebFetchToolDefinition = NonNullable<ReturnType<WebFetchProviderPlugin["createTool"]>>;

export const ENGINES = ["crawler", "rendering", "webunlocker"] as const;
export type Engine = (typeof ENGINES)[number];
export const EXTRACT_MODES = ["markdown", "text", "html"] as const;
export type ExtractMode = (typeof EXTRACT_MODES)[number];

const DEFAULT_TIMEOUT_SECONDS: Record<Engine, number> = {
  crawler: 60,
  rendering: 90,
  webunlocker: 120,
};
const DEFAULT_MAX_CHARS = 50_000;
const TITLE_MAX_CHARS = 500;
const FETCH_CREDENTIAL_PATH = credentialPath("webFetch");

/** Reject URLs Piloterr cannot or should not fetch, before spending a credit. */
export function assertScrapeTargetAllowed(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new PiloterrError(`Use an absolute http(s) URL, such as https://example.com.`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new PiloterrError(`Only http and https URLs can be fetched, not ${url.protocol}.`);
  }
  if (isBlockedHostnameOrIp(url.hostname)) {
    throw new PiloterrError(
      `Blocked private or internal host: ${url.hostname}. Piloterr fetches public pages only.`,
    );
  }
  return url;
}

export function parseEngine(value: unknown, fallback: Engine = "crawler"): Engine {
  if (value === undefined || value === null || value === "") {
    return fallback;
  }
  if (typeof value === "string" && (ENGINES as readonly string[]).includes(value.trim().toLowerCase())) {
    return value.trim().toLowerCase() as Engine;
  }
  throw new PiloterrError(`engine must be one of: ${ENGINES.join(", ")}.`);
}

export function parseExtractMode(value: unknown): ExtractMode {
  if (typeof value === "string" && (EXTRACT_MODES as readonly string[]).includes(value.trim().toLowerCase())) {
    return value.trim().toLowerCase() as ExtractMode;
  }
  return "markdown";
}

export type PiloterrScrapeParams = {
  cfg?: OpenClawConfig;
  url: string;
  engine?: Engine;
  extractMode?: ExtractMode;
  maxChars?: number;
  sourceMaxChars?: number;
  onlyMainContent?: boolean;
  waitSeconds?: number;
  waitFor?: string;
  blockAds?: boolean;
  timeoutSeconds?: number;
  signal?: AbortSignal;
};

function numberSetting(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

/** Fetch a page through a Piloterr website engine and return its readable content. */
export async function runPiloterrScrape(params: PiloterrScrapeParams): Promise<Record<string, unknown>> {
  params.signal?.throwIfAborted();
  const target = assertScrapeTargetAllowed(params.url.trim());
  const apiKey = resolveApiKey(params.cfg, "webFetch");
  if (!apiKey) {
    throw new PiloterrError(missingKeyMessage("Piloterr web fetch"));
  }
  const fetchConfig = resolveScopeConfig(params.cfg, "webFetch");
  const engine = params.engine ?? parseEngine(fetchConfig?.engine);
  const extractMode = params.extractMode ?? "markdown";
  const onlyMainContent =
    params.onlyMainContent ??
    (typeof fetchConfig?.onlyMainContent === "boolean" ? fetchConfig.onlyMainContent : true);
  const timeoutSeconds = Math.floor(
    params.timeoutSeconds ??
      numberSetting(fetchConfig?.timeoutSeconds) ??
      DEFAULT_TIMEOUT_SECONDS[engine],
  );
  const maxCharsCap = numberSetting(
    (params.cfg as { tools?: { web?: { fetch?: { maxCharsCap?: unknown } } } } | undefined)?.tools
      ?.web?.fetch?.maxCharsCap,
  );
  const maxChars = Math.floor(
    Math.min(params.maxChars ?? DEFAULT_MAX_CHARS, maxCharsCap ?? DEFAULT_MAX_CHARS),
  );

  const query: Record<string, string | number | boolean | undefined> = { query: target.href };
  if (engine === "rendering") {
    if (params.waitSeconds && params.waitSeconds > 0) {
      query.wait_in_seconds = Math.min(30, Math.floor(params.waitSeconds));
    }
    if (params.waitFor) {
      query.wait_for = params.waitFor;
    }
    if (params.blockAds !== undefined) {
      query.block_ads = params.blockAds;
    }
  }

  const body = await piloterrGet({
    apiKey,
    path: `/v2/website/${engine}`,
    params: query,
    timeoutSeconds,
    signal: params.signal,
  });
  params.signal?.throwIfAborted();
  if (typeof body !== "string") {
    throw new PiloterrError("Piloterr returned an unexpected response; expected the page HTML.");
  }

  let title = "";
  let rawText: string;
  if (extractMode === "html") {
    rawText = body;
  } else if (looksLikeHtml(body)) {
    const converted = htmlToMarkdown(body, { baseUrl: target.href, onlyMainContent });
    title = converted.title;
    rawText = extractMode === "text" ? markdownToText(converted.markdown) : converted.markdown;
  } else {
    rawText = body.trim();
  }
  if (!rawText.trim()) {
    throw new PiloterrError(
      engine === "crawler"
        ? "Piloterr returned no readable content. The page may need JavaScript: try engine 'rendering'."
        : "Piloterr returned no readable content for this page.",
    );
  }

  const page = {
    url: params.url,
    finalUrl: target.href,
    extractor: PLUGIN_ID,
    engine,
    extractMode,
    rawLength: rawText.length,
  };

  // Automatic web_fetch fallback: the host wraps the text and applies its own budget.
  if (params.sourceMaxChars !== undefined) {
    const limit = Math.max(0, Math.floor(params.sourceMaxChars));
    const truncated = rawText.length > limit;
    return {
      ...page,
      ...(title ? { title: title.slice(0, TITLE_MAX_CHARS) } : {}),
      text: truncated ? rawText.slice(0, limit) : rawText,
      truncated,
    };
  }

  const bounded = truncateSanitizedExternalContent(rawText, maxChars);
  const text = wrapExternalContent(bounded.text, { source: "web_fetch", includeWarning: false });
  const wrappedTitle = title
    ? wrapExternalContent(truncateSanitizedExternalContent(title, TITLE_MAX_CHARS).text, {
        source: "web_fetch",
        includeWarning: false,
      })
    : undefined;
  return {
    ...page,
    ...(wrappedTitle ? { title: wrappedTitle } : {}),
    externalContent: { untrusted: true, source: "web_fetch", wrapped: true },
    truncated: bounded.truncated,
    length: text.length,
    text,
  };
}

export function createPiloterrWebFetchProvider(): WebFetchProviderPlugin {
  return {
    id: PLUGIN_ID,
    label: "Piloterr",
    hint: "Fetch pages through Piloterr's crawler, headless browser or web unlocker.",
    credentialLabel: "Piloterr API key",
    envVars: [API_KEY_ENV_VAR],
    placeholder: "Piloterr API key",
    signupUrl: SIGNUP_URL,
    docsUrl: DOCS_URL,
    autoDetectOrder: 80,
    credentialPath: FETCH_CREDENTIAL_PATH,
    inactiveSecretPaths: [FETCH_CREDENTIAL_PATH],
    getCredentialValue: (fetchConfig) => {
      const scoped = fetchConfig?.[PLUGIN_ID];
      if (!scoped || typeof scoped !== "object" || Array.isArray(scoped)) {
        return undefined;
      }
      return (scoped as { apiKey?: unknown }).apiKey;
    },
    setCredentialValue: (fetchConfigTarget, value) => {
      const existing = fetchConfigTarget[PLUGIN_ID];
      const scoped =
        existing && typeof existing === "object" && !Array.isArray(existing)
          ? (existing as Record<string, unknown>)
          : {};
      scoped.apiKey = value;
      fetchConfigTarget[PLUGIN_ID] = scoped;
    },
    getConfiguredCredentialValue: (config) => resolveScopeConfig(config, "webFetch")?.apiKey,
    setConfiguredCredentialValue: (configTarget, value) => {
      const target = configTarget as Record<string, unknown>;
      const plugins = (target.plugins ??= {}) as Record<string, unknown>;
      const entries = (plugins.entries ??= {}) as Record<string, unknown>;
      const entry = (entries[PLUGIN_ID] ??= {}) as Record<string, unknown>;
      const pluginConfig = (entry.config ??= {}) as Record<string, unknown>;
      const webFetch = (pluginConfig.webFetch ??= {}) as Record<string, unknown>;
      webFetch.apiKey = value;
    },
    getConfiguredCredentialFallback: (config) => {
      const value = resolveScopeConfig(config, "webSearch")?.apiKey;
      return value === undefined ? undefined : { path: credentialPath("webSearch"), value };
    },
    applySelectionConfig: (config) => enablePluginInConfig(config, PLUGIN_ID).config,
    createTool: ({ config }) => {
      const tool: WebFetchToolDefinition = {
        description: "Fetch a page through Piloterr and return its readable content.",
        parameters: {} as WebFetchToolDefinition["parameters"],
        execute: async (args, executionContext) => {
          const context = executionContext as
            | { signal?: AbortSignal; sourceMaxChars?: number }
            | undefined;
          context?.signal?.throwIfAborted();
          const extractMode = args.extractMode === "text" ? "text" : "markdown";
          return await runPiloterrScrape({
            cfg: config,
            url: typeof args.url === "string" ? args.url : "",
            extractMode,
            maxChars: readOptionalInteger(args, "maxChars", { min: 100, max: 1_000_000 }),
            ...(typeof context?.sourceMaxChars === "number"
              ? { sourceMaxChars: context.sourceMaxChars }
              : {}),
            ...(context?.signal ? { signal: context.signal } : {}),
          });
        },
      };
      return tool;
    },
  };
}
