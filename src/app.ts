import { randomUUID } from "node:crypto";
import express, { type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { aliasTargets, expandSteps, type GatewayConfig } from "./config.js";
import { AllTargetsFailedError } from "./errors.js";
import { RequestLog } from "./log.js";
import type { ProviderRegistry } from "./providers/index.js";
import { BadRequestError, Router } from "./router.js";
import type { ChatRequest } from "./types.js";

const chatBody = z.object({
  messages: z
    .array(
      z.object({
        role: z.enum(["system", "user", "assistant"]),
        content: z.string(),
      }),
    )
    .min(1),
  route: z.string().optional(),
  model: z.string().optional(),
  max_tokens: z.number().int().positive().max(32_000).optional(),
  temperature: z.number().min(0).max(2).optional(),
  json_schema: z.record(z.unknown()).optional(),
});

export interface AppDeps {
  config: GatewayConfig;
  providers: ProviderRegistry;
  log?: RequestLog;
  sleep?: (ms: number) => Promise<void>;
}

export function createApp(deps: AppDeps) {
  const router = new Router(deps);
  const log = deps.log ?? new RequestLog();
  const app = express();
  app.use(express.json({ limit: "1mb" }));

  app.get("/health", (_req, res) => {
    res.json({ ok: true, providers: [...deps.providers.keys()] });
  });

  app.get("/v1/routes", (_req, res) => {
    const { routes, models } = deps.config;
    const expanded = Object.fromEntries(
      Object.entries(routes).map(([name, steps]) => [name, expandSteps(steps, models)]),
    );
    res.json({ defaultRoute: deps.config.defaultRoute, routes, expanded });
  });

  // Each named model, which way it goes today, and whether that path has a key.
  app.get("/v1/models", (_req, res) => {
    const models = Object.entries(deps.config.models).map(([name, alias]) => {
      const targets = aliasTargets(name, alias).map((t) => ({
        ...t,
        path: t.provider === "openrouter" ? "openrouter" : "direct",
        available: deps.providers.has(t.provider),
      }));
      const active = targets.find((t) => t.available);
      return { name, stage: alias.stage, activePath: active?.path ?? "none", targets };
    });
    res.json({ models });
  });

  app.post("/v1/chat", async (req: Request, res: Response, next: NextFunction) => {
    const parsed = chatBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "invalid request", details: parsed.error.issues });
      return;
    }
    const b = parsed.data;
    const chatReq: ChatRequest = {
      messages: b.messages,
      route: b.route,
      model: b.model,
      maxTokens: b.max_tokens,
      temperature: b.temperature,
      jsonSchema: b.json_schema,
    };
    const route = b.model ? null : (b.route ?? deps.config.defaultRoute);
    const started = Date.now();

    try {
      const result = await router.chat(chatReq);
      log.add({
        id: result.id,
        at: new Date().toISOString(),
        route,
        provider: result.provider,
        model: result.model,
        ok: true,
        latencyMs: result.latencyMs,
        usage: result.usage,
        costUsd: result.costUsd,
        attempts: result.attempts,
      });
      res.json(result);
    } catch (err) {
      if (err instanceof BadRequestError) {
        res.status(400).json({ error: err.message });
        return;
      }
      if (err instanceof AllTargetsFailedError) {
        const id = randomUUID();
        log.add({
          id,
          at: new Date().toISOString(),
          route,
          provider: null,
          model: null,
          ok: false,
          latencyMs: Date.now() - started,
          usage: { inputTokens: 0, outputTokens: 0 },
          costUsd: null,
          attempts: err.attempts,
        });
        res.status(502).json({ id, error: "all targets failed", attempts: err.attempts });
        return;
      }
      next(err);
    }
  });

  app.get("/v1/logs", (req, res) => {
    const limit = Math.min(500, Number(req.query.limit) || 50);
    res.json(log.recent(limit));
  });

  app.get("/v1/stats", (_req, res) => {
    res.json(log.stats());
  });

  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    console.error(err);
    res.status(500).json({ error: "internal error" });
  });

  return app;
}
