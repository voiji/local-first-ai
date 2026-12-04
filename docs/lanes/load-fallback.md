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

No dtype is passed anywhere in `src/`, and no catalog field carries one. The catalog script assumes "transformers.js loads q4f16 by default" (`scripts/refresh-local-catalogs.ts:490`, `:592`). That is false for three of the four entries: on wasm they load q8 (`model_quantized.onnx`), and on webgpu the default is fp32. Only Phi-4-mini declares q4f16 in its own `config.json`. Not fixed: the right dtype depends on the device and on which files each repository has, so it belongs in the catalog.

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

The entry `transformers-js/onnx-community/Phi-4-mini-instruct-ONNX-GQA` is removed. No test, example or document named it: every other "Phi-4-mini" in the repository is the WebLLM model, which stays. No existing test changed, and none depended on it being the largest transformers.js model. `bun run scripts/refresh-local-catalogs.ts` writes this catalog and knows neither the removal nor the dtype field, so a refresh would undo both. The script is outside this lane.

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

(B2), the defect. That short call returned no text, 0 characters, finish `other` with raw reason `abort`, and no error (3 of 3). A fourth call, 3 s later, did the same in 3 ms. Before any cancel the same call returned "apple" in 52 ms (3 of 3). Scenario `abort-generate` shows it without a consumer cancel: the caller aborts a stream on its first text, and the next two `doGenerate` calls return empty text with finish `other` in 0 ms (2 of 2). A stream after that returns its full 188 characters, and a `doGenerate` after that stream returns "apple". On transformers.js the same scenario returned "Apple." for every call (3 of 3).

(B2), the cause, read in the code. `interruptGenerate` sets one flag on the MLC engine (`@mlc-ai/web-llm/lib/index.js:12524`). The stream path clears the flag when it starts (`:12304`). The path with no stream reads the flag first (`:12574`), finds it set, stops, and returns an empty message with `finish_reason: "abort"`. It never reaches `_generate`, which is the only place that clears the flag for that path (`:12261`). The provider maps that to finish `other` (`@browser-ai/web-llm` `dist/index.mjs:1742`). The router treats only `error` and `interrupted` as a failed finish, so the empty answer goes to the caller as a success. So after any aborted or cancelled WebLLM stream, every call with no stream on that engine returns empty until a stream runs. A caller abort of a running stream had this result before the fixes. Since b9da4b1 a plain consumer cancel has it too. Not fixed here.

### C. An abort during a model load

**VERIFY-DONE: (C) abort during a transformers.js load. The caller's promise rejected 1 ms after `abort()` with the signal's reason. A second call on the same model was served by the one load, with 1 download of the model file.

Scenario `abort-load` of `playwright/tests/local-load.pwtest.ts`, new profile, SmolLM2-360M on wasm (`model_quantized.onnx`, 363,115,149 bytes), 1 run. The page recorded when `abort()` ran: 2002 ms after the start of the call. The call rejected at 2003 ms with `AbortError` ("signal is aborted without reason"), and the rejection was the signal's own reason. The second call started at 2003 ms, while the file downloaded. The file's body ended at 316.0 s. The second call returned at 320.2 s. A third call took 1.8 s. Over the whole page the model file had 1 `Range: bytes=0-0` request and 1 full request, both during the aborted call, with redirect legs not counted. So the load went on after the abort and the next call did not start a second one. Both later calls answered "Soli." to "What is the capital of France? Answer in one word.". That is the `q8` build: see D.

WebLLM was not run. The fix e4d6349 is in the transformers.js adapter only.

### F. Why the call that met the failed load did not go on to WebLLM

Read in the code, no browser. The cause is the candidate list, not ranking.

- A call takes its candidate list once, at its start (`src/router.ts:69`, and `src/streaming.ts:43` for a stream). The loop then walks that list (`src/router.ts:88`) and never asks again.
- `pickCandidates` returns the entries that are available now, if there is at least one (`src/router.ts:151` and `:152`). The entries that are only loadable are a fallback. They are used only when the first list is empty (`src/router.ts:162`).
- A transformers.js entry is available with no cache (`src/adapters/transformers-js.ts:319`, `isEntryAvailable` is `canLoad`). A WebLLM entry is available only when it is in `cachedModels` (`src/adapters/webllm.ts:169` to `:172`). The router of that check was told that no WebLLM model is cached.
- So the first call's list held the three transformers.js entries and no WebLLM entry. The first one met the load failure, the other two met the engine mark, the list was at its end, and the call rejected with `RouterError`.
- At the start of the second call the engine mark made `canLoad` false for every transformers.js entry (`src/adapters/transformers-js.ts:277`). The available list was empty, so the fallback at `:162` gave the loadable WebLLM entries, and WebLLM served.
- Ranking has no part in it. An uncached local entry is tier 4 on both engines (`src/pipeline/ranking.ts:125`). The WebLLM entries were not ranked below the transformers.js ones. They were not in the list.

So a call fails over only inside the list it took at its start. An entry that becomes the best choice during the call, because the engine before it went off, is reached by the next call only.

## Board changes owed

- New row (upstream): `@huggingface/transformers` 4.2.0 keeps its session chain rejected after one failed session, so no other transformers.js model loads until reload. The adapter now contains it (T6). Default: the engine stays off for the page after any load failure. Cost: medium, one failed download turns transformers.js off until reload. Condition: human (report upstream), then remove the mark when a version without the defect is the minimum.
- New row: an abort during a model load does not stop the load, on both engines. The provider's load step takes no signal. With T6 the transformers.js call now rejects when the load ends. WebLLM is unchanged. Default: the load runs to its end. Cost: low, a cancelled first call still pays the download. Condition: human (needs a load that can be cancelled upstream).
- New row: the transformers.js memory fields describe q4f16, and on wasm the entries now name q8, which is larger. Default: the fields stay. Cost: medium, the memory gate admits a model that needs more. Condition: the catalog rewrite (plan task T16) gives each entry the figures of its larger build.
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
