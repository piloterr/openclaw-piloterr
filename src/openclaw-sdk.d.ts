// Type declarations for the public OpenClaw SDK subpaths this plugin uses that
// the `openclaw` npm package ships without .d.ts files. Only the members the
// plugin calls are declared.

declare module "openclaw/plugin-sdk/provider-web-search-contract" {
  import type { OpenClawConfig } from "openclaw/plugin-sdk/plugin-entry";

  export const WEB_SEARCH_QUERY_COUNT_PROPERTIES: Record<string, Record<string, unknown>>;

  export function createWebSearchProviderContractFields(options: {
    credentialPath: string;
    searchCredential: { type: "scoped"; scopeId: string } | { type: "top-level" } | { type: "none" };
    configuredCredential?: { pluginId: string; field?: string };
    inactiveSecretPaths?: string[];
    selectionPluginId?: string;
  }): {
    inactiveSecretPaths: string[];
    getCredentialValue: (searchConfig?: Record<string, unknown>) => unknown;
    setCredentialValue: (searchConfigTarget: Record<string, unknown>, value: unknown) => void;
    getConfiguredCredentialValue?: (config?: OpenClawConfig) => unknown;
    setConfiguredCredentialValue?: (configTarget: OpenClawConfig, value: unknown) => void;
    applySelectionConfig?: (config: OpenClawConfig) => OpenClawConfig;
  };

  export function enablePluginInConfig(
    config: OpenClawConfig,
    pluginId: string,
  ): { config: OpenClawConfig; enabled: boolean; reason?: string };
}

declare module "openclaw/plugin-sdk/provider-web-fetch-contract" {
  import type { OpenClawConfig } from "openclaw/plugin-sdk/plugin-entry";

  export function enablePluginInConfig(
    config: OpenClawConfig,
    pluginId: string,
  ): { config: OpenClawConfig; enabled: boolean; reason?: string };
}

declare module "openclaw/plugin-sdk/provider-web-search" {
  export function buildSearchCacheKey(parts: unknown[]): string;
  export function readCachedSearchPayload(
    cacheKey: string,
    ttlMs?: number,
  ): Record<string, unknown> | undefined;
  export function writeCachedSearchPayload(
    cacheKey: string,
    payload: Record<string, unknown>,
    ttlMs: number,
  ): void;
  export function resolveSearchCacheTtlMs(searchConfig?: Record<string, unknown>): number;
  export function resolveSearchTimeoutSeconds(searchConfig?: Record<string, unknown>): number;
  export function externalContentStamp(provider: string): {
    untrusted: true;
    source: "web_search";
    wrapped: true;
    provider: string;
  };
  export function resolveSiteName(url: string | undefined): string | undefined;
}
