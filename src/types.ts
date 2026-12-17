export type Role = "system" | "user" | "assistant";

export interface Message {
  role: Role;
  content: string;
}

/** What a caller sends to the gateway, after validation. */
export interface ChatRequest {
  messages: Message[];
  /** A named route from config (e.g. "fast", "cheap", "quality"). */
  route?: string;
  /** Pin one target, written "provider/model", e.g. "openai/gpt-5-mini". Skips routing. */
  model?: string;
  maxTokens?: number;
  temperature?: number;
  /** When set, the output must be JSON that matches this JSON Schema. */
  jsonSchema?: Record<string, unknown>;
}

/** What the gateway hands to one provider adapter. */
export interface ProviderRequest {
  model: string;
  messages: Message[];
  maxTokens: number;
  temperature?: number;
  /** Ask the provider for JSON output where it supports it. */
  wantJson: boolean;
  signal?: AbortSignal;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
}

export interface ProviderResponse {
  content: string;
  usage: Usage;
}

export interface Provider {
  readonly name: string;
  complete(req: ProviderRequest): Promise<ProviderResponse>;
}

export interface Target {
  provider: string;
  model: string;
}

export type AttemptOutcome =
  | "ok"
  | "skipped" // provider has no API key configured
  | "provider_error"
  | "timeout"
  | "invalid_json"
  | "schema_mismatch";

export interface Attempt {
  provider: string;
  model: string;
  outcome: AttemptOutcome;
  latencyMs: number;
  error?: string;
}

export interface ChatResult {
  id: string;
  provider: string;
  model: string;
  content: string;
  /** The parsed JSON, present only when a schema was requested. */
  parsed?: unknown;
  usage: Usage;
  costUsd: number | null;
  latencyMs: number;
  attempts: Attempt[];
}
