import { randomUUID } from "node:crypto";
import type { ValidateFunction } from "ajv";
import { parseTarget, type GatewayConfig } from "./config.js";
import { AllTargetsFailedError, ProviderError } from "./errors.js";
import type { ProviderRegistry } from "./providers/index.js";
import { checkOutput, compileSchema, schemaInstruction } from "./schema.js";
import type { Attempt, ChatRequest, ChatResult, Message, Target, Usage } from "./types.js";

export class BadRequestError extends Error {}

export interface RouterDeps {
  config: GatewayConfig;
  providers: ProviderRegistry;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class Router {
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;

  constructor(private readonly deps: RouterDeps) {
    this.sleep = deps.sleep ?? defaultSleep;
    this.now = deps.now ?? Date.now;
  }

  /** The ordered list of targets this request may use. */
  resolveTargets(req: ChatRequest): Target[] {
    if (req.model) {
      try {
        return [parseTarget(req.model)];
      } catch (err) {
        throw new BadRequestError((err as Error).message);
      }
    }
    const name = req.route ?? this.deps.config.defaultRoute;
    const targets = this.deps.config.routes[name];
    if (!targets) {
      const known = Object.keys(this.deps.config.routes).join(", ");
      throw new BadRequestError(`unknown route "${name}" (known: ${known})`);
    }
    return targets;
  }

  async chat(req: ChatRequest): Promise<ChatResult> {
    const { config, providers } = this.deps;
    const targets = this.resolveTargets(req);

    let validate: ValidateFunction | undefined;
    if (req.jsonSchema) {
      try {
        validate = compileSchema(req.jsonSchema);
      } catch (err) {
        throw new BadRequestError(`invalid jsonSchema: ${(err as Error).message}`);
      }
    }

    const baseMessages: Message[] = req.jsonSchema
      ? [{ role: "system", content: schemaInstruction(req.jsonSchema) }, ...req.messages]
      : req.messages;

    const attempts: Attempt[] = [];
    const usage: Usage = { inputTokens: 0, outputTokens: 0 };
    let costUsd: number | null = 0;
    const started = this.now();

    for (const target of targets) {
      const provider = providers.get(target.provider);
      if (!provider) {
        attempts.push({ ...target, outcome: "skipped", latencyMs: 0, error: "no API key configured" });
        continue;
      }

      let messages = baseMessages;
      let retries = 0;
      let repairs = 0;

      while (true) {
        const t0 = this.now();
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), config.timeoutMs);

        let content: string;
        try {
          const res = await provider.complete({
            model: target.model,
            messages,
            maxTokens: req.maxTokens ?? config.defaultMaxTokens,
            temperature: req.temperature,
            wantJson: Boolean(validate),
            signal: controller.signal,
          });
          content = res.content;
          usage.inputTokens += res.usage.inputTokens;
          usage.outputTokens += res.usage.outputTokens;
          costUsd = addCost(costUsd, this.price(target), res.usage);
        } catch (err) {
          const timedOut = controller.signal.aborted;
          const retryable = timedOut || (err instanceof ProviderError && err.retryable);
          attempts.push({
            ...target,
            outcome: timedOut ? "timeout" : "provider_error",
            latencyMs: this.now() - t0,
            error: timedOut ? `timed out after ${config.timeoutMs} ms` : (err as Error).message,
          });
          if (retryable && retries < config.maxRetriesPerTarget) {
            retries++;
            // Exponential backoff with jitter: base, 2x base, 4x base...
            const delay = config.backoffBaseMs * 2 ** (retries - 1);
            await this.sleep(delay + Math.random() * config.backoffBaseMs);
            continue;
          }
          break; // next target
        } finally {
          clearTimeout(timer);
        }

        if (!validate) {
          attempts.push({ ...target, outcome: "ok", latencyMs: this.now() - t0 });
          return this.result(target, content, undefined, usage, costUsd, started, attempts);
        }

        const check = checkOutput(content, validate);
        if (check.ok) {
          attempts.push({ ...target, outcome: "ok", latencyMs: this.now() - t0 });
          return this.result(target, content, check.value, usage, costUsd, started, attempts);
        }

        attempts.push({ ...target, outcome: check.outcome, latencyMs: this.now() - t0, error: check.error });
        if (repairs < config.maxRepairAttempts) {
          repairs++;
          // Show the model its own answer and what was wrong with it.
          messages = [
            ...messages,
            { role: "assistant", content },
            {
              role: "user",
              content: `That reply was not valid (${check.error}). Reply again with only the corrected JSON.`,
            },
          ];
          continue;
        }
        break; // next target
      }
    }

    throw new AllTargetsFailedError(attempts);
  }

  private price(target: Target) {
    return this.deps.config.prices[`${target.provider}/${target.model}`];
  }

  private result(
    target: Target,
    content: string,
    parsed: unknown,
    usage: Usage,
    costUsd: number | null,
    started: number,
    attempts: Attempt[],
  ): ChatResult {
    return {
      id: randomUUID(),
      provider: target.provider,
      model: target.model,
      content,
      ...(parsed !== undefined ? { parsed } : {}),
      usage,
      costUsd,
      latencyMs: this.now() - started,
      attempts,
    };
  }
}

/** Once any billed call has an unknown price, the total is unknown (null), never a guess. */
function addCost(
  total: number | null,
  price: { inputPerMTok: number; outputPerMTok: number } | undefined,
  usage: Usage,
): number | null {
  if (total === null || !price) return null;
  return total + (usage.inputTokens * price.inputPerMTok + usage.outputTokens * price.outputPerMTok) / 1e6;
}
