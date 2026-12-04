# ai-router

Structural routing for LLM calls. Returns a Vercel AI SDK `LanguageModelV4` that drops into `generateText` / `streamText` (including structured `output`) unchanged — but picks the candidate per call from your configured providers based on the call's actual shape (tools, vision, schema, prompt length) and your policy (`privacy`, `costCeiling`).

## Quickstart

```sh
npm install ai-router ai
```

**Cloud — one provider, zero ceremony:**

```ts
import { generateText } from 'ai';
import { aiRouter } from 'ai-router';

const { model } = aiRouter({ providers: { anthropic: env.ANTHROPIC_KEY } });
const { text } = await generateText({ model, prompt: 'Hello' });
```

**Local-first browser inference with cloud fallback:**

```ts
import { aiRouter, probeBrowser } from 'ai-router';

const { model, control } = aiRouter(
  { providers: { anthropic: env.ANTHROPIC_KEY, local: true } },
  { availability: await probeBrowser() },
);
control.on('upgrade', ({ from, to }) => console.log(`switched ${from} → ${to}`));
```

**Frontier-class cloud — multi-provider, opt into expensive tier:**

```ts
const { model } = aiRouter({
  providers: { anthropic: env.ANTHROPIC_KEY, openai: env.OPENAI_KEY },
  costCeiling: 'high',
});
```

**Privacy-first — no cloud at all:**

```ts
const { model } = aiRouter({ providers: { local: true }, privacy: 'local' });
```

Per-call inputs (vision content, tool defs, prompt length) drive capability filtering automatically. No manual model selection per call.

**Deploying for real?** See [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) for server-only / client-local / proxy patterns + how to keep API keys off the browser.

## What "smart" means here

Structural, not magical per-prompt prediction:

- **Capability-aware** — reads each call's shape (tools, schema, vision content, length) and excludes models that can't serve it.
- **Policy-aware** — `privacy: 'local'` and `costCeiling: 'high'` are first-class filters with deterministic semantics.
- **Tier-aware** — built-in browser engines > cached local + GPU > cloud > slow local > uncached local. Structural; not benchmark-derived.
- **Failover-aware** — one provider outage is rediscovered once, not per-call. Health state is shared across child routers.
- **Streaming-coherent** — one assistant message comes from one model. No mid-stream provider swaps.
- **Quality-overrideable** — within-tier ranking uses benchmark-derived defaults that consumers can replace.

The library is **deliberately not**:

- A per-prompt quality predictor (use [NotDiamond](https://www.notdiamond.ai), [RouteLLM](https://github.com/lm-sys/RouteLLM), or `openrouter/auto` — they compose with this library's structural pipeline via the `quality` function form).
- A custom router trainer (consumer concern; this library provides the override hook).
- A claim that any default ranking matches your workload (it won't; that's what `quality` / `pin` are for).

## Mental model of a call

```
your code: generateText({ model, prompt })
    │
    ▼
ai-router router (one LanguageModelV4 wrapping many candidates)
    │
    ▼
1. infer capabilities      tools? vision? json? long context?
2. eligibility filter      privacy + costCeiling + capability bits     (structural)
3. tier-aware ranking      cached-local > cloud > uncached-local    (structural)
4. within-tier quality     editorial defaults + consumer `quality`  (editorial)
5. health filter           skip candidates marked unhealthy
    │
    ▼
walk candidates in order, call doGenerate / doStream
    │
    ├── success    → return content (a stream commits at its first output chunk)
    ├── 503/network → mark unhealthy, advance to next candidate
    ├── 401/auth   → mark permanently unhealthy, advance
    └── all fail   → throw RouterError(attempts)
```

Steps 1–3 and 5 are structural — the library owns them. Step 4 is editorial — the library ships defaults; consumers override via `quality`.

## Why did it pick X?

`control.candidates` exposes the ranked candidate pool with an `available` bit reflecting current capability + policy + health state.

```tsx
import { useSyncExternalStore } from 'react';

function ModelPicker({ control }) {
  const candidates = useSyncExternalStore(control.candidates.subscribe, control.candidates.get);
  return (
    <ul>
      {candidates.map((c) => (
        <li key={c.id}>
          {c.id} — score {c.score.toFixed(2)} — {c.available ? 'available' : 'skipped'}
        </li>
      ))}
    </ul>
  );
}
```

Combined with `control.current`, this answers "why did the router pick X?" without exposing internals.

## Browser support

| Engine             | Where it runs       | Requires                                      |
| ------------------ | ------------------- | --------------------------------------------- |
| `@ai-sdk/anthropic`| Cloud (HTTP)        | Anthropic API key                             |
| `@ai-sdk/openai`   | Cloud (HTTP)        | OpenAI API key                                |
| `@browser-ai/web-llm` | Browser (WebGPU) | Chrome/Edge with WebGPU; ~1-5 GB VRAM         |
| `@browser-ai/core` | Browser (Chrome AI)  | Chrome 138+ with Built-in AI flags; Gemini Nano downloaded |
| `@browser-ai/transformers-js` | Browser (WASM/WebGPU) | Modern browser; WebGPU optional, WASM fallback |

Local engines are optional peer dependencies. Cloud-only consumers don't pay their bundle cost.

## Recipes

### Cloud-only

```ts
import { generateText } from 'ai';
import { aiRouter } from 'ai-router';

const { model } = aiRouter({ providers: { anthropic: env.ANTHROPIC_KEY } });
const { text } = await generateText({ model, prompt: 'Hello' });
```

### Local-first with cloud fallback

```ts
import { aiRouter, probeDevice, createCacheProbe, modelIdOrThrow } from 'ai-router';
import { doesBrowserSupportBrowserAI } from '@browser-ai/core';
import { doesBrowserSupportTransformersJS } from '@browser-ai/transformers-js';

const device = await probeDevice();
const cache = createCacheProbe();
const cached = new Set([
  ...(await cache.isCached('Llama-3.2-1B-Instruct-q4f16_1-MLC') ? [modelIdOrThrow('webllm/Llama-3.2-1B-Instruct-q4f16_1-MLC')] : []),
]);

const { model, control } = aiRouter(
  {
    providers: { anthropic: env.ANTHROPIC_KEY, local: true },
  },
  {
    availability: {
      device,
      cachedModels: cached,
      promptApi: doesBrowserSupportBrowserAI(),
      transformersJs: doesBrowserSupportTransformersJS(),
    },
  },
);

control.on('upgrade', ({ from, to }) => {
  console.log(`Upgraded from ${from} to ${to}`);
});
```

### Privacy-first (no cloud)

```ts
const { model } = aiRouter({
  providers: { local: true },
  privacy: 'local',
});
```

### Frontier-class cloud (`costCeiling: 'high'`)

```ts
const { model } = aiRouter({
  providers: { anthropic: env.ANTHROPIC_KEY, openai: env.OPENAI_KEY },
  costCeiling: 'high',
});
```

### Free-tier hopping (`costPreference: 'free'`)

Configure several providers that ship entries with `costTier: 'free'`. The router prefers free-tier candidates within each tier; when one provider 429s, the router marks it unhealthy (honoring `Retry-After` for daily-quota cooldowns up to 24h) and falls over to the next free candidate on the same call.

```ts
const { model } = aiRouter({
  providers: {
    groq:       env.GROQ_KEY,        // 2/3 entries are free
    github:     env.GITHUB_TOKEN,    // all 3 entries are free
    openrouter: env.OPENROUTER_KEY,  // `:free` routes — separate per-route quota
    mistral:    env.MISTRAL_KEY,     // 2/3 entries are free
    anthropic:  env.ANTHROPIC_KEY,   // paid backstop (still respects costCeiling)
  },
  costPreference: 'free',
});
```

Quality still decides within the free band (highest-quality free candidate first). The paid backstop only gets tried after every free candidate exhausts. Tier ordering is structural — a cached local model still beats free cloud.

**Caveat**: `costTier` is derived from each provider's published pricing (AA blended cost / OpenRouter pricing). A provider whose service has a free *daily quota* but publishes non-zero retail prices (e.g. Cerebras, SambaNova, Hyperbolic) won't register as `costTier: 'free'` here, and `costPreference: 'free'` won't bias toward them. Check `src/adapters/<provider>-catalog.json` to see which entries currently ship as free.

### Pinned for tests

```ts
const { model } = aiRouter({
  providers: { anthropic: env.ANTHROPIC_KEY },
  pin: 'anthropic/claude-haiku-4-5',
});
```

### Quality override — object form

```ts
const { model } = aiRouter({
  providers: { anthropic: env.ANTHROPIC_KEY, openai: env.OPENAI_KEY },
  quality: {
    'anthropic/claude-sonnet-4-6': 0.97,  // your eval bumps Sonnet
    'openai/gpt-4.1':              0.65,  // your eval drops GPT-4.1
  },
});
```

### Quality override — function form (decision tree)

```ts
const { model } = aiRouter({
  providers: { anthropic: env.ANTHROPIC_KEY, openai: env.OPENAI_KEY },
  quality: (entry, ctx) => {
    if (ctx.required.tools) return entry.provider === 'anthropic' ? 0.95 : 0.7;
    if (ctx.required.json)  return entry.provider === 'openai'    ? 0.95 : 0.75;
    return null;  // bare call — let library defaults rank
  },
});
```

### Specialized routers sharing health

```ts
const root = aiRouter({
  providers: { anthropic: env.ANTHROPIC_KEY, local: true },
});

const chat = root.control.with({ costCeiling: 'standard' });
const code = root.control.with({ costCeiling: 'high' });

// One Anthropic outage marks the candidate unhealthy in BOTH children;
// the second call doesn't have to rediscover the failure.
await generateText({ model: chat.model, prompt: '...' });
await generateText({ model: code.model, prompt: '...' });
```

## Override paths

Three surfaces, layered:

| Field | Layer | When to use |
|---|---|---|
| `pin: ModelId` | hard override (bypasses eligibility + ranking) | "I know exactly which model" — tests, debugging, single-model deployments |
| `quality` | soft override (within-tier ranking only) | "I have data on which model is better" — eval-data routing, decision trees |
| `control.candidates` (read-only) | observability | UI / debug — what would the router pick, and why |

Precedence: `pin > quality > defaults`. If `pin` is present and valid, ranking doesn't run. `quality` adjusts within-tier scores; the library still owns eligibility, tier ordering, health, and failover.

Quality defaults are **benchmark-derived** — Artificial Analysis Intelligence Index when available, HF Open LLM Leaderboard v2 otherwise. Models no benchmark covers land as `qualitySource: 'unknown'` with `quality: 0` (still reachable via `pin`, but ranked dead-last). The library never assigns hand-typed quality numbers — if you want different rankings for your workload, run your own evals and pass them via `quality`.

The `quality` field accepts either form:

```ts
// Object form: declarative lookup. Unlisted ids use library defaults.
aiRouter({ providers, quality: { 'anthropic/claude-sonnet-4-6': 0.95 } });

// Function form: arbitrary logic. Receives entry + call context.
aiRouter({
  providers,
  quality: (entry, ctx) => ctx.required.tools ? myToolsScore(entry) : null,
});
```

See `examples/quality-override.ts` for a runnable decision-tree example.

## Public API surface

```ts
function aiRouter(config: Config, options?: AiRouterOptions): {
  model: LanguageModelV4;
  control: Control;
};

interface Config {
  providers: {
    anthropic?:  string | { apiKey: string; baseURL?: string };
    openai?:     string | { apiKey: string; baseURL?: string };
    local?:      boolean | { webllm?: boolean; transformersJs?: boolean; promptApi?: boolean };
    // ... other providers; see DESIGN.md
  };
  privacy?:         'local' | 'any';            // default: 'any'
  costCeiling?:     'standard' | 'high';        // default: 'standard'
  localPreference?: 'latency' | 'quality';      // default: auto — quality wins when cached webllm outranks built-in
  costPreference?:  'quality' | 'free';         // default: 'quality'; 'free' biases within-tier ranking toward costTier='free' candidates
  pin?:             ModelId;                    // hard override; bypasses eligibility + ranking
  quality?:                                     // soft override; replaces within-tier score
    | Record<ModelId, number>
    | ((entry: RegistryEntry, ctx: RankContext) => number | null);
}

interface AiRouterOptions {
  availability?: AvailabilitySnapshot;          // probeBrowser() result; defaults to no-local
  loadEngine?:   PrepareDeps['loadEngine'];     // custom loader (test/escape hatch)
  crossTab?:     CrossTab;                      // tab coordination primitive
  localWorkers?: Partial<Record<LocalAdapterId, Worker>>;
  prep?:                                        // background download policy + options
    | 'sequential' | 'concurrent' | 'off'
    | { mode?: 'sequential' | 'concurrent' | 'off'; budgetMs?: number; respectsConnection?: boolean };
}

interface RankContext {
  required:     RequiredCapabilities;  // { tools, vision, json, longContext }
  availability: AvailabilitySnapshot;
}

interface Control {
  status:     Signal<'ready' | 'preparing'>;
  current:    Signal<{ id, provider, local, degraded }>;
  progress:   Signal<number | null>;
  candidates: Signal<Array<{ id, score, available }>>;
  with(overrides: Partial<Config>): { model, control };
  warm(): void;
  on(event, handler): () => void;  // 'upgrade' | 'attempt' | 'prep-error' | 'prep-deferred' | 'capability-mismatch'
}
```

See `docs/DESIGN.md` for the full spec and `examples/` for runnable code per recipe.

## Out of scope for v1

The library deliberately doesn't ship these. Each is real but lives elsewhere or waits for evidence:

- **Per-capability quality scoring** (separate scores for tools / vision / json / longContext). Investigated via `scripts/per-capability-shift.ts`; real signal on local models but no uniform cloud data yet. Deferred until public per-benchmark data covers cloud providers. The `quality` function form covers per-capability needs for consumers with their own evals today.
- **Cache-aware effective-cost gating.** Within a router instance, ai-router is already cache-friendly by construction (sticky selection per instance). Effective-cost-with-caching as a first-class filter is a different product; defer until consumer demand surfaces.
- **Predictive per-prompt routing.** Embedding-based or classifier-based per-prompt model selection. Use [NotDiamond](https://www.notdiamond.ai), [RouteLLM](https://github.com/lm-sys/RouteLLM), or `openrouter/auto` — they compose with this library via the `quality` function form.
- **Arena ELO live wiring.** The blend formula references Arena but the dataset source has moved repeatedly. Currently stubbed in the refresh script with explicit logging; reactivates when LMSYS publishes a stable contract.
- **`extra/` self-hosted candidates.** Bring-your-own inference endpoints (vLLM, TGI, OpenAI-compatible servers) added to the routing pool. Needs a canonical-id convention; defers until enterprise consumer demand surfaces.

See `docs/DESIGN.md#out-of-scope` for further deferrals (operational dollar caps, quota tracking, `allow`/`deny` glob filters, lifecycle granularity).

## Stability

The following are part of the v1 contract; break only at major versions:

- `Config` shape (provider keys, `privacy`, `costCeiling`, `costPreference`, `pin`, `quality`).
- `Control` shape (signals + events + `with()`).
- `candidates` entry shape (`{ id, score, available }`); `score` in [0, 1], reflects the score the router actually used (post-`quality` override).
- The canonical `provider/model-id` format (branded `ModelId`).
- `RankContext` (`{ required, availability }`) and `RequiredCapabilities` (`{ tools, vision, json, longContext }`) when used as inputs to a consumer-supplied `quality` function.
- `RegistryEntry` shape exported via `ai-router/registry`, including the `qualitySource` enum (`'aa' | 'hf-blend' | 'editorial'`).
- `Signal<T>` contract (immutable snapshots; `subscribe` fires on change only).
- `RouterError.attempts` and `ErrorClass` enum values.
- Streaming commit semantics: a stream commits to one model at its first output chunk (text, reasoning, tool input, file or tool call), or at a normal finish.

Quality data is an **editorial baseline** — the bundled registry updates freely with new models and refined scores. The raw multi-source `benchmarks.json` shape is internal; consumers override per-entry quality via the `quality` config field, not by editing registry files.

## License

MIT
