# smart-llm — v1 design (tight)

## Overview

A structural routing layer for LLM calls. Reads each call's shape and picks a capable, healthy model from configured cloud providers + local browser inference, respecting the consumer's privacy and ambition preferences. Within those constraints, the library applies an editorial quality ranking that consumers can override.

The library produces a Vercel AI SDK `LanguageModelV3` that drops into `generateText`, `streamText`, `generateObject`, and the rest of the AI SDK surface unchanged. It does not invent its own LLM abstraction.

### What "smart" means here

"Smart" is structural, not magical per-prompt prediction. Specifically:

1. **Capability-aware** — reads each call's shape (tools, schema, vision content, length) and excludes models that can't serve it.
2. **Policy-aware** — `privacy: 'local'` and `ambition: 'high'` are first-class filters with deterministic semantics.
3. **Tier-aware** — built-in browser engines > cached local + GPU > cloud > slow local > uncached local. Structural; not benchmark-derived.
4. **Failover-aware** — health state is shared across child routers; one provider outage is rediscovered once, not per-call.
5. **Streaming-coherent** — one assistant message comes from one model, by construction. No mid-stream provider swaps.
6. **Quality-overrideable** — within-tier ranking uses editorial defaults that the consumer can replace via the `quality` config field. Defaults are a starting point, not measurement.

What the library deliberately doesn't do: predict quality from prompt content (use NotDiamond, RouteLLM, or openrouter/auto for that — they're different products that compose with this library's structural pipeline); train a custom router on consumer data (consumer concern; this library provides the override hook); guarantee that any default ranking matches a consumer's specific workload (it won't; `quality` / `pin` is how consumers correct it).

**What this is**: model selection across local + cloud, with progressive enhancement when local downloads are pending, plus a clean consumer escape from editorial defaults.

**What this is not**: an LLM SDK, prompt management, response caching, tool-use framework, ensemble system, or evaluation harness. Those are AI SDK or middleware concerns.

---

## Architecture

- Built on Vercel AI SDK 6 with the `LanguageModelV3` model spec; `peerDependencies: { "ai": "^6.0.0" }`. Migration to V4/SDK 7 is mechanical when upstream local-engine adapters support it.
- Cloud providers are first-party AI SDK adapters (`@ai-sdk/anthropic`, `@ai-sdk/openai`, etc.). The library does not bundle them.
- Local inference uses WebLLM via `@browser-ai/web-llm`. Other local engines (Prompt API, Transformers.js) are deferred. From the consumer's API, "local" is one boolean; the engine choice is internal.
- A small curated registry (bundled, ~20-30KB gzipped per typical config) records per-model capability bits, size, pricing tier, and quality score.

The library's contribution is the routing decision and the progressive-enhancement state machine. Engine adapters and provider integrations are existing community work that already does its job.

---

## The interface

```ts
function smartRouter(config: Config): { model: LanguageModelV3; control: Control };

interface Config {
  // Required
  providers: {
    anthropic?:  string | { apiKey: string; baseURL?: string };
    openai?:     string | { apiKey: string; baseURL?: string };
    google?:     string | { apiKey: string; baseURL?: string };
    openrouter?: string | { apiKey: string; baseURL?: string };
    local?:      boolean;          // enables local inference (WebLLM in v1)
  };

  // Optional
  privacy?:  'local' | 'any';      // default: 'any'
  ambition?: 'default' | 'high';   // default: 'default'
  pin?:      ModelId;               // canonical id; bypasses eligibility + ranking
  quality?:                         // within-tier quality override; see §Behavior§Ranking
    | Record<ModelId, number>
    | ((entry: RegistryEntry, ctx: RankContext) => number | null);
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
  current:    Signal<{ id: string; provider: string; local: boolean }>;
  progress:   Signal<number | null>;          // 0..1 during preparation; null otherwise
  candidates: Signal<Array<{ id: string; score: number; available: boolean }>>;

  with(overrides: Partial<Config>): { model: LanguageModelV3; control: Control };

  on(event: 'upgrade', handler: (e: { from: string; to: string }) => void): () => void;
  on(event: 'attempt', handler: (e: { id: string; ok: boolean; error?: unknown }) => void): () => void;
}

interface Signal<T> {
  get(): T;
  subscribe(listener: (value: T) => void): () => void;
}
```

That is the entire consumer-visible surface. Four config fields, four signals, two events, one method.

### Minimum invocation

```ts
import { generateText } from 'ai';
import { smartRouter } from 'smart-llm';

const { model } = smartRouter({ providers: { anthropic: env.ANTHROPIC_KEY } });
const { text } = await generateText({ model, prompt: 'Hello' });
```

`control` is for consumers who want progressive-enhancement UI, lifecycle telemetry, or pinning for tests. Most consumers ignore it.

### Why `{ model, control }` instead of one object

The model is a `LanguageModelV3` — that's its whole job. Adding router-specific methods to it would mean every consumer who passes it to `generateText` sees an object with `subscribe`, `pin`, `on`, etc. that aren't part of the model contract. Splitting them keeps the model clean: `model` is what you pass to AI SDK functions, `control` is what you reach for when you need router-specific behavior.

### Why these five config fields and not more

- `providers` is consumer-supplied because the library can't know your API keys.
- `privacy` is the one binary policy decision the library can't infer: does data leaving the device matter? It can't be derived from anything else.
- `ambition` is the one quality decision the library can't infer: is "good enough" enough, or do you need top-tier? Most operational defaults follow from this.
- `pin` is the hard escape hatch — bypasses eligibility + ranking. For tests, debugging, and consumers who already know which model they want.
- `quality` is the soft escape hatch — adjusts within-tier ranking only. For consumers with eval data, custom decision trees, or domain-specific routing logic. Strictly optional; library ships with editorial defaults.

Everything else — task type, capability requirements, latency budgets, cost caps, fallback strategies — either gets inferred from the call (capability inference, see below) or has a sensible internal default that consumers don't need to think about.

### Override layering: `pin` > `quality` > defaults

The three override surfaces sit at different layers and don't compete:

| Field | Layer | Semantic |
|---|---|---|
| `pin` | hard override | bypass eligibility + policy + ranking; still subject to health + failover |
| `quality` | soft override | replace within-tier score; library still handles eligibility, tier order, health |
| (defaults) | editorial | bundled per-entry quality + composite derivation rule |

Precedence: if `pin` is present and valid, ranking doesn't run — `quality` is irrelevant. Otherwise the pipeline runs with `quality` consulted at the ranking step, falling back to bundled defaults where the override returns null or doesn't list an id.

`control.candidates` is **observability**, not override. It reports the final routing decision (post-quality, with `available` reflecting capability + policy + health). Its `score` field shows whichever score the router actually used.

### Why `candidates` and `with()` aren't optional

The minimum-viable surface would have only `status`/`current`/`progress` and no `with()` method. Both additions earn their place against specific failure modes that the minimum surface doesn't address:

- `candidates` exists because "why did the router pick X?" is the first question consumers ask when routing surprises them. Without it, the library is a black box and every wrong-feeling pick becomes a support ticket. The slim shape (`id`, `score`, `available`) gives consumers enough to build override UIs and debug panes without committing to a richer reasoning contract that v1 isn't ready to lock in.
- `with()` exists because real apps construct multiple specialized routers (one for chat, one for code generation, one for extraction). Independent routers don't share health state — when Anthropic returns 503s, the chat router learns; the code router rediscovers the failure on its next call, and so does the extraction router. Three rediscoveries means three failed user-visible calls during one outage. `with()` makes them a single learned failure shared across specializations. Probes, registry, and selection caches also share, but health is the load-bearing reason.

---

## Behavior

### Routing

For each call, the router picks a candidate in three steps. The first call's choice is cached; subsequent calls reuse it unless the call shape changes capability requirements or a candidate's health state changes.

**Step 1: capability inference.** The router inspects the call's options and excludes candidates that can't satisfy them:
- `tools: [...]` (non-empty) → tool-use-capable model required. `tools: []` and `tools: undefined` are equivalent (no tool requirement).
- `generateObject` with a schema → structured-output capable required.
- Message contains image content → vision capable required.
- Input length exceeds 8K tokens (rough character-based estimate, ~4 chars per token) → sufficient context window required. The threshold is a single global value in v1, not per-provider; provider-side context limits enforce themselves.
- Streaming (`streamText` vs `generateText`) does not affect candidate selection. All registry candidates support streaming via the AI SDK abstraction; engine-level streaming-quality differences sit below the routing decision.
- A bare call with none of the above (`generateText({ prompt: 'hi' })`) imposes no capability requirements; all candidates pass step 1 and selection falls through to policy filtering and ranking.

This is the move that lets `task` and `needs` disappear from the config. The call already encodes what it needs; the router reads it. The rules above are the v1 contract; refinements (more accurate tokenization, per-provider thresholds, streaming-quality tiers) are v1.5+.

**Step 2: policy filtering.**
- `privacy: 'local'` excludes any candidate whose `provider` is not local.
- `ambition: 'default'` excludes frontier-class cloud models. Frontier requires explicit `ambition: 'high'`. This is the cost-protection default — consumers don't pay for top-tier models unless they ask.
- `pin` short-circuits both filters and uses the named candidate directly.

**Step 3: ranking.** Among survivors, prefer:

1. browser built-in engines (Chrome's Prompt API / Gemini Nano) — the engine ships with the browser, no separate WebGPU process, no VRAM overhead
2. cached local — a webllm/transformers-js model already downloaded
3. fast cloud — hosted providers
4. uncached local — webllm/transformers-js entries whose models aren't downloaded yet

Within each tier, higher quality score wins. Tier ordering itself is **structural** (engine performance) and not consumer-overridable; within-tier ranking is **editorial** and overrideable via `quality`.

**Quality score derivation:**

Default within-tier score is the catalog entry's `quality` field, sourced from **public benchmarks**, never from maintainer judgment:

- **AA Intelligence Index** when the model is covered by Artificial Analysis (cross-provider, frontier + popular open weights) — `qualitySource: 'aa'`.
- **HF Open LLM Leaderboard v2 composite** when AA doesn't cover but HF does (open-weight instruction-tuned models) — `qualitySource: 'hf-blend'`.
- **`qualitySource: 'unknown'`** with `quality: 0` when no benchmark resolves. Entry stays in the catalog (reachable via `pin`, overrideable via `Config.quality`), but ranks dead-last by default. The library does not assign hand-typed numbers to models it can't measure.
- `qualitySource: 'editorial'` is reserved for the rare case where a maintainer documents a provider-hosting fact no benchmark can know; the v1 library ships with zero such entries.

**Other catalog fields derive from measured data where possible:**

- `costTier`: include.json hosting fact → provider listing → AA price band (`< $0.50/M = free`, `< $2 = low`, `< $8 = medium`, `≥ $8 = high`). Include.json wins because hosting facts (e.g. GitHub Models is free to developers) override AA's generic pricing.
- `frontier`: always derived from `costTier === 'high'`. Single uniform rule; no per-model hand-flagging. Tying frontier to cost rather than intelligence makes the "don't accidentally pay top-tier prices" guardrail concrete.
- `typicalFirstTokenMs`: AA's `median_time_to_first_token_seconds × 1000` when present and `≤ 5_000` ms (caps reasoning-mode skew). Falls back to include literal, then default 1000.

**Consumer override:**

```ts
quality?: Record<ModelId, number> | ((entry, ctx) => number | null);
```

Object form is a declarative lookup table; unlisted ids fall back to the library default. Function form is called once per eligible entry per call with the entry and `RankContext = { required, availability }`; returns a score in [0, 1] or `null` to fall back to default.

Internally, both forms normalize to `(entry, ctx) => number | null` and integrate at the within-tier sort step. The library still owns eligibility, tier ordering, health filtering, failover.

Function-form errors propagate as call failures. If your function throws, the call throws. This is deliberate — silently masking a consumer ranking bug would hide misconfigurations more harmful than the throw.

### Progressive enhancement

If a higher-quality local candidate exists but isn't yet downloaded, the router serves the first call from a fast fallback (cached local or cloud) while preparing the local target in the background. When the target finishes preparing, subsequent calls swap to it. In-flight calls finish on whatever they started with.

`control.status` reads `'preparing'` during this period and `'ready'` otherwise. `control.progress` reports 0..1 across the preparation; `control.current` reports the candidate currently serving calls (the fallback during preparation, the target after swap). The `'upgrade'` event fires once when the swap happens.

The router uses internal defaults for preparation budgets: download is bounded by a 60-second wall-clock budget; if a target's download exceeds this, the upgrade aborts and the router stays on the fallback (a future call may retry). Network speed and device class influence which target is chosen but don't change the budget. Consumers don't tune these in v1.

Cross-tab coordination: `navigator.locks` ensures only one tab actually downloads a given model when multiple tabs are open with the same router config. `BroadcastChannel` lets non-leader tabs observe progress and update their UI without doing the work themselves. Both degrade to single-instance behavior on Node and edge runtimes.

### Streaming

A stream commits to one model the moment it produces a content chunk. If a candidate fails before yielding any content, the router transparently retries with the next candidate; if a candidate fails mid-stream, the error propagates unchanged. This preserves the "one assistant message comes from one mind" contract that downstream code (UI rendering, tool-call handlers, content filters) depends on. Mid-stream model swaps would mix outputs across models with different stylistic, factual, and tool-use profiles — semantically incoherent results that look like text but aren't.

"Content" means the first chunk that contributes to the final assistant message: text deltas and tool calls. Reasoning preambles, response metadata, and tool-call planning streams emitted before the call itself don't count.

### Failure recovery

A candidate that fails — auth, network, rate-limit, capability mismatch, resource exhaustion, permission denied, timeout — is marked unhealthy and skipped on subsequent calls within a cooldown window. The router moves to the next-best candidate transparently. The consumer's call succeeds against whichever candidate did, or throws `RouterError` after exhausting all of them.

```ts
class RouterError extends Error {
  attempts: Array<{ candidate: string; error: unknown; classification: ErrorClass }>;
}

type ErrorClass =
  | 'auth' | 'network' | 'rate-limit' | 'capability' | 'resource' | 'permission' | 'timeout' | 'other';
```

The `attempts` array is the answer to "why did my router throw?" Each attempt records what was tried and how it failed.

Construction-time errors are caught at `smartRouter(...)` time, not deferred to first call:

- `NoProvidersError` — `providers` is empty or no candidates can be derived.
- `InvalidProviderConfigError` — a `providers` entry has the wrong shape (e.g., `{ anthropic: true }` when the cloud provider needs an API key).
- `MissingPinnedModelError` — `pin` references a canonical id that no configured provider serves.
- `EmptyCandidatePoolError` — `privacy: 'local'` with no local provider enabled.

Pushing these errors to construction time means consumers see them on the line that constructed the router, not as the first user-visible call's failure.

Health state persists to `sessionStorage` with a short TTL (a few minutes), so a page refresh during a transient outage doesn't immediately re-attempt a candidate the router just learned was failing. Cross-session persistence is deliberately avoided to prevent permanent souring from yesterday's outage.

### Concurrency and abort

Parallel calls don't queue — two `generateText({ model, ... })` calls in flight at the same time each independently consult the current candidate state and proceed. Local engines (WebLLM) serialize at the engine level, so parallel local calls effectively queue inside the engine; the router doesn't impose this but doesn't hide it either. Cloud calls run truly in parallel up to the provider's connection limits.

`AbortSignal` from the AI SDK is forwarded to the chosen candidate. Aborts before content propagate as cancellation; aborts mid-stream propagate as cancellation. Aborted calls don't count against candidate health — the consumer asked to stop, that's not a candidate failure.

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

For Svelte's `$store` ergonomics (which require synchronous fire on subscription), `@smart-llm/svelte` ships a 6-line adapter:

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
const { model } = smartRouter({
  providers: { anthropic: env.ANTHROPIC_KEY }
});
const { text } = await generateText({ model, prompt: 'Hello' });
```

### Local-first with cloud fallback

```ts
const { model, control } = smartRouter({
  providers: {
    anthropic: env.ANTHROPIC_KEY,
    local:     true,
  },
});

control.progress.subscribe((p) => {
  if (p !== null) showProgressBar(p);
});

const { text } = await generateText({ model, prompt: 'Hello' });
```

### Privacy-first (no cloud)

```ts
const { model } = smartRouter({
  providers: {
    anthropic: env.ANTHROPIC_KEY,  // available but won't be used
    local:     true,
  },
  privacy: 'local',
});
```

### High ambition (frontier-class cloud)

```ts
const { model } = smartRouter({
  providers: { anthropic: env.ANTHROPIC_KEY },
  ambition:  'high',
});
```

### Pinned for tests

```ts
const { model } = smartRouter({
  providers: { anthropic: env.ANTHROPIC_KEY },
  pin:       'anthropic/claude-haiku-4-5',
});
```

### Specialized routers sharing health

```ts
const root = smartRouter({
  providers: { anthropic: env.ANTHROPIC_KEY, local: true },
});

const chat = root.control.with({ ambition: 'default' });
const code = root.control.with({ ambition: 'high' });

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
  import { svelteStore } from '@smart-llm/svelte';
  export let control;
  $: status   = svelteStore(control.status);
  $: progress = svelteStore(control.progress);
</script>

{#if $status === 'preparing'}
  <p>Loading better model… {Math.round(($progress ?? 0) * 100)}%</p>
{/if}
```

---

## Deferred (v1.5+ candidates)

Cut from v1 to keep the surface small. Each is real but not load-bearing for the core value proposition. Each is implementable additively without breaking v1 contracts.

- **More local engines.** Prompt API and Transformers.js. v1 has WebLLM only. The consumer's `local: true` will pick from a wider pool when added; no API change.
- **Per-capability quality scoring.** v1 uses a single quality score per model. Per-capability scoring (separate columns for tools / json / vision / longContext that the router picks based on inferred capabilities) was investigated via `scripts/per-capability-shift.ts`. The diagnostic (run 2026-05-15 on 8 local models) shows real signal — 50% top-1 shift rate when the call requires tools, driven by BBH-vs-base divergence in the Llama 3.x family. **Deferred because:** (1) public per-benchmark data is unavailable for cloud frontier models (where the majority of routing decisions happen); (2) shipping per-capability with only the local end populated means 31 of 36 entries have an empty vector, decorative rather than load-bearing. Reactivation criterion: when AA or another aggregator publishes per-capability scores for cloud models uniformly, re-run the shift script; if the cross-provider signal remains >15% systematic, ship the architecture (already drafted — see plan archive). The override path (`quality` function form) covers per-capability needs for consumers with their own eval data today.
- **Cache-aware cost gating.** Anthropic / OpenAI prompt caching changes effective per-call cost — list price overstates it for consumers with long stable system prompts. The library currently doesn't adjust cost-eligibility based on observed cache hit rate. **Deferred because:** within a router instance, smart-llm is already cache-friendly by construction — the first call's choice is cached and subsequent calls reuse the same candidate unless capabilities change or health changes. Cache fragmentation only happens on health failover, which is the correct behavior (alternative is failing the call). For consumers who explicitly want cache-aware effective-cost gating, that's a different product and likely a different config field (e.g., `cost: { mode: 'effective' }`); deferred until concrete consumer demand surfaces.
- **Arena ELO live wiring.** The blend formula references Arena ELO but the dataset source has moved multiple times (`lmarena-ai/chatbot-arena-leaderboard` → `lmsys-org/` → Gradio-Space-only API). v1 ships with Arena stubbed in the refresh script with explicit logging. Reactivation criterion: when LMSYS publishes a stable dataset URL or API contract.
- **Predictive per-prompt routing.** Embedding-based or classifier-based per-prompt model selection (NotDiamond's RoRF approach). Architecturally orthogonal to smart-llm's call-shape routing — a sophisticated consumer could compose them by setting `quality` to a NotDiamond-derived function. **Deferred because:** it requires (a) an embedding model in the bundle or an external API hop, (b) calibrated training data, (c) a different product hypothesis ("predict per prompt" vs "structural eligibility"). Not on this library's path.
- **Operational caps.** `limits.ready`, `limits.prepare`, `limits.download`, `limits.cost`. v1 uses sensible defaults; consumers who need explicit caps wait. The cost story specifically: `ambition: 'default'` already excludes frontier-class models, which is most cost protection. Per-call dollar caps need token-estimation infrastructure that doesn't exist yet.
- **Quota tracking.** Proactive rate-limit awareness. v1 handles 429s reactively; proactive tracking is a distributed state machine worth deferring until real deployment data shows the reactive path is causing user-visible failures.
- **`extra` candidates.** Bring-your-own self-hosted models. Real for enterprise inference clusters; cut for v1 because it adds canonical-id management complexity. v1.5 adds with an `extra/` prefix convention.
- **`allow`/`deny` glob filters.** Constrain candidate pool. v1 has `pin` for the sharp escape hatch; broader filtering can wait.
- **Probe overrides and `deterministic` mode.** v1 tests use `pin` for deterministic behavior. Finer test fixtures (declared cache state, fixed device class) wait until tests actually need them.
- **Lifecycle granularity.** Phase signals (`download` vs `load` vs `warmup`), target-vs-current signal separation, `'preparing'` and `'downgrade'` events, capability-suspect warnings, deprecation warnings, richer reasoning fields on `candidates` (per-axis quality, fit, confidence, source). v1's `status` + `current` + `progress` + `candidates` (slim) + `'upgrade'` + `'attempt'` covers the common UI and debugging cases. Consumers wanting "started downloading X" telemetry detect the `null → 0` transition on `progress` in two lines of userland code.

The pattern: ship narrow, add when real consumer demand surfaces specific gaps.

---

## Public-API stability

These are part of the v1 contract; break only at major versions:

- The `Config` shape (`providers` keys, `privacy`, `ambition`, `pin`, `quality`).
- The `Control` shape (`status`, `current`, `progress`, `candidates` signals; `'upgrade'`, `'attempt'` events; `with()` method).
- The shape of `candidates` entries (`{ id, score, available }`). `score` is in [0, 1] and reflects whichever score the router actually used (post-`quality` override). `available` is `false` if the candidate was filtered out by capability/policy or is currently unhealthy.
- The canonical `provider/model-id` format (branded as `ModelId`) used by `pin` and event payloads.
- The `Signal<T>` contract (`get` returns immutable snapshots; `subscribe` fires only on change; returns unsubscribe function).
- `RouterError.attempts` shape and `ErrorClass` enum values.
- The streaming commit boundary semantics ("first content chunk commits the stream").
- `RankContext` shape (`{ required, availability }`) when used as input to a consumer-supplied `quality` function.
- `RequiredCapabilities` enum keys (`tools`, `vision`, `json`, `longContext`). Adding a new boolean key in a minor version requires the field to default to `false` for old consumer functions.
- `AvailabilitySnapshot` shape (re-exported from `smart-llm` for `quality` function typing). Adding optional fields in minor versions is allowed; renames or required-field additions are major.
- The `RegistryEntry` shape exported via `smart-llm/registry` and supplied to `quality` function calls, including the `qualitySource` enum (`'aa' | 'hf-blend' | 'editorial' | 'unknown'`). Adding a new source value is a minor-version change; renaming or removing an existing value is major. `'unknown'` is the sentinel for entries no benchmark covers — quality is 0, ranking is dead-last unless the consumer overrides.

The bundled registry (`smart-llm/registry`) updates freely with new models and refined scores. Catalog JSON shape is internal except for the fields exposed via `RegistryEntry`. The `benchmarks.json` raw-source store is internal — its shape may evolve without notice as new sources are added.
