import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { defaultConfig, type GatewayConfig } from "../src/config.js";
import { MockProvider } from "../src/providers/mock.js";

function app(scripts: Record<string, ConstructorParameters<typeof MockProvider>[1]> = {}) {
  const providers = new Map(
    Object.entries({ mock: [], ...scripts }).map(([n, s]) => [n, new MockProvider(n, s)]),
  );
  const config: GatewayConfig = {
    ...defaultConfig,
    routes: {
      mock: [{ provider: "mock", model: "echo" }],
      flaky: [
        { provider: "flaky", model: "f1" },
        { provider: "mock", model: "echo" },
      ],
      broken: [{ provider: "flaky", model: "f1" }],
    },
    defaultRoute: "mock",
    maxRetriesPerTarget: 0,
    backoffBaseMs: 0,
  };
  return createApp({ config, providers, sleep: async () => {} });
}

describe("HTTP API", () => {
  it("POST /v1/chat answers through the default route", async () => {
    const res = await request(app())
      .post("/v1/chat")
      .send({ messages: [{ role: "user", content: "ping" }] });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ provider: "mock", content: "echo: ping", costUsd: 0 });
  });

  it("returns 400 for a bad body and for an unknown route", async () => {
    const a = app();
    expect((await request(a).post("/v1/chat").send({ messages: [] })).status).toBe(400);
    const unknown = await request(a)
      .post("/v1/chat")
      .send({ route: "nope", messages: [{ role: "user", content: "x" }] });
    expect(unknown.status).toBe(400);
    expect(unknown.body.error).toMatch(/unknown route/);
  });

  it("returns 502 with the attempt history when every target fails", async () => {
    const res = await request(app({ flaky: [{ fail: 500 }] }))
      .post("/v1/chat")
      .send({ route: "broken", messages: [{ role: "user", content: "x" }] });
    expect(res.status).toBe(502);
    expect(res.body.attempts[0]).toMatchObject({ provider: "flaky", outcome: "provider_error" });
  });

  it("records requests in /v1/logs and /v1/stats, counting fallbacks", async () => {
    const a = app({ flaky: [{ fail: 503 }] });
    await request(a).post("/v1/chat").send({ route: "flaky", messages: [{ role: "user", content: "x" }] });
    await request(a).post("/v1/chat").send({ messages: [{ role: "user", content: "y" }] });

    const logs = await request(a).get("/v1/logs");
    expect(logs.body).toHaveLength(2);
    expect(logs.body[1]).toMatchObject({ route: "flaky", provider: "mock", ok: true });

    const stats = await request(a).get("/v1/stats");
    expect(stats.body).toMatchObject({ requests: 2, ok: 2, fallbackRequests: 1 });
    const flaky = stats.body.targets.find((t: any) => t.target === "flaky/f1");
    expect(flaky).toMatchObject({ calls: 1, ok: 0, successRate: 0 });
  });

  it("GET /health lists the configured providers", async () => {
    const res = await request(app()).get("/health");
    expect(res.body).toEqual({ ok: true, providers: ["mock"] });
  });
});
