import type { Target } from "./types.js";

/**
 * Price per million tokens, in USD. Fill these in from each provider's pricing page;
 * a model with no entry is logged with costUsd = null instead of a guessed number.
 */
export interface Price {
  inputPerMTok: number;
  outputPerMTok: number;
}

export interface GatewayConfig {
  /** Ordered fallback lists. The first target is tried first. */
  routes: Record<string, Target[]>;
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
    // Cheap and quick first, then step up.
    fast: [
      { provider: "openai", model: "gpt-5-mini" },
      { provider: "google", model: "gemini-2.5-flash" },
      { provider: "anthropic", model: "claude-haiku-5-5" },
    ],
    quality: [
      { provider: "anthropic", model: "claude-sonnet-5-5" },
      { provider: "openai", model: "gpt-5" },
      { provider: "google", model: "gemini-2.5-pro" },
    ],
    open: [
      { provider: "openrouter", model: "meta-llama/llama-3.3-70b-instruct" },
      { provider: "openai", model: "gpt-5-mini" },
    ],
    mock: [{ provider: "mock", model: "echo" }],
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
