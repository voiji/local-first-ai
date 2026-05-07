# Changelog

## 0.1.0 (unreleased)

Initial public surface. The library produces a Vercel AI SDK
`LanguageModelV3` that picks per-call from a configured pool of cloud +
local engines, with progressive enhancement, cross-tab coordination, and
health-based failover.

### Public API

- `smartRouter(config, options?)` — main factory. Returns `{ model, control }`.
- `Config`: `{ providers, privacy?, ambition?, pin? }`. `providers` covers
  `anthropic`, `openai`, and `local: true` (which fans out to webllm,
  prompt-api, and transformers-js).
- `Control`: `status`, `current`, `progress`, `candidates` signals; `with()`
  for specialized child routers; `onUpgrade` / `onAttempt` events.
- `probeDevice()` — DI'd seam for `navigator.gpu` capability probe.
- `createCacheProbe()` — `hasModelInCache` shim with optional DI override.
- `createBrowserCrossTab()` / `createMemoryCrossTabHub()` — multi-tab
  coordination via `navigator.locks` + `BroadcastChannel`.

### Engines

| Engine               | Provider                         | Notes                                          |
| -------------------- | -------------------------------- | ---------------------------------------------- |
| Anthropic            | `@ai-sdk/anthropic`              | Cloud HTTP                                     |
| OpenAI               | `@ai-sdk/openai`                 | Cloud HTTP                                     |
| WebLLM               | `@browser-ai/web-llm`            | Browser WebGPU; vramMB-aware availability gate |
| Chrome Built-in AI   | `@browser-ai/core`               | Chrome Prompt API; binary support flag         |
| Transformers.js      | `@browser-ai/transformers-js`    | WebGPU OR WASM; binary support flag            |

### Guarantees

- Routing decisions: `built-in > cached-local > cloud > uncached-local`,
  quality-desc within tiers. "Built-in" covers Chrome's Prompt API
  (Gemini Nano) — the browser ships the engine, so it wins over a
  cached webllm model that would otherwise need a separate WebGPU
  process to spin up.
- Streaming: first content chunk commits the stream; pre-content errors
  fail over to the next candidate.
- Health: `auth` / `permission` errors mark candidates permanently unhealthy
  for the session; `rate-limit` / `network` mark transiently with a 60s
  retry-after cap.
- Failover: `RouterError.attempts` records every classified failure.

### Test surface

- 252 Bun unit tests (capability inference, eligibility, ranking, prepare
  state machine, cross-tab, control reactivity, end-to-end smartRouter)
- 5 Playwright Chromium smoke tests (probeDevice, createBrowserCrossTab,
  multi-tab lock + broadcast, smartRouter construction)
- 1 clean-install smoke (`scripts/clean-install-test.sh`)
- domain-checker dogfood validates the full real-browser stack
