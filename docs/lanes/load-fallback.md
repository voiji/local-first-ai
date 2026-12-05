# Lane: load-fallback

Board row ai-router-3e3: the transformers.js Phi-4-mini load fails and the caller gets `all-exhausted (1 attempts)`. Tier: tracer. The sections "Task Q" and "T6" to "T8" are later work on this lane (the curated ladder plan of 2026-12-04 on `main`, lane `tjs`), and their changes are uncommitted.

## What changed

- `src/adapters/transformers-js.ts`, `src/adapters/webllm.ts`: each adapter now hands out one model instance per model (and per device for transformers.js). Before, every router attempt and the prep loader built a new instance, and each instance loaded the model for itself.
- `src/errors.ts`: `RouterError` has a new field `detail`, one line per failed attempt (`<candidate>: <cause>`). `message`, `cause` and `attempts` are unchanged.
- `tests/load-fallback.test.ts`: 8 tests. With the `src/` changes reverted, 6 of them fail. The two failover tests fail there only on their `detail` assertion: the candidate order already held.

## Findings

Evidence is from the code and from one leased Chromium run (headless, the fixture server, the real provider). In that run the `onnx/` files of Phi-4-mini, Qwen2.5-1.5B and Llama-3.2-1B were replaced with garbage bytes, and SmolLM2-360M was real.

### Sub-defect 3, one attempt only: not reproduced in `src/`

Confidence: high that the loop is correct. The cause of the single attempt is not proven.

- domain-checker builds `aiRouter({ providers: { local: true } }, { availability })` with no pin and no privacy setting, and calls `generateText` (`doGenerate`). Source: the app's engine state module, lines 201 and 344 (the app is a different repository).
- `probeBrowser()` in the fixture page in headless Chromium gives `hasGPU: false`, `memoryGB: 32`, `tabBudgetMB: 16384`, `transformersJs: true`. With a GPU the candidate list is the same, and prep also becomes active with Phi-4-mini as its target.
- With that config and that snapshot, `pickCandidates` (`src/router.ts:127`) returns all four transformers.js entries, best quality first: Phi-4-mini, Qwen2.5-1.5B, Llama-3.2-1B, SmolLM2-360M. `isEntryAvailable` for transformers.js needs no cache (`src/adapters/transformers-js.ts`, `isEntryAvailable`), so rank tier 4 does not remove them.
- The loop in `runFailover` (`src/router.ts:88`) tries each one. The Chromium run gave `all-exhausted (4 attempts)`. The build the app runs (`node_modules/.vite/deps/ai-router.js`) has the same loop.
- The memory gate cannot leave Phi-4-mini alone: it has the largest peak and the largest per-token cost, so it is the first entry the gate drops.
- So a list of one can only come from health: at the start of the call, the three smaller entries were not healthy. A failed attempt marks an entry for 30 s (`src/health.ts:5`). The marks are kept in `sessionStorage` (`ai-router:health:v1`), so they survive a reload. This is not proven. It needs the reporter's `candidates updated` lines from just before the failing call.

### A failed session blocks every later transformers.js model: upstream, proven

Confidence: high. Seen in the code and in the browser.

`@huggingface/transformers` 4.2.0, `dist/transformers.web.js:7762`: `webInitChain = webInitChain.then(load)`. The chain has no catch. After one `InferenceSession.create` rejects, the chain stays rejected, `load` never runs again, and every later session in the page rejects with the first error.

Observed: the real SmolLM2 downloaded for 134 s and then failed with the garbage models' message (`ERROR_CODE: 7 ... protobuf parsing failed`). In a fresh page the same SmolLM2 loaded and generated.

So after Phi-4-mini fails, failover to another transformers.js entry cannot work until the page reloads. Each later attempt downloads its model and then fails with Phi-4-mini's message. Only prompt-api, webllm and cloud candidates can still serve. The chain is private to the module, so the adapter cannot reset it.

### Sub-defect 2, the second load: two causes

Confidence: high for the new instance per call. Medium for the probe as the source of the `model.onnx` requests.

- **A metadata probe, upstream.** `@browser-ai/transformers-js` always sends `dtype: 'auto'` (`dist/index.mjs:1639`, `1738`). `from_pretrained` calls `get_model_files` with it (`transformers.web.js:20420`), and `selectDtype` there gets no `configDtype` (`:20192`), so it names the device default: `model_quantized.onnx` on wasm, `model.onnx` plus `model.onnx_data` on webgpu. Each is a `Range: bytes=0-0` request, not a download. Observed on wasm: one `model_quantized.onnx` probe per model, while the real load of Phi-4-mini used `model_q4f16.onnx`. The reporter saw `model.onnx`, which is the webgpu name. The row says the device was wasm, and on wasm this lane saw no `model.onnx` request. The two do not agree: either that browser ran the webgpu device, or a path not found here made the request.
- **A new instance per call, in `src/`, fixed.** In a browser `provider.languageModel()` returns a new instance each time (`dist/index.mjs:2816`). Only the server path keeps instances. `resolveModel` (`src/index.ts:508`) and `defaultEngineLoader` (`src/index.ts:467`) asked for one per use. Observed: the second call on one router fetched `model_quantized.onnx` again and took 33 s.

No dtype is passed anywhere in `src/`, and no catalog field carries one. The catalog script assumes "transformers.js loads q4f16 by default" (`scripts/refresh-local-catalogs.ts:490`, `:592`, a script that was deleted later). That is false for three of the four entries: on wasm they load q8 (`model_quantized.onnx`), and on webgpu the default is fp32. Only Phi-4-mini declares q4f16 in its own `config.json`. Not fixed: the right dtype depends on the device and on which files each repository has, so it belongs in the catalog.

### Sub-defect 1, the missing chunk: upstream, cause not proven

Confidence: medium that the cause is upstream. Low on what the cause is.

transformers.js passes both chunks to the session as `{ path, data }` (`transformers.web.js:18461`), and onnxruntime-web mounts each one. The message is a path-resolution string inside the wasm binary of onnxruntime-web `1.26.0-dev.20260416`. It is not an out-of-memory error, and the tensor it names has no name. Nothing in `src/` takes part. The memory-pressure theory in the row has no support: the "second load" is a one-byte probe. A Phi-4-mini load in a browser is needed to learn more.

### The error surface

`RouterError.message` is `ai-router: all-exhausted (N attempts)`. `cause` is the last attempt's error and `attempts` has every error with its classification. A caller that logs only `message` sees no cause. `detail` now gives it in one string.

## Suspected defects found, not fixed

1. `pickPrepTargets` ignores `availability.transformersJs` (ai-router-40f). Replacing its memory filter with `canLoad` fixes it in one line. `tests/progressive.test.ts:276` pins the present behavior: its snapshot has no `transformersJs` flag and it expects a transformers.js prep target. That test needs `transformersJs: true` in its fixture first. Reverted here, not changed.
2. After one transformers.js session failure, the router still tried the other transformers.js candidates, and each downloaded a model that cannot load. Fixed in this lane: see "T6".
3. A 30 s health mark can leave one candidate, the one that failed longest ago, for the next call.
4. ai-router-le8 was not touched.
5. On a shared instance an abort stopped the wrong call or more than one call, and the stopped call returned short text with no error. New with the instance map. Fixed in this lane: see "Task Q". The numbers are in "Concurrent calls on one shared model".

## Assumptions

- The instance map lives for the page, like the provider singleton beside it. A model that loaded stays loaded. Before, each call left its own session behind.
- Two calls at once on one model now share one instance and one session. Both providers set the stop state again at the start of each generation and add the abort listener per call (`@browser-ai/transformers-js` `dist/index.mjs:1450`, `:1469`, `:1489`; `@browser-ai/web-llm` `dist/index.mjs:1677` to `:1773`). So an abort does not stay on the instance for the next call. An abort of one call can stop another call that runs on the same model at the same time. This was then seen in a browser on both engines: see "Concurrent calls on one shared model".
- The webllm change was first made from the code only (`@browser-ai/web-llm` `dist/index.mjs:1503` to `:1541`, `:2131`): each instance creates and loads its own engine. It has since run in Chrome with WebGPU: see the second marker line under "Test results".

## Concurrent calls on one shared model

Seen with `playwright/tests/local-shared.pwtest.ts`, scenarios `interfere` and `abort`, SmolLM2-360M, `temperature: 0`, network blocked, model from the Cache API. WebLLM ran in headless Google Chrome 158 on WebGPU. transformers.js ran in the bundled headless Chromium on wasm.

### Two calls at once do not mix their text

Ten pairs at once, prompts "Reply with only the word APPLE." and "Reply with only the word ZEBRA.", then the same twenty calls in sequence.

| Engine | Arm | Same text as the single call | Has its own word | Has the other word |
| --- | --- | --- | --- | --- |
| webllm | at once | 20 of 20 | 10 of 20 | 0 of 20 |
| webllm | in sequence | 20 of 20 | 10 of 20 | 0 of 20 |
| transformers.js | at once | 20 of 20 | 10 of 20 | 0 of 20 |
| transformers.js | in sequence | 20 of 20 | 10 of 20 | 0 of 20 |

The ten misses in each arm are all the ZEBRA prompt. This model answers it wrongly on its own too ("Ze BRAZ" on webllm, "Ze BRA is a bird, a bird of prey" on transformers.js). At temperature 0 every answer at once was identical to the answer in sequence. So no interference was seen. The earlier "Yes, please." is consistent with sampling: that run used the default temperature 0.7. Sampling was not tested here. The model is also off the prompt with no second call: at temperature 0 and alone, transformers.js answered "Name one colour." with "I'm sorry, I'm an AI and I don't have personal experiences or".

### An abort reaches the wrong call

Two streams at once (`doStream`), 70 tokens at most. The call that is not aborted is "Count from 1 to 20". Alone it returns 188 characters on webllm and 113 on transformers.js. Three pairs for each case.

| Engine | Case | Aborted call | Other call |
| --- | --- | --- | --- |
| webllm | abort the first call on its first text | 3 of 3 stopped (5 characters, finish `abort`) | 3 of 3 complete (188 characters) |
| webllm | abort the second call while the first one generates | 3 of 3 NOT stopped (116 characters, finish `stop`) | 3 of 3 cut to 5 characters, finish `abort`, no error |
| transformers.js | abort the first call on its first text | 3 of 3 stopped (5 characters, finish `stop`) | 3 of 3 cut to 5 characters, finish `stop`, no error |
| transformers.js | abort the second call on the first call's first text | 3 of 3 stopped (5 characters) | 3 of 3 cut to 14 characters, finish `stop`, no error |

A call after each run returned the full text, so nothing stays broken on the instance.

Control, the bundle built from the adapters of 3a6495d (one instance per call). webllm: the other call was complete in 6 of 6 pairs (188 characters) and the aborted call stopped in 6 of 6. transformers.js: one valid pair, and in it the other call was complete (113 characters, abort at 4.9 s). In the second pair the abort came at 27.5 s, after the other call had ended, so it shows nothing. After that the control arm could not run: the ninth session failed with `std::bad_alloc`, because each call left its session behind. The case "abort the second call" never ran in the transformers.js control. So the wrong abort is a defect of sharing one instance. That is proven on webllm (6 of 6). On transformers.js it rests on one pair and on the code: one `stoppingCriteria` for each instance. It is silent: the cut call does not reject, and on transformers.js its finish reason is `stop`.

### What the provider code does

- `@browser-ai/transformers-js` has no queue. `doGenerate` (`dist/index.mjs:1905`) and `doStream` (`:2067`) start `model.generate` at once. The instance has one `stoppingCriteria` (`:1630`), and every abort calls `interrupt()` on it (`:1448`). transformers.js queues single session runs (`transformers.web.js:7766`, `webInferenceChain`), not whole generations, so two generations take turns token by token. On the main thread each has its own inputs and its own key-value cache, which is why the text does not mix.
- `@browser-ai/web-llm` has no queue of its own. The MLC engine has one lock per loaded model (`@mlc-ai/web-llm/lib/index.js:9410`, taken at `:12553`), so generations run one after another. The interrupt is one flag for the engine (`:12524`). The generation that runs reads it (`:12267`), and each new generation clears it (`:12261`, `:12304`). So an abort of a waiting call stops the running call, and the waiting call then runs in full.

### Scope: the main thread only

The fixture page passes no Worker, so both engines ran on the main thread. The Worker paths did not run. The transformers.js Worker handler keeps one `past_key_values_cache` and one `stopping_criteria` for the Worker (`@browser-ai/transformers-js` `dist/index.mjs:2970`, `:2973`), and a generation passes that cache to `model.generate` (`:3020`, `:3083`). Two generations at once in one Worker would share that key-value cache. That is not tested. It does not come from the instance map: the caller supplies the Worker, and every instance that got the same Worker already shared its handler.

### Proposed fix (made later: see "Task Q")

One promise queue per shared instance, in the adapters. Wrap the model at the two places that store it: `modelFor` in `src/adapters/transformers-js.ts` (the line `const model = provider.languageModel(suffix, settings)`) and `createProvider().languageModel` in `src/adapters/webllm.ts` (the line before `models.set(suffix, { worker, model })`). The wrapper is one new helper beside the adapters, used by both. Rules:

1. `doGenerate` and `doStream` wait for the call before them on the same instance. A stream holds its turn until the stream ends or is cancelled, not until `doStream` returns.
2. A call whose signal aborts while it waits leaves the queue and rejects with the abort reason. It never reaches the provider, so its abort cannot touch the running call.
3. The provider loads the model inside the call, so the first call in the queue carries the load. The calls behind it wait for it, as they do today.

This costs transformers.js nothing in total time: two generations at once took as long as two in sequence (2.9 s to 6.5 s per call at once, 1.7 s to 5.0 s in sequence).

## Task Q: calls on one shared model run one at a time

`src/adapters/serial-model.ts` holds the queue, written once. `serialModel(inner)` returns a `LanguageModelV4` with a queue of its own. Both adapters wrap the instance at the place that stores it, so the map holds the wrapped model.

- `doGenerate` and `doStream` run one at a time, in arrival order. Two models do not block each other.
- A stream holds its turn until the provider's stream ends, errors, or the consumer cancels it. On a cancel the turn goes back after the provider's `cancel` has settled.
- A call whose signal is aborted on arrival, or aborts while the call waits, rejects with the signal's reason and never reaches the provider. An aborted waiter leaves the list and releases nothing, because it held no turn.
- The turn is given and the provider is called in the same step, so no abort can arrive between the two.
- An abort of the running call goes to the provider with the unchanged options.

Choice, a consumer that never reads: it cannot hold the turn. The wrapper reads the provider's stream as fast as the provider produces and keeps the parts for the consumer (at most one generation). Both providers already generate inside the stream's `start` and never wait for a reader, so this changes nothing for them. A stream that the provider never ends still holds the turn for ever. There is no timeout, because any number would be a guess.

Known limit, not fixed: the stream of `@browser-ai/transformers-js` has no `cancel` handler (`dist/index.mjs:2081`). After a consumer cancel the turn goes back, but the provider may still generate until the caller's signal aborts. The next call then shares the engine with that leftover generation. Whether the router also aborts the call on a consumer cancel was not checked.

Tests: `tests/serial-model.test.ts`, 19 tests, one of them a fast-check property (200 runs: any interleaving of calls, aborts, cancels and endings gives at most one call in flight, arrival order, and no lost call). Red first against a wrapper with no queue: 12 of 17 failed, the property with `Expected: <= 1, Received: 2`. The two adapter tests were red before the adapters used the queue: a call aborted on arrival reached the provider (`Received: TransformersJS generation failed: Failed to initialize TransformersJS model ...`).

## T6: a failed transformers.js load makes the engine unusable for the page

Load and generation failures are separated by construction, not by message. The adapter runs the load step itself (`createSessionWithProgress`) before the first call on a model, inside the call's turn. A failure there is a load failure. After a load, `availability()` answers `available` and the provider does not load again, so a failure in `doGenerate` or `doStream` is a generation failure. Left to the provider, a load failure inside `doStream` arrives as an `error` part of the stream and not as a rejection (`dist/index.mjs:2151`).

- `LocalEngineUnusableError` (`src/errors.ts`, exported from `src/index.ts`): `engine` is `transformers-js`, `cause` is the first load failure.
- The first failing call rejects with the load error itself. Every later call on any transformers.js model rejects with `LocalEngineUnusableError`, on arrival and again when its turn comes, and the provider is not asked.
- `isSupported`, `canLoadEntry` and `isEntryAvailable` answer false once the engine is marked. `pickCandidates` and the `candidates` signal both go through `isAvailable`, and `candidates` recomputes on a health change, which the failed attempt causes. So no change outside the adapter was needed. This was read in the code, not run: a test of it would have to mark the real adapter.
- The mark is state of one adapter. `createTransformersJsAdapter(createModel?)` builds a fresh one, and the library uses one, `transformersJsAdapter`. Tests pass a fake provider model. No reset function exists.
- A load error named `AbortError` does not mark. With the provider of today this branch cannot fire: the load takes no signal, and the provider rewraps every load failure as its own error class. It is kept so that a provider that learns to cancel a load does not turn the engine off. The caller's signal is not consulted for the mark, because the load takes no signal: a load that fails for real while the caller aborts still marks.
- A model that loaded before the failure is refused too. Its session may still work, because the broken chain only gates new sessions. The decision was "any model", and this follows it.
- New: a call whose signal aborts during the load now rejects with the reason when the load ends. Before, it generated in full, because the provider ignores a signal that aborted before the generation began. The load itself is still not stopped.

Tests: `tests/transformers-engine.test.ts`. Red first with the mark line removed: 7 failed, for example "after one failed load, another model fails at once and the provider is not asked".

## T7: each transformers.js entry names its build per device

- `CatalogJsonEntry.dtype?: { webgpu, wasm }` in `src/adapters/catalog.ts`. The value type is the list of transformers.js build names, not `string`: the provider's setting takes only those names, so `string` would have needed a cast. `auto` is refused, because it names no build.
- `buildTransformersSettings(ctx, dtype?)` sends the dtype for the device kind. No dtype in the entry sends none.
- All three entries got `{ webgpu: q4f16, wasm: q8 }`. Checked on 2026-12-04 against the public Hub API (`/api/models/onnx-community/<repo>/tree/main/onnx`): each repository has `model_q4f16.onnx` and `model_quantized.onnx` (the q8 file name). Llama-3.2-1B keeps its q4f16 weights in `model_q4f16.onnx_data`, and its `config.json` declares that file (`use_external_data_format: { model_q4f16.onnx: 1 }`), so transformers.js fetches it.
- On wasm this names what transformers.js already picked. On webgpu it changes the load from fp32 to q4f16. That is not yet seen in a browser, and a build that fails to start on webgpu now turns the engine off for the page (T6). Qwen2.5-1.5B is the first candidate and declares no `kv_cache_dtype` for q4f16 in its `config.json`, unlike the other two. In `@huggingface/transformers` 4.2.0 that does not matter: the cache tensors take their type from the session's own inputs (`dist/transformers.web.js:21028`). The peer range also allows version 3, which was not read.
- The memory fields were not changed. They describe q4f16, so on wasm (q8) they are too low: the q8 files are 363 MB, 1237 MB and 1579 MB against `sizeMB` 260, 1039 and 1165.

Tests: in `tests/transformers-engine.test.ts`. Red first: "the settings carry the dtype of the device kind" and the catalog test.

## T8: Phi-4-mini left the transformers.js catalog

The entry `transformers-js/onnx-community/Phi-4-mini-instruct-ONNX-GQA` is removed. No test, example or document named it: every other "Phi-4-mini" in the repository is the WebLLM model, which stays. No existing test changed, and none depended on it being the largest transformers.js model. `bun run scripts/refresh-local-catalogs.ts` (deleted later, in plan task T14) writes this catalog and knows neither the removal nor the dtype field, so a refresh would undo both. The script is outside this lane.

## Test results

- `bun test tests/`: 1065 tests. 1064 pass, 1 fail, three runs (the lane's baseline was 1028 tests). The one failure is the drift guard, for the cause below.
- `bun run typecheck`, `bun run lint`: clean.
- `bunx vitest run tests/drift-referents.test.ts`: 38 passed, 1 failed. It was 39 passed before this report named the new files. The only paths it lists are the three new files of this lane, which git does not track yet: `src/adapters/serial-model.ts`, `tests/serial-model.test.ts` and `tests/transformers-engine.test.ts`. It passes once they are tracked.

### The owed browser run

All five checks ran on 2026-12-04 in Google Chrome 158 headless (`channel: 'chrome'`, WebGPU adapter present), each run alone under the e2e lease, with the bundle built from 5a0f935. The numbers are in "What the browser run showed" below.

**VERIFY-DONE: (1) abort on a shared instance. On both engines the call that was not aborted completed in 6 of 6 pairs, and the aborted waiting call rejected in 3 of 3.

**VERIFY-DONE: (2) two streams at once on one model. All 12 streams finished, and the second gave its first text only after the first had ended (6 of 6 pairs).

**VERIFY-DONE: (3) consumer cancel of a transformers.js stream. The check failed: the generation did not stop, and it ran 98 s more (3 of 3). The next call still returned, in 2.3 s to 2.7 s against 1.7 s idle.

**VERIFY-DONE: (4) T6 with the real provider. After a failed load the next transformers.js attempt failed in 0 ms to 1 ms with `LocalEngineUnusableError` and 0 requests, and `candidates` showed 3 of 3 entries as not available. The call that met the failure rejected. The next call on the same router was served by WebLLM.

**VERIFY-DONE: (5) T7. Every entry loaded the file its `dtype` names (6 of 6 loads). The generation check failed: SmolLM2-360M on webgpu gave no text, Qwen2.5-1.5B on webgpu gave rows of "!", and Llama-3.2-1B on wasm answered 0 of 3 prompts.

### What the browser run showed

(1) Spec `playwright/tests/local-shared.pwtest.ts`, scenario `abort`, SmolLM2-360M. WebLLM: the call that was not aborted returned the 188 characters of the baseline in 6 of 6 pairs, in 0.86 s to 0.93 s. The aborted waiting call rejected with `AbortError` 48 ms to 50 ms after its start. transformers.js on wasm: 6 of 6 returned the 113 characters of the baseline, in 22.9 s to 25.9 s, and the aborted waiting call rejected with `AbortError`. An aborted running transformers.js call ended with 5 characters and finish `stop`, with no error. On WebLLM it ended with finish `other`.

(2) Scenario `streams`, 3 pairs per engine, every stream with the baseline text. WebLLM: the second stream gave its first text 0.93 s to 0.96 s after its start, which is 48 ms to 51 ms after the first stream ended. Alone, a stream gave its first text after 0.06 s. transformers.js on wasm: 25.6 s to 25.8 s after its start, 1.4 s after the first stream ended. Alone: 1.4 s to 1.9 s.

(3) Scenario `cancel`, transformers.js on wasm, SmolLM2-360M, output limit 300 tokens. A full stream took 102.1 s and 102.2 s. A stream was cancelled after 5 text parts, 3.2 s after its start. After the cancel the main thread stayed blocked for 97.7 s, 97.8 s and 98.9 s. Before any stream, no 10 ms timer ran more than 2 ms late in 3 s. A short call started right after the cancel returned "Apple." in 2.3 s to 2.7 s, against 1.7 s idle (3 of 3). After it the main thread stayed blocked for 89.7 s to 94.5 s. So the cancelled generation runs to its end beside the next call. The caller's signal was not aborted in this check.

(4) Spec `playwright/tests/local-load.pwtest.ts`, scenario `engine-off`. The fault is put in at the network and the bundle is unchanged. The next provider is WebLLM SmolLM2-360M from a warm Cache API. Garbage, 3 runs: the model file of Qwen2.5-1.5B is answered with 4096 bytes that are no model. The pinned call failed after 0.9 s to 1.0 s with the provider's load error ("protobuf parsing failed"). A new router pinned to Llama-3.2-1B failed in 0 ms to 1 ms with `LocalEngineUnusableError` and sent 0 requests. No request on the whole page named another transformers.js repository. `candidates` showed 3 of 3 transformers.js entries as not available, on the same router and on two new routers. Two of those entries were never attempted, so that is the engine mark and not health. Missing repository, 3 runs: huggingface.co answered 401, the pinned call failed after 0.15 s to 0.18 s, and the rest was the same.

(4), the next provider. A new router that knew the cached WebLLM model was served by WebLLM in 0.8 s. That shows nothing about the mark: such a router ranks the cached WebLLM model first and never tries transformers.js, with or without a failure. The case that shows it, 1 run: a router with no pin that knew no cached WebLLM model. Its first call made 3 attempts: Qwen2.5-1.5B with the load error after 1.0 s, then Llama-3.2-1B and SmolLM2-360M with the engine error within 1 ms. That call rejected with `RouterError` and did not try WebLLM, because the candidate list of a call holds only the entries that are available at its start. Its second call made no transformers.js attempt. It tried three larger WebLLM models first, which the spec's network guard refused within 7 ms each, and WebLLM SmolLM2-360M then served it in 0.8 s. Without the guard that call starts with the download of the largest WebLLM model that fits.

(4), two notes on the spec. Two early runs counted 1 request after the failure. It was the second leg of a redirect for a tokenizer file of the failed model, started before the failure, and the spec now counts only new requests. By accident the mark was also seen with a real cause: the first transformers.js runs of checks (1) to (3) refused the ONNX runtime files in the spec's own network guard, the session failed to start, and 15 later calls on that page rejected in 0 ms to 1 ms with the engine error.

(5) Same spec, scenario `dtype`, one new profile per entry and device, three prompts: "Name one colour.", "Reply with only the word APPLE." and the seven days of the week. Every load fetched `model_q4f16.onnx` on webgpu and `model_quantized.onnx` on wasm, after one `Range: bytes=0-0` request for it. Sizes are the `content-length` of the response. "First call" is download, session and 12 tokens. No call raised an error.

- webgpu, Qwen2.5-1.5B: 1,221,878,940 bytes. First call 350.7 s and 52.3 s (2 runs, the file took 336.4 s and 42.3 s), second call 0.6 s. Answers, the same in both runs: "Name!!!!!!!!!!!", then 12 "!", then "1" with 39 "!". 0 of 3 prompts answered.
- webgpu, SmolLM2-360M: 272,353,302 bytes. First call 63.4 s and 13.2 s (2 runs), second call 0.4 s. Every answer was empty, with 0 output tokens and finish `stop` (6 of 6 calls). 0 of 3.
- webgpu, Llama-3.2-1B: 149,790 bytes plus 1,089,605,632 bytes of `model_q4f16.onnx_data`. First call 482.4 s (the data file took 471.8 s), second call 0.2 s. Answers: "Red.", "APPLE", and the seven days. 3 of 3.
- wasm, SmolLM2-360M: 363,115,149 bytes. First call 383.0 s (the file took 374.5 s), second call 4.5 s. Answers: "I'm sorry, I'm an AI and I don't", "Apple.", and the seven days. 2 of 3.
- wasm, Llama-3.2-1B: 1,236,653,951 bytes. First call 96.5 s, second call 17.1 s. Answers: "## Step 1:  Identify the problem and the goal", "assistant", and a text about a list of people to contact. 0 of 3, 1 run.
- wasm, Qwen2.5-1.5B: 1,578,954,293 bytes. First call 347.4 s (the file took 315.2 s), second call 19.9 s. Answers: "The phrase "one color" is not typically used in the", "I'm sorry, I don't understand your request. Could", and the seven days. 1 of 3, 1 run.

Each webgpu page made 1 `requestDevice` call and 22 to 49 shader modules. Each wasm page made 0. Each load also fetched the ONNX runtime from the jsDelivr CDN: 1 module of 15,258 bytes and 1 wasm file of 3,423,287 bytes. So on this machine the first transformers.js candidate, Qwen2.5-1.5B on webgpu, returns wrong text as a successful result.

(5), which assertion each run met. The assertion on the text changed during the run, so the exit codes are not one measure. First Qwen2.5-1.5B and SmolLM2-360M runs on webgpu: "the first answer is not empty" (exit 0 and exit 1). Llama-3.2-1B on webgpu and the three wasm runs: also "the APPLE answer holds the word" (exit 0, 0, 1, 1). After Qwen2.5-1.5B on wasm failed that with a refusal and then named the seven days, the assertion became "the days answer names Monday". Only the second Qwen2.5-1.5B and SmolLM2-360M runs on webgpu ran with it (exit 1 and 1). The answers above are the record. The exit codes are not.

Seen beside the checks, not examined: an answer cut at the output limit reports finish `stop` on both engines. And the output token count is lower than the text (1 for "Red.", 8 for "I'm sorry, I'm an AI and I don't").

### Earlier results

- `bun test tests/`: 1028 pass, 0 fail (baseline 1020).
- `bun run typecheck`, `bun run lint`: clean.
- `bunx vitest run tests/drift-referents.test.ts`: 39 passed before `playwright/tests/local-shared.pwtest.ts` was added. With that spec not yet tracked by git: 38 passed, 1 failed, because this report names a path that no tracked file resolves. It passes once the spec is tracked.

**VERIFY-DONE: the transformers.js instance map was seen in headless Chromium with `playwright/tests/local-instance.pwtest.ts` (run with `LOCAL_MODEL=1`, pinned to SmolLM2-360M, device wasm). Run 1, new context, one router: call 1 sent 2 `onnx/` requests (1 `Range: bytes=0-0` probe, 1 full) and took 188.8 s. Call 2 sent 0 and took 5.2 s. Two calls at once after that sent 0 and took 8.3 s and 4.6 s. All four returned text (73, 44, 54 and 12 characters). Run 2, new page, three calls at once on a model that had not loaded: 2 `onnx/` requests in total (1 probe, 1 full), so the three calls shared one load. They took 47.7 s, 47.7 s and 44.9 s. Abort check in run 2: `abort()` was set for 5 s after the start of the three calls, while the model downloaded. The page did not record when it ran. The aborted call did not reject, it returned 70 characters after 47.7 s. The other two calls completed, and a call after them took 3.5 s with 0 requests. So an aborted call did not stop the shared load for the other calls. Abort check again, from a warm Cache API, `abort()` set for 1 s, with the time recorded. With the adapters of 3a6495d: `abort()` ran at 1.0 s, and the aborted call still returned 54 characters after 20.4 s. So an abort during the load was already not honored before the fix. With the fix: `abort()` ran at 18.2 s, after all three calls had returned (11.5 s, 13.0 s, 9.1 s), because the wasm work held the main thread. So that run does not show an abort during a load. An abort that arrives while a shared model generates was tested later: see "Concurrent calls on one shared model". Control, same spec with a bundle built from the adapters of 3a6495d: only run from a warm Cache API, where no arm sends an `onnx/` request (the spec skips itself there, it does not pass). There the second call took 7.4 s after a first call of 8.1 s. With the fix it took 2.5 s after 7.6 s. The text lengths differ (58 and 18 characters), so this timing is weak evidence. The control was not run from a cold cache, because the download budget was two and both were used. The model was downloaded twice in total. After run 1 the Cache API did not hold the model file (cause not found). After run 2, which used a kept profile, it did.

**VERIFY-DONE: the webllm instance map was seen in Google Chrome 158 with WebGPU, with `playwright/tests/local-shared.pwtest.ts` (run with `LOCAL_MODEL=1`, pinned to `webllm/SmolLM2-360M-Instruct-q4f16_1-MLC`, engine on the main thread, `prep: 'off'`). How WebGPU was obtained: Playwright `launchPersistentContext` with `channel: 'chrome'`. Headed (`headless: false`) worked at the first try: `requestAdapter()` gave vendor `apple`, architecture `metal-3`, `shader-f16` present, and `probeDevice()` gave `hasGPU: true`, `gpuMaxBuffer: 4294967292`. The same channel in headless mode gave the same adapter with no extra flag, so the model runs used headless Chrome. Only the bundled headless Chromium has no adapter. Cold run, new profile, one router: call 1 took 64.1 s and sent 7 `params_shard_*.bin` requests, 1 request for the wasm library and 3 for JSON files. Call 2 took 0.10 s. Two calls at once after that took 0.09 s and 0.18 s. Calls 2 to 4 sent 0 requests. All four returned "One colour is Red.". Requests cannot separate a shared instance from a reload, because WebLLM keeps its files in the Cache API. So the page also counted what every engine load must do: `GPUAdapter.requestDevice`, `WebAssembly.instantiate`, `GPUDevice.createShaderModule` and `Cache.match` for a model file. Cold run with the fix: call 1 had 1, 2, 32 and 29. Calls 2 to 4 had 0 of each. Warm run with the fix (network blocked): call 1 had 1, 2, 32 and 22 and took 0.93 s. Calls 2 to 4 had 0 of each and took 0.09 s, 0.09 s and 0.18 s. Warm control, a bundle built from the adapters of 3a6495d: call 1 had 1, 2, 32 and 22 (0.97 s), call 2 had 1, 1, 32 and 24 (0.98 s), and the two calls at once had 2, 2, 64 and 44 between them (1.38 s and 1.40 s). So without the fix every call created a new GPU device and loaded the engine again, and with the fix only the first call did. The model was downloaded once.

## Round two of the browser run

Ran on 2026-12-04 in Google Chrome 158 headless (`channel: 'chrome'`, WebGPU adapter present), each run alone under the e2e lease, with the bundle built from 74699c0. That build has the three fixes that came after round one: b9da4b1 (a consumer cancel aborts the generation and the turn is kept until the source stream ends), e4d6349 (an abort during a load rejects the caller at once) and 69392ad (one call queue per engine). Sections A to F follow the order of the brief.

### A. Abort and two streams, again

**VERIFY-DONE: (A1) abort on a shared instance, same spec and same pass rule as round one. On both engines the call that was not aborted completed in 6 of 6 pairs, and the aborted waiting call rejected in 3 of 3.

**VERIFY-DONE: (A2) two streams at once on one model. All 12 streams finished with the baseline text, and the second gave its first text only after the first had ended (6 of 6 pairs).

(A1) Scenario `abort` of `playwright/tests/local-shared.pwtest.ts`, SmolLM2-360M, from a warm Cache API, 0 requests. WebLLM: the call that was not aborted returned the 188 characters of the baseline in 6 of 6 pairs, in 0.70 s to 0.76 s. The aborted waiting call rejected with `AbortError` 44 ms to 45 ms after its start. The aborted running call ended with 5 characters and finish `other`. transformers.js on wasm: 6 of 6 returned the 113 characters of the baseline, in 18.7 s to 21.0 s. The aborted waiting call rejected with `AbortError`. The aborted running call ended with 5 characters and finish `stop`, with no error, as in round one.

(A2) Scenario `streams`, 3 pairs per engine. WebLLM: the second stream gave its first text 0.75 s to 0.86 s after its start, which is 45 ms to 46 ms after the first stream ended. Alone, a stream gave its first text after 0.05 s. transformers.js on wasm: 20.1 s to 20.3 s after its start, 1.2 s after the first stream ended. Alone: 1.2 s to 1.6 s.

### B. A consumer cancels a stream midway

**VERIFY-DONE: (B1) consumer cancel of a transformers.js stream. The generation now stops. The main thread was blocked for 0.29 s to 0.31 s after the cancel (3 of 3). Round one: 97.7 s to 98.9 s.

**VERIFY-DONE: (B2) consumer cancel of a WebLLM stream. The generation stops and the next call starts within 11 ms (3 of 3). The check then failed on the next call: every `doGenerate` after the cancel returned empty text with finish `other` and no error (4 of 4).

(B1) Scenario `cancel`, transformers.js on wasm, SmolLM2-360M, output limit 300 tokens. A full stream took 100.2 s and 94.4 s. A stream was cancelled after 5 text parts, 2.7 s to 3.3 s after its start. After the cancel one 10 ms timer ran late, by 291 ms, 311 ms and 303 ms. Then no timer ran late for 3 s. That is one token step. A short call started right after the cancel returned "Apple." in 1.76 s to 1.86 s, against 1.41 s to 1.56 s idle (3 of 3). After it no timer ran late. So the cancelled generation ends about 0.3 s after the cancel, and the next call waits for that.

(B2) Same scenario on WebLLM, output limit 600 tokens. A full stream took 7.2 s twice (2635 characters). A stream was cancelled after 5 text parts, 85 ms to 153 ms after its start. No 10 ms timer ran more than 3 ms late in any watch. A short call started right after the cancel ended in 7 ms to 11 ms (3 of 3). Since the turn is held until the source stream ends, the generation ended within that time.

(B2), the defect. That short call returned no text, 0 characters, finish `other` with raw reason `abort`, and no error (3 of 3). A fourth call, 3 s later, did the same in 3 ms. Before any cancel the same call returned "apple" in 52 ms (3 of 3). Scenario `abort-generate` shows it without a consumer cancel: the caller aborts a stream on its first text, and the next two `doGenerate` calls return empty text with finish `other` in 0 ms (2 of 2). A stream after that returns its full 188 characters, and a `doGenerate` after that stream returns "apple". On transformers.js the same scenario returned "Apple." for every call (3 of 3). The scenario asserts this now: each call with no stream returns the text of the call before the abort. With the assertion the WebLLM run fails and the transformers.js run passes ("Apple" 3 of 3, on the `uint8` build).

(B2), the cause, read in the code. `interruptGenerate` sets one flag on the MLC engine (`@mlc-ai/web-llm/lib/index.js:12524`). The stream path clears the flag when it starts (`:12304`). The path with no stream reads the flag first (`:12574`), finds it set, stops, and returns an empty message with `finish_reason: "abort"`. It never reaches `_generate`, which is the only place that clears the flag for that path (`:12261`). The provider maps that to finish `other` (`@browser-ai/web-llm` `dist/index.mjs:1742`). The router treats only `error` and `interrupted` as a failed finish, so the empty answer goes to the caller as a success. So after any aborted or cancelled WebLLM stream, every call with no stream on that engine returns empty until a stream runs. Read in the code, not run on an older build: the flag is MLC's own, so a caller abort of a running stream had this result before the fixes, and b9da4b1 gave it to a plain consumer cancel, which now sends the same interrupt. Not fixed in round two. Fixed later: see R2.

### C. An abort during a model load

**VERIFY-DONE: (C) abort during a transformers.js load. The caller's promise rejected 1 ms after `abort()` with the signal's reason. A second call on the same model was served by the one load, with 1 download of the model file.

Scenario `abort-load` of `playwright/tests/local-load.pwtest.ts`, new profile, SmolLM2-360M on wasm (`model_quantized.onnx`, 363,115,149 bytes), 1 run. The page recorded when `abort()` ran: 2002 ms after the start of the call. The call rejected at 2003 ms with `AbortError` ("signal is aborted without reason"), and the rejection was the signal's own reason. The second call started at 2003 ms, while the file downloaded. The file's body ended at 316.0 s. The second call returned at 320.2 s. A third call took 1.8 s. Over the whole page the model file had 1 `Range: bytes=0-0` request and 1 full request, both during the aborted call, with redirect legs not counted. So the load went on after the abort and the next call did not start a second one. Both later calls answered "Soli." to "What is the capital of France? Answer in one word.". That is the `q8` build: see D.

WebLLM was not run. The fix e4d6349 is in the transformers.js adapter only.

### D. The dtype search

**VERIFY-DONE: (D) a build that gives sane text was found for all three entries on both device kinds (6 of 6 pairs). The catalog now names them. One catalog test pins the old values and fails: see the end of this section.

The pass rule, fixed before the first try and the same for every try. Three questions at temperature 0 with 12 output tokens at most: "What is the capital of France? Answer in one word." (expects "paris"), "What color is the sky on a clear day? Answer in one word." ("blue") and "What is the opposite of hot? Answer in one word." ("cold"). A build passes when every answer holds its expected word, in any letter case. The rule is the `FACTS` list of `playwright/tests/local-load.pwtest.ts`, and the `dtype` scenario asserts it. It was checked once on a build known to be good: WebLLM SmolLM2-360M answered "Paris", "Blue" and "Cold." (scenario `facts` of `playwright/tests/local-shared.pwtest.ts`).

How a try ran. The `dtype` field of the entry was set for the try, the bundle was built from it, and the `dtype` scenario ran in Chrome with one kept profile for each repository (switch `LOCAL_LOAD_WARM`). The file that loaded is known from the request or, when the profile had the file, from the `Cache.match` call of the page. In every try it was the file the dtype names. Sizes are from the Hub tree API (`/api/models/onnx-community/<repo>/tree/main/onnx`): the `.onnx` file plus its external data files. The tries went from the smallest download up and stopped at the first pass. "Second call" is the time of "Name one colour." with the model loaded, 12 tokens at most. In each repository `model_int8.onnx` and `model_quantized.onnx` (the `q8` file) have the same hash, so `int8` was not tried.

| Entry | Device | dtype | Bytes | Result | Answers | Second call |
| --- | --- | --- | --- | --- | --- | --- |
| SmolLM2-360M | webgpu | `q4f16` | 272,353,302 | 0 of 3 | all empty, 0 output tokens | 0.4 s |
| SmolLM2-360M | webgpu | `q8` | 363,115,149 | 2 of 3 | "Soln", "Blue", "colder" | 2.3 s |
| SmolLM2-360M | webgpu | `uint8` | 363,115,262 | 3 of 3 | "Paris", "Blue", "Cold" | 2.2 s |
| SmolLM2-360M | webgpu | `bnb4` | 366,836,866 | 3 of 3 | "Paris", "Blue.", "Cold." | 2.8 s |
| SmolLM2-360M | webgpu | `q4` | 386,495,938 | 3 of 3 | "Paris", "The sky is a deep shade of blue.", "The opposite of hot is cold." | 0.2 s |
| SmolLM2-360M | webgpu | `fp16` | 724,518,205 | 0 of 3 | all empty | 0.6 s |
| SmolLM2-360M | wasm | `q4f16` | 272,353,302 | load failed | "Can't create a session", `GetIndexFromName` in `SimplifiedLayerNormFusion` | none |
| SmolLM2-360M | wasm | `q8` | 363,115,149 | 2 of 3 | "Soli.", "Blue", "cold" | 5.0 s |
| SmolLM2-360M | wasm | `uint8` | 363,115,262 | 3 of 3 | "Paris", "Blue", "Cold." | 4.7 s |
| SmolLM2-360M | wasm | `q4` | 386,495,938 | 3 of 3 | as `q4` on webgpu | 5.5 s |
| Llama-3.2-1B | webgpu | `q4f16` | 1,089,755,422 | 3 of 3 | "Paris", "Blue", "Cold" | 0.2 s |
| Llama-3.2-1B | wasm | `q4f16` | 1,089,755,422 | 3 of 3 | "Paris", "Blue", "Cold" | 10.0 s |
| Qwen2.5-1.5B | webgpu | `q4f16` | 1,221,878,940 | 0 of 3 | "!", 12 "!", "hot" with 11 "!" | 0.6 s |
| Qwen2.5-1.5B | webgpu | `q8` | 1,578,954,293 | 1 of 3 | "Paris" and more text, "Clear.", "Hotter" | 7.5 s |
| Qwen2.5-1.5B | webgpu | `uint8` | 1,578,954,395 | 3 of 3 | "Paris" and more text, "blue.", "Cold." | 7.5 s |
| Qwen2.5-1.5B | webgpu | `q4` | 1,787,566,590 | load failed | "Can't create a session", `std::bad_alloc` | none |
| Qwen2.5-1.5B | wasm | `q4f16` | 1,221,878,940 | load failed | "Can't create a session", `std::bad_alloc` | none |
| Qwen2.5-1.5B | wasm | `q8` | 1,578,954,293 | 3 of 3 | "France has a capital city called Paris.", "The answer to this question is "blue".", "Cold" | 20.0 s |
| Qwen2.5-1.5B | wasm | `q4` | 1,787,566,590 | load failed | "Can't create a session", `std::bad_alloc` | none |

Every row is 1 run. Every webgpu row made 1 `requestDevice` call. The webgpu rows that loaded made 22 to 49 shader modules.

Tries past the first pass. On SmolLM2-360M `uint8` was the first pass on both device kinds. `bnb4`, `q4` and `fp16` on webgpu and `q4` on wasm were tried after it, to find a faster build: on webgpu `uint8` takes 2.2 s for a short answer and `q4` takes 0.2 s. On Qwen2.5-1.5B `q4` was tried on both device kinds for the same reason and does not load.

What the catalog holds now (`src/adapters/transformers-js-catalog.json`):

| Entry | webgpu | wasm | `sizeMB` |
| --- | --- | --- | --- |
| SmolLM2-360M | `q4` (386,495,938 bytes), was `q4f16` | `uint8` (363,115,262 bytes), was `q8` | 369, was 260 |
| Llama-3.2-1B | `q4f16` (1,089,755,422 bytes), unchanged | `q4f16` (same file), was `q8` | 1039, unchanged |
| Qwen2.5-1.5B | `uint8` (1,578,954,395 bytes), was `q4f16` | `q8` (1,578,954,293 bytes), unchanged | 1506, was 1165 |

`sizeMB` is the bytes of the webgpu build divided by 1,048,576, as before. `vramMB`, `peakMemoryMB` and `kvBytesPerCtxToken` were not changed in round two. They described the `q4f16` build then, so for SmolLM2-360M and Qwen2.5-1.5B they were too low. Changed later: see R1.

What the search shows and does not show.

- The broken builds are broken, not weak. The same model gives right answers from another build of the same repository. On this GPU both builds with 16-bit floats fail on SmolLM2-360M (`q4f16` and `fp16`), and `q4f16` fails on Qwen2.5-1.5B. `fp16` was not tried on Qwen2.5-1.5B. On Llama-3.2-1B `q4f16` is right on both device kinds.
- `q8` is a weaker build than `uint8` on SmolLM2-360M (2 of 3 on both device kinds, the capital of France is "Soli." or "Soln"). On Qwen2.5-1.5B `q8` passes on wasm and fails on webgpu (1 of 3) from the same file.
- Qwen2.5-1.5B on webgpu has no fast build that works. `uint8` is right and slow: 7.5 s for a short answer, against 0.6 s for the broken `q4f16`. `bnb4` (1,705,680,982 bytes), `fp16` (3,105,275,452 bytes) and `fp32` (6,209,469,491 bytes) were not tried. `bnb4` was as slow as `uint8` on SmolLM2-360M.
- Llama-3.2-1B on wasm: `q8` was not run again under the fixed rule, because `q4f16` came first by size and passed. Round one saw `q8` answer 0 of 3 other prompts.
- A dtype that does not load is worse than a dtype that answers badly: the failed load turns the engine off for the page (T6). Four of the tries ended that way.
- All of this is one machine (Apple M1 Pro, Chrome 158). A build that is right here was not run on another GPU.

The failing test. `tests/transformers-engine.test.ts:622` ("every catalog entry names the 4-bit build for a GPU and the 8-bit build without one") pins `{ webgpu: q4f16, wasm: q8 }` for all three entries. With the new catalog it fails: `bun test tests/` gives 1079 pass and 1 fail of 1080. That test is outside this lane's allowlist and was not changed. The comment above it says that `model_q4f16.onnx` and `model_quantized.onnx` exist in all three repositories, which is true and is not the question: two of the three `q4f16` builds give wrong text.

**VERIFY-DONE: `tests/transformers-engine.test.ts` expects the pairs of the table above, and `bun test tests/` passes: 1081 pass, 0 fail. See R1.

### E. Two models on one Worker that the caller supplies

A caller reaches both cases with the public option `localWorkers` (`src/index.ts:229`): one Worker per engine, given to every model of that engine. The fixture page has no Worker script. The spec builds none either: the run gives it a built script (switch `LOCAL_SHARED_WORKER`) that runs the worker handler of the provider package, and the page loads it as a module Worker. Scenario `worker-two` of `playwright/tests/local-shared.pwtest.ts`. Two routers on one page, one pinned to SmolLM2-360M and one to Llama-3.2-1B, both with the same Worker. Every call is the seven-days prompt at temperature 0 with 40 output tokens. Every call races a clock: 40 minutes for the first call on each model, which carries the load, and 120 s for the others. The clock does not stop the call.

**VERIFY-DONE: (E1) WebLLM, reproduced in 2 of 2 runs. After a second model loaded on the shared Worker, a call on the first model never ended, and neither did the two calls after it (3 of 3 calls in each run, limit 120 s each).

**VERIFY-DONE: (E2) transformers.js, reproduced in 2 of 2 runs. After a second model loaded on the shared Worker, a call on the first model returned the second model's text with no error (2 of 2 calls in each run).

(E1) WebLLM, run 2 (the models came from the Cache API). SmolLM2-360M loaded and answered twice with its own 116 characters (1.3 s and 0.4 s). Llama-3.2-1B loaded in 52.3 s and answered twice with its own 122 characters (0.4 s the second time). The next call, on SmolLM2-360M, did not end in 120 s. The call after it, on Llama-3.2-1B, did not end in 120 s either, though the same call had taken 0.4 s before. A last call on SmolLM2-360M did not end. The page logged "WebWorkerMLCEngine expects model is loaded in WebWorkerMLCEngineHandler, but it is not" and "Reloading engine in WebWorkerMLCEngineHandler". The cause, read in the code: each model instance makes its own `WebWorkerMLCEngine` on the one Worker (`@browser-ai/web-llm` `dist/index.mjs:1528`), and its constructor assigns `worker.onmessage` (`@mlc-ai/web-llm/lib/index.js:13408`). So the second model's engine takes the Worker's only listener, and no answer reaches the first model's engine again. The later calls on the second model do not end because of the one queue per engine (69392ad): they wait behind the call that never ends. There is no timeout in the queue. So one call on the first model turns WebLLM off for the page.

(E1), run 1, not a result. The download of the second model failed after 430 s ("Failed to initialize WebLLM engine: Unknown error", one shard was asked for twice). The next call started the load again and did not end in 120 s. Every call after it waited behind that one. That run shows the queue with no timeout, and nothing about the listener.

(E2) transformers.js on webgpu, with SmolLM2-360M `uint8` and Llama-3.2-1B `q4f16`. The catalog named `uint8` for SmolLM2-360M on webgpu at the time of the first run. It names `q4` now, and the second run set `uint8` again for the run only. The numbers are the first run's. SmolLM2-360M answered "Mon, Tue, Wed, Thu, Fri, Sat, Sun" twice (33 characters, 3.9 s the second time). Llama-3.2-1B loaded in 4.9 s from the Cache API and answered with its own 131 characters ("Here's the list of the seven days of the week, separated by ...", 0.8 s the second time). The next call, on SmolLM2-360M, returned those same 131 characters in 0.84 s. A call on Llama-3.2-1B returned them too. A last call on SmolLM2-360M returned them again, in 0.84 s. Finish `stop`, no error. The cause, read in the code: the worker handler holds one model. Its `load` clears the model it had and takes the new one (`@browser-ai/transformers-js` `dist/index.mjs:3121` to `:3123`). The first model's instance still has `workerReady` set, so it sends its `generate` message with no load, and the Worker runs the model it holds. So the router reports the first model and the caller gets the second model's answer.

The scenario asserts both results now: every call ends, and each model answers with its own text after the other one loaded. The first runs had no such assertion and exited 0 with the defect present. With the assertion, a third WebLLM run and a second transformers.js run both failed, as they must: "first-model-after-second: NOT ENDED after 120000 ms" (the second model loaded in 3.0 s from the Cache API in that run) and "the first model answered with other text" (131 characters in 0.94 s, twice). One more transformers.js run, with `q4` for SmolLM2-360M, was stopped after 23 minutes: the first load in the Worker had not ended, and the file was not in the profile. That run shows nothing. A slow download in a Worker was not looked into.

Both defects need a caller that passes a Worker and uses two models of one engine on one page. Read in the code, not run: a router with no pin does that by itself when it fails over from one model of an engine to the next. Both are fixed later: see R3.

### F. Why the call that met the failed load did not go on to WebLLM

Read in the code, no browser. The cause is the candidate list, not ranking.

- A call takes its candidate list once, at its start (`src/router.ts:69`, and `src/streaming.ts:43` for a stream). The loop then walks that list (`src/router.ts:88`) and never asks again.
- `pickCandidates` returns the entries that are available now, if there is at least one (`src/router.ts:151` and `:152`). The entries that are only loadable are a fallback. They are used only when the first list is empty (`src/router.ts:162`).
- A transformers.js entry is available with no cache (`src/adapters/transformers-js.ts:319`, `isEntryAvailable` is `canLoad`). A WebLLM entry is available only when it is in `cachedModels` (`src/adapters/webllm.ts:169` to `:172`). The router of that check was told that no WebLLM model is cached.
- So the first call's list held the three transformers.js entries and no WebLLM entry. The first one met the load failure, the other two met the engine mark, the list was at its end, and the call rejected with `RouterError`.
- At the start of the second call the engine mark made `canLoad` false for every transformers.js entry (`src/adapters/transformers-js.ts:277`). The available list was empty, so the fallback at `:162` gave the loadable WebLLM entries, and WebLLM served.
- Ranking has no part in it. An uncached local entry is tier 4 on both engines (`src/pipeline/ranking.ts:125`). The WebLLM entries were not ranked below the transformers.js ones. They were not in the list.

So a call fails over only inside the list it took at its start. An entry that becomes the best choice during the call, because the engine before it went off, is reached by the next call only.

## Round three: the fixes for what round two found

### R1. The catalog test and the memory fields

`tests/transformers-engine.test.ts` now expects the pairs of the table in D. A second test pins the memory fields.

The memory fields of each entry now describe the larger of its two builds. The rule is the one of `scripts/refresh-local-catalogs.ts` (deleted later, the rule now lives in `scripts/local-memory-rule.ts`), applied by hand to the bytes in D. The script was not run.

- `sizeMB` = round(bytes / 1,048,576)
- `vramMB` = round(`sizeMB` * 1.1)
- `peakMemoryMB` = `sizeMB` + round(`sizeMB` * 1.8) + round(`kvBytesPerCtxToken` * 4096 / 1,048,576) + 200

| Entry | Larger build | Bytes | `sizeMB` | `vramMB` | Activations | Key-value cache | `peakMemoryMB` |
| --- | --- | --- | --- | --- | --- | --- | --- |
| SmolLM2-360M | `q4` (webgpu), not `uint8` (363,115,262) | 386,495,938 | 368.59, so 369 | 405.9, so 406 (was 286) | 664.2, so 664 | 40960 * 4096 / 1,048,576 = 160 | 369 + 664 + 160 + 200 = 1393 (was 1088) |
| Llama-3.2-1B | `q4f16` (both) | 1,089,755,422 | 1039.27, so 1039 | 1142.9, so 1143 (unchanged) | 1870.2, so 1870 | 32768 * 4096 / 1,048,576 = 128 | 1039 + 1870 + 128 + 200 = 3237 (unchanged) |
| Qwen2.5-1.5B | `uint8` (webgpu), not `q8` (1,578,954,293) | 1,578,954,395 | 1505.81, so 1506 | 1656.6, so 1657 (was 1282) | 2710.8, so 2711 | 28672 * 4096 / 1,048,576 = 112 | 1506 + 2711 + 112 + 200 = 4529 (was 3574) |

`kvBytesPerCtxToken` does not depend on the build and was not changed. `typicalFirstTokenMs` follows `vramMB` by steps at 1000 and 2000, and no entry crossed a step. The figures are still extrapolated from file size. No browser measured them.

### R2. WebLLM answers again after an interrupted call

**VERIFY-DONE: (R2) after an aborted or cancelled WebLLM stream, a call with no stream answers in full. `abort-generate`: "apple" for both calls after the abort, 4 of 4 in 2 runs (round two: empty text, 2 of 2). `cancel`: "apple" for the short call after the cancel, 6 of 6 in 2 runs (round two: empty text, 4 of 4).

The remedy, chosen by reading the MLC source and the provider source.

- MLC writes its interrupt flag in four places (`@mlc-ai/web-llm/lib/index.js`). The constructor of the engine clears it (`:12021`). The start of a generation with no stream clears it (`:12261`). The start of a stream clears it (`:12304`). The interrupt call sets it (`:12524`). Nothing else writes it: not the reset of the chat, not the unload.
- So MLC has no public call that only clears the flag. Candidate (a) of the brief exists in one form only: a stream. The start of a stream is the one thing a caller can reach that clears a set flag.
- Candidate (b) does not exist. Every interrupt goes through the one call that sets the flag, and no path of MLC resets it after an interrupted call. An aborted call with no stream leaves the flag set too (`:12261` clears, `:12267` reads, nothing clears after).
- MLC does not read the `signal` field that the provider passes with a request. The only use of the caller's signal is the provider's own listener, which makes the interrupt call (`@browser-ai/web-llm` `dist/index.mjs:1677`, `:1844`).
- Serving every call with no stream from a stream also avoids the read at `:12574`. It was not chosen: it replaces the provider's handling of tool calls and usage for every call, to cure a state that exists only after an interrupt.

What the adapter does now (`clearedAfterInterrupt` in `src/adapters/webllm.ts`).

1. After a call whose signal is aborted when the call is over, it runs one stream of one token with no signal and reads it to its end. The trigger is the state of the signal and not the finish reason: with a Worker the interrupt is a message, and it can land after a generation that ended in full.
2. The clearing stream runs before the call settles, or before its stream closes. That is inside the call's turn of the engine queue, so no other call can meet the set flag.
3. A model that has not loaded has no engine and no flag, so nothing is cleared there. Without this rule the clearing stream started a second load after a load that failed for a caller that had left (found by review of the first version, fixed in 1944e2f).
4. If a call with no stream still comes back with raw finish `abort` while its own signal is not aborted, the adapter tries once more to clear the flag and throws a `FailedFinishError` with the dropped result. The router then fails over. The empty answer is never returned, and the call is not retried.

Tests: `tests/webllm-engine.test.ts`, 11 tests for this rule. The fake models the flag as the source has it: the path with no stream reads the flag before the place that clears it, the stream clears it first, and the abort listener only sets it. One test shows that the fake has the defect with no wrapper. Red first with the wrapper turned off: 8 of the 10 tests of the first version failed.

Seen in Chrome 158 headless, 2 runs of each scenario, SmolLM2-360M from the Cache API, 0 requests. The bundle of run 1 was built from the tree of 7558462. The bundle of run 2 was built from the tree of 257afa7.

- `abort-generate`. The call before the abort returned "apple" in 61 ms and 64 ms. The aborted stream ended 102 ms and 104 ms after its start with "Sure," and finish `other`. In round two it ended after 76 ms, so the clearing stream costs about 30 ms here. The two calls after the abort returned "apple" in 53 ms to 59 ms with finish `stop` (4 of 4). Round two: empty text in 0 ms (2 of 2). The stream after them returned its 188 characters, and the call after that stream returned "apple".
- `cancel`, output limit 600 tokens. A stream was cancelled after 5 text parts, 108 ms to 162 ms after its start. The short call right after the cancel returned "apple" in 94 ms to 101 ms (6 of 6). Round two: empty text in 7 ms to 11 ms. The same call with no cancel before it took 54 ms to 64 ms, so that call waits about 40 ms for the clearing stream. No 10 ms timer ran late in any watch. The scenario asserts the text of these calls now.
- `abort`, 1 run, as a check that the queue rules still hold. The call that was not aborted returned its 188 characters in 6 of 6 pairs. The aborted waiting call rejected with `AbortError` in 3 of 3.
- `abort-generate` on transformers.js, 1 run, wasm: "Apple" for every call (3 of 3), as in round two. This run downloaded a model file that the machine already had: see R4.

The red runs are the round-two runs of the same two scenarios. `src/` did not change between those runs and this fix, except the catalog file.

Not seen in a browser: rule 4. It needs a clearing stream that fails, and none failed. It is covered by two unit tests only. Also not seen: the fix with a Worker. Every run of R2 had the engine on the main thread. The interrupt that lands after a generation has ended is a Worker case, and it rests on one unit test.

### R3. A Worker from the caller runs one model

**VERIFY-DONE: (R3) with one Worker for the engine, the first model keeps its own answers after an attempt on a second model, and every call ends. WebLLM: 116 characters in 8 of 8 calls on the first model, the second model refused in 0 ms to 9 ms (6 of 6), 2 runs. transformers.js: 161 characters in 8 of 8 calls, the second model refused in 0 ms to 1 ms (6 of 6), 2 runs. No run sent a request.

The rule was decided before this work. With a Worker, an engine serves one model per page.

- `createWorkerOwners` in `src/adapters/serial-model.ts` is the one mechanism, and both adapters use it. It records which model holds each Worker.
- The first model whose load starts on a Worker holds it until the page reloads.
- A call on any other model of that engine rejects with `LocalWorkerHeldError` (`src/errors.ts`, exported from `src/index.ts`). The check runs on arrival and again when the call's turn comes, before the provider is asked. So nothing loads and nothing is downloaded, and the router moves to the next candidate.
- `canLoadEntry` and `isEntryAvailable` answer false for every other model of the engine while a Worker is held.
- WebLLM: if the holder's load fails, the Worker is free again. To see a load as a load, the adapter runs the load step itself before the first call on a model, as the transformers.js adapter does since T6. It does that only with a Worker.
- transformers.js: a failed load does not free the Worker. It marks the engine unusable (T6), which refuses every model anyway. The same model on the other device kind is a second load, so it is refused too.
- With no Worker nothing is held and nothing is refused. The WebLLM adapter runs no load step of its own there.

`webllmAdapter` is now built by `createWebllmAdapter(createModel?)`, like the transformers.js adapter, so a test gets a fresh adapter around a fake provider model.

Tests: 8 for WebLLM in `tests/webllm-engine.test.ts` and 9 for transformers.js in `tests/transformers-engine.test.ts`. They cover: the other models read as not available, a direct attempt fails at once with no load (both call paths), the refusal on arrival while the holder's call runs, two first calls at once, the release after a failed WebLLM load, no release after a failed generation, a call that aborts before its load takes no Worker, and no change with no Worker. Red first with the mechanism turned off: 13 of 54 tests of the two files failed.

Seen in Chrome 158 headless, scenario `worker-two` of `playwright/tests/local-shared.pwtest.ts`, with the Worker scripts of round two. The scenario asserts the new rule: every call on the first model ends with the first model's own text, every attempt on the second model fails in under 1 s with the error that names the holder, and no request names the second model's repository.

- WebLLM, 2 runs, SmolLM2-360M then Llama-3.2-1B. The first model answered with its own 116 characters in all 4 calls of each run: 1.5 s and 1.6 s for the call that loads, then 0.45 s to 0.54 s. The 3 attempts on the second model failed in 9 ms for the first and 0 ms to 1 ms for the other two. The error was `RouterError` with cause `LocalWorkerHeldError`, and its `detail` named the holder. 0 requests on the page. That count shows little here: the profile holds the second model in the Cache API, so a load of it sends no request either. What shows that nothing loaded is the time of the refusal, the error, and the load counts of the unit tests. Round two: the call on the first model after the second did not end in 120 s (3 of 3 calls).
- transformers.js on webgpu, 2 runs, SmolLM2-360M `q4` then Llama-3.2-1B. The first model answered with its own 161 characters in all 4 calls of each run: 3.5 s and 3.9 s for the call that loads, then 1.37 s to 1.55 s. The 3 attempts on the second model failed in 0 ms to 1 ms with the same error. 0 requests on the page. This profile does not hold the second model, so here the count does show that nothing was downloaded. Round two: the first model returned the second model's 131 characters (2 of 2 calls).
- WebLLM, a failed load gives the Worker back, 1 run, new scenario `worker-release`. A router pinned to Qwen2.5-1.5B went first. The network guard of the spec refused its first file (1 request). Its load failed after 140 ms with the provider's error ("Failed to initialize WebLLM engine"). SmolLM2-360M then loaded on the same Worker in 1.3 s and answered with its 116 characters in 3 of 3 calls. A second attempt on Qwen2.5-1.5B failed in 8 ms with `LocalWorkerHeldError`, held by SmolLM2-360M.

The red runs are the round-two runs of `worker-two`, which failed on both engines with the assertion of that time.

Limits and assumptions.

- Availability has no place for a reason. `canLoadEntry` returns true or false (`src/adapters/types.ts`, outside this lane's allowlist). The reason is the message of `LocalWorkerHeldError`: "the 'webllm' Worker is held by model X until the page reloads". A caller reads it in `RouterError.detail`.
- Availability is asked per entry, with no Worker, so it answers for the page and not for one router. A router with no Worker, on a page where another router's Worker is held, sees the other models of that engine as not available, though it could load them. Two routers with two Workers for one engine each see the other's holder as available, and an attempt on it is refused.
- Background downloads. `pickPrepTargets` (`src/prep-targets.ts`) filters on memory and does not ask `canLoadEntry`, so a model that the rule keeps out can still be picked as a prep target. Read in the code, not run: the prep loader calls `doGenerate` on the adapter's model, so the pick is refused at once and downloads nothing. To keep it out of the target list, `pickPrepTargets` has to ask `canLoadEntry`. That file is outside this lane's allowlist and was not changed. It is the same change as ai-router-40f.
- With a Worker and prep on, the model that holds the Worker is the one whose load starts first. If a prep load of a large model starts before the first call, that model holds the Worker, and a call on a cached small model is refused while the large one downloads. Read in the code, not run.
- A refused attempt is a failed attempt, so health marks that candidate for 30 s like any other. Not examined.
- The `candidates` signal recomputes on a health change and on a prep status change (`src/index.ts`, `health.onChange` and `prepare.status.subscribe`). A first load that succeeds on a Worker causes neither. So the signal can show the other models of the engine as available until the next such change, for example the first refused attempt. A call is not affected: it asks availability again at its start. Read in the code, not run.
- Not seen in a browser: `canLoadEntry` turning false (the spec gives its routers a fixed availability), and a failed transformers.js load on a Worker. Both are covered by unit tests only.

### R4. Test results of round three

- `bun test tests/`: 1109 pass, 0 fail, 71 files. Round two ended with 1079 pass and 1 fail of 1080.
- `bun run typecheck`, `bun run lint`: clean.
- `bunx vitest run tests/drift-referents.test.ts`: 39 passed.
- Chrome: 11 leased runs, all with exit 0. No active marker of owed verification is left in this report.
- One file was downloaded that the machine already had. The `abort-generate` run on transformers.js used the profile of the WebLLM runs, which did not hold `model_uint8.onnx` of SmolLM2-360M. The run fetched it: 1 `Range: bytes=0-0` request and 1 full request, 363,115,262 bytes, and the first call took 67.6 s. The profile of the dtype search already held that file. The other 10 runs sent no request that left localhost, except the 1 request that the guard refused in `worker-release`.
- The gate set (`bun run gates`) stops at its 7th row of 25, `e2e-freshness`: this worktree has no stamp of a full browser sweep. The 6 rows before it passed. Run one by one, these rows also passed: `check-red-arms`, `check-review-undone`, `check-lane-pending`, `check-mirrors`, `check-test-clones`, `check-type-laundering`, typecheck, test, build and `check-bundle`. The full sweep (`bash scripts/e2e-full.sh`) was not run.

## Round four: the review findings

A review of rounds one to three found five defects. This round fixes them. No browser ran in this round.

### V0. The engine failover test after the merge of `main`

`tests/transformers-engine.test.ts` failed after the merge: "after the first load fails, the second entry is refused with no load and the next provider serves". The cause is the `minLocalQuality` floor that `main` brought (default 0.5). The two transformers.js entries of the test have quality 0.26 and 0.147, and a cloud model is eligible. `diagnoseEligibility` returns `localFloor` for both, so neither was tried. The test is about an engine that fails, so its configuration now sets `minLocalQuality: 0`. Its assertions did not change. Commit 64b96c1.

### V1. One load step for both adapters

The load step was written twice, in `src/adapters/webllm.ts` and in `src/adapters/transformers-js.ts`, and the two copies differed. On WebLLM with a Worker, a caller that aborted during a load waited until the load ended. The call then ran a full generation of 25 tokens and a clearing stream, and returned a success.

`loadFirst` in `src/adapters/serial-model.ts` is now the one step. The engines differ in three named rules (`LoadRules`): what refuses a call, what a load claims, and what a failed load does. WebLLM gives the Worker back. transformers.js marks the engine, unless the load rejected with an abort error. Commit 5ad409a.

- A caller that aborts during a load is rejected at once with the signal's reason. The load goes on and keeps the turn.
- A call whose signal is aborted when the load ends never reaches the model. The same holds for a loaded model when the abort comes before the model is asked. That second check is new on both engines.
- An owner whose caller aborts during the load keeps the Worker.
- An abort never marks the transformers.js engine. A load that fails after its caller left marks it, and is not an unhandled rejection.
- WebLLM with no Worker runs the step too. Before, the provider package loaded the model inside its first call. It adds its abort listener only after the load, so that path had the same defect. The load call is the same one in the package: `createSessionWithProgress` and the first `doGenerate` both go through the package's one engine getter.

### V2. A Worker hold is a rule for the page

`canLoadEntry` answered for the page and an attempt answered for its own Worker. Router A gives Worker W1 and loads model X. For router B with no Worker, or with a free Worker W2, `canLoadEntry` answered `false` for model Y, and a direct attempt on Y loaded it.

The Worker was not passed to `canLoadEntry`. Its signature is `canLoadEntry(entry, av)` in `src/adapters/types.ts`. It is called from `src/availability.ts`, with the snapshot that `src/index.ts` builds. `AvailabilitySnapshot` is a public type with no Workers in it. All three files are outside the allowlist of this lane.

So the attempt follows the page rule too. In `createWorkerOwners` there is one holder for the engine. Once a Worker of the engine holds a model, every other model of the engine is refused with `LocalWorkerHeldError`, on every Worker and with none. `blocks` and `assertFree` read the same holder. transformers.js compares the build for the device, so the other build of the holder now reads as not loadable, as an attempt on it is refused. Commit 264071c.

The tests cover no Worker, another Worker and the same Worker on both engines. In each case `canLoadEntry` equals the outcome of the attempt.

### V3. A refusal is not a health failure

`LocalWorkerHeldError` and `LocalEngineUnusableError` marked the model unhealthy. Health is stored in `sessionStorage`, which survives the reload that frees the Worker or the engine. `isLocalRefusal` in `src/errors.ts` is the one predicate. `failedAttempt` in `src/router.ts` is the one record of a failed attempt for `doGenerate` and `doStream`, and it skips the mark for a refusal. The attempt stays in `RouterError.attempts`, in `RouterError.detail` and in the `'attempt'` event. Tests: `tests/local-refusal.test.ts`. Commit b60eeba.

### V4. The error of a failed call names the floor

When the floor held back at least one local model for a call that fails, the message of the `RouterError` ends with the count and the floor: `ai-router: no-eligible-candidates (0 attempts); 1 local model held back by minLocalQuality 0.5`. The text before the ending is unchanged. With no local model held back, and for a pinned call, the whole message is unchanged. `routerFailure` builds it for both paths, and it does not need an event subscriber. `RouterError.heldBack` carries the two numbers. Commit df81b92.

### V5. Small items

- The clearing stream in `clearedAfterInterrupt` has a comment that says it has no timeout and why.
- New tests in `tests/webllm-engine.test.ts`: a `doStream` that rejects after an abort on a loaded model, and a provider stream that errors after an abort. In both the clearing stream ends before the caller sees the failure. Each test fails when the clearing step is taken out of the source.
- `CHANGELOG.md` has the Worker rule for the page, the refusal rule, the load step and the ending of the message.

### V6. Test results of round four

- `bun test tests/`: 1248 pass, 0 fail, 75 files. The round began with 1204 pass and 1 fail of 1205.
- `bun run typecheck`, `bun run lint`: clean.
- The gate set has 25 rows. Run one by one, 22 passed: `dedupe-check`, `biome-check`, `slop-check`, `no-cast`, `ci-skips`, `e2e-discovery`, `red-arms`, `hook-receipts`, `parked-items`, `review-undone`, `lane-pending`, `breakpoints`, `mirrors`, `test-clones`, `type-laundering`, `baseline-commits`, `temp-dirs`, `benchmarks-lock`, `type-check`, `test`, `build` and `check-bundle`.
- `e2e-freshness` failed: this worktree has no stamp of a full browser sweep, as in round three. No browser ran in this round.
- `mutation-score` failed: its baseline is from c303a6a and 14 files of its scope changed since. This round changed 4 of them: `src/adapters/serial-model.ts`, `src/errors.ts`, `src/router.ts` and `src/streaming.ts`. The others changed in earlier rounds or came with the merge of `main`. No mutation run was made in this round.
- `board-sync` was not run: it compares the snapshot with the `bd` database, and a lane does not write the board.
- Against the source of d072820, 14 of the 15 new tests of V1 fail. The one that passes pins a behavior that held: on transformers.js an owner whose caller aborts during the load keeps the Worker. Against the source of 5ad409a, 5 of the 7 new tests of V2 fail. The two that pass pin what a failed load releases.

**VERIFY-DONE: round four in a browser. All of (a), (b) and (c) was seen in 25 leased runs in Chrome 158 on the build of 8f26198, with 2 control runs on the tree before V1, and the numbers are in "Round four in a browser". (a) The first WebLLM call with no Worker made 1 `requestDevice` call and answered, and the 3 calls after it made 0, (b) a caller that aborted during a WebLLM download was rejected 0 ms after `abort()` and each of the 7 shards was requested once, (c) `worker-two` passed on both engines, and `worker-release` passed on WebLLM under the release rule and on transformers.js under the engine rule, which is a new check of this round with 1 run.

## Round four in a browser

Ran on 2026-12-04 in Google Chrome 158 headless (`channel: 'chrome'`, WebGPU adapter present, Apple M1 Pro), each run alone under the e2e lease. The bundle was built from 8f26198 with no change in `src/`. That build has the merge of `main` (the `minLocalQuality` floor, `belowFloor` on `control.current`) and the one load step of V1. 25 runs on that build, all with exit 0, and 2 control runs on an older build (see X2).

Exit 0 is not the measure. The `abort`, `streams`, `cancel` and `load` scenarios assert little or nothing. Each result below was read from the numbers of the run against the pass rule of rounds one to three, which was fixed before the run. Every row is 1 run.

### X0. The specs

No spec needed a change for the floor or for `belowFloor`. No router of `playwright/tests/local-shared.pwtest.ts` or `playwright/tests/local-load.pwtest.ts` has a cloud provider, and neither spec compares `control.current`.

Two changes were made, both in `playwright/tests/local-shared.pwtest.ts`, both because the owed checks had no scenario.

- New scenario `abort-load`, with the switch `LOCAL_SHARED_ABORT_MS`. The scenario of the same name in `playwright/tests/local-load.pwtest.ts` runs transformers.js only. A call starts on a model that has not loaded, and its caller aborts after the set time. A second call starts when the first one rejects, then a third. With `LOCAL_SHARED_WORKER` the engine runs in that Worker. The rule: the first call rejects with `AbortError`, the rejection is the reason of the caller's signal, and it comes less than 500 ms after `abort()`. The second and third call answer with the same text, and the second takes longer than the third. No shard or library file is requested twice. With no Worker the page makes 1 `requestDevice` call.
- `worker-release` now runs on transformers.js too. Before, the model that fails was a WebLLM model on both engines, so a run on transformers.js showed nothing. The failing model is now Qwen2.5-1.5B of the same engine, whose files the network guard refuses. The rule for transformers.js is the one of R3 and T6: the failed load does not free the Worker, it turns the engine off. So the first call fails with the load's own error, the 4 calls after it are refused with `LocalEngineUnusableError` in under 1 s each, and no request names the repository of the pinned model.

### X1. WebLLM with no Worker loads once and answers (item a of the marker line)

Scenario `load`, SmolLM2-360M from the Cache API, 0 requests. The page counts what every engine load must do: `requestDevice`, `WebAssembly.instantiate`, shader modules and `Cache.match` for a model file.

- Call 1 had 1, 2, 32 and 22 and took 0.77 s. The warm run of round one had 1, 2, 32 and 22 in 0.93 s. So the load step that the adapter now runs itself makes the same one load.
- Calls 2 to 4 had 0 of each and took 0.10 s, 0.10 s and 0.19 s.
- All four returned "One colour is Red.".

Scenario `abort-generate`, same model, 0 requests. The call before the abort returned "apple" in 55 ms. The aborted stream ended 97 ms after its start with "Sure," and finish `other`. The two calls after it returned "apple" in 54 ms each with finish `stop`. The stream after them returned its 188 characters, and the call after that stream returned "apple" in 56 ms. So 3 of 3 calls with no stream answered after the abort, as in R2.

### X2. An abort during a real WebLLM load (item b)

Scenario `abort-load` on webllm, SmolLM2-360M, engine on the main thread, three runs.

- Cold, a new empty profile, `abort()` set for 2 s. `abort()` ran at 2003 ms. The call rejected at 2003 ms with `AbortError` ("signal is aborted without reason"), and the rejection was the signal's own reason. At that moment the library file and 3 JSON files had been requested and no shard had. The 7 shards were requested 14 ms to 16.4 s after the abort, each once. The page sent 11 requests in total and none twice. The second call started at 2003 ms and returned "apple" 17.7 s later. The third call took 58 ms. Over the whole page: 1 `requestDevice`, 2 `WebAssembly.instantiate`, 32 shader modules. So the load went on after the caller left, the next call was served by that one load, and nothing was downloaded a second time.
- Warm, the profile of the WebLLM runs, `abort()` set for 100 ms, 0 requests. `abort()` ran at 217 ms, 117 ms late. The cause of the lateness was not measured. The call rejected at 217 ms. The second call returned "apple" in 0.54 s, and the 32 shader modules of the load were made during it. The third call took 56 ms. 1 `requestDevice` on the page.
- Warm with a Worker (`LOCAL_SHARED_WORKER`), `abort()` set for 100 ms, 0 requests. `abort()` ran at 101 ms and the call rejected at 102 ms. The second call returned "apple" in 0.72 s and the third in 55 ms. This is the case that V1 names.
- Control, a bundle built from the source of d072820, which is the tree before V1, served with `LOCAL_SHARED_BUNDLE`. Both warm runs again, 0 requests. With no Worker `abort()` ran at 215 ms, and the aborted call returned "apple" as a success after 759 ms. With a Worker `abort()` ran at 101 ms, and the aborted call returned "apple" as a success after 879 ms. So before V1 the abort was ignored on both paths, and the rule of the scenario fails there on its first assertion. Control mode asserts nothing, so this was read from the numbers.

Not run: a cold load in a Worker. It needs a second download of the same model.

Deviation from the brief of this round: the cold run used a new empty profile and not a copy of a kept profile with one model cleared. The download is the same one model. The transformers.js run of Y3 did the same.

### X3. `worker-two` and `worker-release` (item c)

Scenario `worker-two`, one run per engine, 0 requests on each page. On WebLLM that count shows little, as R3 says: the profile holds the second model, so a load of it sends no request either. The time of the refusal and the error are the evidence there.

- WebLLM, SmolLM2-360M then Llama-3.2-1B. The first model answered with its own 116 characters in 4 of 4 calls: 1.22 s for the call that loads, then 0.35 s to 0.40 s. The 3 attempts on the second model failed in 6 ms, 0 ms and 0 ms with `RouterError`, cause `LocalWorkerHeldError`, and the `detail` named the holder.
- transformers.js on webgpu, SmolLM2-360M `q4` then Llama-3.2-1B, on the profile of the dtype search for SmolLM2-360M, which does not hold the second model. The first model answered with its own 161 characters in 4 of 4 calls: 2.8 s for the call that loads, then 1.08 s to 1.21 s. The 3 attempts on the second model failed in 1 ms, 0 ms and 0 ms with the same error.

Scenario `worker-release`, one run per engine.

- WebLLM. The load of Qwen2.5-1.5B failed after 113 ms with the provider's error ("Failed to initialize WebLLM engine: Unknown error"). The guard refused its 1 request. SmolLM2-360M then loaded on the same Worker in 1.12 s and answered with its 116 characters in 3 of 3 calls. The second attempt on Qwen2.5-1.5B failed in 6 ms with `LocalWorkerHeldError`, held by SmolLM2-360M.
- transformers.js, new in this round. The guard refused the 2 requests of Qwen2.5-1.5B (`config.json` and `tokenizer_config.json`). Its load failed after 43 ms. The 4 calls after it, 3 on SmolLM2-360M and 1 on Qwen2.5-1.5B, each failed in 0 ms with `RouterError`, cause `LocalEngineUnusableError`. No request named the repository of SmolLM2-360M. That count shows little, because the profile holds that model. The time of the refusal and the error are the evidence. So a failed transformers.js load on a Worker turns the engine off for the page. R3 listed this as covered by unit tests only. This arm has no red run: a build without the engine mark was not made.

Seen beside that check: the error of the failed load in the Worker is a plain `Error` with the message "Cannot read properties of undefined (reading 'tokenizer_class')". It does not say that two files were refused. With no Worker the same kind of failure gives the provider's load error with the HTTP cause (see Y4). Not examined further.

### Y. The regression pass on the same build

The load step of both adapters changed, so the earlier checks ran again, smallest models only. transformers.js on wasm is the `uint8` build now. Round two ran `q8` there, so its baseline text differs: "Count from 1 to 20" gives 69 characters, not 113.

| Check | Engine | Result | Numbers |
| --- | --- | --- | --- |
| Y1 `abort` | webllm | pass | the call that was not aborted returned the 188 characters of the baseline in 6 of 6 pairs, in 0.74 s to 1.05 s. The aborted waiting call rejected with `AbortError` in 3 of 3, 45 ms to 52 ms after its start |
| Y1 `abort` | transformers.js, wasm | pass | 6 of 6 returned the 69 characters of the baseline, in 20.4 s to 23.2 s. The aborted waiting call rejected with `AbortError` in 3 of 3 |
| Y1 `streams` | webllm | pass | 6 of 6 streams with the baseline text. The second stream gave its first text 46 ms to 84 ms after the first ended (3 of 3 pairs). Alone: 0.05 s |
| Y1 `streams` | transformers.js, wasm | pass | 6 of 6 streams with the baseline text. The second stream gave its first text 1.5 s after the first ended (3 of 3 pairs). Alone: 1.5 s to 1.6 s |
| Y2 `cancel` | webllm | pass | cancelled 99 ms to 156 ms after the start. The short call after the cancel returned "apple" in 101 ms to 102 ms (3 of 3). No 10 ms timer ran more than 20 ms late |
| Y2 `cancel` | transformers.js, wasm | pass | cancelled 2.7 s after the start. One timer ran late after the cancel, by 281 ms to 285 ms (3 of 3), then none for 3 s. The short call after the cancel returned "Apple" in 1.46 s to 1.53 s, against 1.20 s to 1.23 s idle (3 of 3) |
| Y2 `abort-generate` | webllm | pass | see X1 |
| Y2 `abort-generate` | transformers.js, wasm | pass | "Apple" for 3 of 3 calls with no stream after the abort, in 1.22 s to 1.23 s |
| Y3 `abort-load` | webllm | pass | see X2 |
| Y3 `abort-load` | transformers.js, wasm | pass | see below |
| Y4 `engine-off` | transformers.js | pass | see below |
| Y5 `worker-two`, `worker-release` | both | pass | see X3 |
| Y6 `dtype` | transformers.js | pass, 6 of 6 | see below |
| Y7 `load` | webllm | pass | see X1 |
| Y7 `load` | transformers.js, wasm | pass | call 1 asked the Cache API for model files 9 times and took 6.6 s. Calls 2 to 4 asked 0 times. Four equal answers, 0 requests |

Y1, the aborted running call. On WebLLM it ended with 5 characters and finish `other`. On transformers.js it ended with 3 characters and finish `stop`, with no error, as in rounds one and two.

Y2, WebLLM `cancel`. Output limit 600 tokens. A full stream took 7.8 s and 7.9 s (2635 characters).

Y2, transformers.js `cancel`. Output limit 300 tokens. A full stream took 84.5 s and 83.8 s. So the cancelled generation still ends about 0.3 s after the cancel.

Y3, transformers.js. Scenario `abort-load` of `playwright/tests/local-load.pwtest.ts`, a new empty profile, SmolLM2-360M on wasm (`model_uint8.onnx`, 363,115,262 bytes). `abort()` ran at 2001 ms. The call rejected at 2002 ms with `AbortError`, and the rejection was the signal's own reason. The body of the file ended at 32.5 s. The second call returned "Paris" at 35.9 s and the third took 1.2 s. The model file had 1 `Range: bytes=0-0` request and 1 full request, both during the aborted call. This run also fetched the ONNX runtime: 15,258 bytes and 3,423,287 bytes.

Y4. Scenario `engine-off`, all three pages, on a copy of the profile of the WebLLM runs. A copy, because each page deletes the transformers.js cache of the profile.

- Garbage, pinned. The call failed after 0.75 s with the provider's load error ("Can't create a session. ERROR_CODE: 7"). A new router pinned to Llama-3.2-1B failed in 1 ms with `LocalEngineUnusableError` and sent 0 requests. A new router with no pin was served by WebLLM SmolLM2-360M in 0.98 s. `candidates` showed 3 of 3 transformers.js entries as not available on the same router and on two new routers.
- Missing repository, pinned. huggingface.co answered 401 twice. The call failed after 0.15 s. The next attempt failed in 0 ms with the engine error and 0 requests. WebLLM served in 0.76 s.
- Garbage, no pin, a router that knew no cached WebLLM model. The first call made 3 attempts: Qwen2.5-1.5B with the load error after 0.81 s, then Llama-3.2-1B and SmolLM2-360M with the engine error within 1 ms. It rejected with `RouterError`. The second call made no transformers.js attempt. The guard refused the first file of two larger WebLLM models, and WebLLM Llama-3.2-1B then served from the Cache API in 2.6 s. In round one the profile did not hold that model, and SmolLM2-360M served.
- On all three pages: 0 requests named another transformers.js repository, and 0 requests to an `onnx-community` repository followed the first failure.

Y6. Scenario `dtype` with `LOCAL_LOAD_WARM`, each entry from the profile that holds its files, 0 requests in all six runs. The file that loaded is known from the `Cache.match` calls of the page. In every run it was the file the catalog names. The pass rule is the `FACTS` list.

| Entry | Device | dtype | Result | Answers | First call | Second call |
| --- | --- | --- | --- | --- | --- | --- |
| SmolLM2-360M | webgpu | `q4` | 3 of 3 | "Paris", "The sky is a deep shade of blue.", "The opposite of hot is cold." | 1.8 s | 0.2 s |
| SmolLM2-360M | wasm | `uint8` | 3 of 3 | "Paris", "Blue", "Cold." | 5.6 s | 3.9 s |
| Llama-3.2-1B | webgpu | `q4f16` | 3 of 3 | "Paris", "Blue", "Cold" | 3.1 s | 0.2 s |
| Llama-3.2-1B | wasm | `q4f16` | 3 of 3 | "Paris", "Blue", "Cold" | 14.1 s | 8.0 s |
| Qwen2.5-1.5B | webgpu | `uint8` | 3 of 3 | "Paris" and more text, "blue.", "Cold." | 12.7 s | 7.7 s |
| Qwen2.5-1.5B | wasm | `q8` | 3 of 3 | "France has a capital city called Paris.", "The answer to this question is "blue".", "Cold" and more text | 24.9 s | 19.7 s |

Each webgpu run made 1 `requestDevice` call and 22 to 47 shader modules. Each wasm run made 0. No entry was left out: the files of all six pairs were in a profile. The answers are the ones of the table in D.

### Z. Downloads, profiles and limits

- Two downloads, both for the abort checks: `model_uint8.onnx` of SmolLM2-360M (363,115,262 bytes) into a new profile, and the WebLLM model SmolLM2-360M (7 shards, 1 library file, 3 JSON files) into a second new profile. The WebLLM files take 206,904 KB in the Cache API directory of that profile. Their byte count on the network was not recorded. Kept profiles already held both models. They were fetched again on purpose, because an abort during a download needs a download. No other run fetched a model file.
- The `engine-off` run sent 44 requests, as the scenario does on every run. 36 went out: 32 to huggingface.co for the small files of Qwen2.5-1.5B and 4 to the jsDelivr CDN for the ONNX runtime, 11.0 MB of bodies in all. 4 were answered with garbage, 2 went to the repository that does not exist, and the guard refused 2.
- The other 22 runs on the build, and the 2 control runs, sent no request that left localhost, except the 3 requests that the guard refused in the two `worker-release` runs.
- Which profile served what. WebLLM: the profile of the WebLLM runs, which holds SmolLM2-360M and Llama-3.2-1B. transformers.js SmolLM2-360M on wasm and on webgpu, and `worker-two`: the profile of the dtype search for that model, which holds `uint8` and `q4`. Llama-3.2-1B and Qwen2.5-1.5B: the profile of the dtype search for each.
- The Worker scripts were built again from the installed provider packages.
- Not run: `interfere` and `facts` of `playwright/tests/local-shared.pwtest.ts`, and `playwright/tests/local-instance.pwtest.ts`. They were not in the brief of this round.
- Not run: the full sweep (`bash scripts/e2e-full.sh`). The `e2e-freshness` row of the gate set still has no stamp in this worktree.
- All of this is one machine and one run per row.

## Board changes owed

- New row (upstream): `@huggingface/transformers` 4.2.0 keeps its session chain rejected after one failed session, so no other transformers.js model loads until reload. The adapter now contains it (T6). Default: the engine stays off for the page after any load failure. Cost: medium, one failed download turns transformers.js off until reload. Condition: human (report upstream), then remove the mark when a version without the defect is the minimum.
- New row: an abort during a model load does not stop the load, on both engines. The provider's load step takes no signal. With T6 the transformers.js call now rejects when the load ends. WebLLM is unchanged. Default: the load runs to its end. Cost: low, a cancelled first call still pays the download. Condition: human (needs a load that can be cancelled upstream).
- Settled by R1 (0e71168), no row needed: the transformers.js memory fields described q4f16 while the entries named larger builds. Each entry now has the figures of its larger build.
- New row: `scripts/refresh-local-catalogs.ts` would write Phi-4-mini back and drop `dtype`. Default: nobody runs it. Cost: medium. Condition: the script is deleted (plan task T14).
- ai-router-3e3, settled: the per-call instance, the hidden cause (`RouterError.detail`), the later transformers.js attempts that each downloaded a model (T6), and the failing entry itself (T8). Still open: the single attempt, which needs the reporter's log, and the cause of the missing chunk, which is upstream.
- Settled, the browser run confirms it: on a shared instance an abort stops the wrong call (Task Q). The `abort` scenario of `playwright/tests/local-shared.pwtest.ts` shows the other call complete in 6 of 6 pairs on both engines.
- New row, from the browser run of T7: on webgpu the `q4f16` build of two entries generates wrong text and reports success. Qwen2.5-1.5B returns a row of "!" and SmolLM2-360M returns empty text, 2 of 2 runs each on an Apple M1 Pro. Llama-3.2-1B is right. Default: the entries keep `q4f16` on webgpu. Cost: high, the first transformers.js candidate answers with garbage and no failover happens. Condition: the `dtype` scenario of `playwright/tests/local-load.pwtest.ts` passes for both entries on webgpu.
- New row, from the same run: on wasm the `q8` build of Llama-3.2-1B loads and answers 0 of 3 prompts, and the `q8` build of Qwen2.5-1.5B answers 1 of 3 (1 run each). Default: the entries keep `q8` on wasm. Cost: medium. Condition: the `dtype` scenario passes for Llama-3.2-1B on wasm.
- New row, from check (4): the call that meets the failed load rejects, though a WebLLM model can load. The next call is served. Default: the caller retries. Cost: low to medium, one failed call per page. Condition: human (decide whether a call goes on to the entries that can load).
- New row, from check (3): a consumer cancel of a transformers.js stream does not stop the generation. It ran for 98 s more on wasm. Default: it runs to its end beside the next call. Cost: medium, CPU time and a slower next call (2.3 s to 2.7 s against 1.7 s). Condition: the `cancel` scenario of `playwright/tests/local-shared.pwtest.ts` shows no blocked main thread after the cancel.
- New row, from every transformers.js load: the ONNX runtime comes from the jsDelivr CDN at the first load, so a page that cannot reach that CDN gets a failed load and then the engine mark. Default: nothing changes. Cost: medium. Condition: human (decide whether to ship the runtime files).
- Settled by T7, no row needed: no dtype was passed to transformers.js.
- ai-router-40f: add that `tests/progressive.test.ts:276` pins the present behavior.

### From round two

- Fixed in 7558462 and 1944e2f, no row needed, from B2: on WebLLM every `doGenerate` after an aborted or cancelled stream returned empty text with no error. The adapter clears the engine's flag inside the call's turn. `abort-generate` on webllm returns "apple" for both calls after the abort (4 of 4). See R2.
- Fixed in 257afa7, no row needed, from E1: with a Worker from `localWorkers`, a second WebLLM model took the Worker's only message listener and a call on the first model never ended. A Worker now runs one model, and the second model is refused at once. In `worker-two` on webllm every call ends. See R3.
- Fixed in 257afa7, no row needed, from E2: with a Worker from `localWorkers`, a call on the first transformers.js model returned the second model's text. Same rule. In `worker-two` on transformers-js the first model returns its own text after the attempt on the second. See R3.
- New row, the cost of the fix for E1 and E2: with a Worker from `localWorkers`, an engine serves one model per page, so an upgrade from a small prepared model to a larger one of the same engine cannot happen in the same page. The larger model reads as not available and its prep load is refused at once. The other way round is the same: if the prep load of a large model starts first, a cached small model is refused while the large one downloads. Default: the behavior stays. Cost: medium for a caller that passes a Worker, the page keeps the first model until a reload. None for a caller with no Worker. Condition: human (decide whether a Worker per model, or a Worker that the adapter can end and start again, is worth building).
- ai-router-40f, add: `pickPrepTargets` also ignores the Worker rule, because it does not ask `canLoadEntry`. A model that the rule keeps out can be picked as a prep target. The pick is refused at once and downloads nothing. The one-line change of that row (ask `canLoadEntry`) covers this too.
- New row, from D: Qwen2.5-1.5B on webgpu has no fast build that works. The catalog names `uint8`, which is right and takes 7.5 s for a short answer. `q4f16` is fast and returns rows of "!". `q4` does not load. Default: the entry keeps `uint8` on webgpu. Cost: medium, the best transformers.js entry is slow on a GPU, and its ranking fields do not say so. Condition: human (try `bnb4` and `fp16`, or take the entry off webgpu).
- Fixed in 0e71168, no row needed, from D: the catalog test pinned the dtype pairs of T7 and failed against the catalog of round two. It expects the pairs of D now. `bun test tests/` passes.
- New row, from D: a dtype that does not load turns transformers.js off for the page (T6), and nothing checks a catalog dtype against a browser. Four of 19 tries did not load. Default: a dtype is trusted as written. Cost: medium. Condition: human (decide whether the `dtype` scenario runs for every entry and device kind before a catalog change lands).
- New row, from the runs: the e2e lease is not fair. A chain of runs that takes the lease again right after it gives it back kept another holder waiting for 8 minutes, because a waiter polls every 5 s. Default: nothing changes. Cost: low, a sweep waits longer than it needs to. Condition: human.
- Changed by D, the row "on webgpu the `q4f16` build of two entries generates wrong text": the catalog no longer names those builds. Both entries pass the `dtype` scenario on webgpu with the new values, 1 run each. Settled with 0e71168, no row needed.
- Changed by D, the row "on wasm the `q8` build of Llama-3.2-1B loads and answers 0 of 3 prompts": the entry names `q4f16` on wasm now and passes (3 of 3, 1 run). Qwen2.5-1.5B `q8` on wasm passes the fixed rule (3 of 3). SmolLM2-360M names `uint8` on wasm now.
- Changed by D, the row "the transformers.js memory fields describe q4f16": `sizeMB`, `vramMB` and `peakMemoryMB` of each entry now describe the larger of its two builds (0e71168, arithmetic in R1). Settled, no row needed. The figures are extrapolated from file size, as before.
- Settled by B1: a consumer cancel of a transformers.js stream stops the generation. The main thread was blocked for 0.3 s after the cancel, not 98 s (3 of 3).
- Changed by C, the row "an abort during a model load does not stop the load": on transformers.js the caller is now answered 1 ms after the abort, and the next call shares the one load. The load itself still runs to its end. WebLLM is unchanged and was not run.
- Changed by F, the row "the call that meets the failed load rejects, though a WebLLM model can load": the cause is known. A call takes its candidate list once (`src/router.ts:69`), and the list holds only the entries that are available at that moment when there is one (`src/router.ts:151`). The decision is still a human one.

### From round four

- New row, the limit of V2: a Worker hold is a rule for the page, because `canLoadEntry` gets no Worker. On a page with two routers, a router with no Worker, or with a second Worker for the same engine, cannot run another model of that engine once the first router's Worker holds one. A model that had loaded with no Worker before the hold began is refused too. Default: the page rule stays. Cost: low, it needs two routers with different Workers on one page. Medium for such a page: a working model stops serving. Condition: human (decide whether `AvailabilitySnapshot` carries the Workers of the router, which changes a public type, `src/availability.ts`, `src/adapters/types.ts` and `src/index.ts`).
- New row, from V2: the comment of the public option `localWorkers` in `src/index.ts` does not state the page rule. The file is outside the allowlist of this lane. `CHANGELOG.md`, `LocalWorkerHeldError` and `createWorkerOwners` state it. Default: the comment stays as it is. Cost: low. Condition: human (add the rule to the comment).
- New row, from V3: the preparation loader in `src/index.ts` calls `health.mark` for a preparation that failed, and it does not ask `isLocalRefusal`. A preparation target that is refused with `LocalWorkerHeldError` is marked unhealthy, and the mark survives a reload. The file is outside the allowlist of this lane. Default: the mark is made. Cost: low to medium, a model that a reload makes usable stays out until its cooldown ends. Condition: human (guard that mark with `isLocalRefusal`).
- New row, from V4: the default of the floor is applied in two places, `localFloorOf` in `src/pipeline/policy.ts` and `routerFailure` in `src/router.ts`. Both read `DEFAULT_MIN_LOCAL_QUALITY`. `src/pipeline/policy.ts` is outside the allowlist of this lane, so `localFloorOf` is not exported. Default: two places. Cost: low, a change of the rule in one place gives a message with the wrong number. Condition: human (export `localFloorOf` and read it in `routerFailure`).
- New row, from V4: the type `FloorHold` of `RouterError.heldBack` is not exported from `src/index.ts`. Default: a consumer reads the two fields with no named type. Cost: low. Condition: human (export the type).
- Changed by V1, the row "an abort during a model load does not stop the load": on WebLLM the caller is now answered at once too, and no generation runs for it. The load itself still runs to its end on both engines. Seen in a browser on both engines: see X2 and Y3 of "Round four in a browser".
- New row, from V3: `control.candidates` is recomputed only when health changes (`health.onChange` in `src/index.ts`). A refusal marks no health now, so no recompute follows it. A model that reads as not loadable after a Worker hold or an engine failure can show `available: true` in `control.candidates` until the next health change. Before V3 the mark of the refused model caused the recompute. The start of a hold never caused one. Routing is not affected: `pickCandidates` asks `canLoadEntry` at every call. Default: the list is stale until the next health change. Cost: low, a UI shows a model that the next call skips. Condition: human (recompute after a failed attempt, or let an adapter report a change of availability).
- From V4, no row needed: the count in the message is every local entry that the floor dropped, whether or not the device can load it. `FloorHold` and `CHANGELOG.md` say so.
