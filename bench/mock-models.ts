import type { ProviderResponse } from "../src/types.js";
import type { BenchTask } from "./tasks.js";

/**
 * Two fake models for free dry runs of the whole pipeline.
 *  - oracle: always returns the reference answer.
 *  - sloppy: misbehaves in the ways real models do, keyed off the task number so runs are
 *    repeatable: prose around the JSON, a trailing comma, a missing required field, a wrong value.
 */
export function mockReply(model: string, task: BenchTask, attempt: 1 | 2): ProviderResponse {
  const json = JSON.stringify(task.answer);
  const n = Number(task.id.split("-").pop()) + task.family.length;
  let content = json;

  if (model === "sloppy" && attempt === 1) {
    if (n % 5 === 0) content = json.replace(/}$/, ",}"); // trailing comma: invalid JSON
    else if (n % 7 === 0) content = JSON.stringify(dropFirstKey(task.answer)); // schema mismatch
    else if (n % 3 === 0) content = `Sure! Here is the JSON:\n\`\`\`json\n${json}\n\`\`\``; // prose + fences
    else if (n % 4 === 0) content = JSON.stringify(wrongValue(task.answer)); // valid but wrong
  }

  return {
    content,
    usage: { inputTokens: 300, outputTokens: Math.ceil(content.length / 4) },
  };
}

function dropFirstKey(v: unknown): unknown {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return v;
  const [, ...rest] = Object.entries(v);
  return Object.fromEntries(rest);
}

function wrongValue(v: unknown): unknown {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return v;
  const out = { ...(v as Record<string, unknown>) };
  for (const [k, val] of Object.entries(out)) {
    if (typeof val === "number") {
      out[k] = val + 1;
      return out;
    }
  }
  return out;
}
