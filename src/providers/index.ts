import type { Provider } from "../types.js";
import { AnthropicProvider } from "./anthropic.js";
import { GoogleProvider } from "./google.js";
import { MockProvider } from "./mock.js";
import { OpenAICompatibleProvider } from "./openai-compatible.js";

export type ProviderRegistry = Map<string, Provider>;

/** Build adapters for every provider that has a key in the environment. The mock is always there. */
export function providersFromEnv(env: NodeJS.ProcessEnv = process.env): ProviderRegistry {
  const registry: ProviderRegistry = new Map();
  registry.set("mock", new MockProvider());

  if (env.OPENAI_API_KEY) {
    registry.set(
      "openai",
      new OpenAICompatibleProvider("openai", "https://api.openai.com/v1", env.OPENAI_API_KEY),
    );
  }
  if (env.ANTHROPIC_API_KEY) {
    registry.set("anthropic", new AnthropicProvider(env.ANTHROPIC_API_KEY));
  }
  if (env.GOOGLE_API_KEY) {
    registry.set("google", new GoogleProvider(env.GOOGLE_API_KEY));
  }
  if (env.OPENROUTER_API_KEY) {
    registry.set(
      "openrouter",
      new OpenAICompatibleProvider(
        "openrouter",
        "https://openrouter.ai/api/v1",
        env.OPENROUTER_API_KEY,
        { "x-title": "modelmux" },
        "max_tokens",
      ),
    );
  }
  return registry;
}
