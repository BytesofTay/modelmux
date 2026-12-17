/**
 * Correctness grading: compare a model's parsed output with the reference answer, but only
 * at the task's `check` paths.
 *
 * Paths use dots for objects and `[]` to fan out over arrays: "items[].quantity" collects every
 * item's quantity. Fanned-out values are compared as a multiset, so item order doesn't matter.
 * Strings compare case-insensitively with whitespace collapsed; numbers within 1e-6.
 */

const MISSING = Symbol("missing");

export function getPath(value: unknown, path: string): unknown {
  const parts = path.split(".");
  let current: unknown[] = [value];
  let fanned = false;

  for (const raw of parts) {
    const fan = raw.endsWith("[]");
    const key = fan ? raw.slice(0, -2) : raw;
    current = current.map((v) =>
      v !== null && typeof v === "object" && !Array.isArray(v) && key in v
        ? (v as Record<string, unknown>)[key]
        : MISSING,
    );
    if (fan) {
      fanned = true;
      current = current.flatMap((v) => (Array.isArray(v) ? v : [MISSING]));
    }
  }
  return fanned ? current : current[0];
}

function normalize(v: unknown): unknown {
  if (v === MISSING) return "<missing>";
  if (typeof v === "string") return v.trim().replace(/\s+/g, " ").toLowerCase();
  if (typeof v === "number") return Math.round(v * 1e6) / 1e6;
  if (Array.isArray(v)) return v.map(normalize).map((x) => JSON.stringify(x)).sort();
  if (v !== null && typeof v === "object") {
    return Object.fromEntries(
      Object.keys(v)
        .sort()
        .map((k) => [k, normalize((v as Record<string, unknown>)[k])]),
    );
  }
  return v;
}

export function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(normalize(a)) === JSON.stringify(normalize(b));
}

export interface Grade {
  correct: boolean;
  /** Paths whose value did not match the reference. */
  wrong: string[];
}

export function grade(output: unknown, answer: unknown, check: string[]): Grade {
  const wrong = check.filter((p) => !sameValue(getPath(output, p), getPath(answer, p)));
  return { correct: wrong.length === 0, wrong };
}
