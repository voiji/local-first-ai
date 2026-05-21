# smart-llm — Standalone Extraction Plan

Captured from a system-survey conversation on 2026-05-20. Three pieces of this library look standalone-worthy. Listed in suggested execution order (smallest/cleanest first).

## Progress

| Candidate | Status | Notes |
|-----------|--------|-------|
| 1. `browser-ml-probe` | 🚧 bin/ | `bin/browser-ml-probe.ts` — `classify` subcommand wraps `classifyMemoryByUA` + `classifyTabBudgetMB`. Help + `--json`. Smoke tests in `tests/bin-smoke.test.ts`. Live `probeDevice` snapshot still part of the lib. |
| 2. `model-listings` | 🚧 bin/ | `bin/model-listings.ts` — `probe`/`providers`/`diff` over all 11 `PROVIDER_PROBES`. `--json` + `--raw`. Live probe of OpenRouter validated. |
| 3. `llm-bench` | 🚧 bin/ | `bin/llm-bench.ts` — `inspect`/`diff` over `data/benchmarks.json`; `fetch` shells out to `scripts/refresh-benchmarks.ts`. |

Status legend: 📋 sketch · 🔬 spike · 🚧 bin/ (internal-use) · ✅ shipped (standalone package).

### Internal-use phase (current)

All three CLIs live in `bin/` and are wired as npm scripts (`bun run browser-ml-probe`, `bun run model-listings`, `bun run llm-bench`). They are NOT published — `package.json#bin` is intentionally empty, `files` excludes `bin/`. The point is to dogfood the API shape against real provider responses before extraction. Promotion to ✅ implies:

- API stable across at least two registry-data refresh cycles
- A second internal consumer (e.g. CI sanity report) exercises the CLI shape
- npm name verified available
- For `llm-bench` specifically: the composite-quality derivation rule pulled out of `scripts/refresh-benchmarks.ts` into a configurable strategy object

---

## Context

The library has three planes of work (per DESIGN.md):

- **Data plane** (build-time): aggregate benchmarks + provider listings + local manifests → catalogs. Lives in `scripts/`, `data/`, `src/adapters/*.json`.
- **Decision plane** (per-call): infer required capabilities → apply policy gates → rank → pick model. Lives in `src/pipeline/`, `src/availability.ts`, `src/router.ts`.
- **Lifecycle plane** (cross-call, cross-tab): warmup state machine, health memory, BroadcastChannel coordination, streaming coherence. Lives in `src/prepare*.ts`, `src/health.ts`, `src/cross-tab.ts`, etc.

The three extraction candidates below all live in the **data plane** or in **probes** that feed the decision plane. They are the parts whose value is most decoupled from the routing decision itself.

A shipping strategy that minimises risk: add `bin/` entries to this same package first, prove value through internal use, then extract to standalone packages once the API has settled.

---

## Candidate 1: `browser-ml-probe`

**Pitch.** "Can this device run a Q4 3B model in WebGPU?" Returns a structured snapshot of GPU presence, memory budget, network conditions, storage quota, and UA classification.

**Source today.** `src/probes/browser.ts`, `src/probes/device.ts`, `src/probes/cache.ts`. Roughly 300 LOC. Already mostly pure.

### Surface

**Runtime library** (the actually useful shape):

```ts
import { probeEnvironment } from 'browser-ml-probe';

const env = await probeEnvironment({ timeoutMs: 3000 });
// env = {
//   gpu:     { present: true, vendor: 'apple', maxBufferSize: 4294967296 },
//   memory:  { systemGB: 16, tabBudgetMB: 1500 },  // Safari cap applied
//   network: { effectiveType: '4g', saveData: false, downlink: 10 },
//   storage: { quota: 60_000_000_000, persisted: false },
//   ua:      { browser: 'safari', os: 'macos', mobile: false }
// }

if (env.gpu.present && env.memory.tabBudgetMB > 2000) {
  // load WebLLM
}
```

**Dev CLI** (zero-config diagnostic page):

```sh
npx browser-ml-probe serve            # opens http://localhost:5173/probe
                                      # renders env snapshot in browser, prints to terminal
npx browser-ml-probe serve --bench    # also runs a tiny WebGPU buffer benchmark
```

### What to lift as-is

- `classifyMemoryByUA()` — Safari/iPad/Mac UA → RAM tier. Pure, testable, already exported (`src/probes/device.ts:119-125`).
- `classifyTabBudgetMB()` — Safari tab-reaper caps per platform (`src/probes/device.ts:140-148`). The single most valuable non-obvious function across all three sketches.
- `isSafari()` strict UA check that excludes Chrome/Edge/CriOS spoofing (`src/probes/device.ts:150-159`).
- GPU adapter probe with timeout race (`src/probes/device.ts:39-66`).
- Network probe — `effectiveType` + `saveData` + `downlink`.
- Cache probe — origin-private FS quota.

### What to leave behind

- `dom-glue/` Result-wrapped DOM access. Pure overhead for non-strict consumers; inline `'foo' in navigator` guards instead.
- `MinimalGPU` / `MinimalGPUAdapter` types — keep but rename, they're general-purpose.

### The crown jewel

`classifyTabBudgetMB`. Safari reaps tabs at ~1500MB on Mac, ~1000MB on iPad, ~500MB on iPhone *regardless of system RAM*. Nobody publishes this; the team learned it the hard way. Worth a dedicated README section.

### Effort and reuse

- Effort: half a day for the lib, one day with the diagnostic page.
- Reuse value: medium-high. Niche (browser-ML), but in that niche it is table-stakes and reinvented poorly. whisper-web, transformers.js demos, in-browser diffusion projects — all need this.

---

## Candidate 2: `model-listings`

**Pitch.** Hit any LLM provider's `/models` endpoint, return normalized fields. Eleven providers' quirks already encoded.

**Source today.** `scripts/provider-probes.ts` (371 LOC) + `scripts/refresh-catalogs.ts` (119 LOC).

### Surface

```sh
model-listings probe                              # all configured providers
model-listings probe openai anthropic             # subset
model-listings probe --json                       # machine-readable
model-listings probe openrouter --raw             # passthrough, no normalization
model-listings diff yesterday.json today.json     # what models appeared/dropped/changed
model-listings providers                          # list known + auth requirements
```

### Output

```json
{
  "openai": {
    "fetchedAt": "2026-05-20T...",
    "models": {
      "gpt-5": { "contextWindow": 1000000, "tools": true, "vision": true, "costTier": "high" },
      "gpt-5-mini": { "contextWindow": 400000, "tools": true, "vision": true, "costTier": "low" }
    }
  },
  "anthropic": { ... }
}
```

### What to lift as-is

- The `ProviderProbe` interface, including the auth-header variants (`Authorization` / `x-api-key` / `x-goog-api-key`).
- Per-provider Valibot schema + extractor (already 11 of them, ~30 LOC each).
- The `RemoteFacts` normalized shape.
- Drift detection from `scripts/verify-catalogs.ts`.

### What to leave behind

- The `suffix`-after-first-`/` ModelId convention (project-specific; expose raw IDs).
- Catalog merging (consumer's job, not normalizer's).

### Extension point

```ts
interface ProviderProbe {
  id: string;
  listingUrl: string;
  authEnv: string | null;
  authHeader?: 'Authorization' | 'x-api-key' | 'x-goog-api-key';
  extraHeaders?: Record<string, string>;
  extract(raw: unknown): Map<string, RemoteFacts>;
}
export function registerProbe(p: ProviderProbe): void;
```

A new provider takes ~30 LOC to register.

### Effort and reuse

- Effort: half a day. Already isolated in one file; needs a CLI wrapper + extracted types.
- Reuse value: high. Every LLM tool re-implements this today. OpenRouter pricing parsing, Anthropic's `anthropic-version` header quirk, Google's `x-goog-api-key`, GitHub Models' `capabilities` array — all wheel reinvention. Could become the de-facto "what models does provider X have?" library.

---

## Candidate 3: `llm-bench`

**Pitch.** Crawl public LLM benchmarks → canonical JSON. Aggregator, not runner.

**Source today.** `scripts/refresh-benchmarks.ts` (610 LOC).

### Surface

```sh
llm-bench fetch                          # full crawl → benchmarks.json
llm-bench fetch --source aa              # one source only
llm-bench fetch --since 2026-04-01       # only models with newer scores
llm-bench fetch --dry-run                # print, don't write
llm-bench inspect <model-id>             # show all sources' scores for one model
llm-bench diff old.json new.json         # quality drift report
llm-bench dump-aa --limit 50             # diagnostic dump of AA records
```

### Output schema

```json
{
  "anthropic/claude-sonnet-4-5": {
    "aaIntelligence": 67,
    "aaSlug": "claude-sonnet-4-5",
    "hfAverage": null,
    "hfBenchmarks": { "ifeval": 0.89, "gpqa": 0.52 },
    "quality": 67,
    "source": "aa",
    "updated": "2026-05-15T12:00:00Z"
  }
}
```

### What to lift as-is

- The HF datasets-server paginator + 429 backoff (lines 85-150).
- The AA fetcher + composite derivation rule.
- Valibot schemas for both feeds.
- The `benchmarks.lock` reproducibility mechanism.

### What to leave behind

- `import type { QualitySource } from '../src/registry'` — define inline.
- Knowledge of the `ModelId` brand — emit plain strings, let consumers brand.

### Pluggable sources

```ts
interface BenchmarkSource {
  id: 'aa' | 'hf-v2' | 'arena' | string;
  needsAuth?: { envVar: string; signupUrl: string };
  fetch(): AsyncIterable<RawScore>;
  normalize(raw: RawScore): Map<ModelKey, NormalizedScore>;
}
```

This lets LMSYS Arena (currently stubbed) and future sources plug in without touching core.

### Effort and reuse

- Effort: about a day. ~700 LOC mostly already written. The hard part: the composite-quality rule needs to be a config object, not project-hardcoded.
- Reuse value: high — anyone building a router, eval harness, model picker UI, or a "which model should I use?" blog post wants this. Genuinely no public CLI for this today.
- Political note: AA's free tier is rate-limited; a popular CLI hammering their endpoint will draw their attention. Coordinate before shipping at scale.

---

## Shared concerns

All three CLIs follow the same shape: `crawl → normalize → emit JSON`. They could share a tiny `data-source` interface (the `BenchmarkSource` sketch generalises). But it is premature to design that shared abstraction until at least one of these has shipped and earned real-world friction. Pick one, extract it, and revisit.

## Open questions

- Same monorepo or separate repos? Monorepo (turborepo / pnpm workspaces) keeps shared types easy; separate repos give each CLI an independent release cadence.
- Naming. `browser-ml-probe`, `model-listings`, `llm-bench` are working titles. Check npm availability before commitment.
- Anthropic prefers `@anthropic-ai/` scope; should these live under an org scope (`@smartllm/...`) or unscoped?
- Maintenance commitment. Each CLI implies an issue tracker, version cadence, and downstream consumers. Are we ready to own three extra packages, or should one of these stay as a `bin/` script in this repo indefinitely?
