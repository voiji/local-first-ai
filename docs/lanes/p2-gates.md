# Lane p2-gates (bd ai-router-bo5, then ai-router-05f)

Both rows are tracer tier. Base: `a4c45a6`. `git log a4c45a6..lane/p2-gates` lists the commits: three per row, one fix with its test for 05f after review, and the report.

## Outside the allowlist

- `src/errors.ts` changed. The brief asks that the error text of the GPU block name the feature. That text is the `gpuNote` of `RouterError` in `src/errors.ts`, not in `src/events.ts`. With the union, the old sentence does not type-check. The change adds one branch for the feature. The sentence for a limit is unchanged, byte for byte. It is in commit `0b1ed60`.
- `README.md` line 366 is now untrue, and the file is outside the allowlist, so it was not changed. It says: "Only the three numeric limits are read: an adapter without the `shader-f16` feature is still offered WebLLM models." The person who merges must remove that sentence or replace it with: "An adapter without the `shader-f16` feature offers no WebLLM model either, and the error names the feature."

## Row bo5: the probe reads shader-f16

### What changed

- `src/dom-glue/index.ts`: `MinimalGPUAdapter` gains `features?: unknown`. The probe parses it, so no cast was needed.
- `src/probes/device.ts`: `WebllmGpuBlock` is a union of `WebllmGpuLimitBlock` (`limit`, `required`, `actual`, as before) and `WebllmGpuFeatureBlock` (`feature: 'shader-f16'`). `'feature' in block` tells them apart. The numeric variant has no new tag, so the exact oracles of `tests/webllm-gpu-limits.test.ts` stay as they were. The probe reads the limits first and then the feature. A `false` from `features.has('shader-f16')` is the only answer that blocks. Every other case is unknown and blocks nothing: `features` absent, no `has`, a throw on the read or on the call, or an answer that is not a boolean. The probe calls `has` on its own object. With no receiver, the method of a host object (and of `Set`) throws.
- `src/errors.ts`: see above.
- `src/index.ts`: also exports `WebllmGpuFeature`, `WebllmGpuLimitBlock` and `WebllmGpuFeatureBlock`.
- `src/router.ts` and `canLoad` in `src/adapters/webllm.ts` needed no change: both pass the block on or test it for `undefined`.
- `CHANGELOG.md`: one paragraph, which says that code that reads `limit` must check `'limit' in block` first.

### Seam surprises

- web-llm 0.2.83 throws the shader-f16 error only for a model record that lists the feature in `required_features` (`node_modules/@mlc-ai/web-llm/lib/index.js`, lines 12175 to 12180):

  ```js
  if (modelRecord.required_features !== undefined) {
      for (const feature of modelRecord.required_features) {
          if (!gpuDetectOutput.device.features.has(feature)) {
              if (feature == "shader-f16") {
                  throw new ShaderF16SupportError();
  ```

  If the adapter has the feature, web-llm asks the device for it (lines 4106 to 4108: `if (adapter.features.has("shader-f16")) { requiredFeatures.push("shader-f16"); }`). So the adapter's `features` is the right thing to read.
- Of the six rows of `src/adapters/webllm-catalog.json`, only `SmolLM2-360M-Instruct-q4f16_1-MLC` has `required_features: ["shader-f16"]` in `prebuiltAppConfig`. The five Qwen3.5 and Phi-4 records are in the list and have no `required_features`. A script printed `found: true` for each of the six ids, and `required_features: undefined` for these five. So web-llm does not throw its shader-f16 error for them. All six are `q4f16_1` builds, whose shaders compute in 16-bit floats, so they still need the feature. On an adapter without it, a later step fails: WebGPU compiles a shader. No device without shader-f16 ran this, so that failure is not observed. The owner's rule (block every row) holds either way, and the report does not claim that web-llm throws for every row.
- Headless Chromium from Playwright, on this machine: `navigator.gpu` exists on a secure origin, and `requestAdapter()` returns `null`. On `about:blank` there is no `navigator.gpu` at all. The probe ran in a separate script with the default `chromium.launch()`, not under the project configuration. With no adapter, the probe returns `hasGPU: false` and never reads `features`. So this row changes no browser scenario. The scenarios that need a GPU build a synthetic device by hand.

### Tests (`tests/webllm-shader-f16.test.ts`, 14 tests)

- The probe: a feature set without `shader-f16` blocks and names it. A set with it does not. `features` absent, not set-like (six shapes), a throwing getter, a throwing `has`, and a `has` that returns `undefined` block nothing. A `has` that reads `this` still answers. A limit below its requirement is named before the missing feature.
- The catalog: every row is an f16 build. The predicate is shown to reject `q4f32_1` and `q0f32` ids. If a row that is not an f16 build appears, the test fails. Its message says that the rule must become a rule per row. That work is outside the scope of bo5.
- The consumers: `canLoad` is false for every WebLLM row, `pickPrepTargets` returns nothing, and a call with WebLLM only fails with `ai-router: no-eligible-candidates (0 attempts); WebLLM models not offered because the GPU adapter lacks the shader-f16 feature that WebLLM needs`.
- Forced change to an existing test: two lines of `tests/webllm-gpu-limits.test.ts` read `webllmGpuBlocked?.limit`, which does not type-check on the union. They now use `toMatchObject({ limit: ... })`, which asserts the same thing.

### Inversion evidence

Each change was made in the source, the file was run, and the change was undone.

| Inversion | Tests that failed |
|---|---|
| The feature loop never blocks | "a feature set without shader-f16", "has is called on its own object" |
| Unknown `features` blocks (absent, not set-like, throwing getter) | the three tests for those cases |
| A non-boolean answer of `has` blocks | "has answers something other than a boolean" |
| A throwing `has` blocks | "has throws" |
| `has` called with no receiver | "a feature set without shader-f16", "has is called on its own object" |
| The feature is read before the limits | "a limit below what WebLLM needs is named before the missing feature" |
| The error text of the feature branch changed | "a call with WebLLM only fails with an error that names the feature" |
| The feature always blocks | "with shader-f16", and the five "unknown, not blocked" tests |
| A `q4f32_1` id in the catalog | "every row is an f16 build" |
| `canLoad` in `src/adapters/webllm.ts` ignores the block | the `canLoad`, preparation and error tests under `noF16` |

The predicate test checks the helper of the test file itself, so no change in `src/` turns it red. It shows that the helper rejects ids that are not f16 builds.

## Row 05f: the memory gate subtracts loaded models

### Seam scan

- No single place held "loaded". `prepare.ts` knows only its own target, and `prep-targets.ts` reads `canLoad`. The adapters hold a model map. `loadFirst` (`src/adapters/serial-model.ts`) calls `rules.claim` right before a load step. It calls `rules.loadFailed` after a load step fails. Both rules are closures of the adapter. That is where the record is written, with no change to `serial-model.ts` or `adapters/types.ts`, which are outside the allowlist.
- `canLoadEntry` is synchronous, and a model's `availability()` is asynchronous. So the adapter writes the record at the start of a load. It does not read the model.
- The gate runs in two places: `canLoad` of each adapter, and `fitsMemoryBudgetAtCtx` in `pickCandidates`. Both read the snapshot, so the subtraction lives once, in `fitsMemoryBudgetAtCtx`.
- `pickPrepTargets` and `pickCandidates` go through the `ADAPTERS` singletons. So the record travels in the snapshot (`AvailabilitySnapshot.loadedModels`). A test loads through a fresh adapter with its own record and hands that record's view to the snapshot.
- `aiRouter` chooses the preparation target once, as it builds the router (`pickPrepTargets` in `src/index.ts`). The preparation starts after the first call. A model that the first call loads is not subtracted from that choice. This is the likely path of the Chrome observation, and this lane does not close it (see "Left undone").
- With a Worker, the hold (`createWorkerOwners`) already refuses every other model of the engine. "Loading another replaces it" is true only after row ai-router-16b lifts the hold.

### Decisions

- The record (`createLoadedModelsRecord` in `src/memory-budget.ts`) is page state. `webllmAdapter` and `transformersJsAdapter` write the one record of the page (`PAGE_LOADED_MODELS`). `createWebllmAdapter` and `createTransformersJsAdapter` take a record as a new last parameter. A test adapter gets a fresh record by default. So no test leaks a load into another file.
- The adapter records a model at the start of its load step. It removes the model after that load fails. A load that runs takes its memory too. Nothing unloads a model, so nothing else removes it.
- A model that is in the record already skips the subtraction: refusing it frees no memory. So 2B (4324 MB) loaded on 8192 MB still passes its own gate and stays call-eligible. And two loaded models never shut each other out. The first version only skipped the model itself. A loaded 2B and a loaded 0.8B at 8192 MB then each read as over the budget that the other left. The page lost every local model. Review found it, and 3f848ba fixes it.
- Cross-engine: a loaded transformers.js model counts against WebLLM, and the reverse. The budget is one number for the tab, and on a machine with unified memory GPU buffers and the WebAssembly heap are both system memory. The comment on `heldByOthersMB` states this.
- Worker: a model on a Worker of the caller does not count against a model of its own engine. The hold refuses that model today, and after ai-router-16b the load replaces the model on the Worker. It counts against a model of the other engine, because it stays loaded.
- A row with no `peakMemoryMB` is not recorded: nothing known can be subtracted. Every current local row has one.
- If the caller states `availability.loadedModels`, `aiRouter` uses it. If not, `aiRouter` uses the page record. A given record is never dropped.
- With nothing loaded, the arithmetic is the same as before (`budget - 0`). The existing memory-gate tests ran unchanged and pass.

### Tests (`tests/memory-loaded-models.test.ts`, 18 tests)

Budgets are realistic: 8192 MB is the tab budget of a 16 GB Chrome.

- Recording: WebLLM with no Worker records 2B with `onWorker: false`. On a Worker it records `onWorker: true`. A failed WebLLM load leaves the record. transformers.js records a load and leaves the record on a failure.
- 2B loaded, 8192 MB: 2B passes its own gate and is call-eligible. 4B (9534) is not a preparation target and not call-eligible. This case is the brief's and does not discriminate: 4B fails 8192 alone. 0.8B (4126) is a target and call-eligible alone, and neither beside 2B (3868 MB left). SmolLM2 (1256) is both beside 2B: it fits after the subtraction.
- 4B beside 2B: at 12288 MB it fits alone and is neither a target nor call-eligible beside 2B (7964 MB left). At 16384 MB it is both (12060 MB left).
- 2B on a Worker does not reduce the budget of 0.8B. It reduces the budget of a transformers.js model: 4529 is out, and 1393 is in. A loaded transformers.js model (4529) keeps 2B out. Two loaded models both count against a third. Two models that are both loaded (2B and 0.8B at 8192 MB) both stay loadable and call-eligible, and SmolLM2 beside both does not. A row with no peak is not recorded.
- `aiRouter`: a model in the page record makes 0.8B unavailable in `control.candidates` of a router built after it, and 2B stays available. A snapshot that states its own record is used.

### Inversion evidence

| Inversion | Tests that failed |
|---|---|
| The gate subtracts nothing | 7 of the first 17: 0.8B beside 2B, 4B at 12288, both cross-engine cases, two loaded models, both `aiRouter` cases |
| A model counts against itself | 2B passes its own gate, the `aiRouter` page case |
| A Worker model counts against its own engine | 2B on a Worker does not count against another WebLLM model |
| Only the same engine counts | both cross-engine cases |
| WebLLM records nothing | 5, including both recording cases and every 2B-loaded subtraction case |
| WebLLM records every load as not on a Worker | the Worker recording case, the Worker same-engine case |
| A failed WebLLM load stays recorded | "a WebLLM load that fails leaves the record" |
| transformers.js records nothing, or keeps a failed load | the transformers.js recording case |
| `aiRouter` ignores the page record | "a model that the page loaded counts against the next router" |
| `aiRouter` replaces a given record | "a snapshot that states its own loaded models is used as given" |
| A loaded model subtracts the others | "two models that are both loaded do not shut each other out", 2B passes its own gate, the `aiRouter` page case |
| Each loaded model counts twice | SmolLM2 fits after the subtraction, 4B at 16384, both cross-engine cases, two loaded models both count |
| A row with no peak is recorded at 0 | "a row with no peak memory is not recorded" |

One test never turned red: 4B at 8192 MB beside 2B. That is the brief's case, and 4B fails 8192 MB alone. The 12288 MB case carries the proof.

## Verification

- `bun run ci` on `2316b84`: exit 0. `bun test` 1741 pass, 0 fail, 86 files. The ESM and DTS builds succeeded. After the lockout fix, `bun test` of the two new files: 32 pass, 0 fail.
- `bash scripts/e2e-full.sh` on `60e6678` (port 3213): 5 passed, 0 failed, 8 skipped, and the stamp names `60e6678`. The baseline allows 0 failures. The 8 skipped specs need a model download or the installed Google Chrome. So the sweep exercised neither change: headless Chromium has no adapter, and no spec loaded a model. A report commit after it does not touch a path that the browser reaches, so the stamp stays valid.
- `bun run gates` on the report commit: 23 rows. 14 `ok`, 4 `skip` (`red-arms`, `breakpoints`, `mirrors`, `test-clones`, each with nothing to hold), 1 `BYPASS` (`board-sync`: `docs/board.jsonl` is stale against `bd` in a lane, and main's gates decide). `mutation-score` fails (see "Left undone"), so the run stops and writes no stamp. The 3 rows after it did not run in the gate set. Each one run by itself exited 0: `type-check` (both type checks), `test` (1742 pass, 0 fail, 86 files, on `60e6678`), and `build`.

## Left undone

Board writes happen on main only, so each item is listed under "Board changes owed".

- The router chooses the preparation target as it is built. Nothing checks the target again at the start of the preparation. The first call can load a cached model after that choice, and the target then loads beside it. This reaches the default budget: on a local-only router at 8192 MB with 2B cached, `pickPrepTargets` returns 0.8B first, and 2B and 0.8B together need 8450 MB. The rotation to the next target after a failure (`prepTargets.find` in `src/index.ts`) does not check the gate again either. Default on silence: the behavior stays. Since 3f848ba both models stay usable after such a load. The cost of a wrong default is medium: the out-of-memory risk of ai-router-05f. A fix checks the gate again at the start of each preparation. It then moves to the next target with no health mark. That needs a refusal that `isLocalRefusal` knows. -> dismissed: owed under ## Board changes owed (docs/lanes/p2-gates.md)
- No device without `shader-f16` ran bo5. For the five rows whose prebuilt record lists no required feature, the failure without the feature is a shader compile error that nobody observed. Default on silence: every WebLLM row stays blocked on such an adapter. The cost of a wrong default is low: a device that can run a row goes to the cloud. -> dismissed: owed under ## Board changes owed (docs/lanes/p2-gates.md)
- The `mutation-score` gate row fails: five files in its scope changed (`src/availability.ts`, `src/errors.ts`, `src/index.ts`, `src/memory-budget.ts`, `src/probes/device.ts`) and no mutation run measured this tree. -> dismissed: the `mutation-score` gate needs a mutation run on main after the merge, and the baseline is written there
- Two builds of one transformers.js row (WebGPU and WebAssembly) share one entry of the record. Default on silence: one peak counts for both. The cost of a wrong default is low: the case needs two routers with different devices in one page. -> dismissed: one page probes one device, so its routers choose one build of a row. Only a hand-built snapshot with another `hasGPU` makes two builds

## Board changes owed

- Close ai-router-bo5. Reason: the probe reads `shader-f16`, and an adapter known to lack it offers no WebLLM model. Fixed in 0b1ed60, tests in 77ffe3c.
- Close ai-router-05f. Reason: the memory gate subtracts the peak memory of the other models that the page holds. Fixed in dda2958 and 3f848ba, tests in 1507014 and 60e6678.
- New row: At the start of a preparation, nothing checks its target against the loaded models. Default: the behavior stays. Cost: medium, two models can load together, also at the default 8192 MB budget of a local-only router. Condition: human. Label: `needs-human`.
- New row: No device without shader-f16 ran the shader-f16 block. Default: every WebLLM row stays blocked on such an adapter. Cost: low, a device that can run a row goes to the cloud. Condition: human.
- Not a board row, for the merger: `README.md` line 366 is untrue after bo5 (see "Outside the allowlist").
