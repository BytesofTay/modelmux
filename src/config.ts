import type { Target } from "./types.js";

/**
 * Price per million tokens, in USD. Fill these in from each provider's pricing page;
 * a model with no entry is logged with costUsd = null instead of a guessed number.
 */
export interface Price {
  inputPerMTok: number;
  outputPerMTok: number;
}

/**
 * One model you can reach two ways: straight from its vendor, or through OpenRouter.
 *
 * The workflow this encodes: try new models through OpenRouter (one key, every vendor),
 * keep niche vendors there, and once a model has proven itself for a real use case, call
 * the vendor's own API, which is often faster and cheaper (not always: measure it with
 * `npm run bench -- --with-direct`).
 */
export interface ModelAlias {
  /** Vendor API target, e.g. "openai/gpt-5-mini". Leave out for vendors you only use through OpenRouter. */
  direct?: string;
  /** OpenRouter model id, e.g. "openai/gpt-5-mini". */
  openrouter?: string;
  /**
   * experimental: OpenRouter only.
   * proven: the vendor API first, OpenRouter as the backup. With no vendor key yet,
   * the vendor target is skipped and OpenRouter answers, so adding a key later is the
   * whole switch.
   */
  stage: "experimental" | "proven";
}

/** A route step: a concrete target, or the name of a model alias. */
export type RouteStep = Target | string;

export interface GatewayConfig {
  /** Ordered fallback lists. The first target is tried first. Strings name entries in `models`. */
  routes: Record<string, RouteStep[]>;
  /** Named models. Send `"model": "<name>"` to use one, or put the name in a route. */
  models: Record<string, ModelAlias>;
  defaultRoute: string;
  prices: Record<string, Price>; // key: "provider/model"
  /** Tries per target for retryable provider errors (rate limits, 5xx, timeouts). */
  maxRetriesPerTarget: number;
  /** Extra tries per target when the output is not valid JSON for the schema. */
  maxRepairAttempts: number;
  timeoutMs: number;
  defaultMaxTokens: number;
  backoffBaseMs: number;
}

export const defaultConfig: GatewayConfig = {
  routes: {
    // Cheap and quick first, then step up. Each name tries its vendor API, then OpenRouter.
    fast: ["gpt-5-mini", "gemini-flash", "claude-haiku"],
    quality: [
      { provider: "anthropic", model: "claude-sonnet-5-5" },
      { provider: "openai", model: "gpt-5" },
      { provider: "google", model: "gemini-2.5-pro" },
    ],
    open: [
      { provider: "openrouter", model: "meta-llama/llama-3.3-70b-instruct" },
      { provider: "openai", model: "gpt-5-mini" },
    ],
    // New and niche models, all through OpenRouter.
    explore: ["deepseek-flash", "qwen4-35b", "llama-4-maverick"],
    mock: [{ provider: "mock", model: "echo" }],
  },
  models: {
    "gpt-5-mini": { stage: "proven", direct: "openai/gpt-5-mini", openrouter: "openai/gpt-5-mini" },
    "gemini-flash": { stage: "proven", direct: "google/gemini-2.5-flash", openrouter: "google/gemini-2.5-flash" },
    "claude-haiku": { stage: "proven", direct: "anthropic/claude-haiku-5-5", openrouter: "anthropic/claude-haiku-5.5" },
    "deepseek-flash": { stage: "experimental", openrouter: "deepseek/deepseek-v4.1-flash-1214" },
    "qwen4-35b": { stage: "experimental", openrouter: "qwen/qwen4-35b-a3b" },
    "llama-4-maverick": { stage: "experimental", openrouter: "meta-llama/llama-4-maverick" },
  },
  defaultRoute: "fast",
  prices: {
    "mock/echo": { inputPerMTok: 0, outputPerMTok: 0 },
    // Example shape only. Replace with current numbers before trusting the cost column.
    // "openai/gpt-5-mini": { inputPerMTok: 0, outputPerMTok: 0 },
  },
  maxRetriesPerTarget: 2,
  maxRepairAttempts: 1,
  timeoutMs: 30_000,
  defaultMaxTokens: 1024,
  backoffBaseMs: 250,
};

export function parseTarget(spec: string): Target {
  const slash = spec.indexOf("/");
  if (slash <= 0 || slash === spec.length - 1) {
    throw new Error(`model must look like "provider/model", got "${spec}"`);
  }
  return { provider: spec.slice(0, slash), model: spec.slice(slash + 1) };
}

/** The targets a model alias stands for, in the order they are tried. */
export function aliasTargets(name: string, alias: ModelAlias): Target[] {
  const viaRouter = alias.openrouter ? [{ provider: "openrouter", model: alias.openrouter }] : [];
  if (alias.stage === "experimental") {
    if (!alias.openrouter) throw new Error(`model "${name}" is experimental but has no openrouter id`);
    return viaRouter;
  }
  if (!alias.direct && !alias.openrouter) throw new Error(`model "${name}" needs a direct or openrouter id`);
  return [...(alias.direct ? [parseTarget(alias.direct)] : []), ...viaRouter];
}

/** Expand route steps into concrete targets, dropping repeats. Throws on an unknown alias. */
export function expandSteps(steps: RouteStep[], models: Record<string, ModelAlias>): Target[] {
  const out: Target[] = [];
  const seen = new Set<string>();
  for (const step of steps) {
    let targets: Target[];
    if (typeof step === "string") {
      const alias = models[step];
      if (!alias) throw new Error(`unknown model "${step}"`);
      targets = aliasTargets(step, alias);
    } else {
      targets = [step];
    }
    for (const t of targets) {
      const key = `${t.provider}/${t.model}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push(t);
      }
    }
  }
  return out;
}

/** Fail at startup, not on the first request, if a route names a model that does not exist. */
export function validateConfig(config: GatewayConfig): void {
  for (const [route, steps] of Object.entries(config.routes)) {
    try {
      expandSteps(steps, config.models);
    } catch (err) {
      throw new Error(`route "${route}": ${(err as Error).message}`);
    }
  }
  for (const [name, alias] of Object.entries(config.models)) aliasTargets(name, alias);
  if (!config.routes[config.defaultRoute]) throw new Error(`defaultRoute "${config.defaultRoute}" is not a route`);
}
