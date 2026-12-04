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

## Assumptions

- The instance map lives for the page, like the provider singleton beside it. A model that loaded stays loaded. Before, each call left its own session behind.
- Two calls at once on one model now share one instance and one session. Both providers set the stop state again at the start of each generation and add the abort listener per call (`@browser-ai/transformers-js` `dist/index.mjs:1450`, `:1469`, `:1489`; `@browser-ai/web-llm` `dist/index.mjs:1677` to `:1773`). So an abort does not stay on the instance for the next call. An abort of one call can stop another call that runs on the same model at the same time.
- The webllm change rests on the code only (`@browser-ai/web-llm` `dist/index.mjs:1503` to `:1541`, `:2131`): each instance creates and loads its own engine. No webllm model ran in a browser.

## Test results

- `bun test tests/`: 1028 pass, 0 fail (baseline 1020).
- `bun run typecheck`, `bun run lint`: clean.
- `bunx vitest run tests/drift-referents.test.ts`: 39 passed.

**VERIFY-DONE: the transformers.js instance map was seen in headless Chromium with `playwright/tests/local-instance.pwtest.ts` (run with `LOCAL_MODEL=1`, pinned to SmolLM2-360M, device wasm). Run 1, new context, one router: call 1 sent 2 `onnx/` requests (1 `Range: bytes=0-0` probe, 1 full) and took 188.8 s. Call 2 sent 0 and took 5.2 s. Two calls at once after that sent 0 and took 8.3 s and 4.6 s. All four returned text (73, 44, 54 and 12 characters). Run 2, new page, three calls at once on a model that had not loaded: 2 `onnx/` requests in total (1 probe, 1 full), so the three calls shared one load. They took 47.7 s, 47.7 s and 44.9 s. Abort check in run 2: `abort()` was set for 5 s after the start of the three calls, while the model downloaded. The page did not record when it ran. The aborted call did not reject, it returned 70 characters after 47.7 s. The other two calls completed, and a call after them took 3.5 s with 0 requests. So an aborted call did not stop the shared load for the other calls. Abort check again, from a warm Cache API, `abort()` set for 1 s, with the time recorded. With the adapters of 3a6495d: `abort()` ran at 1.0 s, and the aborted call still returned 54 characters after 20.4 s. So an abort during the load was already not honored before the fix. With the fix: `abort()` ran at 18.2 s, after all three calls had returned (11.5 s, 13.0 s, 9.1 s), because the wasm work held the main thread. So that run does not show an abort during a load. An abort that arrives while a shared model generates was not tested. Control, same spec with a bundle built from the adapters of 3a6495d: only run from a warm Cache API, where no arm sends an `onnx/` request (the spec skips itself there, it does not pass). There the second call took 7.4 s after a first call of 8.1 s. With the fix it took 2.5 s after 7.6 s. The text lengths differ (58 and 18 characters), so this timing is weak evidence. The control was not run from a cold cache, because the download budget was two and both were used. The model was downloaded twice in total. After run 1 the Cache API did not hold the model file (cause not found). After run 2, which used a kept profile, it did.

**VERIFY-OWED: the webllm instance map has not been seen in a browser. Headless Chromium on this machine has `navigator.gpu`, but `probeDevice()`, which calls `requestAdapter()`, gives `hasGPU: false`, and the console says "No available adapters.". Owed: on a device with WebGPU, pin one webllm model, make two `doGenerate` calls on one router, and see that the second call starts no second engine load.

## Board changes owed

- Narrow ai-router-3e3: the per-call instance and the hidden cause are fixed. What stays: the Phi-4-mini session failure (upstream), and the single attempt, which needs the reporter's log.
- New row: transformers.js `webInitChain` stays rejected after one failed session, so no other transformers.js model loads until reload. Default: the behavior stays. Cost: high on a device with no other engine. Condition: human (report upstream, or a skip rule in the router).
- New row: no dtype is passed to transformers.js, and the catalog sizes assume q4f16. Default: the behavior stays. Cost: medium, wrong memory gates and fp32 downloads on webgpu. Condition: human, with the catalog rewrite.
- ai-router-40f: add that `tests/progressive.test.ts:276` pins the present behavior.
- Catalog: remove `Phi-4-mini-instruct-ONNX-GQA` from `transformers-js-catalog.json` until it loads in a browser. Its failure also blocks the three smaller entries.
