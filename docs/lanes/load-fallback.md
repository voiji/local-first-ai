# Lane: load-fallback

Board row ai-router-3e3: the transformers.js Phi-4-mini load fails and the caller gets `all-exhausted (1 attempts)`. Tier: tracer. Changes are uncommitted.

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
2. After one transformers.js session failure, the router still tries the other transformers.js candidates, and each downloads a model that cannot load. Skipping them needs a rule for "this engine is broken for the page".
3. A 30 s health mark can leave one candidate, the one that failed longest ago, for the next call.
4. ai-router-le8 was not touched.
5. On a shared instance an abort stops the wrong call or more than one call, and the stopped call returns short text with no error. New with the instance map. Numbers and the proposed fix are in "Concurrent calls on one shared model".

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

### Proposed fix, not made

One promise queue per shared instance, in the adapters. Wrap the model at the two places that store it: `modelFor` in `src/adapters/transformers-js.ts` (the line `const model = provider.languageModel(suffix, settings)`) and `createProvider().languageModel` in `src/adapters/webllm.ts` (the line before `models.set(suffix, { worker, model })`). The wrapper is one new helper beside the adapters, used by both. Rules:

1. `doGenerate` and `doStream` wait for the call before them on the same instance. A stream holds its turn until the stream ends or is cancelled, not until `doStream` returns.
2. A call whose signal aborts while it waits leaves the queue and rejects with the abort reason. It never reaches the provider, so its abort cannot touch the running call.
3. The provider loads the model inside the call, so the first call in the queue carries the load. The calls behind it wait for it, as they do today.

This costs transformers.js nothing in total time: two generations at once took as long as two in sequence (2.9 s to 6.5 s per call at once, 1.7 s to 5.0 s in sequence).

## Test results

- `bun test tests/`: 1028 pass, 0 fail (baseline 1020).
- `bun run typecheck`, `bun run lint`: clean.
- `bunx vitest run tests/drift-referents.test.ts`: 39 passed before `playwright/tests/local-shared.pwtest.ts` was added. With that spec not yet tracked by git: 38 passed, 1 failed, because this report names a path that no tracked file resolves. It passes once the spec is tracked.

**VERIFY-DONE: the transformers.js instance map was seen in headless Chromium with `playwright/tests/local-instance.pwtest.ts` (run with `LOCAL_MODEL=1`, pinned to SmolLM2-360M, device wasm). Run 1, new context, one router: call 1 sent 2 `onnx/` requests (1 `Range: bytes=0-0` probe, 1 full) and took 188.8 s. Call 2 sent 0 and took 5.2 s. Two calls at once after that sent 0 and took 8.3 s and 4.6 s. All four returned text (73, 44, 54 and 12 characters). Run 2, new page, three calls at once on a model that had not loaded: 2 `onnx/` requests in total (1 probe, 1 full), so the three calls shared one load. They took 47.7 s, 47.7 s and 44.9 s. Abort check in run 2: `abort()` was set for 5 s after the start of the three calls, while the model downloaded. The page did not record when it ran. The aborted call did not reject, it returned 70 characters after 47.7 s. The other two calls completed, and a call after them took 3.5 s with 0 requests. So an aborted call did not stop the shared load for the other calls. Abort check again, from a warm Cache API, `abort()` set for 1 s, with the time recorded. With the adapters of 3a6495d: `abort()` ran at 1.0 s, and the aborted call still returned 54 characters after 20.4 s. So an abort during the load was already not honored before the fix. With the fix: `abort()` ran at 18.2 s, after all three calls had returned (11.5 s, 13.0 s, 9.1 s), because the wasm work held the main thread. So that run does not show an abort during a load. An abort that arrives while a shared model generates was tested later: see "Concurrent calls on one shared model". Control, same spec with a bundle built from the adapters of 3a6495d: only run from a warm Cache API, where no arm sends an `onnx/` request (the spec skips itself there, it does not pass). There the second call took 7.4 s after a first call of 8.1 s. With the fix it took 2.5 s after 7.6 s. The text lengths differ (58 and 18 characters), so this timing is weak evidence. The control was not run from a cold cache, because the download budget was two and both were used. The model was downloaded twice in total. After run 1 the Cache API did not hold the model file (cause not found). After run 2, which used a kept profile, it did.

**VERIFY-DONE: the webllm instance map was seen in Google Chrome 158 with WebGPU, with `playwright/tests/local-shared.pwtest.ts` (run with `LOCAL_MODEL=1`, pinned to `webllm/SmolLM2-360M-Instruct-q4f16_1-MLC`, engine on the main thread, `prep: 'off'`). How WebGPU was obtained: Playwright `launchPersistentContext` with `channel: 'chrome'`. Headed (`headless: false`) worked at the first try: `requestAdapter()` gave vendor `apple`, architecture `metal-3`, `shader-f16` present, and `probeDevice()` gave `hasGPU: true`, `gpuMaxBuffer: 4294967292`. The same channel in headless mode gave the same adapter with no extra flag, so the model runs used headless Chrome. Only the bundled headless Chromium has no adapter. Cold run, new profile, one router: call 1 took 64.1 s and sent 7 `params_shard_*.bin` requests, 1 request for the wasm library and 3 for JSON files. Call 2 took 0.10 s. Two calls at once after that took 0.09 s and 0.18 s. Calls 2 to 4 sent 0 requests. All four returned "One colour is Red.". Requests cannot separate a shared instance from a reload, because WebLLM keeps its files in the Cache API. So the page also counted what every engine load must do: `GPUAdapter.requestDevice`, `WebAssembly.instantiate`, `GPUDevice.createShaderModule` and `Cache.match` for a model file. Cold run with the fix: call 1 had 1, 2, 32 and 29. Calls 2 to 4 had 0 of each. Warm run with the fix (network blocked): call 1 had 1, 2, 32 and 22 and took 0.93 s. Calls 2 to 4 had 0 of each and took 0.09 s, 0.09 s and 0.18 s. Warm control, a bundle built from the adapters of 3a6495d: call 1 had 1, 2, 32 and 22 (0.97 s), call 2 had 1, 1, 32 and 24 (0.98 s), and the two calls at once had 2, 2, 64 and 44 between them (1.38 s and 1.40 s). So without the fix every call created a new GPU device and loaded the engine again, and with the fix only the first call did. The model was downloaded once.

## Board changes owed

- New row: on a shared local model instance an abort stops the wrong call (webllm) or both calls (transformers.js), and the cut call returns short text with no error. Default: the behavior stays. Cost: medium, a caller that cancels one request gets a silent short answer on another. Condition: a queue per instance in the adapters, checked by the `abort` scenario of `playwright/tests/local-shared.pwtest.ts` showing the other call complete in 6 of 6 pairs.
- Narrow ai-router-3e3: the per-call instance and the hidden cause are fixed. What stays: the Phi-4-mini session failure (upstream), and the single attempt, which needs the reporter's log.
- New row: transformers.js `webInitChain` stays rejected after one failed session, so no other transformers.js model loads until reload. Default: the behavior stays. Cost: high on a device with no other engine. Condition: human (report upstream, or a skip rule in the router).
- New row: no dtype is passed to transformers.js, and the catalog sizes assume q4f16. Default: the behavior stays. Cost: medium, wrong memory gates and fp32 downloads on webgpu. Condition: human, with the catalog rewrite.
- ai-router-40f: add that `tests/progressive.test.ts:276` pins the present behavior.
- Catalog: remove `Phi-4-mini-instruct-ONNX-GQA` from `transformers-js-catalog.json` until it loads in a browser. Its failure also blocks the three smaller entries.
