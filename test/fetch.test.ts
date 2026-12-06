import { describe, expect, it, vi } from "vitest";
import { createPiloterrWebFetchProvider, runPiloterrScrape } from "../src/fetch.js";
import { TEST_KEY, configWithKey, header, jsonResponse, mockFetch } from "./helpers.js";

const HTML =
  '<!doctype html><html><head><title>Example Domain</title><style>h1{}</style></head><body><div><h1>Example Domain</h1><p>This domain is for use in documentation examples.</p><p><a href="https://iana.org/domains/example">Learn more</a></p></div></body></html>';

describe("runPiloterrScrape", () => {
  it("fetches through the crawler and returns wrapped Markdown", async () => {
    const { calls } = mockFetch(jsonResponse(HTML));
    const result = await runPiloterrScrape({
      cfg: configWithKey("webFetch") as never,
      url: "https://example.com",
    });
    const call = calls[0]!;
    expect(call.url.origin + call.url.pathname).toBe("https://api.piloterr.com/v2/website/crawler");
    expect(call.url.searchParams.get("query")).toBe("https://example.com/");
    expect(header(call, "x-api-key")).toBe(TEST_KEY);

    expect(result.engine).toBe("crawler");
    expect(result.extractor).toBe("piloterr");
    expect(result.externalContent).toEqual({ untrusted: true, source: "web_fetch", wrapped: true });
    expect(result.text).toContain("# Example Domain");
    expect(result.text).toContain("[Learn more](https://iana.org/domains/example)");
    expect(result.text).toContain("EXTERNAL_UNTRUSTED_CONTENT");
    expect(result.title).toContain("Example Domain");
    expect(result.truncated).toBe(false);
  });

  it("passes rendering options to the rendering engine", async () => {
    const { calls } = mockFetch(jsonResponse(HTML));
    await runPiloterrScrape({
      cfg: configWithKey("webFetch") as never,
      url: "https://example.com/app",
      engine: "rendering",
      waitSeconds: 45,
      waitFor: "#content",
      blockAds: true,
    });
    const params = calls[0]!.url.searchParams;
    expect(calls[0]!.url.pathname).toBe("/v2/website/rendering");
    expect(params.get("wait_in_seconds")).toBe("30");
    expect(params.get("wait_for")).toBe("#content");
    expect(params.get("block_ads")).toBe("true");
  });

  it("uses the engine from plugin config and returns plain text or raw HTML", async () => {
    const { calls } = mockFetch(jsonResponse(HTML), jsonResponse(HTML));
    const cfg = configWithKey("webFetch", { engine: "webunlocker" }) as never;
    const text = await runPiloterrScrape({ cfg, url: "https://example.com", extractMode: "text" });
    expect(calls[0]!.url.pathname).toBe("/v2/website/webunlocker");
    expect(text.text).toContain("Learn more");
    expect(text.text).not.toContain("](https://");
    const html = await runPiloterrScrape({ cfg, url: "https://example.com", extractMode: "html" });
    expect(html.text).toContain("<h1>Example Domain</h1>");
  });

  it("truncates to maxChars", async () => {
    mockFetch(jsonResponse(`<p>${"word ".repeat(500)}</p>`));
    const result = await runPiloterrScrape({
      cfg: configWithKey("webFetch") as never,
      url: "https://example.com",
      maxChars: 100,
    });
    expect(result.truncated).toBe(true);
    expect(Number(result.rawLength)).toBeGreaterThan(100);
  });

  it("blocks private hosts and non-http URLs without calling the API", async () => {
    const { fetchMock } = mockFetch();
    const cfg = configWithKey("webFetch") as never;
    await expect(runPiloterrScrape({ cfg, url: "http://127.0.0.1/admin" })).rejects.toThrow(/private/);
    await expect(runPiloterrScrape({ cfg, url: "http://localhost:8080" })).rejects.toThrow(/private/);
    await expect(runPiloterrScrape({ cfg, url: "file:///etc/passwd" })).rejects.toThrow(/http/);
    await expect(runPiloterrScrape({ cfg, url: "not a url" })).rejects.toThrow(/absolute/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("explains an empty crawler result", async () => {
    mockFetch(jsonResponse("<html><body><script>app()</script></body></html>"));
    await expect(
      runPiloterrScrape({ cfg: configWithKey("webFetch") as never, url: "https://spa.example" }),
    ).rejects.toThrow(/rendering/);
  });

  it("needs a key", async () => {
    vi.stubEnv("PILOTERR_API_KEY", "");
    const { fetchMock } = mockFetch();
    await expect(runPiloterrScrape({ cfg: {} as never, url: "https://example.com" })).rejects.toThrow(
      /PILOTERR_API_KEY/,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reuses the web search key", async () => {
    const { calls } = mockFetch(jsonResponse(HTML));
    await runPiloterrScrape({ cfg: configWithKey("webSearch") as never, url: "https://example.com" });
    expect(header(calls[0]!, "x-api-key")).toBe(TEST_KEY);
  });

  it("reports a timeout", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_input: unknown, init?: RequestInit) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
          }),
      ),
    );
    await expect(
      runPiloterrScrape({
        cfg: configWithKey("webFetch") as never,
        url: "https://slow.example",
        timeoutSeconds: 1,
      }),
    ).rejects.toThrow(/did not answer within 1 seconds/);
  });
});

describe("web_fetch provider", () => {
  it("declares the credential wiring", () => {
    const provider = createPiloterrWebFetchProvider();
    expect(provider.id).toBe("piloterr");
    expect(provider.credentialPath).toBe("plugins.entries.piloterr.config.webFetch.apiKey");
    const fetchConfig: Record<string, unknown> = {};
    provider.setCredentialValue(fetchConfig, "value");
    expect(provider.getCredentialValue(fetchConfig)).toBe("value");
    const config: Record<string, unknown> = {};
    provider.setConfiguredCredentialValue?.(config as never, "stored");
    expect(provider.getConfiguredCredentialValue?.(config as never)).toBe("stored");
  });

  it("returns unwrapped text for the host when sourceMaxChars is set", async () => {
    mockFetch(jsonResponse(HTML));
    const tool = createPiloterrWebFetchProvider().createTool({ config: configWithKey("webFetch") as never });
    const result = await tool!.execute({ url: "https://example.com" }, {
      sourceMaxChars: 20,
    } as never);
    expect(result.text).toBe("# Example Domain\n\nTh");
    expect(result.truncated).toBe(true);
    expect(result.externalContent).toBeUndefined();
  });
});
