import { describe, expect, it, vi } from "vitest";
import { createPiloterrWebSearchProvider, runPiloterrSearch } from "../src/search.js";
import { TEST_KEY, configWithKey, header, jsonResponse, mockFetch } from "./helpers.js";

const GOOGLE_BODY = {
  organic_results: [
    {
      position: 1,
      title: "Best Electric Vehicles",
      link: "https://www.caranddriver.com/rankings/best-electric-cars",
      snippet: "We ranked the best electric cars.",
      source: "Car and Driver",
    },
    { position: 2, title: "Bad link", link: "javascript:alert(1)", snippet: "dropped" },
    {
      position: 3,
      title: "EV news",
      link: "https://example.org/ev",
      snippet: "Second result.",
      date: "3 hours ago",
    },
  ],
};

describe("runPiloterrSearch", () => {
  it("calls Google Search with the key header and normalizes results", async () => {
    const { calls } = mockFetch(jsonResponse(GOOGLE_BODY));
    const payload = await runPiloterrSearch({
      apiKey: TEST_KEY,
      query: " best electric cars ",
      count: 5,
      country: "US",
      language: "en",
      location: "Paris, France",
      freshness: "week",
      timeoutSeconds: 30,
      cacheTtlMs: 0,
    });

    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.url.origin + call.url.pathname).toBe("https://api.piloterr.com/v2/google/search");
    expect(call.url.searchParams.get("query")).toBe("best electric cars");
    expect(call.url.searchParams.get("gl")).toBe("us");
    expect(call.url.searchParams.get("hl")).toBe("en");
    expect(call.url.searchParams.get("location")).toBe("Paris, France");
    expect(call.url.searchParams.get("tbs")).toBe("qdr:w");
    expect(call.url.searchParams.has("num")).toBe(false);
    expect(call.url.searchParams.has("x-api-key")).toBe(false);
    expect(header(call, "x-api-key")).toBe(TEST_KEY);

    expect(payload.provider).toBe("piloterr");
    expect(payload.count).toBe(2);
    expect(payload.externalContent).toMatchObject({ untrusted: true, provider: "piloterr" });
    const results = payload.results as Array<Record<string, string>>;
    expect(results[0]!.url).toBe("https://www.caranddriver.com/rankings/best-electric-cars");
    expect(results[0]!.siteName).toBe("caranddriver.com");
    expect(results[0]!.title).toContain("Best Electric Vehicles");
    expect(results[0]!.title).toContain("EXTERNAL_UNTRUSTED_CONTENT");
    expect(results[1]!.date).toContain("3 hours ago");
    expect(JSON.stringify(payload)).not.toContain(TEST_KEY);
  });

  it("uses the news endpoint and ignores freshness there", async () => {
    const { calls } = mockFetch(jsonResponse({ organic_results: [] }));
    const payload = await runPiloterrSearch({
      apiKey: TEST_KEY,
      query: "electric cars",
      type: "news",
      freshness: "day",
      page: 2,
      timeoutSeconds: 30,
      cacheTtlMs: 0,
    });
    expect(calls[0]!.url.pathname).toBe("/v2/google/news");
    expect(calls[0]!.url.searchParams.has("tbs")).toBe(false);
    expect(calls[0]!.url.searchParams.get("page")).toBe("2");
    expect(payload.count).toBe(0);
    expect(payload.note).toBeTypeOf("string");
  });

  it("caps the result count and asks for more results per page when needed", async () => {
    const rows = Array.from({ length: 30 }, (_, index) => ({
      title: `R${index}`,
      link: `https://example.com/${index}`,
      snippet: "",
    }));
    const { calls } = mockFetch(jsonResponse({ organic_results: rows }));
    const payload = await runPiloterrSearch({
      apiKey: TEST_KEY,
      query: "many",
      count: 20,
      timeoutSeconds: 30,
      cacheTtlMs: 0,
    });
    expect(calls[0]!.url.searchParams.get("num")).toBe("20");
    expect(payload.count).toBe(20);
  });

  it("turns API errors into readable messages without the key", async () => {
    mockFetch(jsonResponse({ error: `Invalid API Key ${TEST_KEY}` }, 401));
    const error = await runPiloterrSearch({
      apiKey: TEST_KEY,
      query: "x",
      timeoutSeconds: 30,
      cacheTtlMs: 0,
    }).catch((caught: unknown) => caught as Error);
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toContain("401");
    expect(error.message).toContain("API key was rejected");
    expect(error.message).not.toContain(TEST_KEY);
  });

  it("labels rate limits and missing credits", async () => {
    mockFetch(
      jsonResponse({ error: "Rate limit exceeded: per second" }, 401),
      jsonResponse({ error: "Payment required" }, 402),
    );
    const params = { apiKey: TEST_KEY, query: "x", timeoutSeconds: 30, cacheTtlMs: 0 };
    await expect(runPiloterrSearch(params)).rejects.toThrow(/rate limit/);
    await expect(runPiloterrSearch(params)).rejects.toThrow(/out of credits/);
  });

  it("rejects an empty query before calling the API", async () => {
    const { fetchMock } = mockFetch();
    await expect(
      runPiloterrSearch({ apiKey: TEST_KEY, query: "  ", timeoutSeconds: 30, cacheTtlMs: 0 }),
    ).rejects.toThrow(/query/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("serves repeated searches from the cache", async () => {
    const { fetchMock } = mockFetch(jsonResponse(GOOGLE_BODY));
    const params = {
      apiKey: TEST_KEY,
      query: `cached ${Date.now()}`,
      timeoutSeconds: 30,
      cacheTtlMs: 60_000,
    };
    await runPiloterrSearch(params);
    const second = await runPiloterrSearch(params);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(second.cached).toBe(true);
  });
});

describe("web_search provider", () => {
  it("declares the credential wiring", () => {
    const provider = createPiloterrWebSearchProvider();
    expect(provider.id).toBe("piloterr");
    expect(provider.envVars).toEqual(["PILOTERR_API_KEY"]);
    expect(provider.credentialPath).toBe("plugins.entries.piloterr.config.webSearch.apiKey");
    const target: Record<string, unknown> = {};
    provider.setCredentialValue(target, "value");
    expect(provider.getCredentialValue(target)).toBe("value");
    expect(provider.getConfiguredCredentialValue?.(configWithKey("webSearch") as never)).toBe(TEST_KEY);
    expect(provider.getConfiguredCredentialFallback?.(configWithKey("webFetch") as never)).toEqual({
      path: "plugins.entries.piloterr.config.webFetch.apiKey",
      value: TEST_KEY,
    });
    const selected = provider.applySelectionConfig?.({} as never) as {
      plugins?: { entries?: Record<string, { enabled?: boolean }> };
    };
    expect(selected.plugins?.entries?.piloterr?.enabled).toBe(true);
  });

  it("searches with plugin config defaults", async () => {
    const { calls } = mockFetch(jsonResponse(GOOGLE_BODY));
    const tool = createPiloterrWebSearchProvider().createTool({
      config: configWithKey("webSearch", { country: "fr", language: "fr" }) as never,
      searchConfig: { cacheTtlMinutes: 0, maxResults: 1 },
    });
    const payload = await tool!.execute({ query: "voitures électriques" });
    expect(calls[0]!.url.searchParams.get("gl")).toBe("fr");
    expect(calls[0]!.url.searchParams.get("hl")).toBe("fr");
    expect(header(calls[0]!, "x-api-key")).toBe(TEST_KEY);
    expect(payload.count).toBe(1);
  });

  it("falls back to PILOTERR_API_KEY", async () => {
    vi.stubEnv("PILOTERR_API_KEY", "env-test-key");
    const { calls } = mockFetch(jsonResponse(GOOGLE_BODY));
    const tool = createPiloterrWebSearchProvider().createTool({
      config: {} as never,
      searchConfig: { cacheTtlMinutes: 0 },
    });
    await tool!.execute({ query: "env key", count: 2 });
    expect(header(calls[0]!, "x-api-key")).toBe("env-test-key");
  });

  it("returns a setup hint when no key is configured", async () => {
    vi.stubEnv("PILOTERR_API_KEY", "");
    const { fetchMock } = mockFetch();
    const tool = createPiloterrWebSearchProvider().createTool({ config: {} as never });
    const payload = await tool!.execute({ query: "x" });
    expect(payload.error).toBe("missing_piloterr_api_key");
    expect(String(payload.message)).toContain("PILOTERR_API_KEY");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects an unknown freshness value", async () => {
    mockFetch();
    const tool = createPiloterrWebSearchProvider().createTool({
      config: configWithKey("webSearch") as never,
      searchConfig: { cacheTtlMinutes: 0 },
    });
    await expect(tool!.execute({ query: "x", freshness: "decade" })).rejects.toThrow(/freshness/);
  });
});
