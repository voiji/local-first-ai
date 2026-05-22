# smart-llm — Implementation Plan

## Progress

| Stage | Status | Notes |
|-------|--------|-------|
| Day 0 setup (Hour 1) | ✅ done | repo + tooling (bun, tsup, biome, tsgo) |
| Hour 2.1-2.3 (signal/svelte/errors) | ✅ done | 25 tests; placeholder casts in errors.ts |
| **Hour 2.5** (error & safety architecture) | ✅ done | **inserted between 2.3 and 3** — Result/Valibot/branded ModelId/dom-glue zone/no-cast script. See `docs/sessions/SESSION_1_LESSONS.md` |
| Hour 3 (registry skeleton + decision doc) | ✅ done | 8 entries (4 anthropic, 4 openai); ReadonlyMap shape locked |
| Hour 4 (config validation + tests) | ✅ done | Valibot-backed `resolveConfig` with full error-path coverage |
| Pre-Slice-1 reading + V2→V3 doc sync | ✅ done | providers installed, `LanguageModelV3` + `APICallError` shape captured, build order added below |
| **Slice 1** (real provider integration + capability inference + ranking + failover) | ✅ done | S1.1–S1.8 all green; integration test covers real anthropic/openai 503 → failover |
| **Slice 2** (WebLLM as cached-only candidate) | ✅ done | S2.1–S2.6: device probe + cache probe + webllm catalog + createWebLLM client + isAvailable gate + e2e tests. Real-browser smoke deferred to Slice 4. |
| **Slice 3** (Progressive enhancement state machine) | ✅ done | S3.0 tier ordering + S3.1 Prepare + S3.2 events + S3.3 Control wiring + S3.4 first-call trigger + live availability mutation + S3.6 e2e (S3.5 budget+abort folded into S3.1). |
| **Slice 4** (Cross-tab coordination) | ✅ done | CrossTab interface + NO_CROSS_TAB + memory hub + withCrossTab wrapper. createBrowserCrossTab is a stub until the navigator.locks + BroadcastChannel wiring lands with Playwright smoke. smartRouter accepts opt-in `crossTab`. |
| **Slice 5** (Control surface complete) | ✅ done | health.onChange + reactive candidates + with(overrides) child router (shares health/availability/prepare/clients, owns its signals). pin via with() validates against registry. |
| **Slice 6** (Dogfood + real-browser smoke + all four local engines) | ✅ done | S6.1 real createBrowserCrossTab (nav.locks + BroadcastChannel) + S6.2 Playwright smoke (5 chromium tests) + S6.3-5 dogfood route in domain-checker + S6.4 prompt-api via @browser-ai/core + S6.6 transformers.js via @browser-ai/transformers-js. Full domain-checker migration off llm-pick. Bugs found: ModelId not exported (fixed); ModelId regex didn't allow HuggingFace org/model paths (fixed). |
| **Slice 7** (Polish + ship) | ✅ done | S7.1 README (decision tree, mental model, recipes per DESIGN.md§372) + S7.2 examples/ (9 runnable files per recipe) + S7.3 clean-install smoke (`bun run test:install` — packs tarball + types-checks public surface) + S7.4 LICENSE + CHANGELOG + publishConfig.provenance + prepublishOnly hook. |
| **Post-review fixes (F1–F7)** | ✅ done | F1 router emits 'attempt' events. F2 Control.on(event, handler) restored per DESIGN. F3 probeBrowser() unifies the four manual probes. F4 entry.builtIn replaces hardcoded prompt-api tier check. F5 single LONG_CONTEXT source of truth. F6 placeholder-API-key denylist. F7 DESIGN-contract canary test. |
| **1.0 ship — Phase A** (reframe) | ✅ done | DESIGN.md§Overview + README rewritten around the structural/editorial split. "What 'smart' means here" enumerates the six structural properties. DESIGN.md§Deferred adds four documented deferrals (per-capability, cache-aware, predictive, Arena ELO) with empirical defense (`scripts/per-capability-shift.ts`). |
| **1.0 ship — Phase B** (`Config.quality`) | ✅ done | New `src/quality.ts` module (RankContext, QualityFn, QualityConfig, normalizeQuality, resolveScore). Valibot accepts object-or-function polymorphic. `Config.quality` flows through resolveConfig → RouterConfig → rankByTier → resolveScore. Pin > quality > defaults; function errors propagate. `control.candidates.score` reflects the override. Type-exports `RegistryEntry`, `RankContext`, `RequiredCapabilities`. 19 new tests; `examples/quality-override.ts`; two README recipes. |
| **1.0 ship — Phase C** (multi-source schema) | ✅ done | `RegistryEntry.qualitySource: 'aa' \| 'hf-blend' \| 'editorial'` required. `benchmarks.json` schema extended with `aaIntelligence`, `hfBenchmarks`, `arenaElo` (all optional). `qualityInfoFor()` returns {quality, source}. Local adapters (webllm, transformers-js, prompt-api) propagate provenance. CatalogJsonSchema picks up `qualitySource` with Valibot default `'editorial'`. 10 new tests; 11 fixture catch-ups for the required field. |
| **1.0 ship — Phase D** (refresh script) | ✅ done | `scripts/refresh-benchmarks.ts` rewritten as multi-source orchestrator: AA fetcher (via /data/llms/models + AA_API_KEY, graceful skip), HF fetcher with per-benchmark columns, Arena stubbed. Pure `compositeFrom()` derivation per DESIGN.md§Ranking. Surfaced a double-normalization bug in dry-run before commit (Llama-3.1-8B quality went from 0.005 → 0.452). New `docs/QUALITY_DATA.md` for the manual workflow. 11 new tests. |
| **1.0 ship — Phase E** (version + CHANGELOG) | ✅ done | package.json 0.1.0 → 1.0.0. CHANGELOG entry summarizing the structural/editorial reframe + `Config.quality` + multi-source provenance + refresh-script rewrite + deferrals. Final CI green; ready for `npm publish`. |

Current state: 100+ commits on `main`, 454 Bun tests + 5 Playwright Chromium + 1 clean-install smoke, full CI green. Public surface includes `Config.quality` for consumer-overrideable ranking; provenance is explicit via `qualitySource`; multi-source quality substrate ready for AA-keyed refresh.

## Context

`smart-llm` is a smart routing layer for LLM calls, built on Vercel AI SDK 6 (`LanguageModelV3` spec). It picks the best available model for a request from cloud providers and local browser inference, given the consumer's privacy and ambition preferences. Returns a `LanguageModelV3` that drops into `generateText`/`streamText`/`generateObject` unchanged.

The design is locked in `DESIGN_PROPOSAL10.md`. This file plans the build.

The library being designed is a successor to a never-published prototype called `llm-pick` in this repository. `llm-pick` will not ship; it served as the proving ground that surfaced the design questions `smart-llm` answers. Specific patterns from `llm-pick` are flagged as "carry" items below — code that should be lifted (sometimes verbatim, sometimes adapted) rather than redesigned.

## Day 0: Foundation decisions

Resolve before any code is written. None take more than two hours.

### D0.1 — Repo strategy

New repo (`smart-llm`, fresh git history). Don't repurpose llm-pick — different name, different architecture, different audience. Keep llm-pick as a historical reference for carry items and design rationale.

### D0.2 — Package shape

Single `smart-llm` package with subpaths:
- `smart-llm` — main entry, the `smartRouter` factory
- `smart-llm/registry` — bundled model catalog and benchmarks
- `smart-llm/svelte` — 6-line Svelte adapter

Multi-package (`@smart-llm/registry`, `@smart-llm/svelte`) is deferred. v1 doesn't have the release-cadence divergence that justifies the npm-org overhead. Move to multi-package when external contributors exist or registry update cadence diverges from router code.

### D0.3 — Tooling

- TypeScript with strict settings: `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, `strict: true`
- Typecheck: `tsgo` (TypeScript native preview, fast)
- Build: `tsup`, ESM-only output
- Lint+format: `biome`
- Test: `bun:test`
- No React peer dependency. Consumers of `useSyncExternalStore` use it directly without the library exporting hooks.

### D0.4 — AI SDK version pinning

`peerDependencies: { "ai": "^6.0.0" }`. AI SDK 7 / V4 spec is in pre-release; smart-llm v1 ships against V3 only (the current stable spec on `ai@6` / `@ai-sdk/provider@3`). V4 migration is a v2.0 concern, regardless of when V4 lands during the build.

> **2026-05-06 update:** earlier drafts of this plan named the spec "V2." That was correct when written (the `ai@5` era). The repo now targets V3 across all docs. SESSION_1.md retains the original V2 wording as a historical record.

### D0.5 — Quality-score sourcing (load-bearing decision)

The registry needs a single quality number per model in `[0, 1]`. v10 defers per-task scoring to v1.5, so v1 ships one number per model. Three options:

- **Option A: Arena ELO normalized.** `(elo - 900) / 600` clamped. Covers cloud well; sparse for OSS.
- **Option B: Open LLM Leaderboard composite.** The "Average ⬆️" field divided by 100. Covers OSS well; absent for cloud.
- **Option C: Hybrid.** When both sources present, weighted composite (e.g., `0.6 × eloNorm + 0.4 × openLlmComposite`). When only one present, use that. Hand-curate for the 5-10 cloud frontier models with no public benchmark presence.

**Recommendation: C.** It handles both the cloud-heavy and OSS-heavy ends of the catalog. The composition weights are not part of the public stability contract (per v10's monotonicity-only commitment for the score formula), so they can be retuned in minor versions if data shows them mistuned.

The llm-pick refresh script (`scripts/refresh-benchmarks.ts`) already pulls Open LLM Leaderboard and LMSYS Arena via parquet. Carry it directly; adapt the output schema for smart-llm's registry shape.

### D0.6 — Cross-tab testing strategy

`navigator.locks` and `BroadcastChannel` are browser APIs. Bun-test runs in a Node-ish environment. Architectural decision now, not later: dependency-inject the cross-tab primitives.

```ts
interface CrossTab {
  withLock<T>(name: string, fn: () => Promise<T>): Promise<T>;
  publish(channel: string, message: unknown): void;
  subscribe(channel: string, handler: (msg: unknown) => void): () => void;
}
```

Production wires real `navigator.locks` + `BroadcastChannel`. Tests inject deterministic in-memory implementations that simulate multi-tab semantics (multiple lock holders, fan-out broadcasts). Plus: Playwright smoke test against actual Chromium/Firefox/Safari before publish.

## Slice ordering

Eight slices, dependency-ordered. Each ships a milestone testable end-to-end on its own.

| # | Slice | Days | Critical risk |
|---|---|---|---|
| 1 | Two-cloud routing with capability inference + health | 4-5 | Capability inference correctness |
| 2 | WebLLM as cached-only candidate | 2-3 | Vite/MIME quirks |
| 3 | Progressive enhancement (single-tab) | 2-3 | State machine edge cases |
| 4 | Cross-tab coordination (DI'd primitives) | 2 | Browser-API quirks |
| 5 | Control surface complete (`with`, `candidates`, `pin`) | 3-4 | Cache-invalidation cascades |
| 6 | Dogfood: port a real consumer | 2-3 | Real-world bug discovery |
| 7 | Polish + ship | 2-3 | Documentation iteration |
|   | **Total** | **18-24** | |

Linear dependency. No safe parallelization for one developer. Estimate is honest; expect ~30% over-budget on Slices 2-4 if browser quirks surface.

---

## Slice 1 — Two-cloud routing + capability inference + health

**Goal:** `smartRouter({ providers: { anthropic, openai } })` selects per-call based on request shape and ranks by registry quality, fails over on pre-content errors, persists health to `sessionStorage`.

This is the architectural slice. If it lands cleanly, the rest is execution.

### Files

```
src/
  index.ts              # smartRouter() factory; exports public types
  config.ts             # Config type, validation, construction errors
  signal.ts             # Signal<T> primitive
  router.ts             # LanguageModelV3 implementation
  control.ts            # Control object (status, current, progress, candidates signals + events)
  pipeline/
    capability.ts       # capability inference from doGenerate options
    policy.ts           # privacy + ambition filtering
    ranking.ts          # quality + cached-local > fast-cloud > uncached-local
  registry/
    index.ts            # public registry types
    anthropic.ts        # bundled anthropic catalog (4-6 models)
    openai.ts           # bundled openai catalog (4-6 models)
  health.ts             # health state machine + sessionStorage persistence
  streaming.ts          # first-content-chunk boundary + pre-content failover
  errors.ts             # error classes + classification
tests/
  capability.test.ts
  ranking.test.ts       # property tests for monotonicity (carry from llm-pick)
  health.test.ts
  router.test.ts        # integration: failover scenarios
  streaming.test.ts     # property tests for first-chunk-commit (carry pattern)
```

### Tests of record

- Property test: ranking monotonic in quality, holding fit and confidence constant.
- Property test: dispatch fallback chain returns first-success in order; AbortError propagates immediately.
- Property test: streaming first-chunk-commit — once primary yields ≥1 chunk and throws, fallback is never consulted; if primary throws before yield, fallback is consulted.
- Capability inference: `tools: []` ≡ `undefined`; 8K-token threshold (char-based, ~4 chars/token); bare call passes; `streamText` vs `generateText` doesn't affect selection.
- Construction errors: `NoProvidersError`, `InvalidProviderConfigError`, `MissingPinnedModelError`, `EmptyCandidatePoolError` all thrown synchronously at `smartRouter(...)`.
- Failover integration: 503 from anthropic on first call routes transparently to openai.
- Health: 401 marks candidate permanently unhealthy for the router instance; survives sessionStorage round-trip.
- 429 with `retry-after` honors the timer up to a cap, then switches.

### Carry from llm-pick

- `Signal<T>` shape (modify `subscribe` to fire on change only — NOT synchronously on subscribe — per v10 React-first contract).
- Property test patterns: `tests/scoring.test.ts` (qualityFromBenchmarks monotonicity, qualityScore monotonicity); `tests/dispatch.test.ts` (fallback chain, abort propagation, first-chunk-commit).
- `qualityFromBenchmarks` math (carry `quality × fit × confidence^0.5` formula; v10 commits monotonicity only, so the constants stay tunable).
- Error classification mapping (the recovery table in llm-pick's design doc).
- Refresh script skeleton (`scripts/refresh-benchmarks.ts`) — adapt the per-adapter sidecar pattern to smart-llm's registry shape.

### Risk

- **Capability inference correctness.** The V2 model spec passes options through `doGenerate(options)`. Reading those options to detect tools/schema/vision/length is straightforward but provider implementations vary. Plan to test against `@ai-sdk/provider-utils` mocks first, then real `@ai-sdk/anthropic` and `@ai-sdk/openai` integration tests.
- **`generateObject` schema detection.** v10 says "schema → structured-output capable." Implementation question: how does the router distinguish "this call uses object-generation mode" from "this is a regular call that happens to validate against a schema"? Must check the V3 spec contract for `mode: 'object-json'` or equivalent flag.

### Done when

- All tests green.
- A real `@ai-sdk/anthropic` + `@ai-sdk/openai` round-trip works with simulated 503 → automatic failover.
- Capability inference correctly excludes a no-tools-capable model from a call with `tools: [...]`.
- Health persists across simulated page refresh.

### Build order (added 2026-05-06, post pre-Slice-1 reading)

Build inside-out: pure functions first (cheapest to test), wrapping/IO last. Each step lands as 1–3 commits and leaves CI green.

**S1.1 — Capability inference (`src/pipeline/capability.ts`)**
- Input: `LanguageModelV3CallOptions`. Output: `RequiredCapabilities = { tools, vision, json, longContext }`.
- Mapping (V3-spec, verified against `@ai-sdk/provider@3.0.10`):
  | bit | source |
  |---|---|
  | `tools` | `options.tools` non-empty array |
  | `json` | `options.responseFormat?.type === 'json'` |
  | `vision` | any prompt content part with `type: 'file'` and `mediaType` matching `^image/` |
  | `longContext` | total `text` char count > `LONG_CONTEXT_CHARS` (= 32_000, ≈ 8K tokens at 4:1) |
- Tests: each bit independently; bare prompt → all false; `tools: []` ≡ `tools: undefined`; multimodal prompt; long prompt at boundary (`32_000 - 1`, `32_000`, `32_000 + 1`).

**S1.2 — Eligibility filter (`src/pipeline/policy.ts`)**
- Input: `RequiredCapabilities`, `ResolvedConfig`, `Registry`. Output: `readonly RegistryEntry[]`.
- Stages:
  1. `privacy === 'local'` → drop entries where `local === false`.
  2. `ambition === 'default'` → drop entries where `frontier === true`.
  3. For each `true` capability bit, drop entries whose `capabilities[bit]` is `false` (or whose `contextWindow < LONG_CONTEXT_TOKENS`).
- Tests: each stage's drop in isolation; pin short-circuits filtering (covered later in router test); empty result returns empty array (router converts to `EmptyCandidatePoolError` at call time, not here).

**S1.3 — Ranking (`src/pipeline/ranking.ts`)**
- Input: `readonly RegistryEntry[]`. Output: same array sorted by `quality` desc (stable).
- Tests: property test (carry from llm-pick `tests/scoring.test.ts`): for any permutation, `rank(perm).map(e => e.quality)` is monotonically non-increasing.

**S1.4 — Errors update (`src/errors.ts`)**
- `httpStatus()` adds a third lookup: `obj.statusCode` (the V3 `APICallError` field). Existing `.status` and `.response.status` paths stay for non-AISDK throws.
- One added test in `tests/errors.test.ts` constructing a real `APICallError` and asserting `classifyError(...).kind === 'rate-limit'` for `statusCode: 429`.

**S1.5 — Health (`src/health.ts` + `tests/health.test.ts`)**
- In-memory `HealthMap`: `Map<ModelId, { state: 'ok' | 'unhealthy'; until?: number; reason: ErrorClass }>`.
- API: `mark(id, classified)`, `isHealthy(id, now)`, `serialize()`/`hydrate(json)`.
- Persistence: `sessionStorage`-backed via dom-glue (`src/dom-glue/session-storage.ts`, new). Read-once on construction; write debounced after each `mark`.
- Tests: 401 → permanent (no `until`); 429 with `retry-after` honoured up to a 60s cap then re-eligible; serialize/hydrate round-trip; absent `sessionStorage` (Node) degrades to memory-only without throwing.

**S1.6 — Router (`src/router.ts` + integration test)**
- Returns a `LanguageModelV3` whose `doGenerate` and `doStream` walk the eligible+ranked+healthy candidate list in order.
- Per attempt: select provider client (`createAnthropic`/`createOpenAI` from resolved config, cached), call `provider(modelId).doGenerate(options)`. On throw: `classifyError`, `health.mark`, append to attempts, advance.
- Exhaustion → `RouterError(attempts, 'all-exhausted')`.
- Empty pool at call time (e.g., all unhealthy) → `RouterError([], 'no-eligible-candidates')`.
- `pin` short-circuits eligibility but still updates health on failure.
- Tests: failover from 503 (anthropic) to openai succeeds; both 503 → `RouterError` with two attempts; pin against unhealthy still proceeds; capability mismatch excludes correctly.

**S1.7 — Streaming first-content commit (`src/streaming.ts`)**
- Wrapper around `doStream`: pulls from primary stream until first `text-delta` / `tool-call` / `tool-input-start` (V3 `LanguageModelV3StreamPart` content types). Before that boundary, an error part or thrown error triggers fallback. After it, propagate.
- Tests (carry from llm-pick `tests/dispatch.test.ts`):
  - Property: primary yields ≥1 content part then errors → fallback never consulted.
  - Property: primary errors before any content part → fallback consulted, succeeds.
  - AbortSignal pre-content → propagates as cancellation, no health mark.

**S1.8 — Wire `smartRouter()` (`src/index.ts`)**
- Compose `resolveConfig` + Registry + Health + Router into the public `{ model, control }` factory.
- Control surface for Slice 1: `status` (always `'ready'`), `current` (cached after first call), `progress` (always `null`), `candidates` (initial ranking + available bit reflecting health). Full Control comes in Slice 5.
- Tests: end-to-end `generateText({ model, prompt: 'hi' })` against in-memory mock providers (the failover integration test).

### Test discipline

- TDD per file: write the failing test first, then the smallest impl that passes. Lessons from SESSION_1: `toThrow(ErrorClass)` always (Bun matches against `.message`); never prefix class names into error messages to make tests pass.
- One `tests/router.integration.test.ts` against real `@ai-sdk/{anthropic,openai}` clients but with a `fetch` mock from `AnthropicProviderSettings.fetch` / `OpenAIProviderSettings.fetch`. Both providers accept a `fetch` override — that's the test seam.
- No `// @ts-expect-error`, no casts outside the dom-glue/branded zones. CI enforces.

### Subagent guidance

If a subagent is dispatched per S1.x step:
- Pre-write the per-file allowlist: e.g. for S1.1 `Files you may modify: src/pipeline/capability.ts, tests/capability.test.ts. Anything else MUST be reported, not committed.`
- Quote the relevant build-order subsection verbatim so reality and dispatch stay aligned.
- Match model: mechanical (S1.3, S1.4) → haiku; with judgment calls (S1.5, S1.6, S1.7) → sonnet.

---

## Slice 2 — WebLLM as cached-only candidate

**Goal:** `smartRouter({ providers: { anthropic, local: true } })` adds WebLLM models to the candidate pool. v2 of this slice treats already-cached WebLLM models as `available: true` and uncached as `available: false`. No background preparation yet.

This isolates "WebLLM-as-LanguageModelV3-candidate" from "progressive enhancement state machine," letting each be debugged separately.

### Files

```
src/
  registry/
    webllm.ts           # bundled WebLLM catalog with vramMB + size
  local/
    webllm.ts           # wraps @browser-ai/web-llm as LanguageModelV3 candidate
  probes/
    device.ts           # two-phase device probe (sync + async upgrade)
    cache.ts            # IndexedDB cache state probe
```

### Carry from llm-pick

- Two-phase device probe pattern (`probeDeviceSync` + `probeDeviceAsync` from `src/device.ts`).
- Hardened `probeGPU` (Firefox quirks: per-property try/catch on `adapter.info`, 3s timeout on `requestAdapter`).
- WebLLM static dynamic import pattern (`import('@mlc-ai/web-llm')` directly, NOT `Function('s', 'return import(s)')` — that breaks Vite pre-bundling in linked-package configurations).
- WebLLM catalog filter by `gpuMaxBuffer` (v1 ranking already takes care; the registry just records `vramMB` per model and the policy filter excludes when device can't fit).

### Tests of record

- WebLLM-only mode (`privacy: 'local'`) selects the cached WebLLM candidate.
- Mixed mode picks the cached WebLLM candidate over slower cloud when scores are close.
- Uncached WebLLM candidates appear in `candidates.get()` with `available: false`.
- Probe handles Firefox-quirky `requestAdapter` (returns null/throws → device probe degrades to "no GPU" without false positives).
- WebLLM model that exceeds `gpuMaxBuffer` is filtered out at policy stage with appropriate reason.

### Risk

- **Vite/MIME quirks.** llm-pick hit two real issues here: bench-worker MIME errors with bun-link, and Vite failing to pre-bundle dynamically-imported peer deps when the source uses `Function('s', 'return import(s)')`. Both fixed in llm-pick. Carry the fixes; integration-test against a real Vite consumer project early.
- **`@browser-ai/web-llm` API surface.** Community package; the wrapping work to get a `LanguageModelV3` out of it is non-trivial. Streaming output, tool call mapping, and progress callback wiring need care.

### Done when

- WebLLM model appears in `candidates`.
- Cached WebLLM model selected over cloud in a side-by-side test.
- Device probe correctly reports `hasGPU` on Chrome and Firefox in a real browser session.

---

## Slice 3 — Progressive enhancement state machine (single-tab)

**Goal:** uncached WebLLM target downloads in background while fallback (cloud or already-cached local) serves; progress updates surface on `control.progress`; `'upgrade'` event fires on swap; 60-second budget aborts the upgrade if exceeded.

Single-tab only. Multi-tab coordination is Slice 4.

### Files

```
src/
  prepare.ts            # prep state machine: ready | preparing | downgraded
  control.ts            # wire progress signal to prep state machine, emit 'upgrade'
```

### State machine

```
                      ┌──────────────┐
                      │   ready      │
                      └──────────────┘
                            │
              candidate uncached, score > current
                            ↓
                      ┌──────────────┐
                      │  preparing   │  ← progress: 0..1
                      │  (target=X)  │
                      └──────────────┘
                       │           │
              prep done            prep budget exceeded
                       ↓           ↓
              swap to target       stay on fallback
              fire 'upgrade'       fire 'downgrade' (deferred event in v1)
                       │           │
                       └─────┬─────┘
                             ↓
                      ┌──────────────┐
                      │   ready      │
                      └──────────────┘
```

### Tests of record

- Cold-start: cloud serves first call, target downloads, swaps in on subsequent calls.
- 60s budget exceeded: upgrade aborts, fallback retains, no infinite retry loop.
- In-flight call started against fallback finishes against fallback even if target swap completes mid-call.
- `control.progress` reports 0..1 across the prep, null otherwise.
- `'upgrade'` event payload contains `from` and `to` model ids.

### Risk

- **Edge cases multiply.** What if the consumer aborts mid-prep? What if the fallback fails during prep? What if the target candidate becomes unhealthy (e.g., engine load throws OOM) mid-prep? Each needs explicit handling. Plan ~1 day for edge-case discovery beyond the happy path.

### Done when

- Happy-path progressive enhancement test passes end-to-end.
- 60s timeout test passes.
- Aborting mid-prep doesn't corrupt state.

---

## Slice 4 — Cross-tab coordination

**Goal:** when multiple tabs are open with the same router config, only one tab actually downloads a model; non-leader tabs observe progress via `BroadcastChannel`; lock release on tab close hands off cleanly.

### Files

```
src/
  cross-tab.ts          # CrossTab interface; production impl using navigator.locks + BroadcastChannel
  cross-tab-test.ts     # in-memory test impl (deterministic multi-tab simulation)
```

### Tests of record

- Tab A holds lock, downloads; Tab B reads progress without re-downloading.
- Tab A closes mid-download; Tab B acquires lock and continues from cached partial.
- Three tabs racing on the same model: exactly one downloads, all three see completion.
- Cross-tab on Node (no `navigator.locks`): degrades to single-instance, no errors.

### Risk

- **`navigator.locks` semantics in Safari.** Test in real Safari early, not just Chromium.
- **`BroadcastChannel` cleanup.** Channels need explicit `close()` to avoid memory leaks across long-lived tabs.
- **Lock release on tab crash.** Browser handles this automatically (locks tied to document lifetime), but the leader-election logic must handle "lock acquired without expected handoff message" gracefully.

### Done when

- All four tests pass against the in-memory test impl.
- Manual smoke test in three real browsers (Chrome, Firefox, Safari) shows correct multi-tab behavior.

---

## Slice 5 — Control surface complete

**Goal:** `with()` returns specialized child sharing parent's health and probes; `candidates` signal exposes ranked pool with `{id, score, available}`; `pin` short-circuits selection while still updating health on failures.

### Files

```
src/
  control.ts            # extend with with(), candidates derivation
  cache.ts              # selection cache, invalidates on health/probe change
```

### Tests of record

- `with({ ambition: 'high' })` produces child whose `current` differs from parent.
- Health changes on parent visible to child (the v10 line 97 use case: one Anthropic outage marks unhealthy across all children).
- `candidates.get()` lists all considered, sorted by score, `available` reflecting current capability+policy filters AND health state.
- `pin` against unhealthy candidate proceeds; failure still updates health.
- `pin` against unknown id throws `MissingPinnedModelError` at construction.
- `RouterError.attempts` populated correctly across multi-candidate failover.

### Carry from llm-pick

- Engine cache pruning pattern (`pruneEngineCache` in `src/picker.ts`) — adapt to selection-cache invalidation on health change.

### Risk

- **Cache invalidation cascades.** Health change on a candidate invalidates the selection cache for every `with(...)` child that includes that candidate. Real but tractable. Plan ~1 day to get the invalidation logic right.

### Done when

- All tests pass.
- A debug-pane example in the README using `candidates` works end-to-end.

---

## Slice 6 — Dogfood

**Goal:** port a real consumer to smart-llm before publishing. The consumer surfaces bugs that test suites miss.

llm-pick was validated against a `domain-finder` consumer. That consumer caught Firefox WebGPU quirks, Vite peer-dep resolution issues, React StrictMode interactions, and per-prompt capability-inference edge cases. smart-llm should run through the same test.

### Choice of consumer

- Port domain-finder if available.
- Or write a ~200-line greenfield sample app exercising progressive enhancement, override UI, privacy toggling, and a real conversation loop.

### What to look for

- Capability-inference false negatives (long prompt routed to short-context model).
- Capability-inference false positives (model excluded for "needs vision" when prompt has no image).
- Vite cold-start with WebLLM peer dep.
- Real Firefox WebGPU behavior (the v6→v7 cycle of llm-pick burned multiple sessions on this).
- Cross-tab UX in two real browser tabs side by side.

### Done when

- Sample app works in Chrome, Firefox, Safari.
- One real bug surfaces and is fixed (if zero bugs surface, dogfood wasn't real).

---

## Slice 7 — Polish + ship

**Goal:** README, examples, CI, npm publish.

### README structure (per v10's documentation priorities)

1. Decision tree: "Which config should I use?"
2. Mental model of a call (sequence diagram)
3. "Why did it pick X?" guide using `candidates`
4. Browser support matrix for local engines
5. Recipes (cloud-only, local-first, privacy-first, high-ambition, pinned)

### Examples directory

One file per v10 example: cloud-only, local-first, privacy-first, high-ambition, pinned, specialized routers, override UI, React, Svelte.

### CI

- lint + typecheck + test on every PR
- Build verifies dist resolves under clean install (carry the `clean-install-test.sh` pattern from llm-pick)
- Cross-browser smoke test on release candidates (Playwright)
- Benchmark refresh runs on a quarterly cron, opens a PR with the diff

### npm publish

- Single `smart-llm` package; subpath exports
- `peerDependenciesMeta` marks `@browser-ai/web-llm` as optional
- Provenance enabled
- Initial version 1.0.0

### Carry from llm-pick

- `scripts/refresh-benchmarks.ts` (parquet sources for Open LLM Leaderboard + LMSYS Arena, manual override layer)
- Sidecar JSON merge pattern (registry data + benchmark JSON, both checked in)
- `hyparquet` devDep
- Clean-install smoke test
- CHANGELOG format
- Public-API stability section in README

### Done when

- `npm publish` succeeds.
- README's first three sections orient a cold reader in five minutes.
- Examples run unmodified after `npm install smart-llm @ai-sdk/anthropic ai`.

---

## Carry inventory (single source of truth)

Code patterns to lift from llm-pick during the build:

| llm-pick file | Carries to | Notes |
|---|---|---|
| `src/signal.ts` | `src/signal.ts` | Modify subscribe to fire-on-change-only (v10 React-first contract); drop the synchronous-fire-on-subscribe behavior. |
| `src/device.ts` (`probeDeviceSync`, `probeDeviceAsync`, hardened `probeGPU`) | `src/probes/device.ts` | Lift directly. The Firefox try/catches and 3s timeout are load-bearing. |
| `src/scoring.ts` (`qualityFromBenchmarks`) | `src/registry/quality.ts` | Lift the math; v10 commits monotonicity only, so constants stay tunable. |
| `src/dispatch.ts` (fallback chain semantics) | `src/router.ts` failover loop | Adapt structure; rename to match v10 vocabulary. |
| `tests/scoring.test.ts` (property tests) | `tests/ranking.test.ts` | Property arbitraries are reusable; model identity tweaks. |
| `tests/dispatch.test.ts` (property tests) | `tests/router.test.ts` + `tests/streaming.test.ts` | Fallback chain props + first-chunk-commit props. |
| `scripts/refresh-benchmarks.ts` | `scripts/refresh-benchmarks.ts` | Adapt the output schema for smart-llm's registry. |
| `scripts/manual-benchmarks.json` | `scripts/manual-benchmarks.json` | Carry data verbatim. |
| `scripts/benchmarks.schema.json` | `scripts/benchmarks.schema.json` | Same. |
| llm-pick `package.json` build setup | `package.json` | tsgo, tsup, biome, bun-test, hyparquet — same toolchain. |
| `clean-install-test.sh` (CI smoke) | `scripts/clean-install-test.sh` | Same shape. |

Code patterns NOT to carry:
- `src/picker.ts` (different state machine; design from scratch against v10's pipeline)
- `src/adapter.ts` (Engine abstraction is gone; LanguageModelV3 IS the engine)
- `src/selection.ts` (Selection type is gone; the V2 model is the unit of selection)
- `src/react/index.ts` (consumers use `useSyncExternalStore` directly, no `usePicker` hook)
- `src/tiers.ts` (predicate system is gone; v10 uses the fixed pipeline)
- `src/adapters/*` (no adapters; cloud is `@ai-sdk/*`, local is `@browser-ai/web-llm`)

## Open questions for during the build

These don't block starting; they need answers during the slice they appear in:

1. **`generateObject` schema detection.** What flag in the V2 `doGenerate` options indicates structured-output mode vs free-text-with-schema-validation? Confirm during Slice 1 capability inference work.
2. **`extra` candidate canonical-id format.** Deferred from v1 entirely (v10 lists in deferred section). When v1.5 brings it, the `extra/` prefix convention from v8 should land. Document this in the v1 deferred-features section.
3. **Capability bits maintenance.** Per-model `{tools, vision, json, contextLength}` is hand-curated. New models drop monthly. v1 ships with manually curated bits; refresh process is a v1.x concern. Surface as ongoing maintenance burden, not a one-time data entry.

## Effort summary

- Day 0: 1 day (decisions + setup)
- Slices 1-7: 18-24 days
- Buffer for browser quirks and unknown unknowns: ~30%
- Realistic total: 25-32 days for one developer

This excludes time spent on writing real-provider integration tests against actual API endpoints (with real keys, against rate limits) — that work is interleaved through Slices 1-3 and adds ~2-3 days.
