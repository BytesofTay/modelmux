import { Ajv, type ValidateFunction } from "ajv";

const ajv = new Ajv({ allErrors: true, strict: false });

/** Compile a caller's JSON Schema up front, so a broken schema is a 400 and not a wasted model call. */
export function compileSchema(schema: Record<string, unknown>): ValidateFunction {
  return ajv.compile(schema);
}

/** Models often wrap JSON in ```json fences or add a sentence around it. Pull out the JSON part. */
export function extractJson(text: string): string {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) return fenced[1].trim();
  const start = text.search(/[[{]/);
  if (start === -1) return text.trim();
  const open = text[start];
  const end = text.lastIndexOf(open === "{" ? "}" : "]");
  return end > start ? text.slice(start, end + 1) : text.slice(start).trim();
}

export type CheckResult =
  | { ok: true; value: unknown }
  | { ok: false; outcome: "invalid_json" | "schema_mismatch"; error: string };

export function checkOutput(text: string, validate: ValidateFunction): CheckResult {
  let value: unknown;
  try {
    value = JSON.parse(extractJson(text));
  } catch (err) {
    return { ok: false, outcome: "invalid_json", error: (err as Error).message };
  }
  if (!validate(value)) {
    const error = (validate.errors ?? [])
      .map((e) => `${e.instancePath || "(root)"} ${e.message}`)
      .join("; ");
    return { ok: false, outcome: "schema_mismatch", error };
  }
  return { ok: true, value };
}

/** The follow-up that shows a model its own invalid reply and asks for a corrected one. */
export function repairMessages<M extends { role: string; content: string }>(
  messages: M[],
  badReply: string,
  error: string,
): { role: "system" | "user" | "assistant"; content: string }[] {
  return [
    ...(messages as { role: "system" | "user" | "assistant"; content: string }[]),
    { role: "assistant", content: badReply },
    {
      role: "user",
      content: `That reply was not valid (${error}). Reply again with only the corrected JSON.`,
    },
  ];
}

export function schemaInstruction(schema: Record<string, unknown>): string {
  return (
    "Reply with only a JSON value, no prose and no code fences. " +
    `It must match this JSON Schema:\n${JSON.stringify(schema)}`
  );
}
