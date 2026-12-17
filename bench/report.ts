/**
 * Turn a results file into a Markdown leaderboard.
 *
 *   npm run bench:report -- bench/results/<file>.json      (writes <file>.md next to it)
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { BenchRecord, BenchResults } from "./run.js";

const pct = (n: number, d: number) => (d === 0 ? "n/a" : `${((100 * n) / d).toFixed(1)}%`);

function median(xs: number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

function p95(xs: number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(0.95 * s.length) - 1)]!;
}

const secs = (ms: number) => `${(ms / 1000).toFixed(2)} s`;

/** Same model, two paths: the vendor's API vs OpenRouter. Empty when the run had no direct twins. */
export function directComparison(results: BenchResults): string[] {
  const pairs = results.meta.models.filter((m) => m.pairOf);
  if (pairs.length === 0) return [];
  const byModel = new Map(summarize(results.records).map((s) => [s.model, s]));
  const latencies = (model: string) =>
    results.records.filter((r) => r.model === model && !r.error).map((r) => r.latencyMs);

  const lines = ["## Direct API vs OpenRouter", ""];
  lines.push("Same model, same tasks, two paths. Latency is the first call of each task, measured from this machine.", "");
  lines.push("| Model | Path | Median latency | p95 latency | Valid after repair | Cost / 1k tasks | Errors |");
  lines.push("|---|---|---|---|---|---|---|");
  const verdicts: string[] = [];
  for (const twin of pairs) {
    const d = byModel.get(twin.id);
    const o = byModel.get(twin.pairOf!);
    if (!d || !o) continue;
    for (const [path, s] of [["direct", d], ["OpenRouter", o]] as const) {
      const cost = s.costPer1kTasks === null ? "unknown" : `$${s.costPer1kTasks.toFixed(2)}`;
      lines.push(
        `| \`${s.model}\` | ${path} | ${secs(s.medianLatencyMs)} | ${secs(p95(latencies(s.model)))} | ${pct(s.afterRepair, s.graded)} | ${cost} | ${s.errors} |`,
      );
    }
    if (d.graded && o.graded && o.medianLatencyMs > 0) {
      const change = (100 * (o.medianLatencyMs - d.medianLatencyMs)) / o.medianLatencyMs;
      const how = change >= 0 ? `${change.toFixed(0)}% faster` : `${(-change).toFixed(0)}% slower`;
      verdicts.push(`- \`${twin.id}\`: direct was ${how} than OpenRouter at the median.`);
    }
  }
  lines.push("", ...verdicts, "");
  lines.push(
    "Per-token prices are the same list prices on both paths, so cost differences here come from token counts. " +
      "OpenRouter's fee on buying credits is not included.",
    "",
  );
  return lines;
}

export interface ModelSummary {
  model: string;
  graded: number; // tasks without provider errors
  errors: number;
  firstTry: number;
  afterRepair: number;
  correct: number;
  invalidJson: number;
  schemaMismatch: number;
  medianLatencyMs: number;
  costPer1kTasks: number | null;
}

export function summarize(records: BenchRecord[]): ModelSummary[] {
  const byModel = new Map<string, BenchRecord[]>();
  for (const r of records) byModel.set(r.model, [...(byModel.get(r.model) ?? []), r]);

  return [...byModel].map(([model, rs]) => {
    const ok = rs.filter((r) => !r.error);
    const costs = ok.map((r) => r.costUsd);
    const allPriced = costs.every((c) => c !== null);
    return {
      model,
      graded: ok.length,
      errors: rs.length - ok.length,
      firstTry: ok.filter((r) => r.firstTryValid).length,
      afterRepair: ok.filter((r) => r.validAfterRepair).length,
      correct: ok.filter((r) => r.correct).length,
      invalidJson: ok.filter((r) => r.firstFailure?.outcome === "invalid_json").length,
      schemaMismatch: ok.filter((r) => r.firstFailure?.outcome === "schema_mismatch").length,
      medianLatencyMs: median(ok.map((r) => r.latencyMs)),
      costPer1kTasks: allPriced && ok.length ? (1000 * costs.reduce((s: number, c) => s + (c ?? 0), 0)) / ok.length : null,
    };
  });
}

/** Rank by valid-after-repair, then first-try, then correctness. */
function rank(a: ModelSummary, b: ModelSummary): number {
  const r = (s: ModelSummary, k: "afterRepair" | "firstTry" | "correct") => (s.graded ? s[k] / s.graded : 0);
  return r(b, "afterRepair") - r(a, "afterRepair") || r(b, "firstTry") - r(a, "firstTry") || r(b, "correct") - r(a, "correct");
}

export function renderReport(results: BenchResults): string {
  const { meta, records } = results;
  const summaries = summarize(records).sort(rank);
  const families = [...new Set(records.map((r) => r.family))];
  const lines: string[] = [];

  lines.push(`# Structured-output benchmark`, "");
  lines.push(
    `${meta.taskCount} tasks × ${meta.models.length} models × ${meta.repeat} run(s), ${meta.startedAt.slice(0, 10)}. ` +
      `Prices checked: ${meta.pricesCheckedOn ?? "not set"}. max_tokens ${meta.maxTokens}.`,
    "",
  );
  lines.push(`**Method.** ${meta.method}`, "");

  lines.push("## Leaderboard", "");
  lines.push("| # | Model | Valid first try | Valid after 1 repair | Correct fields | Median latency | Cost / 1k tasks | Errors |");
  lines.push("|---|---|---|---|---|---|---|---|");
  summaries.forEach((s, i) => {
    const cost = s.costPer1kTasks === null ? "unknown" : `$${s.costPer1kTasks.toFixed(2)}`;
    lines.push(
      `| ${i + 1} | \`${s.model}\` | ${pct(s.firstTry, s.graded)} | ${pct(s.afterRepair, s.graded)} | ${pct(s.correct, s.graded)} | ${(s.medianLatencyMs / 1000).toFixed(2)} s | ${cost} | ${s.errors} |`,
    );
  });
  lines.push("");
  lines.push(
    "*Valid* = parses as JSON and matches the schema. *Correct fields* = valid, and every graded field equals the reference answer. " +
      "*Errors* = provider failures that persisted after retries; those tasks are left out of the percentages.",
    "",
  );

  lines.push(...directComparison(results));

  lines.push("## First-try validity by task family", "");
  lines.push(`| Model | ${families.join(" | ")} |`);
  lines.push(`|---|${families.map(() => "---").join("|")}|`);
  for (const s of summaries) {
    const cells = families.map((f) => {
      const rs = records.filter((r) => r.model === s.model && r.family === f && !r.error);
      return pct(rs.filter((r) => r.firstTryValid).length, rs.length);
    });
    lines.push(`| \`${s.model}\` | ${cells.join(" | ")} |`);
  }
  lines.push("");

  lines.push("## How first tries failed", "");
  lines.push("| Model | Not JSON | JSON but wrong shape | Fixed by repair |");
  lines.push("|---|---|---|---|");
  for (const s of summaries) {
    const failed = s.graded - s.firstTry;
    lines.push(`| \`${s.model}\` | ${s.invalidJson} | ${s.schemaMismatch} | ${s.afterRepair - s.firstTry} of ${failed} |`);
  }
  lines.push("");

  const examples = records.filter((r) => r.firstFailure).slice(0, 8);
  if (examples.length) {
    lines.push("## Example failures", "");
    for (const r of examples) {
      lines.push(`- \`${r.model}\` on \`${r.taskId}\`: **${r.firstFailure!.outcome}**: ${r.firstFailure!.error}`);
    }
    lines.push("");
  }

  const wrongCounts = new Map<string, number>();
  for (const r of records) for (const w of r.wrong) {
    const key = `${r.family}: ${w}`;
    wrongCounts.set(key, (wrongCounts.get(key) ?? 0) + 1);
  }
  const topWrong = [...wrongCounts].sort((a, b) => b[1] - a[1]).slice(0, 10);
  if (topWrong.length) {
    lines.push("## Fields models most often got wrong", "");
    for (const [k, n] of topWrong) lines.push(`- ${k} (${n})`);
    lines.push("");
  }

  return lines.join("\n");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const file = process.argv[2];
  if (!file) {
    console.error("usage: npm run bench:report -- bench/results/<file>.json");
    process.exit(1);
  }
  const md = renderReport(JSON.parse(readFileSync(file, "utf8")));
  const out = file.replace(/\.json$/, ".md");
  writeFileSync(out, md);
  console.log(md);
  console.log(`\nwrote ${out}`);
}
