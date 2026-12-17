import { describe, expect, it } from "vitest";
import { defaultConfig, type GatewayConfig } from "../src/config.js";
import { AllTargetsFailedError } from "../src/errors.js";
import { MockProvider, type MockStep } from "../src/providers/mock.js";
import { BadRequestError, Router } from "../src/router.js";

const user = [{ role: "user" as const, content: "hi" }];

function setup(scripts: Record<string, MockStep[]>, overrides: Partial<GatewayConfig> = {}) {
  const providers = new Map(
    Object.entries(scripts).map(([name, script]) => [name, new MockProvider(name, [...script])]),
  );
  const config: GatewayConfig = {
    ...defaultConfig,
    routes: {
      main: [
        { provider: "a", model: "m1" },
        { provider: "b", model: "m2" },
      ],
    },
    defaultRoute: "main",
    prices: {},
    maxRetriesPerTarget: 1,
    maxRepairAttempts: 1,
    timeoutMs: 50,
    backoffBaseMs: 0,
    ...overrides,
  };
  const router = new Router({ config, providers, sleep: async () => {} });
  return { router, providers };
}

describe("Router", () => {
  it("answers from the first target when it succeeds", async () => {
    const { router, providers } = setup({ a: [{ reply: "from a" }], b: [] });
    const res = await router.chat({ messages: user });
    expect(res.provider).toBe("a");
    expect(res.content).toBe("from a");
    expect(providers.get("b")!.calls).toHaveLength(0);
  });

  it("retries a retryable error on the same target", async () => {
    const { router } = setup({ a: [{ fail: 429 }, { reply: "ok" }], b: [] });
    const res = await router.chat({ messages: user });
    expect(res.provider).toBe("a");
    expect(res.attempts.map((a) => a.outcome)).toEqual(["provider_error", "ok"]);
  });

  it("falls back to the next target after retries run out", async () => {
    const { router } = setup({ a: [{ fail: 503 }, { fail: 503 }], b: [{ reply: "from b" }] });
    const res = await router.chat({ messages: user });
    expect(res.provider).toBe("b");
    expect(res.attempts).toHaveLength(3);
  });

  it("does not retry a non-retryable error, it moves on", async () => {
    const { router, providers } = setup({ a: [{ fail: 401 }], b: [{ reply: "from b" }] });
    const res = await router.chat({ messages: user });
    expect(res.provider).toBe("b");
    expect(providers.get("a")!.calls).toHaveLength(1);
  });

  it("treats a hang as a timeout and falls back", async () => {
    const { router } = setup(
      { a: [{ hang: true }], b: [{ reply: "from b" }] },
      { maxRetriesPerTarget: 0 },
    );
    const res = await router.chat({ messages: user });
    expect(res.provider).toBe("b");
    expect(res.attempts[0]!.outcome).toBe("timeout");
  });

  it("skips providers with no key and says so", async () => {
    const { router } = setup({ b: [{ reply: "from b" }] });
    const res = await router.chat({ messages: user });
    expect(res.attempts[0]).toMatchObject({ provider: "a", outcome: "skipped" });
    expect(res.provider).toBe("b");
  });

  it("throws AllTargetsFailedError with the full history when everything fails", async () => {
    const { router } = setup({ a: [{ fail: 500 }, { fail: 500 }], b: [{ fail: 400 }] });
    const err = await router.chat({ messages: user }).catch((e) => e);
    expect(err).toBeInstanceOf(AllTargetsFailedError);
    expect((err as AllTargetsFailedError).attempts).toHaveLength(3);
  });

  it("pins one target with model, skipping the route", async () => {
    const { router } = setup({ a: [], b: [{ reply: "pinned" }] });
    const res = await router.chat({ messages: user, model: "b/m9" });
    expect(res).toMatchObject({ provider: "b", model: "m9", content: "pinned" });
  });

  it("rejects an unknown route and a malformed model", () => {
    const { router } = setup({});
    expect(() => router.resolveTargets({ messages: user, route: "nope" })).toThrow(BadRequestError);
    expect(() => router.resolveTargets({ messages: user, model: "no-slash" })).toThrow(BadRequestError);
  });

  it("totals cost from configured prices, and reports null when a price is missing", async () => {
    const priced = setup(
      { a: [{ reply: "x".repeat(400) }] },
      { prices: { "a/m1": { inputPerMTok: 1_000_000, outputPerMTok: 1_000_000 } } },
    );
    const res = await priced.router.chat({ messages: user });
    expect(res.costUsd).toBe(res.usage.inputTokens + res.usage.outputTokens);

    const unpriced = setup({ a: [{ reply: "x" }] });
    expect((await unpriced.router.chat({ messages: user })).costUsd).toBeNull();
  });
});

describe("Router with a JSON schema", () => {
  const schema = {
    type: "object",
    properties: { ticker: { type: "string" }, score: { type: "number" } },
    required: ["ticker", "score"],
    additionalProperties: false,
  };

  it("parses and returns JSON that matches, even inside code fences", async () => {
    const { router } = setup({ a: [{ reply: '```json\n{"ticker":"AAPL","score":0.8}\n```' }] });
    const res = await router.chat({ messages: user, jsonSchema: schema });
    expect(res.parsed).toEqual({ ticker: "AAPL", score: 0.8 });
  });

  it("asks the same model to repair a schema mismatch, sending its own reply back", async () => {
    const { router, providers } = setup({
      a: [{ reply: '{"ticker":"AAPL"}' }, { reply: '{"ticker":"AAPL","score":1}' }],
    });
    const res = await router.chat({ messages: user, jsonSchema: schema });
    expect(res.attempts.map((a) => a.outcome)).toEqual(["schema_mismatch", "ok"]);
    const repairCall = providers.get("a")!.calls[1]!;
    expect(repairCall.messages.at(-2)).toEqual({ role: "assistant", content: '{"ticker":"AAPL"}' });
    expect(repairCall.messages.at(-1)!.content).toMatch(/score/);
  });

  it("falls back when repairs run out on invalid JSON", async () => {
    const { router } = setup({
      a: [{ reply: "not json" }, { reply: "still not" }],
      b: [{ reply: '{"ticker":"MSFT","score":2}' }],
    });
    const res = await router.chat({ messages: user, jsonSchema: schema });
    expect(res.provider).toBe("b");
    expect(res.attempts.map((a) => a.outcome)).toEqual(["invalid_json", "invalid_json", "ok"]);
  });

  it("puts the schema in a system message and asks the provider for JSON", async () => {
    const { router, providers } = setup({ a: [{ reply: '{"ticker":"A","score":1}' }] });
    await router.chat({ messages: user, jsonSchema: schema });
    const call = providers.get("a")!.calls[0]!;
    expect(call.wantJson).toBe(true);
    expect(call.messages[0]!.role).toBe("system");
  });

  it("rejects a broken schema before calling any model", async () => {
    const { router, providers } = setup({ a: [] });
    await expect(
      router.chat({ messages: user, jsonSchema: { type: "not-a-type" } }),
    ).rejects.toBeInstanceOf(BadRequestError);
    expect(providers.get("a")!.calls).toHaveLength(0);
  });
});
