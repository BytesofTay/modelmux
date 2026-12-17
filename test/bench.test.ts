import { describe, expect, it } from "vitest";
import { getPath, grade, sameValue } from "../bench/grade.js";
import { mockReply } from "../bench/mock-models.js";
import { directComparison, renderReport, summarize } from "../bench/report.js";
import { directTwins, estimate, runOne, type BenchRecord, type ModelInfo } from "../bench/run.js";
import { tasks } from "../bench/tasks.js";
import { compileSchema } from "../src/schema.js";

describe("benchmark task set", () => {
  it("has 50 tasks with unique ids", () => {
    expect(tasks).toHaveLength(50);
    expect(new Set(tasks.map((t) => t.id)).size).toBe(50);
  });

  it.each(tasks.map((t) => [t.id, t] as const))("%s: reference answer matches its own schema", (_id, t) => {
    const validate = compileSchema(t.schema);
    expect(validate(t.answer), JSON.stringify(validate.errors)).toBe(true);
  });

  it.each(tasks.map((t) => [t.id, t] as const))("%s: every check path exists in the answer", (_id, t) => {
    for (const p of t.check) {
      const v = getPath(t.answer, p);
      const values = Array.isArray(v) && p.includes("[]") ? v : [v];
      for (const x of values) expect(typeof x === "symbol", `${p} missing`).toBe(false);
    }
  });
});

describe("grading", () => {
  const answer = { total: 12.25, currency: "USD", items: [{ q: 2 }, { q: 1 }], nested: { city: "New York" } };

  it("fans out over arrays and ignores order", () => {
    expect(getPath(answer, "items[].q")).toEqual([2, 1]);
    expect(grade({ ...answer, items: [{ q: 1 }, { q: 2 }] }, answer, ["items[].q"]).correct).toBe(true);
  });

  it("ignores case and spacing in strings, tiny float noise in numbers", () => {
    expect(sameValue("  new   YORK ", "New York")).toBe(true);
    expect(sameValue(0.1 + 0.2, 0.3)).toBe(true);
  });

  it("reports which paths were wrong, including missing ones", () => {
    const g = grade({ total: 12, currency: "USD" }, answer, ["total", "currency", "nested.city"]);
    expect(g).toEqual({ correct: false, wrong: ["total", "nested.city"] });
  });

  it("does not treat null and missing as the same", () => {
    expect(grade({}, { unit: null }, ["unit"]).correct).toBe(false);
    expect(grade({ unit: null }, { unit: null }, ["unit"]).correct).toBe(true);
  });
});

describe("benchmark runner (mock models)", () => {
  const oracle: ModelInfo = { id: "mock/oracle", inputPerMTok: 0, outputPerMTok: 0, reasoning: false };
  const sloppy: ModelInfo = { id: "mock/sloppy", inputPerMTok: 1, outputPerMTok: 2, reasoning: false };
  const callFor = (m: string, t: (typeof tasks)[number]) => async (_: unknown, attempt: 1 | 2) => ({
    ...mockReply(m, t, attempt),
    latencyMs: 5,
  });

  it("the oracle is valid and correct on every task", async () => {
    for (const t of tasks) {
      const r = await runOne(oracle, t, 1, callFor("oracle", t));
      expect(r, t.id).toMatchObject({ firstTryValid: true, correct: true });
    }
  });

  it("the sloppy model fails first tries, repairs them, and is sometimes wrong", async () => {
    const records = await Promise.all(tasks.map((t) => runOne(sloppy, t, 1, callFor("sloppy", t))));
    const [s] = summarize(records);
    expect(s!.firstTry).toBeLessThan(50);
    expect(s!.afterRepair).toBe(50); // every mock failure is fixed on the repair turn
    expect(s!.invalidJson).toBeGreaterThan(0);
    expect(s!.schemaMismatch).toBeGreaterThan(0);
    expect(s!.correct).toBeLessThan(50);
    expect(s!.costPer1kTasks).toBeGreaterThan(0);
  });

  it("records a persistent provider error as an error, not as invalid output", async () => {
    const r = await runOne(oracle, tasks[0]!, 1, async () => {
      throw new Error("HTTP 503");
    });
    expect(r.error).toBe("HTTP 503");
    expect(summarize([r])[0]).toMatchObject({ graded: 0, errors: 1 });
  });

  it("renders a leaderboard", async () => {
    const records = [
      ...(await Promise.all(tasks.map((t) => runOne(oracle, t, 1, callFor("oracle", t))))),
      ...(await Promise.all(tasks.map((t) => runOne(sloppy, t, 1, callFor("sloppy", t))))),
    ];
    const md = renderReport({
      meta: { startedAt: "2027-01-01T00:00:00Z", finishedAt: "", models: [oracle, sloppy], taskCount: 50, repeat: 1, maxTokens: 4000, pricesCheckedOn: null, method: "test" },
      records,
    });
    expect(md).toContain("| 1 | `mock/oracle` | 100.0% | 100.0% | 100.0%");
    expect(md).toContain("## First-try validity by task family");
  });

  it("estimates cost from prices, adding reasoning tokens only for reasoning models", () => {
    const thinker: ModelInfo = { ...sloppy, id: "x/thinker", reasoning: true };
    const [plain, think] = estimate([sloppy, thinker], tasks, 1);
    expect(think!.outputTokens).toBeGreaterThan(plain!.outputTokens);
    expect(estimate([{ ...sloppy, inputPerMTok: null }], tasks, 1)[0]!.costUsd).toBeNull();
  });
});

describe("direct API vs OpenRouter", () => {
  const orModel: ModelInfo = { id: "openrouter/openai/gpt-5-mini", inputPerMTok: 0.25, outputPerMTok: 2, reasoning: true, direct: "openai/gpt-5-mini" };
  const nicheModel: ModelInfo = { id: "openrouter/qwen/qwen4-35b-a3b", inputPerMTok: 0.02, outputPerMTok: 0.15, reasoning: true };

  it("adds a direct twin only when the vendor key is present", () => {
    const withKey = directTwins([orModel, nicheModel], (p) => p === "openai");
    expect(withKey.twins).toEqual([
      { id: "openai/gpt-5-mini", inputPerMTok: 0.25, outputPerMTok: 2, reasoning: true, pairOf: "openrouter/openai/gpt-5-mini" },
    ]);
    const noKey = directTwins([orModel], () => false);
    expect(noKey.twins).toEqual([]);
    expect(noKey.skipped).toEqual(["openai/gpt-5-mini (no OPENAI key)"]);
  });

  it("reports latency for both paths and which one was faster", () => {
    const rec = (model: string, latencyMs: number): BenchRecord => ({
      model, taskId: "t", family: "f", run: 1, firstTryValid: true, validAfterRepair: true, correct: true, wrong: [],
      latencyMs, usage: { inputTokens: 100, outputTokens: 10 }, costUsd: 0.0001, firstReply: "{}",
    });
    const twin = directTwins([orModel], () => true).twins[0]!;
    const results = {
      meta: { startedAt: "2026-12-17T00:00:00Z", finishedAt: "", models: [orModel, twin], taskCount: 1, repeat: 3, maxTokens: 100, pricesCheckedOn: null, method: "" },
      records: [rec(twin.id, 800), rec(twin.id, 1000), rec(twin.id, 900), rec(orModel.id, 1200), rec(orModel.id, 1000), rec(orModel.id, 1100)],
    };
    const md = directComparison(results).join("\n");
    expect(md).toContain("## Direct API vs OpenRouter");
    expect(md).toContain("| `openai/gpt-5-mini` | direct | 0.90 s | 1.00 s |");
    expect(md).toContain("| `openrouter/openai/gpt-5-mini` | OpenRouter | 1.10 s | 1.20 s |");
    expect(md).toContain("direct was 18% faster than OpenRouter at the median");
    expect(renderReport(results)).toContain("## Direct API vs OpenRouter");
    expect(directComparison({ ...results, meta: { ...results.meta, models: [orModel] } })).toEqual([]);
  });
});
