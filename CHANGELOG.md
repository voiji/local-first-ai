# Changelog

## 1.0.0

Public 1.0. Quality scoring becomes overrideable, provenance becomes
explicit, and the framing around what "smart" means tightens.

### Reframed: "smart" = structural, quality = editorial

The library always promised structural routing — capability inference,
privacy zones, tier ordering, failover, streaming coherence. v1.0
makes that promise explicit and stops over-claiming on quality. The
default within-tier ranking is now framed as an **editorial baseline**;
consumers with their own eval data override it via `quality`.

README and DESIGN.md now explicitly name what the library deliberately
doesn't do: per-prompt quality prediction (use NotDiamond / RouteLLM /
openrouter-auto for that — they compose with this library's
structural pipeline), custom router training, or guarantee that any
default ranking matches a specific workload.

### Added: `Config.quality` — within-tier ranking override

```ts
// Object form — declarative lookup. Defaults apply for unlisted ids.
smartRouter({ providers, quality: { 'anthropic/claude-sonnet-4-6': 0.95 } });

// Function form — arbitrary logic via per-call context.
smartRouter({
  providers,
  quality: (entry, ctx) => ctx.required.tools ? 0.95 : null,
});
```

Polymorphic accept (object | function) — the object form is sugar for
a constant function. Internally normalized to a single `QualityFn`.
Object form is validated for [0, 1] range at construction; out-of-range
fails with `InvalidProviderConfigError`. Function-form errors propagate
as call failures (deliberate — silent swallow would hide consumer
bugs).

Precedence: `pin` > `quality` > defaults. Tier ordering remains
structural and is not consumer-overridable; `quality` only affects the
within-tier sort. `control.candidates` exposes the override-resolved
score for the no-capability default view.

`with({ quality })` inherits the parent's quality or overrides with
the child's; child routers share parent health + availability + prep
state as before.

See `examples/quality-override.ts` for a runnable decision-tree
example.

### Added: provenance via `qualitySource`

Every `RegistryEntry` now carries:

```ts
qualitySource: 'aa' | 'hf-blend' | 'editorial' | 'unknown';
```

- `'aa'` — Artificial Analysis Intelligence Index.
- `'hf-blend'` — HuggingFace Open LLM Leaderboard v2 composite.
- `'editorial'` — Hand-curated literal in include.json. Reserved for
  provider-hosting facts no benchmark can know. v1.0 ships with **zero**
  such entries.
- `'unknown'` — No benchmark covers the model. Quality is 0; entry is
  reachable via `pin` and overrideable via `Config.quality`, but ranks
  dead-last by default.

The library never assigns hand-typed quality numbers — every value
comes from a public benchmark source or is explicitly marked as
unknown. Consumers running their own evals supply their numbers via
`Config.quality` (the only editorial path in the design).

### Derived: `costTier`, `frontier`, `typicalFirstTokenMs`

Beyond `quality`, three previously-editorial catalog fields are now
derived from AA measurements (or provider-hosting facts where they
override):

- `costTier` — from AA's blended pricing via bands (`< $0.50 = free`,
  `< $2 = low`, `< $8 = medium`, `≥ $8 = high`). Provider-hosting
  facts in include.json override (e.g. GitHub Models is free to devs).
- `frontier` — derived from `costTier === 'high'`. Single uniform rule
  replaces per-model hand-flagging.
- `typicalFirstTokenMs` — from AA's median time-to-first-token, capped
  at 5,000 ms (caps reasoning-mode skew where AA's median includes
  the entire thinking preamble).

These derivations are documented in `scripts/catalog-resolve.ts` and
`docs/QUALITY_DATA.md`. Band thresholds and the cap are editorial
choices applied uniformly — better than per-model intuition scattered
across 11 include.json files.

### Added: multi-source benchmark data

`src/registry/benchmarks.json` now stores raw per-source scores
alongside the composite:

- `aaIntelligence` — AA Intelligence Index, normalized to [0, 1]
- `hfAverage` — HF v2 Average ⬆️, normalized to [0, 1]
- `hfBenchmarks` — per-benchmark HF v2 columns (`ifeval`, `bbh`,
  `math`, `gpqa`, `musr`, `mmluPro`), kept for future per-capability
  work without a re-fetch
- `arenaElo` — preserved field; not yet wired (see deferrals)

All new fields are optional — backwards-compatible with the previous
shape.

### Added: refresh-script rewrite

`scripts/refresh-benchmarks.ts` is now a multi-source orchestrator
with three independent fetchers (AA, HF, Arena-stub), a pure
`compositeFrom()` derivation function, and a provenance summary
printed at the end of every run. Composite derivation matches
DESIGN.md§Behavior§Ranking:

1. AA present → use directly (`source: 'aa'`)
2. HF + Arena → 60/40 blend (`source: 'hf-blend'`)
3. HF only → -5% confidence penalty (`source: 'hf-blend'`)
4. Arena only → -10% confidence penalty (`source: 'hf-blend'`)
5. nothing → preserve existing editorial entry

AA fetcher uses the public `/data/llms/models` endpoint with
`AA_API_KEY` env var (free 1000 req/day tier); gracefully skips with a
clear log when the key isn't set. HF fetcher captures per-benchmark
columns in addition to the composite Average. Arena stays stubbed;
reactivation criteria in `docs/QUALITY_DATA.md`.

Refresh is **manual on release**, not CI — see `docs/QUALITY_DATA.md`
for the workflow.

### Public types exported

For consumers writing typed `quality` functions:

- `QualityConfig` — the polymorphic config shape
- `QualityFn` — `(entry, ctx) => number | null`
- `RankContext` — `{ required, availability }`
- `RequiredCapabilities` — `{ tools, vision, json, longContext }`
- `RegistryEntry` — already exported via `smart-llm/registry`,
  now includes `qualitySource`
- `QualitySource` — the provenance enum

### Documentation

- New `docs/QUALITY_DATA.md` — operational doc on the multi-source
  recipe, refresh workflow, and reactivation criteria for deferred
  sources.
- DESIGN.md§Overview gains "What 'smart' means here" — explicit
  enumeration of the six structural properties + the
  quality-overrideable editorial layer.
- DESIGN.md§Deferred adds four documented deferrals with empirical
  defense: per-capability scoring (with
  `scripts/per-capability-shift.ts` as receipts), cache-aware
  effective-cost gating, predictive per-prompt routing, Arena ELO
  live wiring.
- DESIGN.md§Public-API stability locks `Config.quality`,
  `RankContext`, `RequiredCapabilities`, `AvailabilitySnapshot`,
  `QualitySource` enum values.
- README gains a "What smart means here" section, "Override paths"
  table, "Out of scope for v1" enumeration, and two new recipes
  (object form + function form of `quality`).

### Diagnostics

- New `scripts/per-capability-shift.ts` — diagnostic that pulls
  per-benchmark scores from HF v2, simulates rankings under realistic
  call shapes, and reports top-1 / top-3 shift rates. Run as evidence
  for the per-capability deferral. **Not shipped with the library.**

### Test surface

454 Bun unit tests + 5 Playwright Chromium + 1 clean-install smoke;
all green. The increase from 252 → 454 reflects new test coverage for
`Config.quality` (19), `qualitySource` provenance + schema (10),
refresh-script derivation + orchestration (11), and fixture catch-up
across 11 existing test files for the new required `qualitySource`
field on `RegistryEntry`.

### Deferred to a future minor

- Cloud catalog auto-refresh from AA — needs canonical-id → AA-name
  mapping verified against a real AA response. Documented path to
  enable in `docs/QUALITY_DATA.md`.
- Per-capability scoring — diagnostic script archived; reactivation
  criteria documented (cross-provider per-capability data + >15%
  systematic shift rate at re-run).
- Arena ELO live wiring — pending stable LMSYS contract or
  AA-piggyback.
- Cache-aware effective-cost gating — DESIGN.md§Deferred argues
  stickiness-by-construction covers most consumers; revisit on
  demand.

### Compatibility

No breaking API changes from 0.x — `Config.quality` is additive,
existing consumers without it see identical behaviour. The new
required `qualitySource` field on `RegistryEntry` defaults to
`'editorial'` via Valibot when absent in catalog JSON, so existing
catalog files continue to parse.

---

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
