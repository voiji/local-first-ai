# Lane p2-gates (bd ai-router-bo5, then ai-router-05f)

Both rows are tracer tier. Base: `a4c45a6`. `git log a4c45a6..lane/p2-gates` lists the commits: three per row, one fix with its test for 05f after review, the report, and the fix round after the second review (F1 to F5, from `c2279be` on).

## Outside the allowlist

- `src/errors.ts` changed. The brief asks that the error text of the GPU block name the feature. That text is the `gpuNote` of `RouterError` in `src/errors.ts`, not in `src/events.ts`. With the union, the old sentence does not type-check. The change adds one branch for the feature. The sentence for a limit is unchanged, byte for byte. It is in commit `0b1ed60`.
- `src/streaming.ts` changed in the fix round (`9e79b88`). The fix-round brief names `streamWithFailover`, which is in that file. The change is one call to `memoryRefusal` in `src/router.ts`, in a commit of its own. A first version avoided the file with a copy of `deps` per call, and that broke a test (see F1).
- The fix round also changed `src/events.ts` beyond block text (the `prep-deferred` reason `'memory'`) and added logic to `src/index.ts` (`checkMemoryAtStart` and the memory filter of the rotation). The fix-round brief asked for both changes. The first version of this section did not list them.
- The fix-round brief allows `src/errors.ts` and `README.md`. The README sentence on `shader-f16` was fixed by the merger in `eb2eb25`. The fix round changed the `prep-deferred` row of the README event table.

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
- `aiRouter` chooses the preparation target once, as it builds the router (`pickPrepTargets` in `src/index.ts`). The preparation starts after the first call. A model that the first call loads is not subtracted from that choice. This is the likely path of the Chrome observation. The fix round (F2) checks the target again when the preparation starts.
- With a Worker, the hold (`createWorkerOwners`) already refuses every other model of the engine. "Loading another replaces it" is true only after row ai-router-16b lifts the hold.

### Decisions

- The record (`createLoadedModelsRecord` in `src/memory-budget.ts`) is page state. `webllmAdapter` and `transformersJsAdapter` write the one record of the page (`PAGE_LOADED_MODELS`). `createWebllmAdapter` and `createTransformersJsAdapter` take a record as a new last parameter. A test adapter gets a fresh record by default. So no test leaks a load into another file.
- The adapter records a model at the start of its load step. It removes the model after that load fails. A load that runs takes its memory too. Nothing unloads a model, so nothing else removes it.
- Nothing is subtracted for a model that is in the record already, from that model or from any other loaded model: refusing it frees no memory. So 2B (4324 MB) loaded on 8192 MB still passes its own gate and stays call-eligible. And two loaded models never shut each other out. The first version only skipped the model itself. A loaded 2B and a loaded 0.8B at 8192 MB then each read as over the budget that the other left. The page lost every local model. Review found it, and 3f848ba fixes it.
- Cross-engine: a loaded transformers.js model counts against WebLLM, and the reverse. The budget is one number for the tab, and on a machine with unified memory GPU buffers and the WebAssembly heap are both system memory. The comment on `heldByOthersMB` states this.
- Worker: a model on a Worker of the caller does not count against a model of its own engine. The hold refuses that model today, and after ai-router-16b the load replaces the model on the Worker. It counts against a model of the other engine, because it stays loaded.
- A row with no `peakMemoryMB` is not recorded: nothing known can be subtracted. Every current local row has one.
- If the caller states `availability.loadedModels`, `aiRouter` uses it. If not, `aiRouter` uses the page record. A given record is never dropped.
- With nothing loaded, the arithmetic is the same as before (`budget - 0`). The existing memory-gate tests ran unchanged and pass.

### Tests (`tests/memory-loaded-models.test.ts`, 18 tests before the fix round, 21 after it)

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

## Fix round: review findings F1 to F5

An independent review found five problems. Each fix has a test, and each test was run with the fix undone in `src/`. The table in each part lists what failed then.

### F3. The record is kept per load (`c2279be`, tests `b0c8a70`)

The record was keyed by catalog id. One id can have two live loads: WebLLM `modelFor` replaces its entry when the Worker differs, and the engine of the first build stays in memory. A failed load of the second build deleted the entry of the first, and the gate undercounted.

`createLoadedModelsRecord` now keeps a set of loads per id. `started` returns a handle, and `failed` on the handle removes that load only. `view` has one entry per id while any load lives, so a model counts once. It reads as on a Worker only when every live load is on one. Each adapter keeps the handle of its model instance and records once per instance. A comment at `createLoadedModelsRecord` gives the reason for the key.

Tests (`tests/memory-loaded-models.test.ts`, "the record is kept per load"): two loads of 2B count once and a failed one leaves the other; a load off a Worker keeps the model off a Worker; through `createWebllmAdapter`, a build with no Worker loads 2B, a build for a Worker fails its load, and 2B stays recorded.

| Inversion | Tests that failed |
|---|---|
| A failed load removes every load of the id | all three tests |

### F1. Failover asks the gate again (`02ea86b`, `35b1039`, `9e79b88`, tests `174a57b`)

`pickCandidates` gates every candidate before any load. A candidate that loads a model and fails leaves the model in the page, and the loop went on to the next candidate with no check. `memoryRefusal` in `src/router.ts` now asks `fitsMemoryBudgetAtCtx` again, with the live record, before each candidate after the first. A candidate that does not fit gets a `LocalMemoryBudgetError`, a new class in `src/errors.ts` that `isLocalRefusal` knows. It is recorded through `failedAttempt` as other refusals are: an `attempt` event with `ok: false`, an entry in `RouterError.attempts` and `detail`, and no health mark. The first candidate is not asked again, so a pinned call stays ungated. `runFailover` and `streamWithFailover` both call it. `laterServes` needed no change: `canLoad` of both adapters already applies the memory gate.

The first version (`02ea86b`) wrapped `deps` in a copy per call. `heldEngineOf` keys the engines that a router used on the identity of `deps`, so the copy lost the note of a held engine, and `tests/call-limits.test.ts` ("a call that finds no candidate while the engine is held") went red in the full suite. `35b1039` replaces it with the call in the loop.

Tests (`tests/memory-failover.test.ts`, 5 tests, 4 of them for `doGenerate` and `doStream` each): at 8192 MB, 2B loads through the adapter and its generation fails. 0.8B is in the attempts with a `LocalMemoryBudgetError`, never starts a load, and stays healthy. 2B is marked. At 16384 MB, 0.8B fits beside 2B (8450 MB) and loads. A pinned call to 0.8B with 2B loaded at 8192 MB is not gated and loads 0.8B: the first candidate is not asked again.

| Inversion | Tests that failed |
|---|---|
| `memoryRefusal` never refuses | both 8192 MB tests (the call did not fail: 0.8B loaded and answered) |
| `streamWithFailover` does not call it | the 8192 MB `doStream` test |
| `LocalMemoryBudgetError` is not a refusal | both 8192 MB tests (0.8B marked unhealthy) |
| The first candidate is asked again too | the pinned test. Before that test was added, the full suite stayed green with this inversion |

### F2. The start of a preparation asks the gate again (`3cc5464`, tests `6bc4f45`)

`checkMemoryAtStart` in `src/index.ts` wraps the preparation. Every start passes it: the trigger after the first call, `control.warm()` and the rotation. A target that does not fit the budget that the loaded models leave is not loaded, and `'prep-deferred'` fires with a new reason, `'memory'`. No existing reason was true for this: `'sequential'`, `'network'` and `'off'` each say something else. The rotation after a failure picks its next target with the same check, so `final` of `prep-error` is true when nothing that can start is left.

Tests (`tests/memory-prep-start.test.ts`, 4 tests): `aiRouter` with a WebLLM provider around fakes, 2B cached. The first call loads 2B, and the sequential preparation starts after it.

- 8192 MB: the target is 0.8B (4126), 3868 MB is left, nothing loads, `prep-deferred` names 0.8B.
- 12288 MB: the target is 4B (9534), 7964 MB is left, nothing loads.
- 13857 MB: 4B still does not load.
- 13858 MB, the sum of 4B and 2B: 4B loads. This control did not turn red in the inversion.

| Inversion | Tests that failed |
|---|---|
| The start does not check | the 8192, 12288 and 13857 MB tests |

The rotation check has no test of its own that turns red: the start check already keeps a target that does not fit from loading, and the rotation check changes only the `final` flag.

What F2 does not close:

- The gate lets 4B load beside 2B when the budget is 13858 MB or more, because the budget says that both fit. Row ai-router-05f says that the Chrome 158 run forced a very large budget. So that run would load the pair again. The change prevents the pair only below 13858 MB.
- With `prep: 'concurrent'`, the preparation starts before the first call loads its model. Run with the F2 test in concurrent mode: at 12288 MB the preparation loaded 4B and the call then loaded 2B (`loads` was `[4B, 2B]`, with no `prep-deferred`). At 8192 MB, 0.8B and 2B. The call gates its first candidate before the load of the preparation is recorded, and the first candidate is not asked again.

### F4. The documents say what the code does (`c337cb8`, `f29b47e`)

`heldByOthersMB` returns 0 for every model that is in the record, not only for the model itself. The JSDoc of `LoadedModel`, of `AvailabilitySnapshot.loadedModels`, the comments in both adapters, the CHANGELOG and `docs/DESIGN.md` now say that nothing is subtracted for a model that is already loaded, because refusing it frees no memory. No test: the change is text.

### F5. The wiring of the singletons (`dd00e2e`)

`tests/loaded-models-wiring.test.ts` stands in for `PAGE_LOADED_MODELS.started` and throws from it. It then starts a load on `webllmAdapter` and on `transformersJsAdapter`, with the real packages. The load step reaches the claim before the network or the GPU, so the throw stops the load before it starts. Nothing is downloaded, and no failed load marks the engine. The test checks that each singleton called the page record with its row. The read side, that `aiRouter` hands `PAGE_LOADED_MODELS.view` to the gate, is "a model that the page loaded counts against the next router" in `tests/memory-loaded-models.test.ts`. Together they cover the wiring. No line of verification is owed.

| Inversion | Tests that failed |
|---|---|
| `webllmAdapter` gets a record of its own | "webllmAdapter writes PAGE_LOADED_MODELS when a load starts" |
| `transformersJsAdapter` gets a record of its own | "transformersJsAdapter writes PAGE_LOADED_MODELS when a load starts" |

## Verification

- `bun run ci` on `2316b84`: exit 0. `bun test` 1741 pass, 0 fail, 86 files. The ESM and DTS builds succeeded. After the lockout fix, `bun test` of the two new files: 32 pass, 0 fail.
- `bash scripts/e2e-full.sh` on `60e6678` (port 3213): 5 passed, 0 failed, 8 skipped, and the stamp names `60e6678`. The baseline allows 0 failures. The 8 skipped specs need a model download or the installed Google Chrome. So the sweep exercised neither change: headless Chromium has no adapter, and no spec loaded a model. A report commit after it does not touch a path that the browser reaches, so the stamp stays valid.
- Fix round: `bun run ci` on `c337cb8`: exit 0. `bun test` 1756 pass, 0 fail, 89 files. The ESM and DTS builds succeeded.
- Fix round: `bash scripts/e2e-full.sh` on `c337cb8` (port 3213): 5 passed, 0 failed, 8 skipped, and the stamp names `c337cb8`. As before, no spec loads a model, so the sweep exercised none of the fixes. The commits after it change `CHANGELOG.md`, `README.md`, `docs/` and one test file (`tests/memory-failover.test.ts` in `a843675`). No `src/` file changed, so the browser reaches none of them.
- Fix round: `bun run gates` on `f29b47e`: 23 rows, 20 ran. 14 `ok` (`dedupe-check`, `biome-check`, `slop-check`, `no-cast`, `ci-skips`, `e2e-discovery`, `e2e-freshness`, `hook-receipts`, `parked-items`, `review-undone`, `lane-pending`, `type-laundering`, `baseline-commits`, `temp-dirs`). 4 `skip` (`red-arms`, `breakpoints`, `mirrors`, `test-clones`, each with nothing to hold). 1 `BYPASS` (`board-sync`, `docs/board.jsonl` is stale against `bd` in a lane). 1 `FAIL`: `mutation-score`, with no mutation report for this tree. That is expected in a lane, and no stamp is written. `type-check`, `test` and `build` did not run in the gate set. `bun run ci` on `c337cb8` covers all three.
- The inversions were run by hand, as the tables say. The `/earn-the-green` skill was not run over these claims.
- First round: `bun run gates` on the report commit: 23 rows. 14 `ok`, 4 `skip` (`red-arms`, `breakpoints`, `mirrors`, `test-clones`, each with nothing to hold), 1 `BYPASS` (`board-sync`: `docs/board.jsonl` is stale against `bd` in a lane, and main's gates decide). `mutation-score` fails (see "Left undone"), so the run stops and writes no stamp. The 3 rows after it did not run in the gate set. Each one run by itself exited 0: `type-check` (both type checks), `test` (1742 pass, 0 fail, 86 files, on `60e6678`), and `build`.

## Merger's review notes

A second independent review read the fix round. It reverted each fix in a throwaway copy, and each fix's tests then failed. The lane itself did not run `/earn-the-green`. The review found one more gap and one known undercount, listed below under "Left undone".

## Left undone

Board writes happen on main only, so each item is listed under "Board changes owed".

- With `prep: 'concurrent'`, a preparation and the first call can load two models together (F2, "What F2 does not close"). Default on silence: the behavior stays, and `'sequential'` is the default mode. The cost of a wrong default is medium: the out-of-memory risk of ai-router-05f, for a caller who chose concurrent mode. -> dismissed: owed under ## Board changes owed (docs/lanes/p2-gates.md)
- `control.candidates` reads the availability again only on health, slow and preparation events. A call that loads a model changes the gate of the other models, and `control` shows the old answer until one of those events. Default on silence: the behavior stays. The cost of a wrong default is low: `control` shows a model as available that a call then refuses, and the call fails over. -> dismissed: owed under ## Board changes owed (docs/lanes/p2-gates.md)
- After row ai-router-16b lifts the hold on a Worker, a model that another model replaces on that Worker stays in the record. Nothing removes a load that did not fail. Default on silence: the replaced model keeps counting against the other engine. The cost of a wrong default is low today, because the hold refuses the replacement. -> dismissed: owed under ## Board changes owed (docs/lanes/p2-gates.md)
- When the target of a preparation no longer fits, the preparation does not try a smaller target that fits. Default on silence: no preparation runs, and the model that the call loaded serves. The cost of a wrong default is low: a target below the top one can outrank the loaded model, and it is not prepared. -> dismissed: the brief of the fix round asks for the event and no load. A fall-through to another target is a new rule for the owner, and the loaded model serves meanwhile
- No device without `shader-f16` ran bo5. For the five rows whose prebuilt record lists no required feature, the failure without the feature is a shader compile error that nobody observed. Default on silence: every WebLLM row stays blocked on such an adapter. The cost of a wrong default is low: a device that can run a row goes to the cloud. -> dismissed: owed under ## Board changes owed (docs/lanes/p2-gates.md)
- The `mutation-score` gate row fails: five files in its scope changed (`src/availability.ts`, `src/errors.ts`, `src/index.ts`, `src/memory-budget.ts`, `src/probes/device.ts`) and no mutation run measured this tree. The fix round adds `src/router.ts` and `src/streaming.ts`. -> dismissed: the `mutation-score` gate needs a mutation run on main after the merge, and the baseline is written there
- Two builds of one transformers.js row (WebGPU and WebAssembly) share one entry of the record. Default on silence: one peak counts for both. The cost of a wrong default is low: the case needs two routers with different devices in one page. -> dismissed: one page probes one device, so its routers choose one build of a row. Only a hand-built snapshot with another `hasGPU` makes two builds

- Two calls that run at the same time can load two models together. The gate is asked when `pickCandidates` runs, and a load waits in the engine queue after that. A review probe at `5f0e81d` loaded 2B and 0.8B together in an 8192 MB tab (8450 MB). Default on silence: the behavior stays. The cost of a wrong default is medium: the out-of-memory risk of ai-router-05f. -> dismissed: owed under ## Board changes owed (docs/lanes/p2-gates.md)
- One catalog id can have two engine builds in memory (a router with no Worker, then one with a Worker, then one with no Worker again), and the record counts the id once. Default on silence: one peak counts. The cost of a wrong default is low: the case needs three routers with different Workers in one page. -> dismissed: owed under ## Board changes owed (docs/lanes/p2-gates.md)

## Board changes owed

- Close ai-router-bo5. Reason: the probe reads `shader-f16`, and an adapter known to lack it offers no WebLLM model. Fixed in 0b1ed60, tests in 77ffe3c.
- Do not close ai-router-05f. The path of the observation is closed below 13858 MB: the gate subtracts loaded models (dda2958, 3f848ba, c2279be), failover asks it again (35b1039, 9e79b88), and the start of a preparation asks it again (3cc5464). Two things stay open. The Chrome 158 run forced a very large budget, and at 13858 MB or more the gate lets 4B load beside 2B, because that budget says that both fit. And with `prep: 'concurrent'`, or with two calls at the same time, two loads can still overlap. Suggested new `board.what`: "With prep 'concurrent' a preparation and the first call can load two models together, because each is gated before the other load is recorded. Two calls at the same time have the same gap: the gate is asked before a load waits in the engine queue. At a budget of 13858 MB or more, 4B beside 2B passes the gate by design." Keep its condition `human` and its label `needs-human`.
- Drop the row that the first round owed ("At the start of a preparation, nothing checks its target against the loaded models"). 3cc5464 fixes it.
- New row: No device without shader-f16 ran the shader-f16 block. Default: every WebLLM row stays blocked on such an adapter. Cost: low, a device that can run a row goes to the cloud. Condition: `human`.
- New row: `control` shows stale availability after a call loads a model, because it reads availability again only on health, slow and preparation events. Default: the behavior stays. Cost: low, a model reads as available, a call refuses it and fails over. Condition: `human`.
- New row: After row ai-router-16b, a model that another model replaces on a Worker stays in the record of loaded models. Default: the replaced model keeps counting against the other engine. Cost: low while the hold exists. Condition: `human`. It depends on ai-router-16b. No `gone:` pattern ripens on a fix of this defect: a fix adds a removal and leaves the hold code in place.
- New row: One catalog id can have two engine builds in memory, and the record of loaded models counts the id once. Default: one peak counts. Cost: low, the case needs three routers with different Workers in one page. Condition: `human`.
