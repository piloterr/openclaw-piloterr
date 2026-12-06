import type { OpenClawConfig } from "openclaw/plugin-sdk/plugin-entry";
import { normalizeSecretInput } from "openclaw/plugin-sdk/secret-input";
import { resolveReadOnlyEnvSecretRef } from "openclaw/plugin-sdk/secret-ref-readonly";

export const PLUGIN_ID = "piloterr";
export const API_KEY_ENV_VAR = "PILOTERR_API_KEY";
export const API_BASE_URL = "https://api.piloterr.com";
export const SIGNUP_URL = "https://app.piloterr.com";
export const DOCS_URL = "https://docs.piloterr.com";
export const USER_AGENT = "openclaw-piloterr/0.1.0";

export type PiloterrScope = "webSearch" | "webFetch";

const MAX_ERROR_DETAIL_CHARS = 300;

/** An error whose message is safe to show to the user and the model. It never contains the API key. */
export class PiloterrError extends Error {
  readonly status?: number;

  constructor(message: string, status?: number) {
    super(message);
    this.name = "PiloterrError";
    this.status = status;
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** The plugin config at plugins.entries.piloterr.config. */
export function resolvePluginConfig(cfg?: OpenClawConfig): Record<string, unknown> | undefined {
  const entries = asRecord(asRecord(asRecord(cfg)?.plugins)?.entries);
  return asRecord(asRecord(entries?.[PLUGIN_ID])?.config);
}

export function resolveScopeConfig(
  cfg: OpenClawConfig | undefined,
  scope: PiloterrScope,
): Record<string, unknown> | undefined {
  return asRecord(resolvePluginConfig(cfg)?.[scope]);
}

export function credentialPath(scope: PiloterrScope): string {
  return `plugins.entries.${PLUGIN_ID}.config.${scope}.apiKey`;
}

type KeyCandidate = { value: unknown; path: string };

/**
 * Resolve the Piloterr API key. Order: the scope's own key, the other scope's key,
 * any extra candidates, then the PILOTERR_API_KEY environment variable.
 * A SecretRef that points somewhere OpenClaw does not allow blocks the fallback.
 */
export function resolveApiKey(
  cfg: OpenClawConfig | undefined,
  scope: PiloterrScope,
  extra: KeyCandidate[] = [],
): string | undefined {
  const other: PiloterrScope = scope === "webSearch" ? "webFetch" : "webSearch";
  const candidates: KeyCandidate[] = [
    { value: resolveScopeConfig(cfg, scope)?.apiKey, path: credentialPath(scope) },
    { value: resolveScopeConfig(cfg, other)?.apiKey, path: credentialPath(other) },
    ...extra,
  ];
  for (const candidate of candidates) {
    if (candidate.value === undefined || candidate.value === null || candidate.value === "") {
      continue;
    }
    const resolved = resolveReadOnlyEnvSecretRef({
      value: candidate.value,
      path: candidate.path,
      cfg,
      expectedEnvId: API_KEY_ENV_VAR,
      normalizeValue: (value) => normalizeSecretInput(value) || undefined,
    });
    if (resolved.status === "available") {
      return resolved.value;
    }
    if (resolved.status === "blocked") {
      return undefined;
    }
  }
  return normalizeSecretInput(process.env[API_KEY_ENV_VAR]) || undefined;
}

export function missingKeyMessage(tool: string): string {
  return `${tool} needs a Piloterr API key. Set ${API_KEY_ENV_VAR} in the Gateway environment, or configure ${credentialPath("webSearch")}. Get a key at ${SIGNUP_URL}.`;
}

function redact(text: string, apiKey: string): string {
  return apiKey ? text.split(apiKey).join("***") : text;
}

async function readErrorDetail(response: Response): Promise<string> {
  let text = "";
  try {
    text = (await response.text()).slice(0, 4_000);
  } catch {
    return "";
  }
  try {
    const body = asRecord(JSON.parse(text));
    let error: unknown = body?.error ?? body?.message ?? body?.detail;
    if (asRecord(error)) {
      error = asRecord(error)?.message;
    }
    if (typeof error === "string") {
      return error.trim();
    }
  } catch {
    // Not JSON: keep the text body.
  }
  return text.trim();
}

function statusLabel(status: number, detail: string): string {
  if (status === 429 || (status === 401 && /rate limit/i.test(detail))) {
    return "rate limit exceeded, try again shortly";
  }
  if (status === 401 || status === 403) {
    return "the API key was rejected";
  }
  if (status === 402) {
    return "the account is out of credits";
  }
  if (status === 400) {
    return "the request was not valid";
  }
  return "the request failed";
}

export type PiloterrRequest = {
  apiKey: string;
  path: string;
  params: Record<string, string | number | boolean | undefined>;
  timeoutSeconds: number;
  signal?: AbortSignal;
};

/** GET API_BASE_URL + path with the key in the x-api-key header, and return the parsed JSON body. */
export async function piloterrGet(request: PiloterrRequest): Promise<unknown> {
  const url = new URL(request.path, API_BASE_URL);
  for (const [name, value] of Object.entries(request.params)) {
    if (value !== undefined && value !== "") {
      url.searchParams.set(name, String(value));
    }
  }
  const timeout = AbortSignal.timeout(Math.max(1, request.timeoutSeconds) * 1_000);
  const signal = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout;
  let response: Response;
  try {
    response = await fetch(url, {
      method: "GET",
      headers: {
        Accept: "application/json",
        "User-Agent": USER_AGENT,
        "x-api-key": request.apiKey,
      },
      signal,
    });
  } catch (error) {
    request.signal?.throwIfAborted();
    if (timeout.aborted) {
      throw new PiloterrError(
        `Piloterr did not answer within ${request.timeoutSeconds} seconds.`,
      );
    }
    const reason = error instanceof Error ? error.message : String(error);
    throw new PiloterrError(
      `Could not reach api.piloterr.com: ${redact(reason, request.apiKey).slice(0, MAX_ERROR_DETAIL_CHARS)}`,
    );
  }
  if (!response.ok) {
    const detail = redact(await readErrorDetail(response), request.apiKey).slice(
      0,
      MAX_ERROR_DETAIL_CHARS,
    );
    const label = statusLabel(response.status, detail);
    throw new PiloterrError(
      `Piloterr API error (${response.status}): ${label}${detail ? ` (${detail})` : ""}.`,
      response.status,
    );
  }
  const text = await response.text();
  request.signal?.throwIfAborted();
  try {
    return JSON.parse(text);
  } catch {
    // The website endpoints may answer with the raw page instead of a JSON string.
    return text;
  }
}

export function readOptionalString(args: Record<string, unknown>, name: string): string | undefined {
  const value = args[name];
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

export function readOptionalInteger(
  args: Record<string, unknown>,
  name: string,
  options: { min: number; max: number },
): number | undefined {
  const raw = args[name];
  if (raw === undefined || raw === null || raw === "") {
    return undefined;
  }
  const value = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(value)) {
    throw new PiloterrError(`${name} must be a number from ${options.min} to ${options.max}.`);
  }
  return Math.min(options.max, Math.max(options.min, Math.floor(value)));
}

export function readOptionalBoolean(args: Record<string, unknown>, name: string): boolean | undefined {
  const value = args[name];
  return typeof value === "boolean" ? value : undefined;
}
