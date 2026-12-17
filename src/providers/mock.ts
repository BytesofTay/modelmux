import type { Provider, ProviderRequest, ProviderResponse } from "../types.js";
import { ProviderError } from "../errors.js";

/** One scripted step: a reply, a failure, or a hang (to test timeouts). */
export type MockStep =
  | { reply: string }
  | { fail: number } // HTTP status to simulate
  | { hang: true };

/**
 * A provider that needs no key and costs nothing. With no script it echoes the last
 * user message (or returns `{}` when JSON is wanted). With a script it plays each
 * step in order, which is how the tests drive fallback and retry paths.
 */
export class MockProvider implements Provider {
  readonly calls: ProviderRequest[] = [];

  constructor(
    readonly name = "mock",
    private readonly script: MockStep[] = [],
  ) {}

  async complete(req: ProviderRequest): Promise<ProviderResponse> {
    this.calls.push(req);
    const step = this.script.shift();

    if (step && "fail" in step) {
      const retryable = step.fail === 429 || step.fail >= 500;
      throw new ProviderError(`HTTP ${step.fail}: mock failure`, this.name, step.fail, retryable);
    }
    if (step && "hang" in step) {
      return new Promise((_, reject) => {
        req.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      });
    }

    const lastUser = [...req.messages].reverse().find((m) => m.role === "user");
    const content = step ? step.reply : req.wantJson ? "{}" : `echo: ${lastUser?.content ?? ""}`;
    return {
      content,
      usage: {
        inputTokens: req.messages.reduce((n, m) => n + Math.ceil(m.content.length / 4), 0),
        outputTokens: Math.ceil(content.length / 4),
      },
    };
  }
}
