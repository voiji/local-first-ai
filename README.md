# local-first-ai

One model for text generation that runs in the cloud first and on the device later.

`local-first-ai` gives you a Vercel AI SDK `LanguageModelV4`. You pass it to `streamText` or `generateText` from `ai`. For each call, the router picks the best model that is available now. It picks from your cloud providers and from local browser models: WebLLM, transformers.js and the Chrome Prompt API.

With a cloud provider configured and the defaults of today, Chrome with its built-in model (Gemini Nano) on the device answers on the device once the router has warmed that model up. In four runs on one Mac with Chrome 158, that took 24 s to 33 s after the router was made. The cloud answers until then. Chrome with WebGPU on a device that reports 16 GB or more answers on the device after a background download. Other browsers stay on the cloud. See [What happens today](#what-happens-today).

It needs `ai@^7` and Node 22 or later.

## See it run

[Domain Divining](https://domain-diving.vercel.app) is a SvelteKit page that suggests domain names with this library ([source](https://github.com/voiji/domain-diving)). Open it in two or three browsers, for example Chrome, Safari and Firefox, and open the browser console in each. Lines that start with `[local-first-ai]` show what the probe found, the ranking of the models, and the model that answers. The choice changes with the browser and the device.

## Quickstart

Install the router and `ai`:

```sh
npm install local-first-ai ai
```

The cloud provider packages come with `local-first-ai`. A local engine is optional. To use one, install its packages:

```sh
npm install @browser-ai/web-llm @mlc-ai/web-llm                    # WebLLM (needs WebGPU)
npm install @browser-ai/transformers-js @huggingface/transformers  # transformers.js (experimental)
npm install @browser-ai/core                                       # the Chrome Prompt API
```

Each engine is an import from its own subpath: `local-first-ai/webllm`, `local-first-ai/transformers-js` and `local-first-ai/prompt-api`. You pass the engines that you import in `providers.local`. The core of `local-first-ai` imports no engine, so an application that imports no engine subpath builds with no engine package installed.

The router imports an engine package at the first moment that it needs the engine. If the package is absent, the first call on that engine fails with `LocalEnginePackageError`, which names the package. The router then tries the next candidate, and the engine stays off until the page reloads.

Make the router, call `streamText`, and print the stream:

```ts
import { streamText } from 'ai';
import { createRouter, probeBrowser } from 'local-first-ai';
import { promptApi } from 'local-first-ai/prompt-api';
import { transformersJs } from 'local-first-ai/transformers-js';
import { webllm } from 'local-first-ai/webllm';

const local = [webllm, transformersJs, promptApi];
const { model, control } = createRouter(
  { providers: { anthropic: key, local } },
  { availability: await probeBrowser({ local }) },
);
const result = streamText({ model, prompt: 'Explain in two sentences what a router does.' });
for await (const chunk of result.textStream) write(chunk);
```

`write` is your own function. It prints the text, or it appends the text to the page.

`probeBrowser({ local })` reads the device: WebGPU, memory, and the models in the browser cache. It asks each engine in `local` which of its models are in the cache, so pass it the same list as the router. Without `availability`, the router uses no local model. A cloud-only application imports no subpath and writes no `local`.

### What happens today

With this configuration, the result depends on the browser and the device:

- Google Chrome with its built-in model (Gemini Nano, the Chrome Prompt API) on the device: when the router is made, it warms the built-in model up in the background, and the cloud answers until then. After that, the built-in model answers the calls it can take. Its quality number is 0.67, above the default floor of 0.5. The cloud answers the calls that it cannot take: a call with tools, a call with an image or audio, and a prompt above 4000 tokens. No WebLLM model downloads in the background. In four runs, headless Chrome 158 on one machine ended the warm-up 24 to 33 seconds after the router was made. Meanwhile Groq `gpt-oss-120b` through a local proxy gave its first text after 0.2 to 0.9 seconds. With `prep: 'off'` there is no warm-up, and the first call waits for the built-in model: 16 and 21 seconds to its first text in two runs.
- Chrome whose built-in model must still download (`LanguageModel.availability()` answers `downloadable` or `downloading`): the cloud answers. The router does not start that download, and no call waits for it. A call pinned to `prompt-api/text` fails at once with `RouterError`, because each call asks Chrome for the state again. Its `cause` is a `LocalEngineUnusableError` whose `name` is `BuiltInModelNotReadyError`.
- Any other browser with a built-in model on the device, for example Edge (Phi Silica), Opera, Brave or Vivaldi: the cloud answers. Only Gemini Nano in Google Chrome was measured, so in every other browser the built-in row keeps the quality number 0.4, below the floor.
- Chrome or Edge with WebGPU and no built-in model that serves, on a device that reports 16 GB of memory or more: the cloud answers first. The router then downloads a local model in the background, and later calls are answered on the device. On a device that reports 16 GB the model is `webllm/Qwen3.5-2B-q4f16_1-MLC` (1032 MB). On a device that reports 32 GB it is `webllm/Qwen3.5-4B-q4f16_1-MLC` (2280 MB). Three runs measured the time, in headless Chrome 158 on a device that reports 32 GB, so with the 4B model (2277 MB downloaded). The weights took 36 to 45 seconds, and `upgrade` came 52 to 57 seconds after the first answer ended. A slower connection takes longer. A device that reports 16 GB gets the 2B model. [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) says how to run that check.
- Every other browser and device: the cloud answers every call.

The conditions:

- To replace the cloud, a local model needs a quality number that passes the quality floor, `minLocalQuality`. The default floor is 0.5.
- Five local models pass the default floor today: the built-in model and four WebLLM models. Of the WebLLM models, `webllm/Qwen3.5-2B-q4f16_1-MLC` needs the least memory: 5935 MB, measured in Chrome 158 on one machine. That number is the peak of its load, which is above the peak of a prompt. A page that already holds another local model has less room for it.
- The router gives a page half of the device memory that the browser reports. A device that reports 16 GB gets 8192 MB, and the model fits. A device that reports 8 GB gets 4096 MB, and so does a desktop browser that reports no memory. The model does not fit there. Safari on a Mac gets 1500 MB at most.
- The router does not count memory for the built-in model. Chrome decides on which device it runs.
- The number 0.67 is for Google Chrome only. The device probe must identify Google Chrome, from the brand list of `navigator.userAgentData`, or from the user agent where the browser has no brand list. Every other case gets 0.4: Edge, Opera, Brave, Vivaldi, Samsung Internet, a plain Chromium, and an `availability` snapshot that you build by hand with no `browserBrand`. Without a brand list, Brave and Vivaldi read as Chrome, because they send the user agent of Chrome. [`docs/LADDER.md`](docs/LADDER.md) gives the rule.
- Every transformers.js model is below the default floor. With a cloud key, it does not serve.

The router downloads a local model in the background only if that model, once in the cache, ranks above the model that answers now. With the default `localPreference: 'latency'`, the built-in model ranks above every WebLLM model, so on a device where it answers, nothing downloads. With `localPreference: 'quality'`, a model with a quality number above 0.67 downloads and then serves. On a device that reports 32 GB, `webllm/Qwen3.5-4B-q4f16_1-MLC` (0.79) does.

The first session of the built-in model after Chrome starts is slow to open: 13 s to 22 s in Chrome 158 on one Mac. Later sessions open in milliseconds. So with a cloud provider configured, the router warms the built-in model up when it is made, and calls do not wait for it. With `prep: 'off'`, or on a connection that turns the preparation off, the router starts no warm-up: the first call goes to the built-in model and waits for its first session. Until the warm-up ends, the cloud answers, and `control.current` names the cloud model. Then `control.current` moves to the built-in model, and `upgrade` fires. In four real runs with Groq on one Mac with Chrome 158, the first call took 0.4 s to 0.9 s. The warm-up ended 24 s to 33 s after the router was made.

The sessions that the router holds: the warm-up opens one session, and the router keeps it open for its life. Chrome unloads the model about a minute after its last session closes, and the kept session prevents that. Each call opens a session of its own too, which takes milliseconds once the model is warm. A call cannot use the session of the warm-up, because a session keeps the system prompt of its first prompt and every turn after it. Two routers on one page each warm the model up, and each keeps a session.

A call pinned to `prompt-api/text` waits for the warm-up, and its abort signal ends the wait. A warm-up that still runs after 60 s fires `prep-slow` with the id of the built-in row. The warm-up goes on, and the cloud answers until it ends. A pinned call waits no longer and opens its own session. If the warm-up fails, `prep-error` fires with the id of the built-in row and `final: true`, and the warm-up is not tried again. A failed warm-up follows the rule of a failed download. If Chrome reports the model away, the cloud answers until Chrome reports it `available` again. After another failure, the model is in a health cooldown, as after a failed download (30 s for most errors), and no `upgrade` fires: `control.current` stays on the cloud, and the cloud answers. After the cooldown, the next call tries the built-in model again. A router pinned to another model starts no warm-up. With no cloud provider, the router starts no warm-up, and the first call waits for the built-in model. `prep: 'off'` does not turn the warm-up off.

The router counts the built-in model only if `LanguageModel.availability()` answers `available` when `probeBrowser` runs. A router built while the model must still download does not ask again. After the download of the model ends, probe again and build a new router, for example on the next page load.

If the model goes away after the probe, the next call that reaches it fails on it at once, and the router calls the next candidate, for example the cloud. From then on, calls do not try the built-in model, and `control.current` names the next model. Before each call, the router asks Chrome again. The call after Chrome reports the model `available` goes to it. When that attempt ends, `control` reads the ranking again, `control.current` names the built-in model, and the `upgrade` event fires. The router starts no background download in that time.

A prompt above the context window of a local row skips that row. The built-in row states 4000 tokens. The router counts four characters as one token, and it counts the prompt only, not the output. On a page with only local engines, such a prompt can load a WebLLM model inside the call, for example `webllm/Qwen3.5-2B-q4f16_1-MLC` on a device that reports 16 GB, and the call waits for its download.

On a server there is no browser, so the cloud answers every call there too.

### See the local path now

To see the local path today, lower the floor:

```ts
const { model, control } = createRouter(
  { providers: { anthropic: key, local }, minLocalQuality: 0 },
  { availability: await probeBrowser({ local }) },
);
```

`minLocalQuality: 0` turns the floor off. A value between 0 and 0.5 lowers it. The cost: a small model answers, and its answers can be poor. `control.current` reports `belowFloor: false` for a model that passes the floor that you set, so your interface gets no warning from that field.

In a browser page with WebGPU, this then happens:

1. The first call. No local model is in the cache, so the cloud model answers at once.
2. The first answer ends. The router starts to download one local model in the background. It picks the best model that fits the device and that passes the floor.
3. The download ends. The `upgrade` event fires. Later answers come from the device.
4. The next visit. The model is in the cache, so the first answer comes from the device.

A background download has no time limit, and a first download can take minutes. `control.progress` shows the download as a fraction from 0 to 1. With a model of the transformers.js engine, the fraction reads near 1 from the first second. If the download still runs after 60 seconds, the `prep-slow` event fires once and the download goes on. `prep: { budgetMs }` sets another time for that event.

Two cases differ:

- If Google Chrome has its built-in model, that model answers the calls it can take once its warm-up ends. The cloud answers until then. That is true with the default floor too, because its quality number is 0.67. With the default `localPreference: 'latency'`, no other model downloads, because none would rank above the built-in model.
- A device without WebGPU downloads no model in the background. The cloud answers every call.

### Keys

The snippets pass a provider key to the router. Do that for a local trial only. A browser page must not hold a real provider key. Pass a session token and the `baseURL` of your own server. [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) shows how.

### What a real application adds

A real application adds two things: it shows which model serves, and it handles a failed call.

```ts
import { RouterError } from 'local-first-ai';

// Which model serves now. `belowFloor` is true when a local model below the
// floor serves. That happens only with no eligible cloud model, or with a pin.
const show = () => {
  const { id, local, belowFloor } = control.current.get();
  console.log(id, local ? 'on this device' : 'in the cloud', belowFloor ? '(a small model)' : '');
};
show();
control.current.subscribe(show);

// `streamText` gives a failed call to `onError`. The loop ends with no text.
const answer = streamText({
  model,
  prompt: 'Hello',
  onError: ({ error }) => {
    if (error instanceof RouterError) console.error(error.message, error.detail);
  },
});
```

[`examples/quickstart.ts`](examples/quickstart.ts) is the full program. It sets `minLocalQuality: 0`, so that a browser page shows the local path. `bun run ci` type-checks it.

## How it chooses

For each call, the router does four things in order.

1. It reads what the call needs. A call with tools, an image, a JSON output or a long prompt needs a model that supports it. The router drops the models that do not.
2. It applies your policy. `privacy: 'local'` drops every cloud model. `costCeiling: 'standard'` drops the most expensive models. The quality floor drops weak local models.
3. It puts the models that remain in order. See the list below.
4. It calls the first model that is healthy. If that model fails before it sends any output, the router calls the next one.

The order of step 3:

1. The model that the browser ships (the Chrome Prompt API).
2. A local model that is in the cache.
3. A cloud model.
4. A local model that is slow on this device, because the device has no GPU.
5. A local model that is not downloaded yet.

Inside one group, the model with the higher quality number comes first. If two models have the same rank, the order of the providers in your configuration decides. Name your preferred provider first.

### Cloud first, local in the background

A local model that is not downloaded ranks last, so the cloud serves while the download runs. When the model is in the cache, it ranks above the cloud, and later calls go to the device. One stream stays on one model: the router does not change the model in the middle of an answer.

The router downloads a download target only: a local model that fits the device and that passes the floor. With a cloud provider configured and the defaults of today, a device that reports less than 16 GB has none. See [What happens today](#what-happens-today).

By default, the first call ends and then the download starts. `prep: 'concurrent'` starts it with the first call. `control.warm()` starts it at once.

`prep: 'off'` turns off the background download and the warm-up of the built-in model. It does not stop every download. If no model is ready at the start of a call, the router can still load a local model that is not in the cache. The call then waits for that download. With `prep: 'off'`, `control.warm()` does nothing, and a call that goes to the built-in model waits for its first session.

### The quality floor

A small local model in the cache is fast and free, and its answers can be poor. The floor sets how good a local model must be to replace the cloud.

`minLocalQuality` is a number from 0 to 1. The default is 0.5 today.

- If a cloud provider is eligible, a local model below the floor does not serve. The router does not download it.
- The floor reads your policy, not the health of the cloud. If the cloud is down, a weak local model still does not serve. The call fails, and the error names `minLocalQuality`.
- If no cloud provider is eligible (you configured none, or you set `privacy: 'local'`), the floor does not apply. The best local model that fits the device serves. `control.current` reports `belowFloor: true`, so your interface can warn the user.
- `minLocalQuality: 0` turns the floor off.
- A pinned model bypasses the floor.

### Quality numbers

Each model has one quality number from 0 to 1. The numbers come from catalogs that are kept by hand. Each number states its source: a published score, an estimate, or a price step. [`docs/LADDER.md`](docs/LADDER.md) explains the catalogs.

If your own tests disagree with a number, pass the `quality` option. The catalogs are a starting point and not a measurement of your workload.

## Configuration

```ts
const { model, control } = createRouter(config, options);
```

### `config`

| Field | Values | Default | What it does |
|---|---|---|---|
| `providers` | see below | required | The cloud providers and local engines to use. |
| `privacy` | `'any'`, `'local'` | `'any'` | `'local'` uses local models only. |
| `costCeiling` | `'standard'`, `'high'` | `'standard'` | `'high'` admits the most expensive cloud models. |
| `minLocalQuality` | 0 to 1 | 0.5 | The quality floor between local models and the cloud. |
| `localStallMs` | milliseconds, 0 or more | 60000 | The stall limit of a call on a local engine. `0` turns it off. See [Stalled and slow local models](#stalled-and-slow-local-models). |
| `minLocalTokensPerSecond` | 0 or more | 1 | The speed floor of a local model. `0` turns it off. |
| `quality` | a map or a function | the catalogs | Your own quality numbers. |
| `pin` | a model id | none | Calls this one model and skips selection. |
| `costPreference` | `'quality'`, `'free'` | `'quality'` | `'free'` puts free models first inside a group. |
| `localPreference` | `'latency'`, `'quality'` | `'latency'` | `'latency'` puts the built-in browser model above a cached local model. `'quality'` puts both in one group, where the quality number decides. |

`providers` takes a key for each cloud provider: `anthropic`, `openai`, `google`, `mistral`, `openrouter`, `groq`, `cerebras`, `nvidia`, `sambanova`, `hyperbolic`. A key is a string, or an object `{ apiKey, baseURL?, headers?, fetch? }`.

The catalogs of `hyperbolic` and `sambanova` hold no model today. So these keys add no candidate. A configuration with one of them alone throws `EmptyCandidatePoolError`.

`providers.local` is the list of the local engines to use: `webllm` from `local-first-ai/webllm`, `transformersJs` from `local-first-ai/transformers-js` and `promptApi` from `local-first-ai/prompt-api`. The router uses only the engines in the list. Any other value, `true` or an object of flags included, throws `InvalidProviderConfigError`, and the message names the subpath import.

A model id has the form `provider/model`, for example `'anthropic/claude-sonnet-5-5'`.

```ts
// Local models only. No prompt leaves the browser.
createRouter({ providers: { local: [webllm] }, privacy: 'local' }, { availability });

// Your own quality numbers, as a map. Other models keep the catalog number.
createRouter({ providers, quality: { 'anthropic/claude-sonnet-5-5': 0.97, 'openai/gpt-6.2-sol': 0.65 } });

// Your own quality numbers, as a function. Return null to keep the catalog number.
createRouter({ providers, quality: (entry, ctx) => (ctx.required.tools && entry.provider === 'anthropic' ? 0.95 : null) });

// One model, for a test. A pinned call has one candidate and does not fail over.
createRouter({ providers, pin: 'anthropic/claude-sonnet-5-5' });
```

### `options`

| Field | What it does |
|---|---|
| `availability` | The device snapshot from `probeBrowser({ local })`. Without it, the router uses no local model. |
| `prep` | When the background download runs: `'sequential'` (default) or `'concurrent'`. `'off'` turns the background download and the warm-up of the built-in model off. The object form `{ mode, budgetMs, respectsConnection }` also sets the time after which a download that still runs fires `prep-slow`. |
| `localWorkers` | A Web Worker for WebLLM, for transformers.js, or for both, so that a model runs off the main thread. The engine must be in `providers.local`. |
| `crossTab` | `createBrowserCrossTab()` lets one tab download a model while the other tabs wait for it. |
| `loadEngine` | Your own function to download and load a model, for example to report download progress. |

### `control`

| Member | What it is |
|---|---|
| `current` | Signal. The model that serves now: `{ id, provider, local, degraded, belowFloor }`. |
| `status` | Signal. `'preparing'` during a background download, `'ready'` at other times. |
| `progress` | Signal. A number from 0 to 1 during a download, `null` at other times. |
| `candidates` | Signal. The models in order: `{ id, score, available }`. It answers the question "why this model?". |
| `slow` | Signal. The local models that a call measured below the speed floor: `{ id, tokensPerSecond }`. It is empty until that happens. |
| `with(overrides)` | A second router with other values of `config`. It shares the health records of the first. |
| `warm()` | Starts the background download at once. With `prep: 'off'`, it does nothing. With no download target on the device, it does nothing too. If the target no longer fits the memory that the loaded models leave, it loads nothing and `prep-deferred` fires with `reason: 'memory'`. |
| `on(event, handler)` | Listens to an event. It returns a function that removes the listener. |

A signal is a value that you can read and watch: `{ get(), subscribe(listener) }`. `subscribe` calls the listener on a change only, so read the first value with `get()`. It returns a function that removes the listener. A subscriber that throws, of a signal or of `on`, is reported, and the other subscribers still run. In a browser page the router gives the error to `reportError`, which fires the `error` event of the page. Where no `document` exists, or where a server runtime runs (Bun, Deno or Node, also with a `document` stub such as happy-dom), it writes the error with `console.error`, so a server process does not end. In React, pass both to `useSyncExternalStore`. For Svelte, `local-first-ai/svelte` exports `svelteStore(signal)`.

If you need several routers with different values of `config`, make one router and call `control.with()`. The routers then share health records, so one provider failure is found once and not once per router.

The `examples/` directory has one file for each pattern.

## Errors and events

### Errors at construction

`createRouter()` throws at once on a wrong configuration:

- `NoProvidersError`: no provider is configured.
- `InvalidConfigError`: a value outside `providers` has the wrong shape or range, or a key is unknown. Examples are a misspelled `privcy`, a `minLocalQuality` above 1, and a configuration with no `providers` object. The check covers the top level of `config`, the overrides of `with()`, the options of `createRouter()` and the options of `probeBrowser()`. A key of the `quality` map that names no model in the catalogs throws it too. The message starts with `local-first-ai: invalid config at '<path>'`. For an unknown key, it names the key and lists the accepted keys. Two cases are about the local engines:
  - `localWorkers` gives a Worker to an engine that is not in `providers.local`. The message names the engine.
  - `localWorkers` gives a Worker to `prompt-api`, which takes no Worker. The message names the engine.
- `InvalidProviderConfigError`: a value inside `providers` has the wrong shape, a key is empty, or a key is a placeholder. A key that the router does not know in `providers` or in a provider object throws it too, for example a misspelled `anthropc` or `baseUrl`, or the removed `github`. The message starts with `local-first-ai: invalid config for provider '<path>'`. It extends `InvalidConfigError`, so a `catch` of `InvalidConfigError` takes both. Two cases are about the local engines:
  - `providers.local` is not a list of engines, for example `true`, an object of flags, or an `undefined` entry from a misspelled import. The message names the subpath import.
  - The snapshot came from `probeBrowser` and did not ask an engine of `providers.local`. The message names the engine. Pass the same list to `probeBrowser({ local })`.
- `MissingPinnedModelError`: no configured provider serves the pinned id.
- `EmptyCandidatePoolError`: two cases. The first is `privacy: 'local'` with no local engine turned on. The second is a configuration whose providers have no model in the catalogs. Today that is `hyperbolic` or `sambanova` alone.

### Errors of a call

A call fails with `RouterError` in two cases. Its `reason` says which.

- `'all-exhausted'`: every candidate was tried and failed.
- `'no-eligible-candidates'`: no candidate was left to try. Policy dropped every model, every model is in a cooldown after a failure, or the device can load none of the local models that remain.

`RouterError` carries:

- `message`: the reason and the number of attempts. If the floor held back local models that could have answered, the message ends with their count and the floor. A model that is not cached does not count for a call that the cloud failed, because a lower floor would not have tried it. Example: `local-first-ai: no-eligible-candidates (0 attempts); 2 local models held back by minLocalQuality 0.5`.
- `detail`: one line for each attempt, `<model id>: <cause>`, in the order tried. If nothing was tried, it is empty. Log it together with `message`.
- `attempts`: the full record of each attempt, with the original error and its class.
- `heldBack`: the numbers `{ count, minLocalQuality }`. It is set only for a call where the floor held local models back.

If a local engine is held after a stall, the message ends with the model whose call stalled. `stalled` then carries the `LocalCallStalledError`.

Seven errors of local engines show up as the cause of an attempt:

- `LocalEngineUnusableError`: the engine is off until the page reloads.
- `LocalEngineRuntimeError`: a WebLLM model library needs a function that the installed `@mlc-ai/web-llm` runtime does not have. The package is below `^0.2.89`, or the application has two copies of it. The WebLLM engine is off until the page reloads.
- `LocalWorkerHeldError`: the Worker of the engine already runs another model.
- `LocalMemoryBudgetError`: an earlier candidate of the call loaded a model, and this model no longer fits the memory that the loaded models leave. It was not loaded. It carries `model` and `peakMemoryMB`.
- `LocalCallStalledError`: the engine gave no sign of life for the stall limit, and the router moved on to another model. It carries `model`, `phase` and `silentMs`.
- `LocalEngineHeldError`: the call arrived at an engine that a stalled call still holds, and another model took the call. It carries `stall`, the `LocalCallStalledError` of that call.
- `LocalCallSlowError`: the model wrote fewer tokens per second than the speed floor, and another candidate took the call. It carries `model`, `tokensPerSecond` and `floor`.

### Stalled and slow local models

A local engine can stop answering, and it can answer very slowly. The router handles both for WebLLM and transformers.js. Cloud models and the Prompt API have no such limit.

**The stall limit.** The router counts the time since the last sign of life of the engine. A sign of life is one of these: the call gets its turn on the engine, the load reports progress, the load ends, a token arrives. A long download that reports progress is not a stall. A call that waits behind another call hears the signs of that call.

The engine gives no sign of life while it reads the prompt, before the first token. A long prompt on a slow device can take longer than the limit there. If your prompts are long, raise `localStallMs`.

If the device sleeps, the stall timer runs late. The router then starts the count again one time, so a sleep alone is not a stall.

When the engine is silent for `localStallMs`, the `call-stalled` event fires. If another model can serve, the router moves on, and otherwise it waits and reports.

- If another model can serve and no token reached you, the attempt fails with `LocalCallStalledError`. The next candidate answers.
- If no other model can serve, the call keeps waiting. It does not fail. A model in a cooldown cannot serve, and a model of the same engine cannot serve.
- After the first token of a stream reached you, the stream keeps waiting too. It does not end with an error. The router does not switch to another model in the middle of an answer.
- While the call waits, `call-stalled` fires again after each further `localStallMs` of silence. `silentMs` grows each time. A sign of life starts the count again. If another model can serve at one of these moments, the router moves on then.
- `phase` says where the call is: `'queue'`, `'load'`, `'first-token'` or `'generation'`.

A call that waits ends in one of two ways: the engine answers, or you abort the call. Your abort wins at once. This snippet shows the wait to the user and offers a cancel:

```ts
const stop = new AbortController();
const off = control.on('call-stalled', ({ id, silentMs }) => {
  showNotice(`${id} is silent for ${Math.round(silentMs / 1000)} s`, { onCancel: () => stop.abort() });
});
try {
  const { text } = await generateText({ model, prompt, abortSignal: stop.signal });
  render(text);
} finally {
  off();
}
```

`showNotice` and `render` are functions of your application. On WebLLM, `generateText` reports a silent queue and a silent load only. If a silent generation must show the notice there, use `streamText`.

The router cannot stop a local engine. When the router moves on, the stall holds the whole engine, not one model. The call that the router left keeps the engine until that call ends. Until then, every model of that engine reads as not available. A call that arrives in that time and that another model can serve is refused at once with `LocalEngineHeldError`. The router marks no cooldown for that refusal. A call that no other model can serve waits in the queue of the engine, and `call-stalled` reports the wait. When the call that was left ends, its answer is dropped and the models are available again. If the call never ends, the models stay unavailable until the page reloads.

**The speed floor.** The router measures the speed of a local model once per call. On a stream it asks 10 seconds after the first token. An answer that ends sooner is not measured. If no more text arrived by then, the router asks again 10 seconds later, and the whole time since the first token counts. So a model that writes one token every 13 seconds is measured as slow. A model that writes nothing more at all is a stall, not a slow model. After a `call-stalled` event in the `'generation'` phase, the measure starts again at the next output.

On a stream the speed is an estimate, because the engines report no token count during a stream. The router counts the text after the first output. Each Chinese, Japanese or Korean character (Han, Hiragana, Katakana, Hangul) counts as one token. Every four other characters count as one token. The router divides by the time since the first token.

If the speed is below `minLocalTokensPerSecond`:

- The `call-slow` event fires with the estimated speed, and the model appears in `control.slow`.
- A slow model ranks after every model that is not slow. If no other model can serve, the slow model still serves.
- If a later candidate is in no cooldown, a `generateText` call moves to it at once. The slow attempt is recorded with `LocalCallSlowError`. If there is none, the call runs to its end. A later candidate must also be able to load now: a model that a Worker refuses does not count.
- If the slow model is the one in `control.current` and another model can serve, `control.current` moves to that model. No `upgrade` event fires for this move.
- With `streamText`, the stream goes on, because its tokens reached you.

The router gives up the slow answer for the later candidate. If every later candidate then fails, the call fails with `RouterError`, and the slow answer is lost. The `attempts` of the error start with the `LocalCallSlowError`.

Take a lowered `minLocalQuality` and a cloud model. A local row that is measured below the speed floor is then left for the cloud after the window.

A slow mark lasts until the page reloads. The router never removes a mark, and a later fast answer does not clear it. So a mark from one bad moment stays.

What the router can see during a call differs by engine:

| Call | Where it runs | Stall limit | Speed floor |
|---|---|---|---|
| `streamText`, WebLLM or transformers.js | the stream of the engine | every phase | measured during the call, and the stream goes on |
| `generateText`, transformers.js, no tools | the stream of the engine | every phase | measured during the call, and the call can move to another model |
| `generateText`, WebLLM | the `doGenerate` of the engine | queue and load only | measured after the call, from the token count that the engine reports, for an answer of 64 tokens or more |
| `generateText` with tools, both engines | the `doGenerate` of the engine | queue and load only | measured after the call, for an answer of 64 tokens or more |

WebLLM `generateText` stays on the `doGenerate` of the engine, because the WebLLM stream drops the token usage and the finish reason. So a slow WebLLM `generateText` call is never left in the middle. If it was below the floor, `call-slow` fires after the call, and the model is marked slow for later calls. A generation shorter than 10 seconds is not measured. A result with no output token count is not measured. An answer with fewer than 64 output tokens is not measured.

The time of such a generation includes the time that the engine reads the prompt. A short answer is mostly prompt reading, and that is why the router does not measure it. A long prompt with an answer of 64 tokens or more can still read as slow.

A call that waits in the queue behind such a generation is not a stall, for 5 times `localStallMs` of that generation. After that the queued call follows the stall limit, and `call-stalled` fires with the phase `'queue'`. If another model can serve, the call moves on. The generation itself never reports. Only your abort ends it.

An abort from your `abortSignal` ends a call on WebLLM or transformers.js at once. An engine that does not answer the abort changes nothing in this. On the Prompt API, the browser handles the abort.

With `streamText`, a failed call does not throw out of the `for await` loop. `ai` passes the error to the `onError` option. With `generateText`, the call rejects with the error.

A failed model goes into a cooldown and is skipped for a short time. An abort from your `abortSignal` is not a failure: the router marks no health and tries no other model.

### Events

| Event | When it fires | Payload |
|---|---|---|
| `upgrade` | `control.current` moves to a model that ranks higher. `control` reads the ranking again after each attempt, after a health change, after a slow mark and when a preparation ends, and the event can fire at each of them. Three examples: a downloaded local model takes over, the warm-up of the built-in model ends, and the built-in model comes back. A move away from a model that was marked slow fires no `upgrade`. Each control fires its own event: see the limits below. | `{ from, to }` |
| `attempt-start` | An attempt starts, before the model is asked. One `attempt` or one `attempt-aborted` closes it. | `{ id }` |
| `attempt` | Each attempt of a call, failed or not. For a stream, `ok: true` fires at the first output, not at the end. | `{ id, ok, error? }` |
| `attempt-aborted` | Your `abortSignal` ended an attempt. No `attempt` event follows for that attempt. | `{ id, reason }` |
| `call-stalled` | A local engine was silent for the stall limit. If the call keeps waiting, the event fires again after each further limit. | `{ id, phase, silentMs }` |
| `call-slow` | A local model wrote fewer tokens per second than the speed floor. It fires once for each call. | `{ id, tokensPerSecond }` |
| `prep-slow` | A background download still runs after `prep.budgetMs` (60 seconds by default), or the warm-up of the built-in model still runs after 60 seconds. It fires once for each download and for the warm-up, and they go on. | `{ target, elapsedMs }` |
| `prep-error` | A background download failed, or the warm-up of the built-in model failed. A failed warm-up has the id of the built-in row and `final: true`: it is not tried again. A refusal by Chrome leaves the model away until Chrome reports it `available`. Another failure puts the model in a health cooldown, and the cloud answers until it ends. | `{ id, error, final }` |
| `prep-deferred` | A download waits for the first call, a slow connection stopped it, or the target no longer fits the memory that the loaded models leave (`reason: 'memory'`). | `{ target, reason }` |
| `capability-mismatch` | Just before a call fails because policy or the needs of the call dropped models. | `{ caps, droppedReasons }` |

`droppedReasons` maps each dropped model to its reason: `privacy`, `frontier`, `tools`, `json`, `vision`, `longContext` or `localFloor`.

## Known limits

- Firefox's WebGPU adapter can report limits below what WebLLM needs, such as 9 storage buffers for each shader stage where WebLLM needs 10. The router then does not offer WebLLM models, and the error of a failed call names the limit. A pinned WebLLM model is still tried, and the engine's own error reports the limit. An adapter that reports no `shader-f16` feature is not offered WebLLM models either, because every WebLLM row is a q4f16 build. If the browser does not state its features, nothing is blocked.
- The transformers.js row `Qwen2.5-1.5B-Instruct` is slow on every browser that was measured, and it is a last resort. On an Apple M1 Pro it ran at 1.35 tokens per second on WebGPU in Chrome 158 and at 0.39 on WebAssembly. In Zen 1.25.1b (Gecko 161) it ran at 0.075 on WebGPU and at 0.25 on WebAssembly. The router reads the browser engine from the user agent. If the engine is Gecko, this row loads on WebAssembly. With the default memory budget a Gecko browser does not load this row at all, because Gecko reports no device memory. If the engine is unknown, it loads on WebGPU. With no Worker, WebAssembly blocks the page during generation. See `docs/lanes/tjs-firefox-device.md` for the measurements.
- A device that reports 8 GB of memory, a browser that reports no memory, and Safari download no local model with the defaults. If Chrome has its built-in model there, that model answers once its warm-up ends. Otherwise the cloud answers every call. See [What happens today](#what-happens-today).
- The router does not start the download of the built-in model, and a router never sees that download end. Probe again and build a new router to use the model after it downloads.
- The router counts four characters of a prompt as one token. Chinese, Japanese and Korean text has about one token for each character. So a prompt in those languages can pass the context window of a local row and still be too long for it.
- On a device where the built-in model answers, no WebLLM model downloads with the defaults. If the built-in model fails, the cloud answers, not a local model.
- A browser bundle of your application fails to build if it imports an engine subpath and the packages of that engine are absent, because the bundler cannot resolve the dynamic import. Install the packages, or do not import the subpath. The core entries (`local-first-ai`, `local-first-ai/registry`, `local-first-ai/svelte`) import no engine package.
- local-first-ai asks for `@mlc-ai/web-llm` `^0.2.89`. If you force 0.2.83, esbuild cannot bundle `local-first-ai/webllm` for the browser (`Could not resolve "url"`), and `--external:url` lets the build pass. Version 0.2.84 and later need no flag.
- An engine package stays out of the first download of the page only if your bundler splits code. Without code splitting, `bun build` puts the dynamic import of an engine package into the entry file (6.68 MB for WebLLM in one measurement).
- The cloud model ids in the catalogs are not checked against the providers with a key. `bun run verify-catalogs` does that check.
- A background download has no time limit (see [See the local path now](#see-the-local-path-now)). A download that never ends leaves `control.status` at `'preparing'` for the life of the page, and the cloud keeps answering.
- `prep: 'off'` turns off the background download and the warm-up of the built-in model. If no model is ready at the start of a call, that call can still load a local model that is not in the cache. In Chrome with the built-in model, the first call goes to that model and waits for its first session (16 s to 21 s after Chrome starts, in one measurement).
- The keys `hyperbolic` and `sambanova` add no model, because their catalogs are empty in this release.
- `control.progress` only rises, and that hides the download of a transformers.js model. That engine counts a file from the moment the file starts. Its small files arrive first, so `control.progress` is near 1 after about a second and stays there until the model is ready. With WebLLM the fraction follows the download.
- An abort does not stop a model download that is running. The call rejects at once, the download goes on, and the next call uses the model.
- The stall limit does not stop a local engine. If another model can serve, the router moves on. The engine stays held by the call that stalled until that call ends, and its models are not offered in that time.
- If no other model can serve, a stalled call waits without end. Listen for `call-stalled` and abort the call from your application.
- The Prompt API has no stall limit and no speed floor. A call on it waits as long as the browser takes.
- A cloud call has no time limit in this library. Pass your own `abortSignal` or the `timeout` option of `ai` to limit it.
- With a Worker from `localWorkers`, an engine serves one model per page. Every other model of that engine is refused with `LocalWorkerHeldError` until the page reloads. When the hold lasts for the page, `control.current` leaves a refused model of that engine for the next model, and no `upgrade` event fires. On WebLLM that is when the load of the model that holds the Worker succeeds. On transformers.js it is when that load ends in any way.
- A failed transformers.js load turns that engine off until the page reloads. Every later attempt on a transformers.js model is refused with `LocalEngineUnusableError`. The router then tries the next candidate of the call. A call takes its candidates once, at its start. If a model was ready then, the candidates are the ready models only, and a model that needs a download is not one of them. If every candidate fails, the call fails, and the next call is served.
- transformers.js fetches its ONNX runtime from the jsDelivr CDN at the first load. A page that cannot reach that host cannot use the engine.
- Calls on WebLLM run one at a time, and so do calls on transformers.js. A second call on the same engine waits for the first. The Chrome Prompt API has no such queue in the router.
- `control.current` is computed without the needs of a single call. A call that needs tools or an image can be served by a different model than `current` names.
- A device without WebGPU downloads no model in the background.
- A pinned call has one candidate. If that model fails, the call fails.
- `control.with({ providers })` does not change the providers. The router ignores that field and reports nothing.
- A router and its `with()` children share one set of events, and each control fires its own `upgrade` on it. So one change fires `upgrade` once for each control that is not pinned and whose policy keeps the new model, and every listener gets each of those events. Two examples of such a change: a finished download, and the built-in model that comes back.
- Vision and tool-calling routing exist, but they are not the focus of this release. The quality numbers describe general text only.

transformers.js is experimental in this release. Its two models are below the default floor, so they do not serve while a cloud model is eligible. Its `control.progress` value is misleading, and it fetches its runtime from a CDN. The limits above have the details.

## Browser support

| Engine | Package | Needs |
|---|---|---|
| WebLLM | `@browser-ai/web-llm` | A browser with WebGPU, and enough GPU memory for the model. |
| transformers.js | `@browser-ai/transformers-js` | A modern browser. With WebGPU it runs on the GPU, and without WebGPU it runs on WASM. |
| Chrome Prompt API | `@browser-ai/core` | Chrome with the built-in model (Gemini Nano) downloaded: `LanguageModel.availability()` answers `available`. Only Google Chrome gets quality 0.67. Every other browser, Edge (Phi Silica) included, gets 0.4. |

## Not in this release

- A prediction of the best model from the text of the prompt. Tools such as NotDiamond and RouteLLM do that. You can connect one through the function form of `quality`.
- A separate quality number for each capability (tools, vision, JSON).
- A limit on cost in money, and the tracking of provider quotas.
- Your own self-hosted model as a candidate.

## Stability

These parts change only in a major version:

- The shape of `config`: the provider keys, `privacy`, `costCeiling`, `costPreference`, `pin`, `quality`, `minLocalQuality`, `localStallMs` and `minLocalTokensPerSecond`.
- The shape of `control`: the signals, the events and `with()`.
- The shape of a `candidates` entry: `{ id, score, available }`. `score` is from 0 to 1, and it is the score that the router used.
- The model id format `provider/model`.
- `RankContext` (`{ required, availability }`) and `RequiredCapabilities` (`{ tools, vision, json, longContext }`), as the input of a `quality` function.
- The shape of `RegistryEntry` from `local-first-ai/registry`, and the values of `qualitySource`.
- The `Signal` contract: `get()` returns a new object after a change, and `subscribe` fires on a change only.
- `RouterError.attempts`, and the values of `ErrorClass`.
- The streaming rule: a stream commits to one model at its first output chunk.

The catalogs are not part of this contract. Models and quality numbers change in any version.

## More

- [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md): where the provider keys live, and what a browser page needs.
- [`docs/DESIGN.md`](docs/DESIGN.md): the design and its reasons.
- [`docs/LADDER.md`](docs/LADDER.md): the catalogs and the quality numbers.
- [`CHANGELOG.md`](CHANGELOG.md): what is in each release.

## License

MIT
