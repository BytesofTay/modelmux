import type { Provider, ProviderRequest, ProviderResponse } from "../types.js";
import { ProviderError } from "../errors.js";
import { postJson } from "./http.js";

/** Gemini's generateContent API: "assistant" is called "model", system goes in systemInstruction. */
export class GoogleProvider implements Provider {
  readonly name = "google";

  constructor(
    private readonly apiKey: string,
    private readonly baseUrl = "https://generativelanguage.googleapis.com/v1beta",
  ) {}

  async complete(req: ProviderRequest): Promise<ProviderResponse> {
    const system = req.messages
      .filter((m) => m.role === "system")
      .map((m) => m.content)
      .join("\n\n");
    const contents = req.messages
      .filter((m) => m.role !== "system")
      .map((m) => ({
        role: m.role === "assistant" ? "model" : "user",
        parts: [{ text: m.content }],
      }));

    const generationConfig: Record<string, unknown> = { maxOutputTokens: req.maxTokens };
    if (req.temperature !== undefined) generationConfig.temperature = req.temperature;
    if (req.wantJson) generationConfig.responseMimeType = "application/json";

    const body: Record<string, unknown> = { contents, generationConfig };
    if (system) body.systemInstruction = { parts: [{ text: system }] };

    const data = await postJson(
      this.name,
      `${this.baseUrl}/models/${encodeURIComponent(req.model)}:generateContent`,
      { "x-goog-api-key": this.apiKey },
      body,
      req.signal,
    );

    const parts = data?.candidates?.[0]?.content?.parts;
    const content = Array.isArray(parts) ? parts.map((p: any) => p.text ?? "").join("") : undefined;
    if (typeof content !== "string") {
      throw new ProviderError("no candidate content in response", this.name, 200, true);
    }
    return {
      content,
      usage: {
        inputTokens: data.usageMetadata?.promptTokenCount ?? 0,
        outputTokens: data.usageMetadata?.candidatesTokenCount ?? 0,
      },
    };
  }
}
