import type { Provider, ProviderRequest, ProviderResponse } from "../types.js";
import { ProviderError } from "../errors.js";
import { postJson } from "./http.js";

/**
 * OpenAI's Chat Completions format. OpenRouter speaks the same format, so one adapter
 * covers both (and Meta's Llama models, which this gateway reaches through OpenRouter).
 */
export class OpenAICompatibleProvider implements Provider {
  constructor(
    readonly name: string,
    private readonly baseUrl: string,
    private readonly apiKey: string,
    private readonly extraHeaders: Record<string, string> = {},
  ) {}

  async complete(req: ProviderRequest): Promise<ProviderResponse> {
    const body: Record<string, unknown> = {
      model: req.model,
      messages: req.messages,
      max_completion_tokens: req.maxTokens,
    };
    if (req.temperature !== undefined) body.temperature = req.temperature;
    if (req.wantJson) body.response_format = { type: "json_object" };

    const data = await postJson(
      this.name,
      `${this.baseUrl}/chat/completions`,
      { authorization: `Bearer ${this.apiKey}`, ...this.extraHeaders },
      body,
      req.signal,
    );

    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== "string") {
      throw new ProviderError("no message content in response", this.name, 200, true);
    }
    return {
      content,
      usage: {
        inputTokens: data.usage?.prompt_tokens ?? 0,
        outputTokens: data.usage?.completion_tokens ?? 0,
      },
    };
  }
}
