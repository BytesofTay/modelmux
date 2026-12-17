import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { aliasTargets, defaultConfig, expandSteps, validateConfig, type GatewayConfig } from "../src/config.js";
import { MockProvider, type MockStep } from "../src/providers/mock.js";
import { BadRequestError, Router } from "../src/router.js";

const user = [{ role: "user" as const, content: "hi" }];

const models: GatewayConfig["models"] = {
  proven: { stage: "proven", direct: "vendor/m1", openrouter: "vendor/m1" },
  trial: { stage: "experimental", direct: "vendor/m2", openrouter: "vendor/m2" },
  niche: { stage: "experimental", openrouter: "smalllab/m3" },
};

function setup(scripts: Record<string, MockStep[]>) {
  const providers = new Map(
    Object.entries(scripts).map(([name, script]) => [name, new MockProvider(name, [...script])]),
  );
  const config: GatewayConfig = {
    ...defaultConfig,
    models,
    routes: { main: ["proven", "niche"] },
    defaultRoute: "main",
    prices: {},
    maxRetriesPerTarget: 0,
    timeoutMs: 50,
    backoffBaseMs: 0,
  };
  return { router: new Router({ config, providers, sleep: async () => {} }), providers, config };
}

describe("model aliases", () => {
  it("a proven model tries the vendor API first, then OpenRouter", () => {
    expect(aliasTargets("proven", models.proven!)).toEqual([
      { provider: "vendor", model: "m1" },
      { provider: "openrouter", model: "vendor/m1" },
    ]);
  });

  it("an experimental model goes through OpenRouter only, even if a direct id is set", () => {
    expect(aliasTargets("trial", models.trial!)).toEqual([{ provider: "openrouter", model: "vendor/m2" }]);
  });

  it("expands names in routes and drops repeated targets", () => {
    expect(expandSteps(["proven", { provider: "vendor", model: "m1" }, "niche"], models)).toEqual([
      { provider: "vendor", model: "m1" },
      { provider: "openrouter", model: "vendor/m1" },
      { provider: "openrouter", model: "smalllab/m3" },
    ]);
  });

  it("uses the vendor API when its key is configured", async () => {
    const { router, providers } = setup({ vendor: [{ reply: "direct" }], openrouter: [] });
    const res = await router.chat({ messages: user, model: "proven" });
    expect(res).toMatchObject({ provider: "vendor", content: "direct" });
    expect(providers.get("openrouter")!.calls).toHaveLength(0);
  });

  it("falls back to OpenRouter when there is no vendor key yet", async () => {
    const { router } = setup({ openrouter: [{ reply: "via router" }] });
    const res = await router.chat({ messages: user, model: "proven" });
    expect(res).toMatchObject({ provider: "openrouter", model: "vendor/m1", content: "via router" });
    expect(res.attempts[0]).toMatchObject({ provider: "vendor", outcome: "skipped" });
  });

  it("falls back to OpenRouter when the vendor API is down", async () => {
    const { router } = setup({ vendor: [{ fail: 503 }], openrouter: [{ reply: "backup" }] });
    const res = await router.chat({ messages: user, model: "proven" });
    expect(res.provider).toBe("openrouter");
    expect(res.attempts.map((a) => a.outcome)).toEqual(["provider_error", "ok"]);
  });

  it("rejects an unknown model name with the list of known names", () => {
    const { router } = setup({});
    expect(() => router.resolveTargets({ messages: user, model: "nope" })).toThrow(/proven, trial, niche/);
    expect(() => router.resolveTargets({ messages: user, model: "nope" })).toThrow(BadRequestError);
  });

  it("refuses a config whose route names a missing model", () => {
    expect(() => validateConfig({ ...defaultConfig, routes: { r: ["ghost"] }, defaultRoute: "r" })).toThrow(
      /route "r": unknown model "ghost"/,
    );
    expect(() => validateConfig(defaultConfig)).not.toThrow();
  });

  it("GET /v1/models shows which path each model takes with the keys present", async () => {
    const providers = new Map([
      ["mock", new MockProvider("mock")],
      ["openrouter", new MockProvider("openrouter")],
    ]);
    const res = await request(createApp({ config: { ...defaultConfig, models, routes: { main: ["proven"] }, defaultRoute: "main" }, providers })).get("/v1/models");
    expect(res.status).toBe(200);
    const byName = Object.fromEntries(res.body.models.map((m: { name: string }) => [m.name, m]));
    expect(byName.proven).toMatchObject({ stage: "proven", activePath: "openrouter" });
    expect(byName.proven.targets[0]).toMatchObject({ path: "direct", available: false });
    expect(byName.niche).toMatchObject({ stage: "experimental", activePath: "openrouter" });
  });
});
