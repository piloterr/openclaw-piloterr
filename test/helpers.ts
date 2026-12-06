import { vi } from "vitest";

export const TEST_KEY = "test-piloterr-key";

export type FetchCall = { url: URL; init: RequestInit };

/** Replace global fetch with a mock that answers each call with the next queued response. */
export function mockFetch(...responses: Array<() => Response>) {
  const calls: FetchCall[] = [];
  const queue = [...responses];
  const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: new URL(String(input instanceof Request ? input.url : input)), init: init ?? {} });
    const next = queue.shift();
    if (!next) {
      throw new Error("Unexpected fetch call");
    }
    return next();
  });
  vi.stubGlobal("fetch", fetchMock);
  return { calls, fetchMock };
}

export function jsonResponse(body: unknown, status = 200): () => Response {
  return () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });
}

export function configWithKey(scope: "webSearch" | "webFetch", extra: Record<string, unknown> = {}) {
  return {
    plugins: {
      entries: {
        piloterr: {
          enabled: true,
          config: { [scope]: { apiKey: TEST_KEY, ...extra } },
        },
      },
    },
  };
}

export function header(call: FetchCall, name: string): string | null {
  return new Headers(call.init.headers).get(name);
}
