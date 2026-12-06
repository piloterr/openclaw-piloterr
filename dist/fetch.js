import { enablePluginInConfig } from "openclaw/plugin-sdk/provider-web-fetch-contract";
import { truncateSanitizedExternalContent, wrapExternalContent, } from "openclaw/plugin-sdk/security-runtime";
import { isBlockedHostnameOrIp } from "openclaw/plugin-sdk/ssrf-runtime";
import { API_KEY_ENV_VAR, DOCS_URL, PLUGIN_ID, PiloterrError, SIGNUP_URL, credentialPath, missingKeyMessage, piloterrGet, readOptionalInteger, resolveApiKey, resolveScopeConfig, } from "./client.js";
import { htmlToMarkdown, looksLikeHtml, markdownToText } from "./html.js";
export const ENGINES = ["crawler", "rendering", "webunlocker"];
export const EXTRACT_MODES = ["markdown", "text", "html"];
const DEFAULT_TIMEOUT_SECONDS = {
    crawler: 60,
    rendering: 90,
    webunlocker: 120,
};
const DEFAULT_MAX_CHARS = 50_000;
const TITLE_MAX_CHARS = 500;
const FETCH_CREDENTIAL_PATH = credentialPath("webFetch");
/** Reject URLs Piloterr cannot or should not fetch, before spending a credit. */
export function assertScrapeTargetAllowed(value) {
    let url;
    try {
        url = new URL(value);
    }
    catch {
        throw new PiloterrError(`Use an absolute http(s) URL, such as https://example.com.`);
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
        throw new PiloterrError(`Only http and https URLs can be fetched, not ${url.protocol}.`);
    }
    if (isBlockedHostnameOrIp(url.hostname)) {
        throw new PiloterrError(`Blocked private or internal host: ${url.hostname}. Piloterr fetches public pages only.`);
    }
    return url;
}
export function parseEngine(value, fallback = "crawler") {
    if (value === undefined || value === null || value === "") {
        return fallback;
    }
    if (typeof value === "string" && ENGINES.includes(value.trim().toLowerCase())) {
        return value.trim().toLowerCase();
    }
    throw new PiloterrError(`engine must be one of: ${ENGINES.join(", ")}.`);
}
export function parseExtractMode(value) {
    if (typeof value === "string" && EXTRACT_MODES.includes(value.trim().toLowerCase())) {
        return value.trim().toLowerCase();
    }
    return "markdown";
}
function numberSetting(value) {
    return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}
/** Fetch a page through a Piloterr website engine and return its readable content. */
export async function runPiloterrScrape(params) {
    params.signal?.throwIfAborted();
    const target = assertScrapeTargetAllowed(params.url.trim());
    const apiKey = resolveApiKey(params.cfg, "webFetch");
    if (!apiKey) {
        throw new PiloterrError(missingKeyMessage("Piloterr web fetch"));
    }
    const fetchConfig = resolveScopeConfig(params.cfg, "webFetch");
    const engine = params.engine ?? parseEngine(fetchConfig?.engine);
    const extractMode = params.extractMode ?? "markdown";
    const onlyMainContent = params.onlyMainContent ??
        (typeof fetchConfig?.onlyMainContent === "boolean" ? fetchConfig.onlyMainContent : true);
    const timeoutSeconds = Math.floor(params.timeoutSeconds ??
        numberSetting(fetchConfig?.timeoutSeconds) ??
        DEFAULT_TIMEOUT_SECONDS[engine]);
    const maxCharsCap = numberSetting(params.cfg?.tools
        ?.web?.fetch?.maxCharsCap);
    const maxChars = Math.floor(Math.min(params.maxChars ?? DEFAULT_MAX_CHARS, maxCharsCap ?? DEFAULT_MAX_CHARS));
    const query = { query: target.href };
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
    let rawText;
    if (extractMode === "html") {
        rawText = body;
    }
    else if (looksLikeHtml(body)) {
        const converted = htmlToMarkdown(body, { baseUrl: target.href, onlyMainContent });
        title = converted.title;
        rawText = extractMode === "text" ? markdownToText(converted.markdown) : converted.markdown;
    }
    else {
        rawText = body.trim();
    }
    if (!rawText.trim()) {
        throw new PiloterrError(engine === "crawler"
            ? "Piloterr returned no readable content. The page may need JavaScript: try engine 'rendering'."
            : "Piloterr returned no readable content for this page.");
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
export function createPiloterrWebFetchProvider() {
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
            return scoped.apiKey;
        },
        setCredentialValue: (fetchConfigTarget, value) => {
            const existing = fetchConfigTarget[PLUGIN_ID];
            const scoped = existing && typeof existing === "object" && !Array.isArray(existing)
                ? existing
                : {};
            scoped.apiKey = value;
            fetchConfigTarget[PLUGIN_ID] = scoped;
        },
        getConfiguredCredentialValue: (config) => resolveScopeConfig(config, "webFetch")?.apiKey,
        setConfiguredCredentialValue: (configTarget, value) => {
            const target = configTarget;
            const plugins = (target.plugins ??= {});
            const entries = (plugins.entries ??= {});
            const entry = (entries[PLUGIN_ID] ??= {});
            const pluginConfig = (entry.config ??= {});
            const webFetch = (pluginConfig.webFetch ??= {});
            webFetch.apiKey = value;
        },
        getConfiguredCredentialFallback: (config) => {
            const value = resolveScopeConfig(config, "webSearch")?.apiKey;
            return value === undefined ? undefined : { path: credentialPath("webSearch"), value };
        },
        applySelectionConfig: (config) => enablePluginInConfig(config, PLUGIN_ID).config,
        createTool: ({ config }) => {
            const tool = {
                description: "Fetch a page through Piloterr and return its readable content.",
                parameters: {},
                execute: async (args, executionContext) => {
                    const context = executionContext;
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
