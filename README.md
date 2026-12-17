# modelmux

[![CI](https://github.com/BytesofTay/modelmux/actions/workflows/ci.yml/badge.svg)](https://github.com/BytesofTay/modelmux/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6)
![Node](https://img.shields.io/badge/node-%3E%3D20-339933)

A provider-agnostic LLM gateway. Your app calls one endpoint, and modelmux picks a model,
calls the provider, retries or falls back when a provider fails, checks structured output
against a JSON Schema, and logs latency, tokens and cost for every request.

Providers: **OpenAI**, **Anthropic**, **Google Gemini**, and **OpenRouter** (which also reaches
Meta's Llama models). A built-in **mock** provider lets everything run with no keys and no cost.

## Why

Calling one LLM vendor directly ties your app to that vendor's request format, rate limits
and outages. A gateway puts one interface in front of all of them, so you can:

- switch or mix models by changing config instead of code
- survive a provider's 429s and 5xx errors by retrying and falling back
- trust structured output, because invalid JSON is caught and repaired before it reaches your app
- see what each model costs and how fast and reliable it is

## Quick start

```bash
npm install
cp .env.example .env      # add any keys you have; providers without a key are skipped
npm run dev               # http://localhost:8787
```

No keys? Set `MODELMUX_MOCK=1` in `.env` and every request is answered by the mock.

```bash
curl -s localhost:8787/v1/chat -H 'content-type: application/json' -d '{
  "route": "fast",
  "messages": [{"role": "user", "content": "Name one large-cap tech stock."}]
}'
```

## API

| Method | Path | What it does |
| --- | --- | --- |
| `POST` | `/v1/chat` | Run a chat request through a route (or a pinned model) |
| `GET` | `/v1/routes` | The configured routes and their fallback order |
| `GET` | `/v1/models` | Each named model, its stage, and which path (vendor API or OpenRouter) it takes with the keys you have |
| `GET` | `/v1/logs?limit=50` | Recent requests, newest first, with every attempt |
| `GET` | `/v1/stats` | Success rate, fallback count, cost, and p50/p95 latency per model |
| `GET` | `/health` | Which providers are configured |

### `POST /v1/chat`

```jsonc
{
  "messages": [{ "role": "system" | "user" | "assistant", "content": "..." }],
  "route": "fast",                 // optional: a named route from src/config.ts
  "model": "anthropic/claude-haiku-5-5", // optional: pin one target, skips routing
  "max_tokens": 1024,              // optional
  "temperature": 0.2,              // optional
  "json_schema": { ... }           // optional: output must be JSON matching this schema
}
```

The response says who answered and how it got there:

```jsonc
{
  "id": "…",
  "provider": "google",
  "model": "gemini-2.5-flash",
  "content": "{\"ticker\":\"AAPL\",\"score\":0.8}",
  "parsed": { "ticker": "AAPL", "score": 0.8 },   // only with json_schema
  "usage": { "inputTokens": 61, "outputTokens": 14 },
  "costUsd": 0.000021,             // null if any model used has no price in config
  "latencyMs": 812,
  "attempts": [
    { "provider": "openai", "model": "gpt-5-mini", "outcome": "provider_error", "latencyMs": 230, "error": "HTTP 429: …" },
    { "provider": "google", "model": "gemini-2.5-flash", "outcome": "ok", "latencyMs": 560 }
  ]
}
```

If every target fails the status is `502` and the body carries the same `attempts` list.

## How a request is handled

```
request ──► resolve targets (route list, or the one pinned model)
              │
              ▼
        ┌─► next target ── no API key? ──► record "skipped", continue
        │     │
        │     ▼
        │   call provider (with timeout)
        │     │
        │     ├─ 429 / 5xx / timeout ──► back off and retry (up to maxRetriesPerTarget)
        │     ├─ other 4xx ────────────► give up on this target
        │     ▼
        │   json_schema set?
        │     ├─ no ──► return
        │     ├─ valid ──► return with `parsed`
        │     └─ invalid ──► send the model its reply + the error, ask again
        │                    (up to maxRepairAttempts)
        └──── still failing ──► fall back to the next target
```

- **Retryable vs not.** 408, 409, 429 and 5xx (and timeouts, network errors) are retried with
  exponential backoff and jitter. A 400 or 401 won't get better by retrying, so the router
  moves straight to the next target.
- **JSON repair before fallback.** A schema mismatch is usually the model's fault, not the
  provider's, so the same model gets one chance to fix its answer, with the validator's error
  message, before the router spends a call on a different provider.
- **Honest cost.** Prices live in `src/config.ts`. A model with no price makes `costUsd` null
  rather than a made-up number.

## Configuration

Everything is in [`src/config.ts`](src/config.ts): named models, routes (ordered fallback lists),
prices per million tokens, retries, repair attempts, timeout and backoff. Model IDs change often;
check each provider's model list and pricing page and update the config to match.

### Try on OpenRouter, move proven models to the vendor's API

A common way to run models in production: try new models through OpenRouter (one key reaches
every vendor), keep niche vendors there, and once a model has proven itself for a real use case,
call the vendor's own API, which is often faster and cheaper. modelmux builds that in:

```ts
models: {
  "gpt-5-mini":     { stage: "proven",       direct: "openai/gpt-5-mini", openrouter: "openai/gpt-5-mini" },
  "deepseek-flash": { stage: "experimental", openrouter: "deepseek/deepseek-v4.1-flash-1214" },
},
routes: { fast: ["gpt-5-mini", "gemini-flash", "claude-haiku"] },
```

- **experimental**: OpenRouter only.
- **proven**: the vendor API first, with OpenRouter as the backup if the vendor is down.
- Until you add a vendor's key, its direct target is skipped and OpenRouter answers. Adding
  `OPENAI_API_KEY` to `.env` is the whole switch; no code changes.
- Send `"model": "gpt-5-mini"` to use a named model, or `"model": "openai/gpt-5-mini"` to pin
  one exact target. `GET /v1/models` shows which path each name takes right now.
- Direct isn't always faster or cheaper, so measure it: `npm run bench -- --with-direct` runs each
  model through both paths and adds a "Direct API vs OpenRouter" table to the report.
- A route that names an unknown model fails at startup, not on the first request.

## Project layout

```
src/
  server.ts            entry point (reads .env)
  app.ts               Express routes and request validation (zod)
  router.ts            routing, retries, fallback, JSON repair
  schema.ts            JSON extraction and JSON Schema checks (ajv)
  log.ts               in-memory request log and stats
  config.ts            named models, routes, prices, limits
  providers/           one adapter per API format, plus the mock
bench/                 structured-output benchmark: tasks, runner, grader, report
test/                  vitest: router paths, model aliases, provider wire formats, HTTP API, benchmark
```

## Benchmark

[`bench/`](bench) measures structured-output reliability: 50 extraction and tool-call tasks
(10 families × 5 cases, all fictional data), each with a JSON Schema and a reference answer.
For each model it records valid on the first try, valid after one repair turn, correct fields,
latency and cost.

```bash
npm run bench -- --models mock/oracle,mock/sloppy   # free dry run, no keys needed
npm run bench -- --estimate                         # cost estimate for the default lineup
npm run bench -- --repeat 3 --max-usd 8             # real run (needs OPENROUTER_API_KEY)
npm run bench -- --with-direct                      # also run each model on its vendor's API
npm run bench:report -- bench/results/<file>.json   # Markdown leaderboard
```

## Tests

```bash
npm test
```

The tests never call a real provider: the router and API tests use scripted mock providers
(fail with a 429, hang until timeout, return bad JSON…), and the adapter tests stub `fetch`
to check each provider's request and response format.

## Roadmap

- [ ] Streaming responses (server-sent events)
- [ ] Persist the request log (SQLite or Postgres) and add a small dashboard
- [ ] Routing by measured latency and success rate, not only fixed order
- [ ] Per-caller API keys and budgets
- [ ] Response caching for identical requests
- [x] A benchmark that measures JSON-validity rate per model on a fixed task set
- [x] Named models that go through OpenRouter while experimental and the vendor API once proven

## License

[MIT](LICENSE)
