import type { Provider, ProviderRequest, ProviderResponse } from "../types.js";
import { ProviderError } from "../errors.js";
import { postJson } from "./http.js";

/** Anthropic's Messages API: system prompt is a top-level field, not a message. */
export class AnthropicProvider implements Provider {
  readonly name = "anthropic";

  constructor(
    private readonly apiKey: string,
    private readonly baseUrl = "https://api.anthropic.com/v1",
  ) {}

  async complete(req: ProviderRequest): Promise<ProviderResponse> {
    const system = req.messages
      .filter((m) => m.role === "system")
      .map((m) => m.content)
      .join("\n\n");
    const messages = req.messages
      .filter((m) => m.role !== "system")
      .map((m) => ({ role: m.role, content: m.content }));

    const body: Record<string, unknown> = {
      model: req.model,
      max_tokens: req.maxTokens,
      messages,
    };
    if (system) body.system = system;
    if (req.temperature !== undefined) body.temperature = req.temperature;

    const data = await postJson(
      this.name,
      `${this.baseUrl}/messages`,
      { "x-api-key": this.apiKey, "anthropic-version": "2023-06-01" },
      body,
      req.signal,
    );

    const content = Array.isArray(data?.content)
      ? data.content
          .filter((b: any) => b.type === "text")
          .map((b: any) => b.text)
          .join("")
      : undefined;
    if (typeof content !== "string") {
      throw new ProviderError("no text content in response", this.name, 200, true);
    }
    return {
      content,
      usage: {
        inputTokens: data.usage?.input_tokens ?? 0,
        outputTokens: data.usage?.output_tokens ?? 0,
      },
    };
  }
}
