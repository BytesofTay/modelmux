import { afterEach, describe, expect, it, vi } from "vitest";
import { ProviderError } from "../src/errors.js";
import { AnthropicProvider } from "../src/providers/anthropic.js";
import { GoogleProvider } from "../src/providers/google.js";
import { OpenAICompatibleProvider } from "../src/providers/openai-compatible.js";
import type { ProviderRequest } from "../src/types.js";

/** Replace fetch with a stub that records the request and returns `body` with `status`. */
function stubFetch(status: number, body: unknown) {
  const calls: { url: string; init: RequestInit }[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), { status });
  });
  return calls;
}

const req: ProviderRequest = {
  model: "some-model",
  messages: [
    { role: "system", content: "be brief" },
    { role: "user", content: "hello" },
    { role: "assistant", content: "hi" },
    { role: "user", content: "again" },
  ],
  maxTokens: 100,
  wantJson: true,
};

afterEach(() => vi.unstubAllGlobals());

describe("OpenAI-compatible adapter", () => {
  it("sends chat-completions format and reads the reply and usage", async () => {
    const calls = stubFetch(200, {
      choices: [{ message: { content: "yo" } }],
      usage: { prompt_tokens: 7, completion_tokens: 2 },
    });
    const p = new OpenAICompatibleProvider("openai", "https://api.example/v1", "KEY");
    const res = await p.complete(req);

    expect(res).toEqual({ content: "yo", usage: { inputTokens: 7, outputTokens: 2 } });
    expect(calls[0]!.url).toBe("https://api.example/v1/chat/completions");
    const sent = JSON.parse(calls[0]!.init.body as string);
    expect(sent.messages).toHaveLength(4);
    expect(sent.response_format).toEqual({ type: "json_object" });
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe("Bearer KEY");
  });

  it("marks 429 retryable and 401 not", async () => {
    const p = new OpenAICompatibleProvider("openai", "https://api.example/v1", "KEY");
    stubFetch(429, { error: "slow down" });
    await expect(p.complete(req)).rejects.toMatchObject({ retryable: true, status: 429 });
    stubFetch(401, { error: "bad key" });
    await expect(p.complete(req)).rejects.toMatchObject({ retryable: false, status: 401 });
  });
});

describe("Anthropic adapter", () => {
  it("moves the system prompt to the top-level field", async () => {
    const calls = stubFetch(200, {
      content: [{ type: "text", text: "yo" }],
      usage: { input_tokens: 5, output_tokens: 1 },
    });
    const res = await new AnthropicProvider("KEY", "https://api.example/v1").complete(req);

    expect(res.content).toBe("yo");
    const sent = JSON.parse(calls[0]!.init.body as string);
    expect(sent.system).toBe("be brief");
    expect(sent.messages.map((m: any) => m.role)).toEqual(["user", "assistant", "user"]);
    expect((calls[0]!.init.headers as Record<string, string>)["x-api-key"]).toBe("KEY");
  });
});

describe("Google adapter", () => {
  it("maps assistant to model and asks for JSON output", async () => {
    const calls = stubFetch(200, {
      candidates: [{ content: { parts: [{ text: "yo" }] } }],
      usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 1 },
    });
    const res = await new GoogleProvider("KEY", "https://api.example/v1beta").complete(req);

    expect(res.usage).toEqual({ inputTokens: 4, outputTokens: 1 });
    expect(calls[0]!.url).toBe("https://api.example/v1beta/models/some-model:generateContent");
    const sent = JSON.parse(calls[0]!.init.body as string);
    expect(sent.contents.map((c: any) => c.role)).toEqual(["user", "model", "user"]);
    expect(sent.systemInstruction.parts[0].text).toBe("be brief");
    expect(sent.generationConfig.responseMimeType).toBe("application/json");
  });

  it("turns an empty reply into a retryable ProviderError", async () => {
    stubFetch(200, { candidates: [] });
    const err = await new GoogleProvider("KEY").complete(req).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.retryable).toBe(true);
  });
});
