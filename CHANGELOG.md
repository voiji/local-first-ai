# Changelog

## 1.0.0 — first public release

A structural routing layer for LLM calls. Reads each call's shape and picks a capable, healthy model from configured cloud providers + local browser inference, respecting privacy and cost preferences. Returns a Vercel AI SDK `LanguageModelV4` that drops into `generateText` / `streamText` (including structured `output`) unchanged. Built on `ai@^7` / `@ai-sdk/provider@^4`. Requires Node 22 or later, which `ai@7` requires.

Text generation is the focus of this release. The design is this: the cloud answers the first call, a local model downloads in the background, and later answers come from the device. With a cloud provider configured, the default floor of 0.5 and the catalogs of today, this happens:

- Google Chrome with its built-in model (Gemini Nano, quality 0.67) on the device: when the router is made, it warms that model up in the background. The cloud answers until the warm-up ends, and then the built-in model answers, except a call with tools, with an image or audio, or with a prompt above 4000 tokens. No WebLLM model downloads there.
- Chrome whose built-in model must still download, and every other browser with a built-in model (quality 0.4: Edge with Phi Silica, Opera, Brave, Vivaldi and the others), stay on the cloud for the built-in model.
- Chrome or Edge with WebGPU and no built-in model that serves, on a device that reports 16 GB or more, follows the design. The cloud answers first, and then `webllm/Qwen3.5-2B-q4f16_1-MLC` (16 GB) or `webllm/Qwen3.5-4B-q4f16_1-MLC` (32 GB) answers on the device.
- Every other browser and device stays on the cloud.

The README says what happens today, under "What happens today". `examples/quickstart.ts` sets `minLocalQuality: 0` and shows the local path on more devices, with a small model. Vision and tool-calling routing exist, but they are not the focus.

### The package is now `local-first-ai`

The package name is `local-first-ai`, not `ai-router`. The subpaths moved with it: `local-first-ai/webllm`, `local-first-ai/transformers-js`, `local-first-ai/prompt-api`, `local-first-ai/registry` and `local-first-ai/svelte`. Error messages start with `local-first-ai:`, and the model reports `provider: 'local-first-ai'`. The names of the cross-tab locks and channels start with `local-first-ai:prep:`, and the health key in `sessionStorage` is `local-first-ai:health:v1`. The factory `aiRouter()` is now `createRouter()`, and its options type `AiRouterOptions` is now `RouterOptions`. No version was published under the old names, so no alias keeps them.

### Breaking: the local engines are subpath imports

This change came before the release. It breaks code written against the earlier builds of 1.0.0.

- `providers.local` takes the engines, not flags: `local: [webllm, transformersJs, promptApi]`, with `webllm` from `local-first-ai/webllm`, `transformersJs` from `local-first-ai/transformers-js` and `promptApi` from `local-first-ai/prompt-api`. `local: true`, an object of flags, and any other value throw `InvalidProviderConfigError`, and the message names the subpath import. The type `LocalProviderConfig` is removed. The new public types are `LocalEngine` (its members are internal) and `LocalEngineId`.
- The core entries (`local-first-ai`, `local-first-ai/registry`, `local-first-ai/svelte`) import no engine package. Before, a browser bundle of an application with no engine package failed to build, with `Could not resolve` for each of the four engine packages. Now a bundle holds only the engines it imports.
- `probeBrowser({ local })` takes the same list of engines and asks only those. The snapshot names them in `probedEngines`. `createRouter()` throws `InvalidProviderConfigError` when that snapshot did not ask an engine of `providers.local`. It throws `InvalidConfigError` when `localWorkers` gives a Worker to an engine that is not in `providers.local`, and when it gives one to `prompt-api`, which takes no Worker.
- `createCacheProbe`, `CacheProbe` and `CacheProbeOpts` are removed. `probeBrowser({ local, webllmCandidates })` asks about a shorter list of WebLLM models.

### Breaking: the `github` provider key is removed

This change came before the release. It breaks code written against the earlier builds of 1.0.0.

- GitHub retired GitHub Models on July 30, 2026, with its catalog and its inference API, so the key `github` is removed from `providers`. A configuration that still passes it gets what any unknown key gets: `createRouter()` throws `InvalidProviderConfigError`, and the message names `github`.

### Breaking: an unknown key in `providers` throws

This change came before the release. It breaks code written against the earlier builds of 1.0.0.

- A key of `providers` that the router does not know throws `InvalidProviderConfigError` at construction. Examples are a misspelled `anthropc` and the removed `github`. The message names the key and lists the accepted keys. Before, the schema dropped such a key with no error. The router then answered from the other providers, or threw `NoProvidersError`, which did not name the key.

### Breaking: an unknown key anywhere in the configuration throws

This change came before the release. It breaks code written against the earlier builds of 1.0.0.

- A key that the router does not know throws at construction, in every object that you pass. In a provider object such as `{ apiKey, baseURL }`, the error is `InvalidProviderConfigError`. At the top level of `config`, in the overrides of `control.with()`, in the options of `createRouter()` and in the options of `probeBrowser()`, the error is `InvalidConfigError`. `probeBrowser()` rejects its promise with the error.
- The message names the key with its path, for example `providers.anthropic.baseUrl`, and lists the accepted keys.
- Before, each of these objects dropped such a key with no error. A misspelled `privacy` gave `privacy: 'any'`, so user text went to a cloud provider. A misspelled `baseURL` sent calls to the endpoint of the provider, past the proxy.
- A key of the `quality` map that names no model in the catalogs throws `InvalidConfigError`, and the message lists the models of the provider that the key names. A model of a provider that your configuration does not enable is accepted.
- A key is a key whatever its value: an unknown key written as `undefined` throws too. Inherited names such as `constructor`, and `__proto__` from `JSON.parse`, throw as well. Before, `createRouter()` dropped them from `providers` too.

### Breaking: an error outside `providers` is `InvalidConfigError`

This change came before the release. It breaks code written against the earlier builds of 1.0.0.

- A configuration error whose path is outside `providers` throws the new class `InvalidConfigError`. Its message is `local-first-ai: invalid config at '<path>': <message>`. Examples are a misspelled `privcy`, a `minLocalQuality` out of range, a key or a value of the `quality` map, a configuration with no `providers` object, an unknown option of `createRouter()` or `probeBrowser()`, and a wrong `localWorkers`. Before, these threw `InvalidProviderConfigError` with the message `invalid config for provider '<path>'`, also for a path that is no provider.
- An error inside `providers` still throws `InvalidProviderConfigError`, with the same message. That is a provider key, a provider value or object, a placeholder API key and `providers.local`. The two checks of `local` outside the configuration throw it too: a snapshot that did not ask an engine of `providers.local`, and the `local` option of `probeBrowser()`.
- `InvalidProviderConfigError` extends `InvalidConfigError`. If your code catches `InvalidProviderConfigError` for a value outside `providers`, for example `minLocalQuality`, catch `InvalidConfigError`. One `catch` of `InvalidConfigError` takes both classes.

### What's in 1.0.0

**Cloud providers** (10 keys, 8 with models). First-party AI SDK adapters; the library does not bundle them. The catalogs of `hyperbolic` and `sambanova` are empty in this release. Their keys are accepted and add no model. With one of them as the only provider, `createRouter()` throws `EmptyCandidatePoolError`.

```
anthropic · openai · google · openrouter · groq · cerebras ·
nvidia · sambanova · hyperbolic · mistral
```

- A WebLLM load that fails with `Cannot find global function runtime.<name>` rejects with `LocalEngineRuntimeError`. The installed `@mlc-ai/web-llm` runtime is older than the model library: the package is below the peer range `^0.2.89`, or the application has two copies of it. The message names the missing function, the model library and the range. From that call on, the WebLLM engine is off until the page reloads, so the router does not try each WebLLM model in turn.

**Local engines** (3). Each is an import from its own subpath, and `providers.local` lists the engines to use: `local: [webllm, transformersJs, promptApi]`, or any subset.

- WebLLM via `@browser-ai/web-llm` — WebGPU, cached models from IndexedDB.
- Chrome Built-in Prompt API via `@browser-ai/core` — Gemini Nano (Chrome) / Phi Silica (Edge).
- transformers.js via `@browser-ai/transformers-js` — WebGPU or WASM fallback.

The device probe reads the WebGPU adapter limits that WebLLM needs. An adapter below one of them offers no WebLLM model. One Firefox on macOS reported 9 storage buffers for each shader stage, and WebLLM needs 10. Background preparation starts no download for such an adapter. A failed call then names the limit, the value that WebLLM needs and the value of the adapter. A pinned WebLLM model is still tried.

The probe also reads the `shader-f16` feature of the adapter. Every WebLLM row is a `q4f16` build, and its shaders need that feature. An adapter that is known to lack it offers no WebLLM model, and a failed call names the feature. A `features` object that is absent or cannot be read blocks nothing. `WebllmGpuBlock` is a union of `WebllmGpuLimitBlock` and `WebllmGpuFeatureBlock`. Code that reads `limit` must first check `'limit' in block`.

The memory gate counts the local models that the page already holds. With no Worker, a loaded WebLLM model stays in the page while the next one loads. In Chrome 158 a preparation loaded Qwen3.5-4B beside a loaded Qwen3.5-2B, and the page held about 11 GB. The gate now subtracts the peak memory of the loaded models, of either engine, from the budget of a model that is not loaded. Nothing is subtracted for a model that is already loaded, because refusing it frees no memory. A model on a Worker does not count against a model of its own engine. A model counts once, however many loads hold it. `AvailabilitySnapshot.loadedModels` carries the record. Leave it out, and `createRouter` reads the record of the page.

The gate is asked again at two later times. Before each candidate of a call after the first, because an earlier candidate can load a model and then fail. A candidate that no longer fits is refused with the new `LocalMemoryBudgetError`, a refusal that marks no health. And when a preparation starts, because a call can load a model after the router chose the target. A target that no longer fits is not loaded, and `'prep-deferred'` fires with the new reason `'memory'`.

This prevents the pair of 4B and 2B only when the tab budget is below 15469 MB, the sum of their peak memory. At a larger budget the gate lets both load, because the budget says that both fit. The Chrome 158 run forced a very large budget, so that run loads the pair again. With `prep: 'concurrent'` the preparation starts before the first call loads its model, and the two loads can still overlap.

**Device choice of transformers.js.** A transformers.js catalog row can state its measured speed in tokens per second for each browser engine and each device (`measuredTokensPerSecond`). The device probe reads the engine from the user agent (`browserEngine`: `chromium`, `gecko` or `webkit`). If a row has a speed for both devices in the engine of the page, it loads on the faster device. In every other case it loads on WebGPU when the device has a GPU, and on WebAssembly when not. In Zen (Gecko 161) on an Apple M1 Pro, `Qwen2.5-1.5B-Instruct` ran at 0.25 tokens per second on WebAssembly and at 0.075 on WebGPU, so a Gecko browser now loads it on WebAssembly. With the default memory budget a Gecko browser does not load this row at all.

**Routing**

- Capability-aware: tools, vision, JSON, longContext inferred from each call. The prompt length counts system text, `text` parts and `file` parts that carry inline text. A long document sent as an inline text file sets `longContext` and raises the request-size estimate, as the same text in a `text` part does.
- Tier-aware: built-in > cached local + GPU > cloud > slow local > uncached local.
- Order-aware: if two candidates have the same rank, the order of the providers in the caller's `providers` object decides. The provider named first comes first.
- Pin-aware: `pin` names one model and bypasses eligibility, the floor and ranking. A pinned call has one candidate and does not fail over.
- Serial on WebLLM and on transformers.js: calls on one of these two engines run one at a time, in arrival order. A second call waits for the first. The Prompt API adapter has no queue.
- Health-aware: per-provider error classification + cooldown. Honors `Retry-After` (integer-seconds or HTTP-date) up to 24h for rate-limit, 60s for transient network outages.
- Cost-aware: `costPreference: 'free'` biases within-tier ranking toward `costTier='free'` candidates, enabling free-tier hopping across multiple cloud providers — when one provider's daily quota exhausts (429), the router rotates to the next free candidate.
- Streaming-coherent: one assistant message comes from one model. A stream commits at its first output chunk, by the same rule as `ai@7`: a non-empty text, reasoning or tool-input delta, a file, a reasoning file or a tool call. Reasoning reaches the caller live and stops `timeout.firstChunkMs`. A failure before the commit fails over. A failure after it, including one after reasoning starts, propagates. A stream that reaches a normal finish with no output chunk is delivered whole. A finish with the reason `error` or `interrupted` before any output chunk fails over.
- Finish-aware without streaming: a `doGenerate` result with the finish reason `error` or `interrupted` is a failed attempt, with or without content. The router marks the candidate unhealthy and tries the next one, by the same rule as a stream before any output chunk. If the caller's signal is aborted at that moment, the signal's reason propagates. The attempt error is a `FailedFinishError` that carries the finish reason and the dropped result.
- Abort-aware: an error is an abort when the caller's `abortSignal` is aborted or the error is named `AbortError`; it propagates as is, marks no health and tries no further candidate. A provider's own `TimeoutError` fails over.
- Quality-overrideable: per-entry record OR custom function with `ctx.required` + `ctx.availability`.
- Engine-aware: a transformers.js model that fails to load makes the whole engine unusable until the page reloads, because the session chain of `@huggingface/transformers` 4.2.0 does not recover. From then on every call on a transformers.js model rejects at once with `LocalEngineUnusableError` (`engine`: the adapter id, `cause`: the first load failure), nothing more is downloaded, the engine's entries read as not available, and failover moves on. An abort during a load is not a load failure.
- Worker-aware: a Worker passed in `localWorkers` runs one model per page. The first model whose load starts on the Worker holds it until the page reloads. Every other model of that engine reads as not available, and a call on one rejects at once with `LocalWorkerHeldError` (`engine`: the adapter id, `heldBy`: the id of the model that holds the Worker, `model`: the id of the model that was refused), nothing is downloaded, and failover moves on. If the holder's load fails on WebLLM, the Worker is free again. On transformers.js a failed load turns the engine off, as above. The hold is a rule for the page, not for one Worker: availability is asked with no Worker, and a call follows the same rule so that the two agree. On a page with two routers, a router with no Worker, or with a second Worker for that engine, is refused too for every model but the holder, also for a model that had loaded with no Worker before the hold began. On a page where no Worker holds a model nothing changes. So with a Worker, a page cannot go from a small model to a larger one of the same engine without a reload.
- Refusal-aware: `LocalEngineUnusableError`, `LocalWorkerHeldError` and `LocalMemoryBudgetError` say that a model cannot run in this page, not that it is broken. The router records the attempt (`RouterError.attempts`, `RouterError.detail`, the `'attempt'` event) and marks no health for them, on `doGenerate` and on `doStream`. So nothing about the refusal is left in `sessionStorage` after the reload that frees the Worker or the engine.
- Load-aware: both local adapters run the load of a model themselves, before the first call on it, in one shared step. A caller that aborts during a load is rejected at once with the signal's reason. The load goes on, and the next call uses it. A call whose signal is aborted when its load ends, or before a loaded model is asked, never reaches the model. On WebLLM such a call ran a full generation before.
- Interrupt-aware on WebLLM: after a stream that was cancelled or aborted, a call with no stream answers in full. The MLC engine keeps its interrupt flag set after an interrupted call and then returns empty text with no error. The adapter clears the flag before the next call starts, with one stream of one token. A result that still comes back interrupted while nobody stopped the call is a failed attempt (`FailedFinishError`), never an empty answer.
- Failure-explaining: `RouterError.detail` is one line per attempt, `<candidate id>: <error message>`, in attempt order. `RouterError.message` keeps the reason and the attempt count. When the `minLocalQuality` floor held back at least one local model for the failed call, the message ends with the count and the floor, for example `local-first-ai: no-eligible-candidates (0 attempts); 2 local models held back by minLocalQuality 0.5`, and `RouterError.heldBack` carries the two numbers. The count holds only the local models that a lower floor would have put in the pool of the call. That pool is the models that are available now, or, when no model is, the models that the device can load. So a model that is not cached does not count for a call that the cloud failed. A pinned call has no floor and no such ending.
- Stall-aware: a call on WebLLM or transformers.js has a stall limit, `localStallMs` (default 60 000, `0` turns it off). The router counts the time since the last sign of life of the engine: the grant of the turn on the engine, a progress report of the load, the end of the load, or a token. A call that waits behind another call hears the signs of that call. At the limit the `'call-stalled'` event fires (`id`, `phase`, `silentMs`). If another model can serve, the router moves on, and otherwise it waits and reports. To move on, the attempt fails with `LocalCallStalledError` (`model`, `phase`, `silentMs`) and the next candidate answers. A model in a cooldown and a model of the same engine cannot serve. A call that waits does not fail: `'call-stalled'` fires again after each further limit of silence, with the whole silence in `silentMs`, until the engine answers or the caller aborts. If another model can serve at one of these moments, the router moves on then. A stream whose first token reached the caller always waits and does not end with an error. `phase` is `'queue'`, `'load'`, `'first-token'` or `'generation'`. The engine is not stopped. When the router moves on, the call that was left keeps the engine until it ends. Until then every model of that engine reads as not available. If another model can serve a call that arrives in that time, the call is refused at once with `LocalEngineHeldError`. No health is marked for it. A call that no other model can serve waits in the queue of the engine and reports `'call-stalled'`. `RouterError` names the model whose call stalled (`RouterError.stalled`). The answer of the call that was left reaches no call. If the stall timer runs late because the device slept, the router starts the count again one time. Cloud models and the Prompt API have no stall limit.
- Speed-aware: a local model on WebLLM or transformers.js has a speed floor, `minLocalTokensPerSecond` (default 1, `0` turns it off). The router measures the speed once per call. On a stream it asks 10 seconds after the first token, and an answer that ends sooner is not measured. If no more text arrived by then, it asks again 10 seconds later, and the whole time since the first token counts. A model that writes nothing more at all is a stall. On a stream the speed is an estimate from the text after the first output: each Han, Hiragana, Katakana or Hangul character is one token, and every four other characters are one token. A WebLLM `generateText` call is measured after the call, from the output tokens that the engine reports, and is never left in the middle. Below the floor the `'call-slow'` event fires with the estimated speed, and the model is marked slow until the page reloads. The router never removes a mark, and a later fast answer does not clear it. `control.slow` lists the marks. A slow model ranks after every model that is not slow. If no other model can serve, the slow model still serves. If a later candidate can serve now, a `generateText` call moves to it at once. The slow attempt is recorded with `LocalCallSlowError`. A candidate in a cooldown and a candidate that cannot load now do not count. If every later candidate then fails, the call fails and the slow answer is lost. A stream goes on. If the slow model is the one in `control.current` and another model can serve, `control.current` moves to that model. No `'upgrade'` event fires for that move.
- Start-aware: the `'attempt-start'` event fires at the start of each attempt, before the model is asked. A call that waits for a local engine is visible from its first moment. One `'attempt'` event closes each attempt. If the caller's abort ends the attempt, one `'attempt-aborted'` event (`id`, `reason`) closes it, and no `'attempt'` event fires.
- Abort-aware on local engines: an abort from the caller's `abortSignal` ends a call on WebLLM or transformers.js at once, on every wait. An engine that does not answer the abort changes nothing in this. After the first token of a stream, the stream ends with the abort reason.
- `generateText` on transformers.js runs on the stream of the engine. The router reads the stream to its end and returns one result, with the usage and the finish reason that the provider's own `doGenerate` gives. An answer with no text still has one empty text part. `generateText` on WebLLM runs on the `doGenerate` of the provider, as before. The stream of the WebLLM provider drops the usage and the finish reason. Every call that carries tools runs there too, because that stream drops the text after a tool call. No token is visible on the `doGenerate` of the provider. So the stall limit covers the queue and the load only. The speed is measured after the call, for an answer of 64 output tokens or more. A call that waits in the queue behind such a generation is not a stall for 5 times `localStallMs`.
- Floor-aware: `minLocalQuality` (0 to 1, default 0.5) is a floor between local models and the cloud. A local model whose score is below it does not serve and is not downloaded while a cloud model is eligible by policy. The floor reads policy and not health: with the cloud down, the call fails. With no eligible cloud model, or with a pin, the model serves and `control.current` reports `belowFloor: true`. `0` turns the floor off.

**Progressive enhancement**

- Background prep state machine — `'sequential'` (default), `'concurrent'`, `'off'`.
- `'off'` turns off the background download and the warm-up of the built-in model. If no model is ready at the start of a call, the router can still load a local model that is not in the cache.
- Compare-and-swap on prep completion — refuses to downgrade `current` to a freshly-cached but lower-ranked entry.
- Connection-aware: skips prep on 2g/3g/saveData by default.
- Slow-aware: `prep.budgetMs` (default 60 000) is the time after which a preparation that still loads is reported as slow. It stops nothing. The `'prep-slow'` event fires once per preparation, with `target` and `elapsedMs`. `control.status` stays `'preparing'`. When the load ends, at any time, the model is ready, as for a fast load. If the model outranks the model that serves, `'upgrade'` fires. A load that fails ends with `'prep-error'`, before the budget or after it. No second load starts while one runs. Before this, `budgetMs` was a cap: at 60 seconds the preparation was given up with no event, the download went on in the browser, and the router stayed on the cloud until the page was reloaded. The smallest WebLLM model is SmolLM2-360M, with 7 weight files. In Chrome on an Apple M1 Pro, its first load took 6 s to 7 s in six runs and 320 s in one run. All seven runs were on one day, and the speed of the model host made the difference. `docs/lanes/prep-budget.md` has the runs. So a first visit can pass 60 seconds by a wide margin. A `loadEngine` of the caller no longer sees its signal abort at the budget. The signal aborts only when the connection turns constrained during the load.
- Download progress: the default loader reports to `control.progress`. The first value is 0. The download fractions of the provider follow. The last value is 1, and it means that the model is ready. The values only rise.
- A rejection with no handler in other code of the page does not end a preparation. A load error of a local engine with no handler does, and only before the end of `budgetMs`. The router knows that error by its class and by the start of its message. After that time, only the result of the load ends a preparation.
- Cross-tab coordination — one tab downloads, others observe via `navigator.locks` + `BroadcastChannel`.

**Smart defaults**

- `localPreference` defaults to `'latency'`: the built-in model ranks above a cached local model. `'quality'` puts both in one group, and the quality number decides.
- `prep` polymorphism: string shorthand (`'off'`) or object form (`{ mode, budgetMs, respectsConnection }`).

**Public-API surface**

```ts
interface Config {
  providers: {
    anthropic?:  string | ProviderApiConfig;
    openai?:     string | ProviderApiConfig;
    // ...one key for each of the 10 cloud providers. `hyperbolic` and `sambanova` have no model today.
    local?:      readonly LocalEngine[];        // from local-first-ai/webllm, local-first-ai/transformers-js, local-first-ai/prompt-api
  };
  privacy?:         'local' | 'any';            // default: 'any'
  costCeiling?:     'standard' | 'high';        // default: 'standard'
  localPreference?: 'latency' | 'quality';      // default: 'latency'
  costPreference?:  'quality' | 'free';         // default: 'quality'
  pin?:             string;
  quality?:         Record<string, number> | ((entry, ctx) => number | null);
  minLocalQuality?: number;                     // 0 to 1, default: 0.5
  localStallMs?:    number;                     // milliseconds, default: 60000, 0 = off
  minLocalTokensPerSecond?: number;             // default: 1, 0 = off
}

interface RouterOptions {
  availability?: AvailabilitySnapshot;
  loadEngine?:   (target: ModelId, signal: AbortSignal, onProgress: (p: number) => void) => Promise<void>;
  crossTab?:     CrossTab;
  localWorkers?: Partial<Record<'webllm' | 'transformers-js', Worker>>;
  prep?:         'sequential' | 'concurrent' | 'off' | PrepConfig;
}

interface ProviderApiConfig {
  apiKey:    string;
  baseURL?:  string;
  headers?:  Record<string, string>;
  fetch?:    typeof globalThis.fetch;
}

interface Control {
  status:     Signal<'ready' | 'preparing'>;
  current:    Signal<{ id, provider, local, degraded, belowFloor }>;
  progress:   Signal<number | null>;
  candidates: Signal<Array<{ id, score, available }>>;
  slow:       Signal<Array<{ id, tokensPerSecond }>>;
  with(overrides: Partial<Config>): { model, control };
  warm(): void;
  on(event, handler): () => void;  // 'upgrade' | 'attempt' | 'attempt-start' | 'attempt-aborted' | 'call-stalled' | 'call-slow' | 'prep-error' | 'prep-deferred' | 'prep-slow' | 'capability-mismatch'
}
```

`Signal<T>` is the reactive primitive — `{ get(): T; subscribe(fn): () => void }`. Compatible with `useSyncExternalStore` natively (`useSyncExternalStore(s.subscribe, s.get)`); the `local-first-ai/svelte` subpath ships `svelteStore(signal)` because Svelte stores demand sync-fire-on-subscribe.

The call is `createRouter(config, options?)`. It returns `{ model, control }`.

Eight config fields, five options, four signals, five events, three methods (`with`, `warm`, `on`). See `docs/DESIGN.md` for the design and its reasons, and `docs/DEPLOYMENT.md` for the server-only / client-local / proxy patterns.

The package `local-first-ai` exports these names, and no others.

Values:

- The entry: `createRouter`.
- Probes: `probeBrowser`, `probeDevice`, `allWebllmSuffixes`, `NO_AVAILABILITY`, `NO_DEVICE`.
- Errors: `RouterError`, `NoProvidersError`, `InvalidConfigError`, `InvalidProviderConfigError`, `MissingPinnedModelError`, `EmptyCandidatePoolError`, `LocalEngineUnusableError`, `LocalWorkerHeldError`, `LocalMemoryBudgetError`, `LocalCallStalledError`, `LocalEngineHeldError`, `LocalCallSlowError`, `FailedFinishError`, and the function `classifyError`.
- Defaults: `DEFAULT_MIN_LOCAL_QUALITY`, `DEFAULT_LOCAL_STALL_MS`, `DEFAULT_MIN_LOCAL_TOKENS_PER_SECOND`.
- Coordination between tabs: `createBrowserCrossTab`, `createMemoryCrossTabHub`, `withCrossTab`, `NO_CROSS_TAB`.
- Model ids: `modelId`, `modelIdOrThrow`.
- The default floor: `DEFAULT_MIN_LOCAL_QUALITY`.

Types:

- The config: `Config`, `ProviderApiConfig`, `LocalEngine`, `LocalEngineId`, `ProviderErrorShape`, `QualityConfig`, `QualityFn`.
- The input of a `quality` function: `RegistryEntry`, `QualitySource`, `RankContext`, `RequiredCapabilities`.
- `control` and the options: `Control`, `ControlCurrent`, `ControlCandidate`, `ControlEventMap`, `RouterOptions`, `PrepConfig`, `Signal`.
- The device snapshot and the probes: `AvailabilitySnapshot`, `DeviceCapabilities`, `ProbeOpts`, `ProbeBrowserOpts`.
- Coordination between tabs: `CrossTab`, `MemoryCrossTabHub`.
- Errors and events: `AttemptRecord`, `ClassifiedError`, `ErrorClass`, `FloorHold`, `DropReason`, `EventEmitter`, `UpgradeEvent`, `AttemptEvent`, `PrepErrorEvent`, `PrepDeferredEvent`, `CapabilityMismatchEvent`.
- Model ids: `ModelId`, `ProviderName`.

`local-first-ai/registry` exports the registry types and `buildRegistry`. `local-first-ai/svelte` exports `svelteStore`. `local-first-ai/webllm`, `local-first-ai/transformers-js` and `local-first-ai/prompt-api` each export one engine: `webllm`, `transformersJs` and `promptApi`.

**Quality data**

Library defaults come from catalogs that are kept by hand. Every catalog `quality` states its source in `qualitySource`: `'published'` (a published score), `'estimated'` (no published score backs the number) or `'tier'` (the value of the entry's price step). A `published` or `estimated` entry says where its number comes from in `qualityRef`. In this release every local WebLLM and transformers.js entry is `'published'`, every cloud entry is `'tier'`, and the built-in Prompt API entry is `'estimated'`.

Consumers correct the defaults via `Config.quality` — strictly optional, fully overrideable.

`docs/LADDER.md` says how the catalogs are kept and how to change a model. The list of models and their numbers can change in any release.

Changes to the cloud rows after `bun run verify-catalogs` ran with provider keys on 2026-12-08:

- `groq/llama-3.3-70b-versatile` is removed. Groq retired it on 2026-08-16 and names `groq/openai/gpt-oss-120b`, which is already a row.
- `groq/llama-3.1-8b-instant` is removed. Groq retired it on 2026-08-16 and names `groq/openai/gpt-oss-20b`, which is already a row.
- `mistral/ministral-8b-latest` now states `vision: true`, as the Mistral model listing does.
- `mistral/mistral-large-4-0` is removed. The key that ran the check cannot see it. The `mistral` catalog has no best row now.

Changes to the local rows on 2026-12-09:

- `prompt-api/text` (Gemini Nano) has quality 0.67, before 0.4. It stays `'estimated'`. The number maps an MMLU-Pro run of 280 questions in Chrome 158 onto the vendor scale through two calibration models, Qwen3.5-2B and Phi-4-mini. The range is 0.56 to 0.80. `docs/lanes/nano-eval.md` holds the run. The number is above the default floor, so the built-in model now serves beside a cloud provider.
- `prompt-api/text` has quality 0.67 in Google Chrome only. The catalog row keeps 0.4, and every other browser reads it: Edge (Phi Silica), Opera, Brave, Vivaldi, Samsung Internet, a plain Chromium, and a snapshot built by hand with no brand. The device probe sets `browserBrand: 'chrome'` only when it identifies Google Chrome: from the brand list of `navigator.userAgentData`, or from the user agent where the browser has no list. `createRouter` then gives the row 0.67. The `qualityRef` of each row says which browser it covers.
- `webllm/Qwen3.5-0.8B-q4f16_1-MLC` has `peakMemoryMB` 2884, measured in Chrome 158. Before, it held 4126, extrapolated. `docs/lanes/measure-peak.md` holds the measurement. The row is below the default floor, so this changes nothing with a cloud key. With no cloud provider, a device that reports 8 GB now downloads this row in place of `webllm/SmolLM2-360M-Instruct-q4f16_1-MLC` (quality 0.11).

Changes to the built-in model and the background download on 2026-12-10:

- The Prompt API engine asks `LanguageModel.availability()`. `probeBrowser` sets `promptApi: true` only for `available`. In the states `downloadable`, `downloading` and `unavailable`, the router does not offer the built-in model, and no call waits for the download of about 4 GB. The router does not start that download. A router reads the state once, so after the download ends, probe again and build a new router. Each call to the built-in model also asks Chrome for the state. If the model is not `available`, the attempt fails at once with a `LocalEngineUnusableError` whose `name` is `BuiltInModelNotReadyError` and whose `state` names the state. It is a local refusal, so a pinned call or a snapshot built by hand does not wait for the download either.
- A prompt above the context window of a local row skips that row. Before, only a prompt of more than 8000 tokens dropped a row by context. So a prompt of 5000 tokens went to the built-in model (4000), and one of 5000 tokens went to a cached `webllm/Qwen3.5-0.8B-q4f16_1-MLC` (4096). The router counts the prompt only, at four characters per token.
- The router downloads a local model in the background only if that model, once in the cache, ranks above the model that answers now. On a device where the built-in model answers, the default `localPreference: 'latency'` downloads nothing. Before, it downloaded `webllm/Qwen3.5-2B-q4f16_1-MLC` (16 GB) or `webllm/Qwen3.5-4B-q4f16_1-MLC` (32 GB), and that model did not serve. With `'quality'`, only a model above 0.67 downloads. A model that ranks below a cached model that answers is not downloaded either. Where the cloud answers, the background download is unchanged.
- The call-time check asks `LanguageModel.availability()` with the inputs of the call (`expectedInputs` for an image or audio) and its `temperature` and `topK`, as `@browser-ai/core` asks before it opens a session. So a call with an image does not wait in `LanguageModel.create()` while Chrome reports text `available` and images `downloadable`.
- A built-in model that goes away after the probe is tried by one call. That call fails over at once. The engine then remembers the state, its row reads as unable to serve, calls do not try it, and `control.current` names the next model. Before each call while the model is away, the router asks Chrome again, and the call after Chrome reports `available` goes to the model. Before, every call tried the model and failed, and `control.current` kept its name. A router whose model went away starts no background download.
- `control` reads the ranking again after each attempt, so `upgrade` can fire when an attempt ends, for example on the call where the built-in model comes back. `control.current` moves off a model with no `upgrade` when that model is off. A package that failed its import and a transformers.js engine marked broken are off for the life of the page. A built-in model reported away is off until Chrome reports it `available`. A model that a Worker of another model refuses is off once that hold lasts for the page: on WebLLM when the load of the holder succeeded, on transformers.js when that load ended in any way. Only a page reload ends such a hold. A health cooldown and a stall can end, and so can a WebLLM Worker hold whose load still runs. Then `current` keeps the model, marked `degraded`, and its return fires no `upgrade`. A stall whose call never ends keeps the model `degraded` until the page reloads. Each control, the router's and each `with()` child's, fires its own `upgrade` on the events they share.
- On a page with only local engines, a prompt above the window of the built-in model skips it and can load a WebLLM model inside the call.
- With an eligible cloud model, the router warms the built-in model up when it is made. In Google Chrome 158, the first session after Chrome starts took 13 s to 22 s to open, and later ones took milliseconds. Until the warm-up ends, the cloud answers, and `control.current` names the cloud model. Then `control.current` moves to the built-in model, and `upgrade` fires. The router keeps the session of the warm-up open, so Chrome keeps the model loaded: in a real run, a call after about 125 s of idle got its first text from the built-in model in 1.2 s. A call pinned to the built-in model waits for the warm-up, and its abort signal ends the wait. A warm-up that still runs after 60 s fires `prep-slow`, and a pinned call waits no longer. A warm-up that fails fires `prep-error` with `final: true`, and it follows the rule of a failed download: a model that Chrome reports away serves again once Chrome reports it `available`, and after another failure the model is in a health cooldown, so the cloud answers until the cooldown ends and no `upgrade` fires. A router pinned to another model starts no warm-up. A router with `prep: 'off'` starts none either: its first call goes to the built-in model and waits for the first session, as before. A constrained connection turns the background download off, not the warm-up, which downloads nothing. The router keeps one session for the warm-up, and each call opens a session of its own. Two routers on one page each warm up and each keep a session. With no cloud model, nothing changes: the first call waits for the built-in model. Before, the built-in model answered the first call with a cloud key too, and that call waited 16 s to 21 s.
- A subscriber that throws, of a signal of `control` or of `control.on`, is reported, and the other subscribers still run. In a browser page the error goes to `reportError`. Where no `document` exists, or where a server runtime runs (Bun, Deno or Node, also with a `document` stub such as happy-dom), it goes to `console.error`, so a server process does not end. Before, a handler of `control.on` that threw was dropped with no report, and a signal subscriber that threw stopped the subscribers after it.

**Known limits**

The README lists them under "Known limits". The main ones:

- A device that reports 8 GB of memory, a browser that reports no memory, and Safari download no local model with the defaults. `webllm/Qwen3.5-2B-q4f16_1-MLC` is the smallest WebLLM model above the default floor, and it needs 5935 MB (measured in Chrome 158 on one machine). That number is the peak of its load. The field `peakMemoryMB` means the peak of the load and of the prompt. Only the two measured rows are known to cover the load. Nobody measured the load of an extrapolated row. Chrome with its built-in model answers with that model on any device.
- The router does not start the download of the built-in model, and a router never sees that download end. Probe again and build a new router to use the model.
- The router counts four characters of a prompt as one token. A prompt in Chinese, Japanese or Korean can pass the context window of a local row and still be too long for it.
- On a device where the built-in model answers, no WebLLM model downloads with the defaults. If the built-in model fails, the cloud answers, not a local model.
- transformers.js is experimental in this release.
- A browser bundle of an application fails to build if a local engine package is absent. Install the package, or mark it as external.
- A background download has no time limit. A download that never ends leaves `control.status` at `'preparing'` for the life of the page. The `'prep-slow'` event is the one signal, and the cloud keeps answering.
- An abort does not stop a model download that is running.
- The stall limit does not stop a local engine. After the router moves on, the engine stays held by the call that stalled until that call ends. If no other model can serve, a stalled call waits until the engine answers or the caller aborts.
- The Prompt API has no stall limit and no speed floor.
- transformers.js fetches its ONNX runtime from the jsDelivr CDN at the first load. A page that cannot reach that host cannot use the engine.
- `control.current` is computed without the needs of a single call.

**Out of scope**

- Per-prompt predictive routing (use NotDiamond / RouteLLM / openrouter/auto — they compose with this library's `quality` function form).
- Per-capability quality scoring (deferred until public per-benchmark data covers cloud frontier).
- Cache-aware effective-cost gating (deferred until concrete demand surfaces).
- Arena ELO live wiring (the benchmark pipeline that held the stub was removed, and nothing reads Arena data).
- `extra/` self-hosted candidates (needs a canonical-id convention; defers until enterprise demand surfaces).

See `docs/DESIGN.md#out-of-scope` for the complete deferral list.

**Browser support**

- WebGPU detection for webllm tier.
- Safari tab-budget caps applied per-platform (1500 MB Mac / 1000 MB iPad / 500 MB iPhone).
- Connection-aware gate via `navigator.connection.effectiveType` (Chromium); Safari/Firefox skip the check.
