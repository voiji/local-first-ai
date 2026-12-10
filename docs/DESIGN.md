# local-first-ai — design

## Overview

A structural routing layer for LLM calls. Reads each call's shape and picks a capable, healthy model from configured cloud providers + local browser inference, respecting the consumer's privacy and costCeiling preferences. Within those constraints, the library applies an editorial quality ranking that consumers can override.

The library produces a Vercel AI SDK `LanguageModelV4` that drops into `generateText`, `streamText`, and the rest of the AI SDK surface unchanged. It does not invent its own LLM abstraction.

### What "smart" means here

"Smart" is structural, not magical per-prompt prediction. Specifically:

1. **Capability-aware** — reads each call's shape (tools, schema, vision content, length) and excludes models that can't serve it.
2. **Policy-aware** — `privacy: 'local'` and `costCeiling: 'high'` are first-class filters with deterministic semantics.
3. **Tier-aware** — built-in browser engines > cached local + GPU > cloud > slow local > uncached local. Structural; not benchmark-derived.
4. **Failover-aware** — health state is shared across child routers; one provider outage is rediscovered once, not per-call.
5. **Streaming-coherent** — one assistant message comes from one model, by construction. No mid-stream provider swaps.
6. **Quality-overrideable** — within-tier ranking uses editorial defaults that the consumer can replace via the `quality` config field. Defaults are a starting point, not measurement.

What the library deliberately doesn't do: predict quality from prompt content (use NotDiamond, RouteLLM, or openrouter/auto for that — they're different products that compose with this library's structural pipeline); train a custom router on consumer data (consumer concern; this library provides the override hook); guarantee that any default ranking matches a consumer's specific workload (it won't; `quality` / `pin` is how consumers correct it).

**What this is**: model selection across local + cloud, with progressive enhancement when local downloads are pending, plus a clean consumer escape from editorial defaults.

**What this is not**: an LLM SDK, prompt management, response caching, tool-use framework, ensemble system, or evaluation harness. Those are AI SDK or middleware concerns.

---

## Architecture

- Built on Vercel AI SDK 7 with the `LanguageModelV4` model spec; `peerDependencies: { "ai": "^7.0.0" }`. The `@ai-sdk/*@^4` cloud packages are dependencies. The `@browser-ai/*@^3` local-engine adapters (the first that support SDK 7) are optional peers, and the router imports each at the first use of its engine. SDK 7 requires Node 22 or later. The router accepts and emits V4 only; it has no V3 compatibility layer.
- Cloud providers are first-party AI SDK adapters (`@ai-sdk/anthropic`, `@ai-sdk/openai`, etc.). The library does not bundle them.
- Local inference covers three engines: WebLLM (`@browser-ai/web-llm`), Chrome Built-in Prompt API (`@browser-ai/core` → Gemini Nano / Phi Silica), and transformers.js (`@browser-ai/transformers-js`). Each engine is an import from its own subpath (`local-first-ai/webllm`, `local-first-ai/transformers-js`, `local-first-ai/prompt-api`), and the consumer passes the engines it imports: `local: [webllm, transformersJs, promptApi]`, or any subset. The core imports no engine package, so a bundle holds only the engines it imports (docs/ENGINES.md).
- A small curated registry (bundled, ~20-30KB gzipped per typical config) records per-model capability bits, size, pricing tier, and quality score.

The library's contribution is the routing decision and the progressive-enhancement state machine. Engine adapters and provider integrations are existing community work that already does its job.

---

## The interface

```ts
function createRouter(config: Config, options?: RouterOptions): { model: LanguageModelV4; control: Control };

interface Config {
  // Required
  providers: {
    // One key for each cloud provider: anthropic, openai, google, mistral, openrouter,
    // groq, cerebras, nvidia, sambanova, hyperbolic. The catalogs of `hyperbolic` and
    // `sambanova` are empty today, so these keys add no candidate.
    anthropic?:  string | ProviderApiConfig;
    openai?:     string | ProviderApiConfig;
    local?:      readonly LocalEngine[];        // the engines from the subpaths; any other value throws
  };

  // Optional
  privacy?:         'local' | 'any';            // default: 'any'
  costCeiling?:     'standard' | 'high';        // default: 'standard'
  localPreference?: 'latency' | 'quality';      // default: 'latency'
  costPreference?:  'quality' | 'free';         // default: 'quality'
  pin?:             string;                     // canonical id; bypasses eligibility + ranking
  quality?:                                     // within-tier quality override; see §Behavior§Ranking
    | Record<string, number>
    | ((entry: RegistryEntry, ctx: RankContext) => number | null);
  minLocalQuality?: number;                     // 0 to 1, default 0.5: the floor between local models and the cloud
  localStallMs?:    number;                     // default 60000: the stall limit of a call on a local engine, 0 = off
  minLocalTokensPerSecond?: number;             // default 1: the speed floor of a local model, 0 = off
}

interface ProviderApiConfig {
  apiKey:   string;
  baseURL?: string;
  headers?: Record<string, string>;
  fetch?:   typeof globalThis.fetch;
}

interface RouterOptions {
  availability?: AvailabilitySnapshot;          // from probeBrowser({ local }); without it no local model is used
  prep?:         'sequential' | 'concurrent' | 'off' | PrepConfig;
  localWorkers?: Partial<Record<LocalAdapterId, Worker>>;
  crossTab?:     CrossTab;
  loadEngine?:   PrepareDeps['loadEngine'];
}

interface RankContext {
  required:     RequiredCapabilities;   // inferred from the current call
  availability: AvailabilitySnapshot;   // current cache + device state
}

interface RequiredCapabilities {
  tools:        boolean;
  vision:       boolean;
  json:         boolean;
  longContext:  boolean;
}

interface Control {
  status:     Signal<'ready' | 'preparing'>;
  current:    Signal<{ id: string; provider: string; local: boolean; degraded: boolean; belowFloor: boolean }>;
  progress:   Signal<number | null>;          // 0..1 during preparation; null otherwise
  candidates: Signal<Array<{ id: string; score: number; available: boolean }>>;
  slow:       Signal<Array<{ id: string; tokensPerSecond: number }>>;  // local models below the speed floor

  with(overrides: Partial<Config>): { model: LanguageModelV4; control: Control };
  warm(): void;                                // trigger background prep immediately

  on(event: 'upgrade',             handler: (e: { from: string; to: string }) => void): () => void;
  on(event: 'attempt',             handler: (e: { id: string; ok: boolean; error?: unknown }) => void): () => void;
  on(event: 'attempt-start',       handler: (e: { id: string }) => void): () => void;
  on(event: 'attempt-aborted',     handler: (e: { id: string; reason: unknown }) => void): () => void;
  on(event: 'call-stalled',        handler: (e: { id: string; phase: LocalCallPhase; silentMs: number }) => void): () => void;
  on(event: 'call-slow',           handler: (e: { id: string; tokensPerSecond: number }) => void): () => void;
  on(event: 'prep-slow',           handler: (e: { target: string; elapsedMs: number }) => void): () => void;
  on(event: 'prep-error',          handler: (e: { id: string; error: ClassifiedError; final: boolean }) => void): () => void;
  on(event: 'prep-deferred',       handler: (e: { target: string; reason: 'sequential' | 'network' | 'off' | 'memory' }) => void): () => void;
  on(event: 'capability-mismatch', handler: (e: { caps: RequiredCapabilities; droppedReasons: ReadonlyMap<string, DropReason> }) => void): () => void;
}

interface Signal<T> {
  get(): T;
  subscribe(listener: (value: T) => void): () => void;
}
```

That is the consumer-visible surface. Ten config fields, five options, five signals, ten events, three methods.

### Minimum invocation

```ts
import { generateText } from 'ai';
import { createRouter } from 'local-first-ai';

const { model } = createRouter({ providers: { anthropic: env.ANTHROPIC_KEY } });
const { text } = await generateText({ model, prompt: 'Hello' });
```

`control` is for consumers who want progressive-enhancement UI, lifecycle telemetry, or pinning for tests. Most consumers ignore it.

### Why `{ model, control }` instead of one object

The model is a `LanguageModelV4` — that's its whole job. Adding router-specific methods to it would mean every consumer who passes it to `generateText` sees an object with `subscribe`, `pin`, `on`, etc. that aren't part of the model contract. Splitting them keeps the model clean: `model` is what you pass to AI SDK functions, `control` is what you reach for when you need router-specific behavior.

### Why these config fields and not more

- `providers` is consumer-supplied because the library can't know your API keys.
- `privacy` is the one binary policy decision the library can't infer: does data leaving the device matter? It can't be derived from anything else.
- `costCeiling` is the one quality decision the library can't infer: is "good enough" enough, or do you need top-tier? Most operational defaults follow from this.
- `localPreference` sets the order of the built-in model and a cached local model. The default is `'latency'`: the built-in model is tier 0 and ranks above a cached local model. `'quality'` puts tier 0 and tier 1 in one group, and the quality number decides. `resolveConfig` in `src/config.ts` sets the default. `effectivePreference` in `src/pipeline/ranking.ts` also has an automatic branch for an omitted value. `createRouter()` and `control.with()` never reach that branch, because `resolveConfig` always passes a value.
- `pin` is the hard escape hatch — bypasses eligibility + ranking. For tests, debugging, and consumers who already know which model they want.
- `quality` is the soft escape hatch — adjusts within-tier ranking only. For consumers with eval data, custom decision trees, or domain-specific routing logic. Strictly optional; library ships with editorial defaults.
- `costPreference` puts free models first inside a tier. It lets a caller move between the free quotas of several providers.
- `minLocalQuality` is the floor between local models and the cloud. Tier order puts a cached local model above every cloud model, whatever its quality. Without a floor, a device that fits only a very small model answers with it. The library cannot infer how weak is too weak for an application, so the caller can set it.

Everything else — task type, capability requirements, latency budgets, cost caps, fallback strategies — either gets inferred from the call (capability inference, see below) or has a sensible internal default that consumers don't need to think about.

### Override layering: `pin` > `quality` > defaults

The three override surfaces sit at different layers and don't compete:

| Field | Layer | Semantic |
|---|---|---|
| `pin` | hard override | bypass eligibility + policy + ranking; one candidate only: a pinned call that fails does not fail over |
| `quality` | soft override | replace within-tier score; library still handles eligibility, tier order, health |
| (defaults) | editorial | bundled per-entry quality, kept by hand |

Precedence: if `pin` is present and valid, ranking doesn't run — `quality` is irrelevant. Otherwise the pipeline runs with `quality` consulted at the ranking step, falling back to bundled defaults where the override returns null or doesn't list an id.

`control.candidates` is **observability**, not override. It reports the final routing decision (post-quality, with `available` reflecting capability + policy + health). Its `score` field shows whichever score the router actually used.

### Why `candidates` and `with()` aren't optional

The minimum-viable surface would have only `status`/`current`/`progress` and no `with()` method. Both additions earn their place against specific failure modes that the minimum surface doesn't address:

- `candidates` exists because "why did the router pick X?" is the first question consumers ask when routing surprises them. Without it, the library is a black box and every wrong-feeling pick becomes a support ticket. The slim shape (`id`, `score`, `available`) gives consumers enough to build override UIs and debug panes without committing to a richer reasoning contract the library isn't ready to lock in.
- `with()` exists because real apps construct multiple specialized routers (one for chat, one for code generation, one for extraction). Independent routers don't share health state — when Anthropic returns 503s, the chat router learns; the code router rediscovers the failure on its next call, and so does the extraction router. Three rediscoveries means three failed user-visible calls during one outage. `with()` makes them a single learned failure shared across specializations. Probes, registry, and selection caches also share, but health is the load-bearing reason.

---

## Behavior

### Routing

For each call, the router picks its candidates in three steps. It runs the steps again for every call, so a change of health or of the cache shows on the next call.

**Step 1: capability inference.** The router inspects the call's options and excludes candidates that can't satisfy them:
- `tools: [...]` (non-empty) → tool-use-capable model required. `tools: []` and `tools: undefined` are equivalent (no tool requirement).
- a JSON response format (`generateText` / `streamText` with an object `output`) → structured-output capable required.
- Message contains image content → vision capable required.
- Input length exceeds 8K tokens (rough character-based estimate, ~4 chars per token) → sufficient context window required. The threshold is a single global value, not per-provider; provider-side context limits enforce themselves. The length is the sum of three things: the system messages, the `text` parts and the `file` parts that carry inline text (`data: { type: 'text', text }`). The media type of such a `file` part does not matter. A `file` part whose data is bytes, a base64 string, a URL or a provider reference adds nothing to the length. The request-size estimate for the local memory gate uses the same sum.
- A prompt above the `contextWindow` of a local row skips that row (`fitsContextWindow` in `src/router.ts`). The prompt is counted as above, at four characters per token, with no output budget. A cloud row is not checked this way: its provider refuses a prompt above its window.
- Streaming (`streamText` vs `generateText`) does not affect candidate selection. All registry candidates support streaming via the AI SDK abstraction; engine-level streaming-quality differences sit below the routing decision.
- A bare call with none of the above (`generateText({ prompt: 'hi' })`) imposes no capability requirements; all candidates pass step 1 and selection falls through to policy filtering and ranking.

This is the move that lets `task` and `needs` disappear from the config. The call already encodes what it needs; the router reads it. The rules above are the current contract; refinements (more accurate tokenization, per-provider thresholds, streaming-quality tiers) are future work.

**Step 2: policy filtering.**
- `privacy: 'local'` excludes any candidate whose `provider` is not local.
- `costCeiling: 'standard'` excludes frontier-class cloud models. Frontier requires explicit `costCeiling: 'high'`. This is the cost-protection default — consumers don't pay for top-tier models unless they ask.
- `minLocalQuality` is the floor between local models and the cloud. It is a second pass over the set. If the first pass left at least one cloud candidate, the second pass drops each local candidate whose score is below the floor. The drop reason is `localFloor`.
- `pin` short-circuits every filter, the floor included, and uses the named candidate directly.

The rules of the floor:

- The score is the resolved score: the caller's `quality` override where one applies, the catalog number where none does. A score equal to the floor passes.
- The floor reads policy, not health. If the cloud is in a cooldown, a local candidate below the floor still does not serve. The call fails with `RouterError`, and the error names `minLocalQuality`.
- If no cloud candidate is eligible, the floor drops nothing. This is the case with no cloud provider and with `privacy: 'local'`. The best local model that fits serves, and `control.current` reports `belowFloor: true`.
- `minLocalQuality: 0` turns the floor off. The default is 0.5 today (`DEFAULT_MIN_LOCAL_QUALITY`).
- The built-in browser model follows the same rule.
- One function, `dropReasons` in `src/pipeline/policy.ts`, holds the rule. The call path, `control.current` and the choice of the model to download all read it.

**Step 3: ranking.** Among survivors, prefer:

1. browser built-in engines (Chrome's Prompt API / Gemini Nano) — the engine ships with the browser, no separate WebGPU process, no VRAM overhead. The probe counts the built-in model only when `LanguageModel.availability()` answers `available`. In the states `downloadable` and `downloading` the first session waits for a download of about 4 GB, so the router does not offer the model, and it does not start the download. Each call asks the state again before it opens a session, so a pinned call fails at once instead of waiting.

   The first session of the built-in model after Chrome starts takes 13 s to 22 s to open, and later ones take milliseconds (`docs/lanes/nano-warm.md`). So a router with an eligible cloud model warms the built-in model up when it is made (`startWarmUp` in `src/index.ts`). The warm-up runs the preparation loader once on the model, and the router keeps the model of the warm-up for its life. That keeps the session open, and Chrome keeps the model loaded. Until the warm-up ends, the model is cold: `pickCandidates` puts it after every other model that serves now (`RouterDeps.cold`), and `control` reads it as not serving. So the cloud answers. The end of the warm-up makes each control read the ranking again. If the warm-up ended well, `upgrade` fires. A control pinned to the model, or one with no cloud model in its policy, reads a cold model as serving: its call waits for the model and gets its answer. A call pinned to the model waits for the warm-up (`waitForWarmUpOfPin`), and its abort signal ends the wait. A warm-up that still runs after 60 s (`WARM_UP_LIMIT_MS`) fires `prep-slow`, as a preparation past its budget does. It goes on, and the model stays cold until it ends, but a pinned call waits no longer. A warm-up that fails fires `prep-error` with `final: true` and is not tried again. The model is then no longer cold, and the failure follows the rule of a failed preparation: a refusal (`isLocalRefusal`) marks no health and takes the model away until Chrome reports it `available` (`askBuiltInsBeforeEachCall`). Another failure marks the health of the model before the controls read the ranking again, so the cloud answers until the cooldown ends, and no `upgrade` fires. A router pinned to another model starts no warm-up. With no eligible cloud model, no warm-up starts, and a call waits for the model. When the page passes `prep: 'off'`, no warm-up starts either: `prep: 'off'` turns off every background task. A constrained connection turns the download off, not the warm-up, which downloads nothing. The root router makes the warm-up, and `with()` takes no `prep`, so every child shares the root's warm-up or its absence.

   The router holds one session for the warm-up, for its life, and each call opens a session of its own. A call cannot use the session of the warm-up: `@browser-ai/core` makes a session with the system prompt of its first call and keeps it, and the session keeps the turn of the warm-up. Two routers on one page each warm up and each keep a session.
2. cached local — a webllm/transformers-js model already downloaded
3. fast cloud — hosted providers
4. slow local: a cached model marked `slowOnCpu` on a device with no GPU
5. uncached local: webllm and transformers-js entries whose models are not downloaded yet

Within each tier, higher quality score wins. Tier ordering itself is **structural** (engine performance) and not consumer-overridable; within-tier ranking is **editorial** and overrideable via `quality`.

If two candidates have the same rank, the order of the providers in the caller's config decides. `resolveConfig` reads the order of the keys of `providers` as the caller wrote them, `buildRegistry` follows it, and the sort is stable. So the provider that the caller names first comes first.

A health check runs after the ranking. A candidate in a cooldown is skipped. If at least one ranked candidate can serve now, only the candidates that can serve now are tried. If none can, the router tries the local candidates that the device can load, and the first call then waits for a download.

**Quality score derivation:**

Default within-tier score is the catalog entry's `quality` field. The catalogs are kept by hand. No benchmark pipeline writes them. The list is short and curated, and every entry states where its number comes from (`docs/LADDER.md` has the full rules):

- `qualitySource: 'published'`: the number follows a published score. `qualityRef` names the score and its source.
- `qualitySource: 'estimated'`: no published score backs the number. `qualityRef` says where the number comes from. `prompt-api/text` is the one such entry today. Gemini Nano is closed-weight and has no published score. Its number in Google Chrome (0.67) maps an MMLU-Pro run of 280 questions onto the vendor scale through two calibration models (`docs/lanes/nano-eval.md`). Other browsers serve other models through the same API (Edge serves Phi Silica), and nobody measured them. So the catalog row holds 0.4, and only a snapshot whose probe identified Google Chrome (`browserBrand: 'chrome'`) gets 0.67: `createRouter` puts that row into its registry (`promptApiRowFor`).
- `qualitySource: 'tier'`: the number is the value of the entry's price step. Every cloud entry uses it today. A test refuses the mark on an entry whose number is not a step value.

**Other catalog fields are written by hand too:**

- `costTier`: from the provider's published pricing.
- `frontier`: marks the entries that `costCeiling: 'standard'` excludes.
- `typicalFirstTokenMs`: an approximate first-token latency.

**Consumer override:**

```ts
quality?: Record<ModelId, number> | ((entry, ctx) => number | null);
```

Object form is a declarative lookup table; unlisted ids fall back to the library default. Function form is called once per eligible entry per call with the entry and `RankContext = { required, availability }`; returns a score in [0, 1] or `null` to fall back to default.

Internally, both forms normalize to `(entry, ctx) => number | null` and integrate at the within-tier sort step. The library still owns eligibility, tier ordering, health filtering, failover.

Function-form errors propagate as call failures. If your function throws, the call throws. This is deliberate — silently masking a consumer ranking bug would hide misconfigurations more harmful than the throw.

### Progressive enhancement

If a higher-quality local candidate exists but isn't yet downloaded, the router serves the first call from a fast fallback (cached local or cloud) while preparing the local target in the background. When the target finishes preparing, subsequent calls swap to it. In-flight calls finish on whatever they started with.

`control.status` reads `'preparing'` during this period and `'ready'` otherwise. `control.progress` reports 0..1 across the preparation. `control.current` reports the candidate currently serving calls (the fallback during preparation, the target after swap). The `'upgrade'` event fires once when the swap happens.

With a cloud provider configured and the default floor, only some devices have a download target, and on the others the cloud serves every call. "What happens today" in `README.md` names them. With no cloud provider, the floor drops nothing, and the device has a target. `docs/LADDER.md` lists the local rows that pass the floor of 0.5 and the memory that each needs. `classifyTabBudgetMB` in `src/probes/device.ts` gives a page half of the reported device memory, and Safari on a Mac gets 1500 MB at most.

That budget is for every local model in the page. A model whose load started and did not fail stays in the page, because nothing unloads it. The memory gate (`fitsMemoryBudgetAtCtx` in `src/memory-budget.ts`) subtracts its peak memory from the budget of a model that is not loaded, of either engine. Nothing is subtracted for a model that is already loaded, because refusing it frees no memory. A model on a Worker of the caller does not count against a model of its own engine, because that Worker runs one model. Selection, `control` and the choice of preparation targets all read the gate. The record is kept per load, so a failed load removes only its own load, and a model counts once.

The gate is asked again when the set of loaded models can have changed. A call asks it again before each candidate after the first (`memoryRefusal` in `src/router.ts`), because an earlier candidate can load a model and fail. A candidate that no longer fits is refused with `LocalMemoryBudgetError`, with no load and no health mark. A preparation asks it again when it starts (`checkMemoryAtStart` in `src/index.ts`), because the target was chosen when the router was built. A target that no longer fits is not loaded, and `'prep-deferred'` fires with `reason: 'memory'`. With `prep: 'concurrent'` the preparation starts before the first call loads its model, so neither check sees the other load, and the two can load together.

The download target is the best local model that passes four tests. It is not in the cache. The device can load it. The policy of the root config keeps it. Once in the cache, it ranks above the model that answers now, by `rankByTier` under the root `localPreference` (`pickPrepTargets` in `src/prep-targets.ts`). So a model below the `minLocalQuality` floor is not downloaded while a cloud candidate is eligible. A model that would not serve is not downloaded either: with the default `'latency'`, the built-in model ranks above every cached model, so nothing downloads where it answers. Where the cloud answers, a cached local model ranks above it, and the download runs as before. A device with no GPU downloads nothing in the background.

A preparation has a budget, `prep.budgetMs`, 60 seconds by default. The budget stops nothing. A load in a browser cannot be stopped. So when the budget passes and the load still runs, the `'prep-slow'` event fires once, with the target and the elapsed milliseconds. `control.status` stays `'preparing'` and `control.current` stays on the fallback. When the load ends, at any time, the target is ready, exactly as for a fast load. If the target outranks the model that serves, `control.current` moves to it and `'upgrade'` fires. A load that fails ends the preparation with `'prep-error'`, before the budget or after it. No other preparation starts while a load runs: not the next target, and not a second `control.warm()`. A load that never ends leaves `control.status` at `'preparing'` for the life of the page, and the fallback keeps serving. Network speed and device class influence which target is chosen and do not change the budget.

The default loader reports the download to `control.progress`. The first value is 0. The download fractions of the provider follow: `loadFirst` in `src/adapters/serial-model.ts` passes a progress callback to the load step of the provider, and `warmUpLoader` in `src/prep-trigger.ts` watches the model. The last value is 1, and it means that the model is ready. The values only rise. With WebLLM the values follow the download. With transformers.js they do not. That engine counts a file from the moment the file starts. Its small files are there first, and its fraction is then near 1. The fraction falls at the start of the weight file. `control.progress` only rises, so it stays near 1 until the model is ready. `docs/lanes/prep-budget.md` has the run that showed it. A caller's `loadEngine` reports its own fractions through its progress callback, and they reach `control.progress` unchanged.

A page has one `unhandledrejection` event for all of its code, and a load lasts minutes. So a rejection with no handler ends a preparation in one case only: its reason is the load error of a local engine, and the budget is not over. The router knows that error by its class (`LoadSettingError`) and by the start of its message. Every other rejection changes nothing. After the budget, only the result of the load ends the preparation. No test of the reason can say that the rejection belongs to this load. So `createPrepare` in `src/prepare.ts` also runs one loader at a time: if a preparation ends while its loader still runs, the loader of the next target starts after that loader settles.

If a download fails with an error, the `prep-error` event fires and the router tries the next target of the list.

Cross-tab coordination: `navigator.locks` ensures only one tab actually downloads a given model when multiple tabs are open with the same router config. `BroadcastChannel` lets non-leader tabs observe progress and update their UI without doing the work themselves. Both degrade to single-instance behavior on Node and edge runtimes.

### Streaming

A stream commits to one model the moment it produces an output chunk. If a candidate fails before it yields any output, the router retries with the next candidate, and the caller does not see the failure. If a candidate fails after the commit, the error propagates unchanged. This preserves the "one assistant message comes from one mind" contract that downstream code (UI rendering, tool-call handlers, content filters) depends on. A model swap in the middle of a stream would mix the outputs of two models that differ in style, in facts and in tool use. The result would look like text and would not be coherent.

An output chunk is a part that carries generated model output. These parts are output chunks:

- a `text-delta`, a `reasoning-delta` or a `tool-input-delta` whose delta is not empty
- a `file` or a `reasoning-file`
- a `tool-call`

Every other part, except a `finish` part and an `error` part, is held in a buffer until the stream commits. This includes a delta with an empty string, `text-start`, `tool-input-start`, `custom`, `source`, `stream-start` and `response-metadata`. When the stream commits, the router replays the buffer in order and then passes the rest of the stream through.

The rule mirrors `isOutputChunk` in `ai@7`, for two reasons. First, `ai@7` stops its `timeout.firstChunkMs` timer only when it sees an output chunk. If the router held reasoning back, the timer would never see it, and `ai@7` would abort a model that thinks for a long time. Second, the caller sees reasoning live.

The cost is that a failure after reasoning starts is not failed over. The caller gets the reasoning parts and then the error.

A candidate can finish without any output chunk, for example when it sends only `custom` parts. The `finish` part then decides:

- A `finish` part with any reason other than `error` or `interrupted` commits the stream. The router delivers every buffered part, then the `finish` part, then the rest of the stream.
- A `finish` part with the reason `error` or `interrupted` is a failed attempt. Nothing reached the caller, so the router marks the candidate unhealthy and tries the next one. The attempt error names the unified reason and the raw reason.
- A stream that closes with no `finish` part and no output chunk is a failed attempt.

If the caller's signal is aborted when the `finish` part arrives or the stream closes, the abort wins. The router rethrows the signal's reason and tries no other candidate.

After the commit, a `finish` part with the reason `error` passes through to the caller unchanged.

The non-streaming path (`doGenerate`) uses the same rule for a failed finish. One predicate, `isFailedFinish` in `src/errors.ts`, decides it for both paths.

- A result with the finish reason `error` or `interrupted` is a failed attempt. The router marks the candidate unhealthy, reports an `attempt` event with `ok: false` and tries the next candidate. The attempt error names the unified reason and the raw reason. When every candidate fails, the router throws `RouterError` with the reason `all-exhausted`.
- The result is not returned, even when it carries content. The attempt error is a `FailedFinishError`. It carries the finish reason and the dropped result, so a caller with no other candidate (a pinned model, for example) can read a partial answer from `RouterError.attempts`.
- A failed finish is classified as `other`, which gives the default 30 second cooldown.
- A failed result that carries content follows the same rule. Nothing reached the caller yet, so the router drops a partial answer and asks the next candidate for a complete one.
- A result with any other finish reason is returned, with or without content.
- If the caller's signal is aborted when a failed result arrives, the abort wins. The router rethrows the signal's reason, marks no health and tries no other candidate.

### Failure recovery

A candidate that fails — auth, network, rate-limit, capability mismatch, resource exhaustion, permission denied, timeout — is marked unhealthy and skipped on subsequent calls within a cooldown window. The router moves to the next-best candidate transparently. The consumer's call succeeds against whichever candidate did, or throws `RouterError` after exhausting all of them.

```ts
class RouterError extends Error {
  reason:    'all-exhausted' | 'no-eligible-candidates';
  attempts:  Array<{ candidate: string; error: unknown; classification: ClassifiedError; durationMs: number }>;
  detail:    string;                                        // one line per attempt: `<candidate>: <cause>`
  heldBack?: { count: number; minLocalQuality: number };    // set if the floor held local models back
}

type ErrorClass =
  | 'auth' | 'network' | 'rate-limit' | 'capability' | 'resource' | 'permission' | 'timeout' | 'other';
```

The `attempts` array is the answer to "why did my router throw?" Each attempt records what was tried and how it failed. `detail` is the same answer as text, one line per attempt. `message` holds the reason and the number of attempts. If the floor held at least one local model back, `message` ends with the count and the floor, and `heldBack` carries the two numbers.

A pinned call has one candidate. If the pinned model fails, the call fails with `RouterError` and no other model is tried.

Construction-time errors are caught at `createRouter(...)` time, not deferred to first call:

- `NoProvidersError` — `providers` is empty or no candidates can be derived.
- `InvalidConfigError`: a value outside `providers` is refused. Examples are a value of the wrong shape or range at the top level (`minLocalQuality: 2`), a configuration with no `providers` object, and `localWorkers` for an engine that is not passed. An unknown key throws it too: at the top level of the configuration, in the overrides of `with()`, in the options of `createRouter()` and in the options of `probeBrowser()`. A key of the record form of `quality` that names no model in the catalogs throws it too. The message is `local-first-ai: invalid config at '<path>': <message>`. For an unknown key, it names the key and lists the accepted keys. Before lane strict-config, each of these objects dropped such a key with no error.
- `InvalidProviderConfigError`: a `providers` entry has the wrong shape (e.g., `{ anthropic: true }` when the cloud provider needs an API key). An unknown key in `providers` or in a provider object throws it too. So does a snapshot that did not probe an engine of `providers.local`. The message is `local-first-ai: invalid config for provider '<path>': <message>`. It extends `InvalidConfigError`, so one `catch` takes both.
- `MissingPinnedModelError` — `pin` references a canonical id that no configured provider serves.
- `EmptyCandidatePoolError`: two cases. The first is `privacy: 'local'` with no local provider enabled. The second is a set of providers with no row in the catalogs. Today that is `hyperbolic` or `sambanova` alone.

Pushing these errors to construction time means consumers see them on the line that constructed the router, not as the first user-visible call's failure.

Health state persists to `sessionStorage` with a short TTL (a few minutes), so a page refresh during a transient outage doesn't immediately re-attempt a candidate the router just learned was failing. Cross-session persistence is deliberately avoided to prevent permanent souring from yesterday's outage.

### Concurrency and abort

The router does not queue calls. Two `generateText({ model, ... })` calls in flight at the same time each read the candidate state and proceed. Cloud calls run in parallel up to the provider's connection limits. Calls on a local engine follow the rules of the next section.

`AbortSignal` from the AI SDK is forwarded to the chosen candidate. An error from a candidate is an abort when the caller's own `abortSignal` is aborted (whatever the error is, so `AbortSignal.timeout(...)` and any abort reason count), or when the error is named `AbortError` (a `DOMException` or a plain `Error`). An abort propagates the original error, marks no candidate health and tries no further candidate; the consumer asked to stop, that's not a candidate failure. Anything else is a candidate failure: a `DOMException` named `TimeoutError` while the caller's signal is not aborted is the provider's own timeout, so the router marks health and fails over. One function, `isAbort` in `src/errors.ts`, holds this rule.

WebLLM and transformers.js differ in two points. The model gets a signal of the router. An abort of the caller's signal aborts it. On an abort the call rejects at once with the reason of the caller's signal, not with an error of the engine. The section "The stall limit and the speed floor" gives the reason.

### Local engines

A local engine is one of WebLLM, transformers.js and the Prompt API. Four rules apply to the first two.

- Calls on one engine run one at a time, in arrival order. Both providers keep one stop state per model instance, so two calls at once let an abort of one call cut the other short. The adapter queues the calls (`serialModel` in `src/adapters/serial-model.ts`). A stream holds its turn until the provider's stream ends.
- The adapter runs the load of a model before the first call on it. An abort during a load rejects the call at once. The load goes on, because the provider's load step takes no signal, and the next call uses the model.
- After a failed transformers.js load, that engine is off until the page reloads. The session chain of `@huggingface/transformers` 4.2.0 does not recover from a failed session. Every later attempt on a transformers.js model rejects at once with `LocalEngineUnusableError`, and nothing is downloaded. Failover moves to the next candidate of the call. A call takes its candidate list once. If the other candidates of that call need a download, the call fails, and the next call is served.
- With a Worker from `localWorkers`, an engine serves one model per page. The first model whose load starts on the Worker holds it until the page reloads. A call on another model of that engine rejects at once with `LocalWorkerHeldError`.

The two errors are refusals: they say that a model cannot run in this page, not that it is broken. The router records the attempt and marks no health for a refusal.

#### The stall limit and the speed floor

A local engine cannot be stopped from outside unless the library owns its Worker, and it does not. So the router can only stop waiting. Two limits use that fact. They apply to a model that `loadFirst` handed out, which means WebLLM and transformers.js. Cloud models and the Prompt API keep their behavior.

Who holds what:

- The router holds the clock. `RouterDeps` carries `now` and `setTimer`, and a test passes both.
- The adapter holds no clock. It reports what the engine did. `engineCallsOf(model)` in `src/adapters/serial-model.ts` gives the router the signs of life of the engine and the phase of each call.
- The report is by model, as `watchLoadProgress` is. The call options of `LanguageModelV4` have no place for a callback, and the configuration of a router does not reach an adapter.

The watch of one attempt (`watchEngineCall` in `src/streaming.ts`):

- The router gives the model a signal of its own. The caller's abort aborts it, and so does a limit.
- Every wait of the router races that signal. So an abort wins at once on the queue, the load and the generation.
- The router tests its own limit before the abort rule (`isAbort`). A stall is never read as an abort of the caller.

The stall limit (`localStallMs`, default 60 seconds):

- There are four signs of life: the grant of the turn, a progress report of the load, the end of the load, and a part of the stream.
- The signs are those of the engine, not of one call. A call that waits in the queue hears the call that runs. So a call behind a long download does not stall.
- The count runs only while the router waits for the model. A consumer that does not read a committed stream is not a silent engine.
- At the limit the router emits `call-stalled`. If another model can serve, the router moves on, and otherwise it waits and reports.
- For another model to serve, a later candidate must be in no health cooldown and not of the same provider (`laterServes`). A model of the same engine cannot serve, because the call that was left keeps the engine.
- To move on, the router aborts its signal with a `LocalCallStalledError`. The stall is a failed attempt with health kind `timeout`, and the next candidate answers.
- A call that waits stays the live call of the engine. Nothing is aborted, held or marked. `call-stalled` fires again after each further limit of the same silence, and `silentMs` holds the whole silence.
- After the commit of a stream, the call always waits. The commit rule above forbids a switch, and the stream does not end with an error.
- An answer of the engine or an abort of the caller ends the wait. A call that recovers is a normal success.

The engine of a call that was left:

- The call keeps its turn until the provider call ends. This is the queue rule that existed before.
- The queue reads the reason of the abort. If it is a stall, the queue keeps it (`CallQueue.stalled`) until the turn is released.
- While the queue holds a stall, the adapter answers `canLoadEntry` with false. `loadFirst` rejects a new call on arrival with a `LocalEngineHeldError`, which is a refusal and marks no health.
- A call that no other model can serve is not refused. The watch says so to the engine (`EngineCalls.waitBehindHold`), the call waits for its turn, and `call-stalled` reports the wait. A pinned call is such a call.
- The mark is for the engine, not for one model, because the queue is one per engine.
- A late answer has no reader. The promise of the call that was left settles into a race that is over. On the Worker path of transformers.js the kept turn is what stops a late message from reaching a later call.
- An abort of the caller alone marks nothing. If the engine never answers it, the next call stalls in the queue after the limit. If the router then moves on, that stall marks the engine. Behind a `doGenerate` that shows no token, the limit for the queue is longer (`OPAQUE_QUEUE_STALL_LIMITS`).

`doGenerate` on transformers.js runs on `doStream`. `generateOnStream` reads the stream to its end and `resultOfParts` builds the result. Without it no token is visible, and a healthy answer longer than the limit reads as a stall. Nothing reaches the caller before the end, so a failure at any point is a failed attempt.

`doGenerate` on WebLLM runs on the `doGenerate` of the provider (`generateOnProvider`). The stream of the WebLLM provider drops the usage chunk of the engine and reports the raw finish reason `stop` for every normal end. A result must not get worse, so the adapter says `generateOn: 'provider'` to `loadFirst`. No token is visible on that path. These rules follow:

- The stall limit covers the queue and the load only.
- The generation is opaque (`EngineCalls.opaque`). A call that waits in the queue behind it is not silent, for `OPAQUE_QUEUE_STALL_LIMITS` (5) stall limits. The count runs from the start of that generation. After that bound the queued call follows the stall rule and reports with the phase `queue`.
- The speed is read after the call (`speedAfterCall`): the output tokens of `usage` over the time of the generation. Nothing is estimated. A generation shorter than 10 seconds or a result with no token count is not measured. An answer with fewer than `LOCAL_SPEED_MIN_TOKENS` (64) output tokens is not measured.
- Below the floor the model is marked slow for later calls. The call itself is never left.
- The time of the generation includes the time that the engine reads the prompt. The provider passes on no decode rate of the engine, so the router cannot take that time out. The 64 token minimum keeps a short answer after a long prompt unmarked.
- A generation that never ends reports nothing itself.

So mid-call failover for a slow model exists for `doGenerate` on transformers.js only. A stream never changes its model after the first token, on either engine.

A `doGenerate` call that carries tools runs on the same path on both engines. The stream of the WebLLM provider drops the text that follows a tool call, and its `doGenerate` keeps that text. Such a call runs on the `doGenerate` of the provider. No token is visible there. So such a call is opaque on transformers.js too: the stall limit covers the queue and the load only, and the speed is read after the call. A caller abort still wins at once.

Two more rules of the stall limit:

- `stallVerdict` in `src/streaming.ts` is the one place that decides what a stall does to the attempt. It gets two facts: whether the attempt can still go to another candidate, and whether a later candidate serves. If both are true, it answers `'fail'`. In every other case it answers `'wait'`.
- If the stall timer fires more than 5 seconds late, the device slept. The watch starts the count again from that moment, one time. A second late timer with no sign of life in between is a stall.

Each `attempt-start` event is closed by exactly one event. It is `attempt` for an answer or a failure, and `attempt-aborted` for a caller abort.

The speed floor (`minLocalTokensPerSecond`, default 1):

- The watch counts the text at the moment the engine produces it. A slow reader does not make a model slow.
- A stream part is not a token. WebLLM sends about one token per part, and transformers.js sends about one word.
- The speed on a stream is an estimate: the tokens of the text after the first output part (`estimateTokens`), over the real time since that part. The rule of the estimate is at `LOCAL_CHARS_PER_TOKEN` in `src/router.ts`.
- The watch asks 10 seconds after the first output part. If that window holds no text, it asks again one window later, and the whole time counts. When the silence reaches the stall limit, the speed timer stops, and the next output part starts the measure again. The first window that holds text decides, once per call.
- An answer that ends inside the 10 seconds is not measured. After a timer that ran late, because the device slept, the measure starts again.
- A total silence after the first output part is never a speed. The stall limit reports it.
- After a `call-stalled` event in the generation phase, the next output part starts the measure again, from zero tokens.
- Below the floor the router emits `call-slow` and writes a slow mark (`SlowMarks` in `src/health.ts`).
- A slow mark is not a health record. The model stays healthy. `slowLast` in `src/pipeline/ranking.ts` puts every slow model after every model that is not slow, after the tiers are applied.
- If a later candidate serves at that moment (`laterServes`), a `doGenerate` attempt is left with `LocalCallSlowError`. To serve, the candidate must be in no health cooldown, and its adapter must say that it is available or can load. It marks no health.
- A stream goes on. `control.slow` lists the marks.
- A slow mark can move `control.current` to another model. `moveOf` in `src/pipeline/ranking.ts` tells that move from an upgrade. After a slow mark, a health change or an attempt, the `upgrade` event fires for an upgrade only. After a preparation that ended, it fires for both, because a local model is ready.
- `control` reads the ranking again after each attempt (`events.on('attempt', ...)` in `buildControl`), because an attempt can change what an engine answers with no health mark: a refusal takes the built-in model away, and the call on which the built-in model comes back serves from it. So the five triggers of a new read are an attempt, a health change, a slow mark, the end of a preparation and the end of the warm-up of the built-in model. Each can fire `upgrade`, and the end of a preparation also fires it from `wirePrepareIntoControl`.
- `control.current` leaves its model with no `upgrade` only when that model is off (`LocalAdapter.isOff(entry, av)`). The cases are a package that failed its import, a transformers.js engine marked broken, a built-in model that Chrome reported away, and a model that a Worker hold of another model refuses once that hold lasts for the page. On WebLLM that is when the load of the holder succeeded. On transformers.js it is when that load ended in any way, because that engine never gives a Worker back. Only a page reload ends such a hold (`createWorkerOwners`).
- A health cooldown, a stall and a WebLLM Worker hold whose load still runs can end, so `current` keeps its model, marked `degraded`, and the return of that model fires no `upgrade`. A stall whose call never ends keeps the model `degraded` until the page reloads.
- A refusal of the memory budget is not off either: a pinned call skips that gate (`pickCandidates` in `src/router.ts`), and a model that loaded passes it (`heldByOthersMB` in `src/memory-budget.ts`).
- Each control, the root and every `with()` child, subscribes to the one emitter that they share and fires its own `upgrade` on it. So one change fires `upgrade` once for each control that is not pinned and whose policy keeps the new model, and every listener gets each of those events (board row `ai-router-n1m`).

---

## Conventions: `Signal<T>`

Reactive state is exposed through one primitive, shaped to React's `useSyncExternalStore` contract:

```ts
interface Signal<T> {
  get(): T;
  subscribe(listener: (value: T) => void): () => void;  // fires only on change
}
```

`subscribe` fires only when the value changes. The current value at subscription time is read separately via `get()`. This matches React's documented expectation and avoids the extra-render edge cases that synchronous-fire-on-subscribe causes there.

`get()` returns immutable snapshots — successive reads after a state change return new references, so frameworks comparing with `===` detect the change.

For Svelte's `$store` ergonomics (which require synchronous fire on subscription), the `local-first-ai/svelte` subpath ships a 6-line adapter:

```ts
export function svelteStore<T>(signal: Signal<T>) {
  return {
    subscribe(run: (v: T) => void) {
      run(signal.get());
      return signal.subscribe(run);
    }
  };
}
```

---

## Examples

### Cloud-only

```ts
const { model } = createRouter({
  providers: { anthropic: env.ANTHROPIC_KEY }
});
const { text } = await generateText({ model, prompt: 'Hello' });
```

### Local-first with cloud fallback

```ts
const local = [webllm, transformersJs, promptApi];  // from local-first-ai/webllm, local-first-ai/transformers-js, local-first-ai/prompt-api
const { model, control } = createRouter(
  { providers: { anthropic: env.ANTHROPIC_KEY, local } },
  { availability: await probeBrowser({ local }) },   // without it no local model is used
);

control.progress.subscribe((p) => {
  if (p !== null) showProgressBar(p);
});

const { text } = await generateText({ model, prompt: 'Hello' });
```

### Privacy-first (no cloud)

```ts
const { model } = createRouter({
  providers: {
    anthropic: env.ANTHROPIC_KEY,  // available but won't be used
    local:     [webllm],
  },
  privacy: 'local',
});
```

### High costCeiling (frontier-class cloud)

```ts
const { model } = createRouter({
  providers: { anthropic: env.ANTHROPIC_KEY },
  costCeiling:  'high',
});
```

### Pinned for tests

```ts
const { model } = createRouter({
  providers: { anthropic: env.ANTHROPIC_KEY },
  pin:       'anthropic/claude-sonnet-5-5',
});
```

### Specialized routers sharing health

```ts
const root = createRouter({
  providers: { anthropic: env.ANTHROPIC_KEY, local: [webllm] },
});

const chat = root.control.with({ costCeiling: 'standard' });
const code = root.control.with({ costCeiling: 'high' });

// One Anthropic outage marks the candidate unhealthy in both children;
// the second call doesn't have to rediscover the failure.
await generateText({ model: chat.model, prompt: '...' });
await generateText({ model: code.model, prompt: '...' });
```

### Override UI exposing alternatives

```tsx
function ModelPicker({ control }) {
  const candidates = useSyncExternalStore(
    control.candidates.subscribe,
    control.candidates.get
  );
  const eligible = candidates.filter(c => c.available);

  return (
    <select onChange={(e) => onPick(e.target.value)}>
      <option value="">Auto ({eligible[0]?.id})</option>
      {eligible.slice(1).map(c => (
        <option key={c.id} value={c.id}>
          {c.id} (score {c.score.toFixed(2)})
        </option>
      ))}
    </select>
  );
}
```

### Reactive UI integration (React)

```tsx
function ModelStatus({ control }) {
  const status = useSyncExternalStore(control.status.subscribe, control.status.get);
  const progress = useSyncExternalStore(control.progress.subscribe, control.progress.get);

  if (status === 'preparing') {
    return <p>Loading better model… {Math.round((progress ?? 0) * 100)}%</p>;
  }
  return null;
}
```

### Reactive UI integration (Svelte)

```svelte
<script>
  import { svelteStore } from 'local-first-ai/svelte';
  export let control;
  $: status   = svelteStore(control.status);
  $: progress = svelteStore(control.progress);
</script>

{#if $status === 'preparing'}
  <p>Loading better model… {Math.round(($progress ?? 0) * 100)}%</p>
{/if}
```

---

## Out of scope

Each item below is real but not load-bearing for the core value proposition. Each is implementable additively without breaking the current contract.

- **Per-capability quality scoring.** A single quality score covers each model. Per-capability scoring (separate columns for tools / json / vision / longContext that the router picks based on inferred capabilities) was investigated with a diagnostic script, which was removed with the benchmark pipeline. The diagnostic showed real signal — 50% top-1 shift rate when the call requires tools, driven by BBH-vs-base divergence in the Llama 3.x family. Deferred because (1) public per-benchmark data is unavailable for cloud frontier models (where most routing decisions happen); (2) shipping per-capability with only the local end populated means most entries have an empty vector, decorative rather than load-bearing. The override path (`quality` function form) covers per-capability needs for consumers with their own eval data today.
- **Cache-aware cost gating.** Anthropic / OpenAI prompt caching changes effective per-call cost — list price overstates it for consumers with long stable system prompts. Within a router instance local-first-ai is already cache-friendly by construction (sticky selection per instance). First-class cache-aware effective-cost gating is likely a different product surface.
- **Arena ELO live wiring.** The retired benchmark pipeline held a stub for Arena ELO. The pipeline was removed, and nothing reads Arena data.
- **Predictive per-prompt routing.** Embedding-based or classifier-based per-prompt model selection. Architecturally orthogonal to local-first-ai's call-shape routing — a consumer can compose them by setting `quality` to a NotDiamond-derived function.
- **Operational caps.** Per-call dollar caps need token-estimation infrastructure local-first-ai doesn't ship. The current `costCeiling` already excludes frontier-class models, which is most cost protection.
- **Quota tracking.** Proactive rate-limit awareness. The library handles 429s reactively; proactive tracking is a distributed state machine worth deferring until real deployment data shows the reactive path is causing user-visible failures.
- **`extra` candidates.** Bring-your-own self-hosted models. Real for enterprise inference clusters; needs canonical-id management. A future release can add with an `extra/` prefix convention.
- **`allow`/`deny` glob filters.** Constrain candidate pool. `pin` covers the sharp escape hatch; broader filtering can wait.
- **Lifecycle granularity.** Phase signals (`download` vs `load` vs `warmup`), target-vs-current signal separation, capability-suspect warnings, deprecation warnings, richer reasoning fields on `candidates` (per-axis quality, fit, confidence, source). The shipped Control signals (`status` + `current` + `progress` + `candidates` + the event surface) cover the common UI and debugging cases. Consumers wanting "started downloading X" telemetry detect the `null → 0` transition on `progress` in two lines of userland code.

The pattern: ship narrow, add when real consumer demand surfaces specific gaps.

---

## Public-API stability

These are part of the stability contract; break only at major versions:

- The `Config` shape (`providers` keys, `privacy`, `costCeiling`, `pin`, `quality`, `minLocalQuality`).
- The `Control` shape (`status`, `current`, `progress`, `candidates` signals; `'upgrade'`, `'attempt'` events; `with()` method).
- The shape of `candidates` entries (`{ id, score, available }`). `score` is in [0, 1] and reflects whichever score the router actually used (post-`quality` override). `available` is `false` if the candidate was filtered out by capability/policy or is currently unhealthy.
- The canonical `provider/model-id` format (branded as `ModelId`) used by `pin` and event payloads.
- The `Signal<T>` contract (`get` returns immutable snapshots; `subscribe` fires only on change; returns unsubscribe function).
- `RouterError.attempts` shape and `ErrorClass` enum values.
- The streaming commit boundary semantics ("first output chunk commits the stream", see Streaming above).
- `RankContext` shape (`{ required, availability }`) when used as input to a consumer-supplied `quality` function.
- `RequiredCapabilities` enum keys (`tools`, `vision`, `json`, `longContext`). Adding a new boolean key in a minor version requires the field to default to `false` for old consumer functions.
- `AvailabilitySnapshot` shape (re-exported from `local-first-ai` for `quality` function typing). Adding optional fields in minor versions is allowed; renames or required-field additions are major.
- The `RegistryEntry` shape exported via `local-first-ai/registry` and supplied to `quality` function calls, including the `qualitySource` enum (`'published' | 'estimated' | 'tier'`). Adding a new source value is a minor-version change; renaming or removing an existing value is major.

The bundled registry (`local-first-ai/registry`) updates freely with new models and refined scores. Catalog JSON shape is internal except for the fields exposed via `RegistryEntry`.
