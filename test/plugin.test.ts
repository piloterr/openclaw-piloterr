import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import entry from "../src/index.js";
import { TEST_KEY, configWithKey, header, jsonResponse, mockFetch } from "./helpers.js";

const root = new URL("../", import.meta.url);
const manifest = JSON.parse(readFileSync(new URL("openclaw.plugin.json", root), "utf8"));
const pkg = JSON.parse(readFileSync(new URL("package.json", root), "utf8"));

type Registered = {
  tools: Array<{ name: string; execute: (...args: unknown[]) => Promise<{ details: Record<string, unknown> }> }>;
  searchProviders: Array<{ id: string }>;
  fetchProviders: Array<{ id: string }>;
};

function register(config: unknown): Registered {
  const registered: Registered = { tools: [], searchProviders: [], fetchProviders: [] };
  const api = {
    id: "piloterr",
    config,
    pluginConfig: {},
    registerTool: vi.fn((tool) => registered.tools.push(tool)),
    registerWebSearchProvider: vi.fn((provider) => registered.searchProviders.push(provider)),
    registerWebFetchProvider: vi.fn((provider) => registered.fetchProviders.push(provider)),
  };
  entry.register(api as never);
  return registered;
}

describe("plugin entry", () => {
  it("registers exactly what the manifest declares", () => {
    const registered = register({});
    expect(entry.id).toBe(manifest.id);
    expect(registered.tools.map((tool) => tool.name).sort()).toEqual([...manifest.contracts.tools].sort());
    expect(registered.searchProviders.map((provider) => provider.id)).toEqual(
      manifest.contracts.webSearchProviders,
    );
    expect(registered.fetchProviders.map((provider) => provider.id)).toEqual(
      manifest.contracts.webFetchProviders,
    );
  });

  it("runs piloterr_search with tool parameters", async () => {
    const { calls } = mockFetch(
      jsonResponse({ organic_results: [{ title: "A", link: "https://a.example", snippet: "s" }] }),
    );
    const tool = register(configWithKey("webSearch")).tools.find((item) => item.name === "piloterr_search")!;
    const result = await tool.execute("call-1", {
      query: `tool search ${Date.now()}`,
      type: "news",
      country: "DE",
      language: "de",
      page: 3,
    });
    expect(calls[0]!.url.pathname).toBe("/v2/google/news");
    expect(calls[0]!.url.searchParams.get("gl")).toBe("de");
    expect(calls[0]!.url.searchParams.get("page")).toBe("3");
    expect(header(calls[0]!, "x-api-key")).toBe(TEST_KEY);
    expect(result.details.count).toBe(1);
  });

  it("runs piloterr_scrape with an engine", async () => {
    const { calls } = mockFetch(jsonResponse("<html><body><p>Hello</p></body></html>"));
    const tool = register(configWithKey("webFetch")).tools.find((item) => item.name === "piloterr_scrape")!;
    const result = await tool.execute("call-2", { url: "https://example.com", engine: "rendering" });
    expect(calls[0]!.url.pathname).toBe("/v2/website/rendering");
    expect(String(result.details.text)).toContain("Hello");
  });

  it("reports a missing key from piloterr_search", async () => {
    vi.stubEnv("PILOTERR_API_KEY", "");
    mockFetch();
    const tool = register({}).tools.find((item) => item.name === "piloterr_search")!;
    const result = await tool.execute("call-3", { query: "x" });
    expect(result.details.error).toBe("missing_piloterr_api_key");
  });
});

describe("package metadata", () => {
  it("is ready for ClawHub", () => {
    expect(pkg.name).toBe("@piloterr/openclaw-piloterr");
    expect(pkg.openclaw.extensions).toEqual(["./dist/index.js"]);
    expect(pkg.openclaw.compat.pluginApi).toMatch(/^>=\d{4}\.\d+\.\d+/);
    expect(pkg.openclaw.build.openclawVersion).toMatch(/^\d{4}\.\d+\.\d+/);
    expect(pkg.repository.url).toContain("github.com/piloterr/openclaw-piloterr");
    expect(pkg.peerDependencies.openclaw).toBeDefined();
    expect(pkg.dependencies?.openclaw).toBeUndefined();
  });

  it("has a valid manifest", () => {
    expect(manifest.categories).toHaveLength(1);
    expect(manifest.recommendedPrompts.length).toBeLessThanOrEqual(3);
    for (const prompt of manifest.recommendedPrompts as string[]) {
      expect([...prompt.replace(/\s+/g, " ").trim()].length).toBeLessThanOrEqual(128);
    }
    expect(manifest.setup.providers[0].envVars).toEqual(["PILOTERR_API_KEY"]);
  });

  it("ships a PNG icon under 512 KiB", () => {
    const icon = readFileSync(new URL("assets/icon.png", root));
    expect(icon.subarray(1, 4).toString("ascii")).toBe("PNG");
    expect(icon.length).toBeLessThanOrEqual(512 * 1024);
  });
});
