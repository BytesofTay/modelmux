import type { Attempt, Usage } from "./types.js";

export interface LogEntry {
  id: string;
  at: string; // ISO time
  route: string | null;
  provider: string | null; // the one that answered; null if all failed
  model: string | null;
  ok: boolean;
  latencyMs: number;
  usage: Usage;
  costUsd: number | null;
  attempts: Attempt[];
}

export interface TargetStats {
  target: string;
  calls: number;
  ok: number;
  successRate: number;
  p50LatencyMs: number;
  p95LatencyMs: number;
}

/** An in-memory ring buffer of recent requests. Swap for a database when it needs to survive restarts. */
export class RequestLog {
  private entries: LogEntry[] = [];

  constructor(private readonly capacity = 1000) {}

  add(entry: LogEntry): void {
    this.entries.push(entry);
    if (this.entries.length > this.capacity) this.entries.shift();
  }

  recent(limit = 50): LogEntry[] {
    return this.entries.slice(-limit).reverse();
  }

  stats() {
    const requests = this.entries.length;
    const ok = this.entries.filter((e) => e.ok).length;
    const knownCosts = this.entries.map((e) => e.costUsd).filter((c): c is number => c !== null);

    // Per target, counted from every attempt (so fallbacks show up against the target that failed).
    const byTarget = new Map<string, Attempt[]>();
    for (const e of this.entries) {
      for (const a of e.attempts) {
        if (a.outcome === "skipped") continue;
        const key = `${a.provider}/${a.model}`;
        byTarget.set(key, [...(byTarget.get(key) ?? []), a]);
      }
    }
    const targets: TargetStats[] = [...byTarget].map(([target, list]) => {
      const okCount = list.filter((a) => a.outcome === "ok").length;
      const latencies = list.map((a) => a.latencyMs).sort((x, y) => x - y);
      return {
        target,
        calls: list.length,
        ok: okCount,
        successRate: okCount / list.length,
        p50LatencyMs: percentile(latencies, 0.5),
        p95LatencyMs: percentile(latencies, 0.95),
      };
    });

    return {
      requests,
      ok,
      successRate: requests ? ok / requests : 0,
      fallbackRequests: this.entries.filter((e) => e.attempts.filter((a) => a.outcome !== "skipped").length > 1).length,
      totalCostUsd: knownCosts.reduce((s, c) => s + c, 0),
      requestsWithUnknownCost: requests - knownCosts.length,
      targets,
    };
  }
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const i = Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1);
  return sorted[Math.max(0, i)]!;
}
