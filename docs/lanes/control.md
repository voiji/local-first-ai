# Lane: control

Branch `lane/control`. Tasks T1, T2, T2b, T3, T4 and T5 of `docs/specs/2026-12-04-curated-ladder-plan.md`.
Board rows answered: ai-router-le8, ai-router-40f, ai-router-34j, ai-router-87m, ai-router-7kl.
All five suspected defects were reproduced by a failing test before any source change.

## T1, ai-router-le8: an upgrade toward a model that does not fit

Reproduced. The router is local only and every download fails. The device fits the three small WebLLM models.
After the last failure an `upgrade` event fired from `webllm/Qwen2.5-1.5B-Instruct-q4f16_1-MLC` to `webllm/Qwen2.5-7B-Instruct-q4f16_1-MLC`, which the device cannot load.
A child built afterwards with `control.with({})` also named the 7B model as `current`.

Fix. `recompute` in `src/index.ts` gained one step between "healthy and loadable" and the last resort: the highest-ranked entry that passes `canLoad`, with health ignored.
A cooldown ends and a device limit does not, so `current` stays on a model the device can load.

Decision for the case where no entry can load: `current` names the top-ranked entry with `degraded: true`, as before. `ControlCurrent` cannot be empty. No `upgrade` fires in that case.

A guard in `refresh` was tried and removed. No reachable state makes `recompute` return an entry that cannot load and that differs from `current`, so the guard was dead code.

Tests in `tests/index-control.test.ts`:

- `never announces an upgrade to a model the device cannot load, and current stays on one that can`
- `a child built after every download failed still names a model the device can load`
- `with no model the device can load, current is the top-ranked model, degraded, and no upgrade fires` (green before the fix. It pins the decision.)

## T2, ai-router-40f: the preparation target ignored the transformers.js flag

Reproduced. With no `transformersJs` flag `pickPrepTargets` returned four transformers.js entries.
A router with a cloud provider and transformers.js downloaded `transformers-js/onnx-community/Phi-4-mini-instruct-ONNX-GQA` and made it `current`.

Fix. `pickPrepTargets` in `src/prep-targets.ts` filters with `canLoad` from `src/availability.ts` in place of its own memory check.
The early return for a device with no GPU stays, and the GPU buffer check stays (see the judgment calls).

Tests in `tests/prep-targets.test.ts`:

- `offers no transformers.js entry when the snapshot does not say transformers.js is supported`
- `offers the transformers.js entries, ordered by quality with the others, when the snapshot says so`
- `offers only entries that pass canLoad, on a device that fits some models and not others`
- `keeps an entry whose vramMB exceeds the GPU buffer out, even where canLoad does not look at vramMB`
- `never downloads a transformers.js model and never makes one current`

The sanctioned edit of `tests/progressive.test.ts`, test `picks transformers-js entry as prep target when all webllm entries are cached`:

1. The fixture gained `transformersJs: true`, as the plan says.
2. A second change was needed in the same test. The `try { await r.model.doGenerate(...) } catch {}` block became `r.control.warm()`. With the flag, the transformers.js entries are servable, so the failed cloud call fell over to the real transformers.js engine, which tried to reach huggingface.co. The network guard of the suite failed the test. The expectation of the test did not change.

The head preparation target of the `fullDevice` fixture in that file moved from a transformers.js entry to a WebLLM entry. The tests derive it from `pickPrepTargets`, so none went red.

## T2b: the cache probe asks every local adapter

Reproduced. A transformers.js model whose adapter reports it as cached was absent from `cachedModels`.

Fix. `probeBrowser` in `src/probes/browser.ts` takes a second parameter `deps: ProbeBrowserDeps` with the field `localAdapters`, which defaults to the bundled local adapters.
It asks each adapter through `isCached` about each catalog entry. A throw or a rejection counts as not cached.

- A built-in adapter is asked nothing. The Prompt API adapter answers `true` for any id, and `cachedModels` means downloaded models.
- `webllmCandidates` still works. It replaces the WebLLM catalog as the list of ids to ask the WebLLM adapter about.
- The WebLLM cache is probed once per model, through the adapter. `probeBrowser` no longer calls `createCacheProbe`. Both paths call `hasModelInCache` with the same suffix.
- No adapter file changed.

Tests in `tests/browser-probe.test.ts`, group `probeBrowser: the cache answers of the local adapters`:

- `a model that its adapter reports as cached is in cachedModels, whichever adapter it is`
- `an adapter whose isCached rejects reports nothing as cached and leaves the other adapters alone`
- `an adapter whose isCached throws for one model still reports its other cached models`
- `a built-in adapter is asked nothing, so its models never count as downloaded`
- `webllmCandidates replaces the webllm catalog and leaves the other adapters on their own catalog`
- `the default adapters are the bundled local ones: a browser without storage reports nothing cached`

Order of work. The source edit came before the tests here, against the tests-first rule. The tests were then run against the original `src/probes/browser.ts`, copied back from `HEAD` for that run, and four of them failed.

**VERIFY-DONE: T2b (1), a transformers.js model in a browser. Spec `playwright/tests/cache-probe.pwtest.ts`, one run under the e2e lease, Google Chrome headless (`channel: 'chrome'`), a new profile, `probeDevice().hasGPU` true, 1 passed in 2.8 minutes. Observed: before the load `probeBrowser()` reported no cached model and the Cache API was empty; a router with a cloud provider ranked the three cloud models first and SmolLM2-360M last. One `doGenerate` through a router pinned to `transformers-js/onnx-community/SmolLM2-360M-Instruct-ONNX` succeeded after 164 s (18 characters of text). After a page reload `cachedModels` was exactly that one id, a new router ranked it first (the cached tier) and named it as `current` with `degraded: false`.

**VERIFY-DONE: T2b (2), a WebLLM model in a browser. Spec `playwright/tests/cache-probe.pwtest.ts`, the test named "WebLLM", one run under the e2e lease on 2026-12-04, Google Chrome 158 headless (`channel: 'chrome'`), a new profile, `probeDevice().hasGPU` true, 1 passed in 8.0 minutes, bundle built from f21fcd1. Observed: before the load `probeBrowser()` reported no cached model (`cachedModels` empty). The probe itself had created the cache `webllm/model`, with 0 entries. One `doGenerate` through a router pinned to `webllm/SmolLM2-360M-Instruct-q4f16_1-MLC`, the smallest WebLLM entry, succeeded after 477 s and fetched 7 weight files. After it `cachedModels` was exactly that one id on the same page. On a new page `cachedModels` was again exactly that one id, and that page sent 0 requests to the model hosts. The Cache API then held 9 entries in `webllm/model`, 1 in `webllm/config` and 1 in `webllm/wasm`. No IndexedDB database existed.

Also observed in the same run, and asserted by nothing:

- The probe said "cached" 2 s after the call started, 162 s before the model was usable. At that moment `transformers-cache` held `config.json`, `tokenizer_config.json` and `tokenizer.json`, and not the model file. The adapter's `isCached` looks for `config.json` only (owed row 2).
- A download that stops after `config.json` was not produced. From the point above, the probe would report such a model as cached.
- The model file the browser fetched with WebGPU is `onnx/model.onnx`, 1 448 145 769 bytes by a HEAD request, where the catalog says `sizeMB: 260` (owed row 7). The cache also held `generation_config.json` and two onnxruntime-web files from cdn.jsdelivr.net.

Still not verified in a browser:

- The real `isCached` of the WebLLM adapter against IndexedDB (the owed line above).

## T3, ai-router-34j: `prep-deferred` fired before the caller could listen

Reproduced. With Data Saver on, a listener attached right after `aiRouter()` returned received nothing.

Fix. The emit at construction in `src/index.ts` is deferred by one microtask with `queueMicrotask`.
A listener attached in the same tick as the `aiRouter()` call receives the event once. Events are still not replayed, which matches the other events and the `Signal<T>` convention.

Limit. A caller that awaits anything between `aiRouter()` and `control.on()` misses the event. The doc comment of `Control.on` says so.

Tests in `tests/index-options.test.ts`:

- `a connection that is slow at construction says why to a listener attached in the same tick, once`
- `a slow connection at construction says nothing when preparation was switched off by the caller`

The comment in `tests/progressive.test.ts` that said the event cannot be observed is rewritten.

## T4, ai-router-87m: a healthy pinned model read as degraded

Reproduced. `control.with({ pin })` on the second-ranked cloud model gave `degraded: true`. A pin given at construction did the same.

Fix. `degraded` is now `!servesNow(choice)`, where `servesNow` is "healthy and available", the rule that `candidates[].available` already used.
For a router with no pin the result is the same as before. A pinned model is judged on its own state. A pinned model in a health cooldown is degraded, which follows `docs/DESIGN.md` ("still subject to health + failover").

Tests in `tests/index-control.test.ts`:

- `a healthy pinned model that is not the top-ranked one is not degraded: it is the model that serves`
- `a pinned model that the cost ceiling keeps out of the candidates is not degraded either`
- `a pinned model in a health cooldown is degraded`

## T5, ai-router-7kl: `control.with()` skipped the configuration check

Reproduced. `with({ privacy: 'local' })` on a cloud-only router threw a bare `Error`. A value that the schema rejects was accepted.

Fix. Each control keeps the configuration as a caller writes it. `childConfig` puts the defined overrides on top, and `withOverrides` passes the result to `resolveConfig`, the function that `aiRouter()` calls.
The routing fields of the child come from that result through `buildRouterConfig`, the function the root uses. The hand copy of each field and the second copy of the pin check are gone.

- A child now throws `EmptyCandidatePoolError`, `MissingPinnedModelError` or `InvalidProviderConfigError`, each the class a fresh `aiRouter()` throws.
- `providers` stays the root's. The registry, the provider clients and the health records are shared, as before.
- `childConfig` must name every field of `Config`. A field added to `Config` is a compile error there until a child carries it (surprise 10 of the plan).
- Cost: each `with()` call builds a registry inside `resolveConfig` and discards it.

Tests in `tests/index-control.test.ts`:

- `privacy: 'local' on a cloud-only router throws the error a fresh aiRouter() throws`
- `a value that the configuration schema rejects is rejected by with() too`
- `a pin that no configured provider serves still throws MissingPinnedModelError`
- `a valid override leaves the router and its registry in place`

## Fixes after the adversarial review

Three defects, each reproduced by a failing test before the source change. All three fixes are in `src/index.ts`.

### R1: `with()` read the caller's configuration object each time (a regression of T5)

Reproduced. After `aiRouter(input)`, a change to `input` changed what `control.with({})` built: `input.privacy = 'local'` gave a local-only child, a removed provider key threw `NoProvidersError`, an emptied `apiKey` inside a provider object threw `InvalidProviderConfigError`.

Fix. `snapshotConfig` copies the configuration once, at the `aiRouter()` call, and the router and every child read the copy. The copy is the output of the configuration schema's parse, which builds a new object at every level: the configuration, `providers`, a per-provider object and its `headers`, the object form of `local`, and the record form of `quality`. Functions (`fetch`, a `quality` function) are kept by reference.
`withOverrides` copies the child's configuration the same way, so an override object is read once too.

Tests in `tests/index-control.test.ts`, group `a router depends on its configuration as it was when aiRouter() was called`:

- `a top-level field set on the input object afterwards reaches neither the router nor a child`
- `a provider key removed from the input object afterwards is still there for a child`
- `a field changed inside a provider object afterwards is not read by a child`
- `a score changed in the quality record afterwards moves no candidate of the router or of a child`
- `an override object changed after with() returned is not read by a grandchild`

### R2: a pinned control lost its pin when a preparation finished (older than this lane)

Reproduced. With a pin on a cloud model, a cloud provider plus WebLLM, and `warm()`, `current` became `webllm/Qwen2.5-7B-Instruct-q4f16_1-MLC` and an `upgrade` event fired, while the router went on serving the pin.

Fix. `outranksCurrent` answers `false` when the control's own configuration has a pin. A finished preparation then changes neither `current` nor fires `upgrade` for that control.
Each child has its own configuration, so a pinned child stays on its pin while its unpinned parent moves to the prepared model.

Tests, group `a pinned control and a preparation that finishes`:

- `a control pinned at construction keeps its pin and announces no upgrade`
- `a pinned child keeps its pin while its unpinned parent moves to the prepared model, with one upgrade`

Limit. Controls of one router share one event emitter. A listener attached through the pinned child still receives the `upgrade` event of the parent.

### R3: `degraded` of a control that already exists never changed (owed row 3 of the first report)

Reproduced. The current model went into a health cooldown and `current.degraded` stayed `false`, for a pinned control and for an unpinned one.

Fix. `refresh` no longer returns when the id is unchanged. When `current` keeps its model, `refresh` describes that model again (`describe`: id, provider, local, `degraded`) and sets the result.
For an unpinned control `recompute` names another model while the current one is in its cooldown. That other model does not outrank the current one, so `current` keeps its model, and `degraded` is now derived for the kept model.
The `current` signal compares field by field (`sameCurrent`, passed as the `equals` option that `createSignal` already had). A `set` that changes no field reaches no subscriber. `src/signal.ts` did not change.

Limit. Nothing runs when a cooldown ends. `degraded` goes back to `false` on the next health change or preparation event after the cooldown, not at the moment it ends. The tests move the clock with `setSystemTime` and then cause an unrelated health change.

Tests:

- group `the degraded flag of a control that already exists follows the health of its model`: `an unpinned control: degraded turns true when its model fails, false after the cooldown, one update each` and `a pinned control: degraded turns true when the pinned model fails, false after the cooldown, one update each`. Each counts the subscriber calls: one per change, none for a health change that leaves the model as it was.
- `a pinned model in a health cooldown is degraded` now checks the control that existed before the failure, and a new child as before.

New helper: `tests/helpers/anthropic-endpoint.ts`, an in-memory Anthropic endpoint where a test chooses which models fail. `tests/index-wiring.test.ts` has its own copy of the same function, which this lane may not edit.

One test of this lane goes red with R3 and was left as it is, because the brief allows no edit of it: `never downloads a transformers.js model and never makes one current` in `tests/prep-targets.test.ts`. It expects `current` to equal the value from before a failed call. The call puts the current model in its cooldown, so `degraded` is now `true`. The line `expect(r.control.current.get()).toEqual(before)` needs `{ ...before, degraded: true }`.

## Judgment calls

- R1 uses the schema's parse as the copy and does not copy field by field. A provider added to the schema is copied with no further change. The tests for nested objects pin that the parse returns new objects.
- R1 also copies the configuration of a child, which the review did not ask for. It is the same defect one level down.
- R2 puts the pin check in `outranksCurrent`, the one question both `refresh` and the preparation handler ask.
- R3 leaves the `candidates` signal as it was: it still notifies on every refresh, with a new array.
- T2 keeps the GPU buffer check of `pickPrepTargets` beside `canLoad`. `transformersJsAdapter.canLoadEntry` does not read `vramMB`. With `canLoad` alone, a transformers.js model larger than the GPU buffer becomes a download target, which it was not before. The check is redundant once that adapter rejects such an entry.
- T2 keeps the early return for a device with no GPU. Its comment calls the rule deliberate.
- T2b skips built-in adapters.
- T3 defers the event and adds no state. A readable state adds public surface, and `docs/DESIGN.md` fixes that surface.
- T4 includes health in the rule for a pinned model.
- T5 derives the child from `resolveConfig` and not only checks with it. One derivation cannot disagree with itself.

## Verification

After the three review fixes:

- `bun test tests/`: 1051 pass, 1 fail, 1052 tests, 69 files, three runs in a row with the same counts. Before the review fixes: 1043 pass. 9 tests are new. The 1 fail is the test in `tests/prep-targets.test.ts` named under R3.
- `bun run typecheck`: no output from `tsgo --noEmit`, exit 0.
- `bun run lint`: `Checked 225 files`, no fixes, and the no-cast check passed.
- `bunx oxlint` (the `slop-check` gate row, which `bun run lint` does not run): no error. The warnings that remain are in `src/adapters/webllm.ts` and `examples/playground.ts`, which this lane did not touch.
- `AGENTS.md` is named by `CLAUDE.md` and is absent from the worktree. The rule on DOM globals was read from the lint configuration only. `queueMicrotask` passes every lint row.
- `bunx vitest run tests/drift-referents.test.ts --exclude '.stryker-tmp*/**' --exclude '**/node_modules/**'`: 39 passed of 39. The test lists files with `git ls-files`, so this pass did not read this report or the new spec, which are untracked.
- The browser run: see the `VERIFY-DONE` line under T2b.
- The mutation run was not done. This lane changes three files of the `mutate` list, so the `mutation-score` gate is stale until the rerun the plan schedules after the merge.

Red before the fix, one line each:

- T1: `+ "to": "webllm/Qwen2.5-7B-Instruct-q4f16_1-MLC"` where `[]` was expected (`tests/index-control.test.ts`).
- T2: `+ "transformers-js/onnx-community/Phi-4-mini-instruct-ONNX-GQA"` in the downloads where `[]` was expected (`tests/prep-targets.test.ts`).
- T2b: `- "transformers-js/onnx-community/SmolLM2-360M-Instruct-ONNX"` missing from `cachedModels`, received `[]` (`tests/browser-probe.test.ts`, run against the original `src/probes/browser.ts`).
- T3: expected `[{ reason: "network", target: "webllm/Qwen2.5-7B-Instruct-q4f16_1-MLC" }]`, received `[]` (`tests/index-options.test.ts`).
- T4: `- "degraded": false` and `+ "degraded": true` (`tests/index-control.test.ts`).
- T5: `Expected constructor: EmptyCandidatePoolError`, `Received constructor: Error` (`tests/index-control.test.ts`).
- R1: `NoProvidersError: ai-router: no providers configured or no candidates derivable`, thrown by `with({})` after the provider key was removed; `InvalidProviderConfigError: ... 'providers.anthropic.apiKey': Invalid length` after the key was emptied; `+ "id": "webllm/Qwen2.5-7B-Instruct-q4f16_1-MLC"` where the cloud model was expected after `privacy` was set.
- R2: `- "id": "anthropic/claude-sonnet-4-6"` and `+ "id": "webllm/Qwen2.5-7B-Instruct-q4f16_1-MLC"`, for the pinned root and for the pinned child.
- R3: `- "degraded": true` and `+ "degraded": false`, for the unpinned control, the pinned control and the strengthened test.

## Board changes owed

Close, each with its test as the evidence:

- ai-router-le8
- ai-router-40f
- ai-router-34j
- ai-router-87m
- ai-router-7kl

New rows, one per defect that this lane found and did not fix. Default on silence for each: the behavior stays.

1. `transformersJsAdapter.isCached` (`src/adapters/transformers-js.ts`) looks for `config.json` only. Measured in Chrome: the probe reports the model as cached 2 s into a download that took 164 s. By `tierOf` in `src/pipeline/ranking.ts`, a router built from a snapshot taken in that window, or after a download that stopped early, would rank the model in the cached tier, above cloud; that was not observed. Cost: medium. Condition: `human` (a fix may still read `config.json`, so no pattern in the adapter file tells fixed from unfixed; the check is a run of `playwright/tests/cache-probe.pwtest.ts` that records `cachedWhileLoading: null`).
2. `transformersJsAdapter.canLoadEntry` does not compare `vramMB` with `gpuMaxBuffer`, so a transformers.js model larger than the GPU buffer reads as available and can become `current`. `pickPrepTargets` in `src/prep-targets.ts` carries its own copy of the GPU-buffer check for that reason: one rule in two places. Cost: medium. Condition: `gone:src/prep-targets.ts|device\.gpuMaxBuffer` (the pattern matches the filter line and nothing else in the file today). When the line goes, the test `keeps an entry whose vramMB exceeds the GPU buffer out, even where canLoad does not look at vramMB` in `tests/prep-targets.test.ts` must still pass.
3. A second `control.warm()` after a finished preparation runs the loader again for the target that is already cached. Observed: the loader ran twice for `webllm/Qwen2.5-7B-Instruct-q4f16_1-MLC`. The doc comment of `warm()` says a repeated call does nothing. Cost: low to medium, a repeated download check. Condition: human.
4. `control.with({ providers })` ignores the `providers` override without a word. This is older than this lane. Cost: low. Condition: human.
5. One finished preparation fires `upgrade` once per unpinned control of the router, on the one emitter they share. Observed: a router and one `with({})` child gave two identical events to one listener. Found during R2; older than this lane. Cost: low. Condition: human.
6. Settled, no row needed: the browser check of T2b part (2), the WebLLM path of the cache probe, ran. See the second `VERIFY-DONE` line under T2b.
7. The catalog says `sizeMB: 260` for `transformers-js/onnx-community/SmolLM2-360M-Instruct-ONNX`, from the smallest q4-class file. With WebGPU the browser fetched `onnx/model.onnx`, which is 1 448 145 769 bytes (a HEAD request). `sizeMB`, `vramMB` and `peakMemoryMB` may describe a file the adapter does not load. Found in the browser run; not examined further. Cost: medium, the memory gates may pass a model that does not fit. Condition: human.
8. `docs/DESIGN.md` says a pin is "still subject to health + failover". Observed in the R3 tests: a call on a pinned router has one candidate and fails with `RouterError`, "all-exhausted (1 attempts)". The document and `src/router.ts` disagree; this lane may edit neither. Cost: low. Condition: human.

Settled since the first version of this report, and no longer owed: the `degraded` flag of an existing control (R3), and the browser checks of a transformers.js model and of a WebLLM model (the two `VERIFY-DONE` lines).

Owed to the test suite, outside this lane's permission: the one-line change in `tests/prep-targets.test.ts` named under R3.

Documents outside the file list of this lane that are now out of date:

- `docs/lanes/mutation-scope.md` says `src/probes/browser.ts` has no parameter for a test. That is no longer true.
- The same file counts 10 survivors on an event no caller can receive and 3 survivors behind the `with()` defect. Both groups are reachable now.
- Surprise 16 of the plan is resolved.
