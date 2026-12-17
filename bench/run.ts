/**
 * Run the structured-output benchmark.
 *
 *   npm run bench -- --models openai/gpt-5-mini,anthropic/claude-haiku-5-5 --estimate
 *   npm run bench -- --models openai/gpt-5-mini --max-usd 2
 *   npm run bench -- --models mock/oracle,mock/sloppy          (free dry run)
 *   npm run bench -- --with-direct      (also run each model on its vendor's own API, if that key is set)
 *
 * For each (model, task): ask once; if the output is not valid JSON for the schema, send the
 * model its reply and the error and ask once more (the same repair step the gateway uses).
 * Provider errors (rate limits, 5xx) are retried and, if they persist, recorded as errors,
 * not as invalid output. Results go to bench/results/<timestamp>.json.
 */
import "dotenv/config";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseTarget } from "../src/config.js";
import { ProviderError } from "../src/errors.js";
import { providersFromEnv } from "../src/providers/index.js";
import { checkOutput, compileSchema, repairMessages, schemaInstruction } from "../src/schema.js";
import type { Message, Provider, ProviderResponse } from "../src/types.js";
import { grade } from "./grade.js";
import { mockReply } from "./mock-models.js";
import { tasks as allTasks, type BenchTask } from "./tasks.js";

const here = dirname(fileURLToPath(import.meta.url));

export interface ModelInfo {
  id: string;
  inputPerMTok: number | null;
  outputPerMTok: number | null;
  reasoning: boolean;
  default?: boolean;
  /** The same model on its vendor's own API, e.g. "openai/gpt-5-mini". Used by --with-direct. */
  direct?: string;
  /** Set on a direct twin: the OpenRouter id it is compared against. */
  pairOf?: string;
}

/**
 * For --with-direct: the vendor-API twin of each model that has one and whose vendor key is set.
 * Per-token prices are copied from the OpenRouter entry (OpenRouter lists vendor prices; its fee
 * is charged when buying credits, not per token), so cost differences come from token counts.
 */
export function directTwins(models: ModelInfo[], hasProvider: (name: string) => boolean) {
  const twins: ModelInfo[] = [];
  const skipped: string[] = [];
  for (const m of models) {
    if (!m.direct) continue;
    const { provider } = parseTarget(m.direct);
    if (!hasProvider(provider)) {
      skipped.push(`${m.direct} (no ${provider.toUpperCase()} key)`);
      continue;
    }
    twins.push({
      id: m.direct,
      inputPerMTok: m.inputPerMTok,
      outputPerMTok: m.outputPerMTok,
      reasoning: m.reasoning,
      pairOf: m.id,
    });
  }
  return { twins, skipped };
}

export interface BenchRecord {
  model: string;
  taskId: string;
  family: string;
  run: number;
  /** Provider error that survived retries; the task is excluded from validity rates. */
  error?: string;
  firstTryValid: boolean;
  validAfterRepair: boolean;
  firstFailure?: { outcome: string; error: string };
  correct: boolean;
  wrong: string[];
  latencyMs: number; // first attempt only
  usage: { inputTokens: number; outputTokens: number };
  costUsd: number | null;
  firstReply: string;
  repairReply?: string;
}

export interface BenchResults {
  meta: {
    startedAt: string;
    finishedAt: string;
    models: ModelInfo[];
    taskCount: number;
    repeat: number;
    maxTokens: number;
    pricesCheckedOn: string | null;
    method: string;
  };
  records: BenchRecord[];
}

// ---------- args ----------

function parseArgs(argv: string[]) {
  const args: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (!a.startsWith("--")) continue;
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) args[a.slice(2)] = true;
    else {
      args[a.slice(2)] = next;
      i++;
    }
  }
  return args;
}

export function loadModels(): { models: ModelInfo[]; pricesCheckedOn: string | null } {
  const raw = JSON.parse(readFileSync(join(here, "models.json"), "utf8"));
  return { models: raw.models, pricesCheckedOn: raw.pricesCheckedOn };
}

export function selectTasks(filter?: string, limit?: number): BenchTask[] {
  let list = allTasks;
  if (filter) {
    const wanted = filter.split(",");
    list = list.filter((t) => wanted.includes(t.family) || wanted.includes(t.id));
  }
  return limit ? list.slice(0, limit) : list;
}

export function buildMessages(task: BenchTask): Message[] {
  return [
    { role: "system", content: schemaInstruction(task.schema) },
    { role: "user", content: `${task.instruction}\n\n---\n${task.input}` },
  ];
}

// ---------- cost ----------

const approxTokens = (s: string) => Math.ceil(s.length / 4);

export function cost(model: ModelInfo, usage: { inputTokens: number; outputTokens: number }): number | null {
  if (model.inputPerMTok === null || model.outputPerMTok === null) return null;
  return (usage.inputTokens * model.inputPerMTok + usage.outputTokens * model.outputPerMTok) / 1e6;
}

/**
 * A deliberately high estimate: input from prompt length, output from the reference answer's
 * length, plus a flat allowance for hidden reasoning tokens, plus 25% for repair calls.
 */
export function estimate(models: ModelInfo[], tasks: BenchTask[], repeat: number, reasoningTokens = 1500) {
  return models.map((m) => {
    let inTok = 0;
    let outTok = 0;
    for (const t of tasks) {
      inTok += buildMessages(t).reduce((n, msg) => n + approxTokens(msg.content), 0);
      outTok += approxTokens(JSON.stringify(t.answer)) + (m.reasoning ? reasoningTokens : 0);
    }
    const usage = { inputTokens: inTok * repeat * 1.25, outputTokens: outTok * repeat * 1.25 };
    return { model: m.id, ...usage, costUsd: cost(m, usage) };
  });
}

// ---------- calling ----------

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function callWithRetry(
  provider: Provider,
  model: string,
  messages: Message[],
  maxTokens: number,
  timeoutMs: number,
): Promise<ProviderResponse & { latencyMs: number }> {
  for (let attempt = 0; ; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const t0 = Date.now();
    try {
      const res = await provider.complete({ model, messages, maxTokens, wantJson: true, signal: controller.signal });
      return { ...res, latencyMs: Date.now() - t0 };
    } catch (err) {
      const retryable = controller.signal.aborted || (err instanceof ProviderError && err.retryable);
      if (!retryable || attempt >= 3) {
        throw controller.signal.aborted ? new Error(`timed out after ${timeoutMs} ms`) : err;
      }
      await sleep(1000 * 2 ** attempt + Math.random() * 500);
    } finally {
      clearTimeout(timer);
    }
  }
}

export async function runOne(
  model: ModelInfo,
  task: BenchTask,
  run: number,
  call: (messages: Message[], attempt: 1 | 2) => Promise<ProviderResponse & { latencyMs: number }>,
): Promise<BenchRecord> {
  const validate = compileSchema(task.schema);
  const messages = buildMessages(task);
  const base = { model: model.id, taskId: task.id, family: task.family, run };
  const usage = { inputTokens: 0, outputTokens: 0 };

  let first;
  try {
    first = await call(messages, 1);
  } catch (err) {
    return { ...base, error: (err as Error).message, firstTryValid: false, validAfterRepair: false, correct: false, wrong: [], latencyMs: 0, usage, costUsd: 0, firstReply: "" };
  }
  usage.inputTokens += first.usage.inputTokens;
  usage.outputTokens += first.usage.outputTokens;

  const firstCheck = checkOutput(first.content, validate);
  let finalCheck = firstCheck;
  let repairReply: string | undefined;

  if (!firstCheck.ok) {
    try {
      const second = await call(repairMessages(messages, first.content, firstCheck.error), 2);
      usage.inputTokens += second.usage.inputTokens;
      usage.outputTokens += second.usage.outputTokens;
      repairReply = second.content.slice(0, 2000);
      finalCheck = checkOutput(second.content, validate);
    } catch {
      // A provider error on the repair call counts as a failed repair.
    }
  }

  const g = finalCheck.ok ? grade(finalCheck.value, task.answer, task.check) : { correct: false, wrong: [] };
  return {
    ...base,
    firstTryValid: firstCheck.ok,
    validAfterRepair: finalCheck.ok,
    ...(firstCheck.ok ? {} : { firstFailure: { outcome: firstCheck.outcome, error: firstCheck.error.slice(0, 300) } }),
    correct: g.correct,
    wrong: g.wrong,
    latencyMs: first.latencyMs,
    usage,
    costUsd: cost(model, usage),
    firstReply: first.content.slice(0, 2000),
    ...(repairReply !== undefined ? { repairReply } : {}),
  };
}

async function pool<T>(items: T[], concurrency: number, worker: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      while (next < items.length) await worker(items[next++]!);
    }),
  );
}

// ---------- main ----------

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const { models: catalog, pricesCheckedOn } = loadModels();
  const ids = typeof args.models === "string" ? args.models.split(",") : catalog.filter((m) => m.default).map((m) => m.id);
  if (ids.length === 0) throw new Error("no models: pass --models or mark defaults in bench/models.json");

  const selected: ModelInfo[] = ids.map((id) => {
    parseTarget(id);
    return catalog.find((m) => m.id === id) ?? { id, inputPerMTok: null, outputPerMTok: null, reasoning: true };
  });
  const providers = providersFromEnv(process.env);
  let models = selected;
  if (args["with-direct"]) {
    const { twins, skipped } = directTwins(selected, (p) => providers.has(p));
    for (const s of skipped) console.log(`  skipping direct twin ${s}`);
    models = [...selected, ...twins.filter((t) => !selected.some((m) => m.id === t.id))];
  }
  const tasks = selectTasks(args.tasks as string | undefined, args.limit ? Number(args.limit) : undefined);
  const repeat = Number(args.repeat ?? 1);
  const maxTokens = Number(args["max-tokens"] ?? 4000);
  const concurrency = Number(args.concurrency ?? 4);
  const maxUsd = args["max-usd"] !== undefined ? Number(args["max-usd"]) : Infinity;

  const est = estimate(models, tasks, repeat);
  console.log(`${tasks.length} tasks x ${models.length} models x ${repeat} run(s)`);
  for (const e of est) {
    const c = e.costUsd === null ? "unknown (no price in models.json)" : `~$${e.costUsd.toFixed(3)}`;
    console.log(`  ${e.model.padEnd(40)} ~${Math.round(e.inputTokens)} in / ~${Math.round(e.outputTokens)} out tokens, ${c}`);
  }
  const knownTotal = est.reduce((s, e) => s + (e.costUsd ?? 0), 0);
  console.log(`  estimated total (priced models): ~$${knownTotal.toFixed(2)}`);
  if (args.estimate) return;

  for (const m of models) {
    const { provider } = parseTarget(m.id);
    if (provider !== "mock" && !providers.has(provider)) {
      throw new Error(`no API key for ${provider} (needed by ${m.id}); add it to .env`);
    }
  }

  const jobs = models.flatMap((m) => tasks.flatMap((t) => Array.from({ length: repeat }, (_, r) => ({ m, t, r: r + 1 }))));
  const records: BenchRecord[] = [];
  let spent = 0;
  let stoppedForBudget = false;
  const startedAt = new Date().toISOString();

  await pool(jobs, concurrency, async ({ m, t, r }) => {
    if (spent >= maxUsd) {
      stoppedForBudget = true;
      return;
    }
    const { provider: pName, model } = parseTarget(m.id);
    const call =
      pName === "mock"
        ? async (_msgs: Message[], attempt: 1 | 2) => ({ ...mockReply(model, t, attempt), latencyMs: 1 })
        : (msgs: Message[]) => callWithRetry(providers.get(pName)!, model, msgs, maxTokens, 120_000);

    const rec = await runOne(m, t, r, call);
    records.push(rec);
    spent += rec.costUsd ?? 0;
    const mark = rec.error ? "E" : rec.firstTryValid ? (rec.correct ? "✓" : "~") : rec.validAfterRepair ? "r" : "✗";
    process.stdout.write(mark);
  });
  process.stdout.write("\n");
  if (stoppedForBudget) console.log(`Stopped early: spent ~$${spent.toFixed(3)} reached --max-usd ${maxUsd}.`);

  const results: BenchResults = {
    meta: {
      startedAt,
      finishedAt: new Date().toISOString(),
      models,
      taskCount: tasks.length,
      repeat,
      maxTokens,
      pricesCheckedOn,
      method:
        "System prompt carries the JSON Schema; provider JSON mode on where offered (OpenAI/OpenRouter json_object, Gemini responseMimeType; Anthropic has none in this adapter). One repair turn on failure. Default temperature.",
    },
    records,
  };
  const outDir = join(here, "results");
  mkdirSync(outDir, { recursive: true });
  const outFile = (args.out as string) ?? join(outDir, `${startedAt.replace(/[:.]/g, "-")}.json`);
  writeFileSync(outFile, JSON.stringify(results, null, 2));
  console.log(`spent ~$${spent.toFixed(4)} (priced models)\nwrote ${outFile}\nnext: npm run bench:report -- ${outFile}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
