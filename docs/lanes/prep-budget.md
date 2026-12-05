# Lane: prep-budget

The suspected defect: a background preparation that takes longer than its 60 second budget is given up, and the local model never serves on that page. Tier: tracer. Base: 3b0badd.

## The facts, from the code at 3b0badd

Confidence: high. Each point was read in the code, and the browser run below agrees.

**At budget expiry.**

- `src/prepare.ts` started a timer of `budgetMs` (default 60 000) in `start`. The timer set the reason `budget` and aborted the signal of the run.
- The default loader (`defaultEngineLoader` in `src/index.ts`) passes that signal to one `doGenerate` on the local model. `loadFirst` in `src/adapters/serial-model.ts` answers a caller that aborts during a load at once (its rule 4). So the loader rejected, and the status became `downgraded` with reason `budget`.
- The rotation subscriber in `aiRouter()` returns early for every reason but `error`. So for `budget` there was no `prep-error` event, no health mark, no entry in the `tried` set, and no next target. A second download did not start.
- No other event fired. `wirePrepareIntoControl` set `control.status` to `'ready'` and `control.progress` to `null`, and called `refresh`. The model was not in `cachedModels`, so `control.current` stayed on the cloud.
- `control.progress` with the default loader: `0` at the start and `1` at the end of a load that finishes. At the budget it went from `0` to `null`. The report that it only gives 0 and 1 is true. A loader of the caller (`loadEngine`) reports real fractions and they reach `control.progress`.

**When the orphaned load finished.**

- The provider cannot stop a load. `loadFirst` keeps the turn of the engine's queue until the load settles. The files reach the browser cache.
- Nothing listened. `cachedModels` gets a model only on the status `ready`. No status changed, no event fired, `control.current` stayed on the cloud, and every later call went to the cloud.
- The trigger of `src/prep-trigger.ts` fires once per router. So no later call started a preparation again.
- Only `control.warm()` did. It started a new run with a new budget. Its `doGenerate` waited in the engine's queue behind the running load. If the load ended inside the new budget, the model became `ready`. If not, the run was given up again.

**A second page load.** An application that passes `probeBrowser()` as `availability` gets the model in `cachedModels`. It ranks in the cached tier, above the cloud, and `control.current` names it from the start. The first call loads it from the browser cache. With no snapshot the default is no GPU, and no local model serves at all.

So the reported behavior is confirmed. On a first visit with a load longer than 60 seconds, the local model never served until a reload.

## The decision

The budget no longer ends a run. It is the time after which a run that still loads is reported as slow.

- `src/prepare.ts`: the timer aborts nothing. When it fires and the run still loads, it calls `onSlow(target, elapsedMs)` once. The run then ends as `ready`, or as `downgraded` with `error` or `aborted`, like any other run. The reason `budget` is removed from `DowngradeReason`: no run can end with it.
- `src/events.ts`, `src/index.ts`: one new event, `prep-slow`, with `{ target, elapsedMs }`. `control.status` stays `'preparing'`. When the load ends, `upgrade` fires and `control.current` moves, through the code path of a fast load.
- No second load starts beside a running one. The status stays `preparing`, so `start` returns at once for a second `control.warm()` and for any other target. The rotation to the next target still runs only after a load fails.
- `budgetMs` keeps its name and its default. Its meaning changed from a cap to the time of the slow signal. `CHANGELOG.md` says so.
- A load that fails ends in `downgraded` with reason `error`, before the budget or after it. The abort by the connection (`prepare.abort()`) works as before.

Why this and not a longer budget: any cap gives up on a download that goes on. The cap was the fiction, not its length.

Why an event and not a status value: `control.status` is `'ready' | 'preparing'`, and the preparation is still preparing. A third value changes a public type that callers switch on. One event adds to the surface and changes nothing that exists.

`elapsedMs` is the measured time since the start, and never less than the budget. A timer in a background tab can fire late, so the measured time can be larger.

## Public surface delta

- New event `'prep-slow'` on `control.on`, payload type `PrepSlowEvent` (`target: string`, `elapsedMs: number`), exported from the package.
- `prep.budgetMs`: same name, same default, new meaning (see above).
- A `loadEngine` of the caller no longer sees its signal abort at the budget. When the connection turns constrained during the load, the signal aborts. Nothing else aborts it.
- Nothing was removed from the public types. `DowngradeReason` and `PrepareDeps.onSlow` are internal.

## Progress

Both provider packages offer real download progress. `createSessionWithProgress(onDownloadProgress?)` in `node_modules/@browser-ai/web-llm/dist/index.d.ts` and in `node_modules/@browser-ai/transformers-js/dist/index.d.ts` takes a callback that receives a number from 0 to 1.

The library does not use it. `loadFirst` in `src/adapters/serial-model.ts` calls `createSessionWithProgress()` with no argument, and the `LoadableModel` type declares it with none. The default loader reaches the provider only through `doGenerate`, which has no place for a callback. To pass the fractions on, the adapter files must change, and they are outside this lane's allowlist. Not changed. See the first row under "Board changes owed".

What this lane did: a test shows that fractions from a `loadEngine` of the caller reach `control.progress` unchanged, before the budget and after it. `docs/DESIGN.md` now says what the default loader reports.

The second pass changed this. The adapters now pass the fractions on. See "Second pass", point 4.

## Tests

`bun test tests/`: 1312 pass, 0 fail, 73 files. At 3b0badd, measured: 1297 pass.

With the three `src/` files of the fix reverted and the new tests in place: 1297 pass, 15 fail. The 15 are the new and rewritten tests.

- `tests/properties-prepare.test.ts` (the injected timer): the cleanup property now runs every outcome with and without the budget passing first. Removed: the `budget` row of the outcome table and the test "a loader that ignores the budget abort and resolves still ends 'budget'". Both asserted the behavior that is the defect. Ten new tests:
  - the slow report fires once, with the target and at least the budget
  - the measured time is used for a timer that fires late
  - a load that finishes after the budget ends `ready`
  - a load that fails after the budget ends `error`
  - an unhandled rejection after the budget ends `error`
  - `start()` after the budget starts no second load
  - progress after the budget reaches the status
  - `abort()` after the budget ends `aborted`
  - the timer of an earlier run reports nothing for the next run
  - a run with no `onSlow` goes on
- `tests/prepare.test.ts`: the test of the `budget` reason became three tests with real timers: slow once then `ready`, a failure after the budget, and no slow report for a fast load.
- `tests/progressive.test.ts`: the test "budget exceeded, prep downgrades, no upgrade event" asserted the defect and is replaced by five router tests: the event once, then the upgrade and `current` on the local model. No other load from the next target, from `warm()` or from a call. A failure after the budget gives `prep-error` and then the next target. Fractions reach `control.progress`. A fast load fires no `prep-slow`.
- `tests/index-wiring.test.ts` to `tests/index-options.test.ts`: the test "a preparation that gives up without an error still makes the control look again" used the budget as its non-error end. It moved to the connection tests and now ends the preparation by a connection that turns slow. Its assertions are unchanged.

`bun run typecheck` and `bun run lint` pass.

## Chrome

Spec: `playwright/tests/prep-slow.pwtest.ts`. Google Chrome headless (`channel: 'chrome'`), Apple M1 Pro, WebGPU present, a new empty profile per run, under the e2e lease. The cloud endpoint is a route handler of the spec. The target is `webllm/SmolLM2-360M-Instruct-q4f16_1-MLC` (7 weight files). Times are milliseconds since the router was built.

The speed of the model host changed between runs on the same day: a whole load took 7 seconds in two runs and more than 300 seconds in two others. A budget of 2 000 is shorter than every load seen. One run uses the default budget.

**Before the fix (bundle built from 3b0badd, budget 2 000): 1 failed.**

| What | Time |
|---|---|
| first call answered by the cloud ("answer from claude-sonnet-4-6") | 5 to 19 |
| status `preparing` | 18 |
| status `ready`, progress `null`, no event | 2 149 |
| last weight file requested (the download went on) | 6 332 |
| `probeBrowser()` reports the model as cached | 14 210 |
| later call, answered by the cloud | 44 328 |

No `upgrade`. No `prep-error`. `control.current` was `anthropic/claude-sonnet-4-6` at the end. The cloud endpoint got 2 requests. The model was in the browser cache and nothing used it. One model repository was requested, and each of the 7 weight files once.

**After the fix (budget 2 000): 1 passed.**

| What | Time |
|---|---|
| first call answered by the cloud | 4 to 23 |
| status `preparing` | 23 |
| `prep-slow` `{ target, elapsedMs: 2000 }`, once | 2 024 |
| last weight file requested | 5 236 |
| `upgrade` to the local model, status `ready`, `current` local | 7 043 |
| later call, answered by the local model in 138 ms | 8 059 |

The cloud endpoint got 1 request in the whole run. One model repository, 7 weight files, 7 weight requests: no second download.

**After the fix, the default budget (no `budgetMs` given, `PREP_SLOW_DELAY_MS=75000`): 1 passed in 6.6 minutes.**

The spec held the request for the first weight file back for 75 seconds and then let it go out unchanged. No other request was touched.

| What | Time |
|---|---|
| first call answered by the cloud | 6 to 19 |
| status `preparing` | 19 |
| `prep-slow` `{ target, elapsedMs: 60002 }`, once | 60 021 |
| `upgrade` to the local model, status `ready`, `current` local | 392 056 |
| later call, answered by the local model in 145 ms | 392 867 |

The load took 392 seconds, 332 seconds past the budget. The delay explains 75 of them. The next run, with no delay, took 320 seconds, so the rest is the model host. The status was `preparing` for the whole time, with one `preparing` and one `ready`. No `prep-error`. The cloud endpoint got 1 request in the whole run. One model repository, 7 weight files, 7 weight requests.

**After the fix, the committed tree (07f5936, budget 2 000, no delay): 1 passed in 5.4 minutes.**

This is the spec as committed, at its defaults. The slow load here is the model host's own.

| What | Time |
|---|---|
| first call answered by the cloud | 4 to 17 |
| status `preparing` | 16 |
| `prep-slow` `{ target, elapsedMs: 2001 }`, once | 2 017 |
| `upgrade` to the local model, status `ready`, `current` local | 319 572 |
| later call, answered by the local model in 139 ms | 320 588 |

The load took 320 seconds, more than five times the default budget, with no help from the spec. Before the fix this page stayed on the cloud. The cloud endpoint got 1 request in the whole run. One model repository, 7 weight files, 7 weight requests.

**VERIFY-DONE: the fix in real Chrome. Four leased runs of `playwright/tests/prep-slow.pwtest.ts` on 2026-12-05, Google Chrome headless, a new profile each. (1) Before the fix, bundle from 3b0badd: 1 failed, status `ready` at 2 149 ms with no event, the model cached by 14 210 ms, no `upgrade`, the later call at 44 328 ms answered by the cloud, 2 cloud requests. (2) After the fix, the tree of 7b87ba1 before its commit and the spec before its two switches, budget 2 000: 1 passed, `prep-slow` at 2 024 ms, `upgrade` at 7 043 ms. (3) After the fix, the tree of 7b87ba1 and the spec as committed, default budget, one request held for 75 s: 1 passed, `prep-slow` at 60 021 ms, `upgrade` at 392 056 ms. (4) The committed tree 07f5936, the spec at its defaults: 1 passed, `prep-slow` at 2 017 ms, `upgrade` at 319 572 ms. In runs 2 to 4 the later call was answered by the local model and the cloud endpoint got 1 request. In each run 7 weight files were requested once each, from one model repository.

## Second pass

A review found defects in the first pass. This pass corrects them. Base: 8bcc090, the merge of `main` into the lane. Tier: tracer.

### 1. A rejection of other code no longer ends a load (e832cc7, f204b55, 98a3429)

The defect: `src/prepare.ts` listened to every unhandled rejection in the page and ended the run on each one. A load lasts minutes. A request of other code that rejected in that time gave `prep-error` and a health mark. The rotation then started the next target beside the first load. The end of the first load changed nothing.

The question was: can a test of the reason say "this rejection is a failure of this load"? The answer is no. The facts:

- Commit 61685ed added the listener for a cache write that transformers.js did not wait for. In `@huggingface/transformers` 4.2.0 the browser path waits for its cache writes or catches them. A failed write now rejects the load itself.
- `@mlc-ai/web-llm` 0.2.83 leaves promises with no handler in a few places (`device.lost.then(...)`). Their reasons are plain platform errors.
- A plain platform error (a `DOMException` of the Cache API, a `TypeError`) carries no mark of the engine. A failed analytics request gives the same error.
- The one error with a mark is `LoadSettingError`. Both provider packages throw it from their load step. The AI SDK also throws that class for a missing setting of a cloud package, so the class alone is no mark. The message of the load step is the second part of the mark. But they throw it into the promise that the loader waits for, so the loader sees it without a listener.

So the rule is the fallback of the task:

- `createPrepare` takes `ownsRejection(reason)`. If it answers true, the rejection ends the run. If it answers false, nothing changes. With no `ownsRejection`, no rejection ends a run.
- `src/index.ts` passes `isEngineLoadError`. It is true for a `LoadSettingError` with a message that starts with `Failed to initialize WebLLM engine` or `Failed to initialize TransformersJS model`. It is false for every other reason. `tests/local-engine-pins.test.ts` holds the two messages against the sources of the packages.
- With the default loader, the load error of the preparation reaches the loader and not the listener. So the listener can only end a run on the error of another load. A router that passes no `ownsRejection` has no window at all. That is a choice for the owner, and this pass kept the listener because the task asked for a rule.
- The listener leaves at the moment the budget passes. After that only the result of the loader ends the run.
- One loader at a time. This guard is an addition of this pass. The task asked for the result, no second download while a load runs, and named no means. If a run ends while its loader still runs, the loader of the next run starts after that loader settles. A run that is aborted during that wait ends at once, and its loader never starts.

The window that remains lasts from the start of a run to the end of the budget, 60 seconds by default. In that window, a load error of a local engine with no handler ends the run. That error can come from another load in the page: a second router, or a direct use of a provider package. The run then ends while its own load still runs. The target gets a health mark. No second download starts beside the load: the next target waits. But the end of the first load goes unnoticed, and the next target then downloads. After the budget the window is closed.

What is no longer caught: a failure that an engine leaves in a detached promise with a plain platform error. If the loader then never settles, `control.status` stays at `'preparing'`. That is row 2 below.

### 2. No `prep-slow` after an abort (9f48fd2)

The budget timer now also requires that the signal of the run is not aborted. The test uses a loader that ignores the abort.

### 3. The warm-up generation stops at one token (a2915fa)

The default loader asked for a generation with no cap. It now passes `maxOutputTokens: 1`. The loader moved to `src/prep-trigger.ts` as `warmUpLoader(modelFor)`, so that a test can give it a fake model. `src/index.ts` keeps the lookup of the entry and of its client.

### 4. Real progress (6cb5e78)

- `LoadableModel.createSessionWithProgress` takes the progress callback of the provider. `loadFirst` takes an optional progress callback and passes it on.
- The seam: the default loader gets a `LanguageModelV4` from the adapter, and the call options have no place for a callback. An adapter hands out one instance per model, so a callback given at build time reaches the first caller only. So `src/adapters/serial-model.ts` keeps the watchers by model: `watchLoadProgress(model, listener)` and `reportLoadProgress(model, fraction)`. Each adapter passes `reportLoadProgress` for its model to `loadFirst`. No public type changed. `src/adapters/types.ts` is unchanged.
- `warmUpLoader` watches the model during its generation. If a fraction is above the last one and below 1, the loader passes it on. Every other value is dropped. It reports 1 itself, after the generation.

A limit, seen in Chrome (see below): with transformers.js the fraction is near 1 after one second and stays there. That is row 5 below.

### 5. The Chrome spec (49fe3a8)

- The lower bound of the slow signal was behind `//` on a comment line. It is asserted now, and so is `elapsedMs >= BUDGET_MS`.
- New assertions: `control.progress` takes a value strictly between 0 and 1, its values only rise, and the weight requests are 7.
- New scenario: right after the first call, the page leaves `Promise.reject(new Error('unrelated'))` with no handler. The page's own listener must see it after `preparing` and before `prep-slow`. The run must end in `upgrade` with no `prep-error` and 7 weight requests.
- In the scenario with no stray rejection, the page must see no unhandled rejection at all.

### 6. Documents (e229604, 950f3fd)

Each sentence under a `TODO(prep-budget)` line is rewritten, and the six marker lines are gone. `prep-slow` is in the event table of `README.md` and in the `Control` block of `docs/DESIGN.md`. `examples/quickstart.ts` shows the download fraction and the slow signal. `CHANGELOG.md` and `docs/DESIGN.md` now give the condition of `upgrade`: the prepared model outranks the model that serves. "63 s to 482 s" is replaced by the runs of this report.

### Tests of the second pass

`bun test tests/`: 1355 pass, 0 fail, 74 files. At 8bcc090: 1320 pass.

Tests that asserted the defect, and what replaced them:

- `tests/properties-prepare.test.ts`: "an unhandled rejection after the budget still ends the run" is removed. Five tests are new. A rejection that is not owned changes nothing and the load ends `ready`, for seven kinds of reason. With no `ownsRejection` no listener is attached. The answer of `ownsRejection` decides. The listener leaves at the budget. It also leaves there for an aborted run and for a run with no `onSlow`.
- `tests/prepare.test.ts`: "catches mid-prep unhandledrejection" used a plain `Error`. It is now two tests with the real event: a rejection of other code changes nothing, and an owned rejection fails the run.
- The cleanup property in `tests/properties-prepare.test.ts` expected one listener after the budget. It now expects none, removed once.
- About twelve tests used a rejection only as a way to end a run. Their assertions are unchanged. The helper `manualLoader` now owns every rejection by default.
- "progress from an earlier run of the SAME target" gained two steps: the first loader settles before the second one starts.

More new tests:

- one loader at a time: six
- the slow report after an abort: one
- `warmUpLoader`: eleven, one of them a property
- `loadFirst` and `watchLoadProgress` with a fake model that reports fractions: six, for both adapters
- router tests in `tests/progressive.test.ts` that dispatch the real event: three

With `src/prepare.ts` of a2915fa and the new tests: 10 tests of `tests/properties-prepare.test.ts` fail.

### Chrome, second pass

Spec: `playwright/tests/prep-slow.pwtest.ts`, as committed in 49fe3a8. Tree: f204b55, the last commit of this pass that changes `src/`. Google Chrome headless (`channel: 'chrome'`), Apple M1 Pro, under the e2e lease, `LOCAL_MODEL=1`, budget 2 000, a new empty profile for each scenario. Target `webllm/SmolLM2-360M-Instruct-q4f16_1-MLC`. Times are milliseconds since the router was built. The model host was fast in these runs.

| What | No stray rejection | With the stray rejection |
|---|---|---|
| first call, answered by the cloud | 8 to 33 | 4 to 16 |
| status `preparing` | 33 | 15 |
| the page sees `Error: unrelated` with no handler | none | 19 |
| `prep-slow`, once | 2 033, `elapsedMs` 2000 | 2 016, `elapsedMs` 2001 |
| first value of `control.progress` above 0 | 0.163 at 3 786 | 0.163 at 3 423 |
| a middle value | 0.653 at 3 883 | 0.653 at 3 520 |
| last value below 1 | 0.980 at 5 456 | 0.980 at 4 872 |
| `upgrade` to the local model, status `ready` | 6 874 | 6 237 |
| later call, answered by the local model | 8 065, in 172 ms | 8 060, in 210 ms |
| `prep-error` events | 0 | 0 |
| cloud requests in the whole run | 1 | 1 |
| weight files and weight requests | 7 and 7 | 7 and 7 |

`control.progress` took 8 values in each run: 0, six values between 0 and 1, and 1.

An earlier run of the same spec at the tree of 6cb5e78 gave the same result: 2 passed, `upgrade` at 6 477 ms and at 6 314 ms.

The same spec with `src/prepare.ts` and `src/index.ts` of a2915fa (the old rule): the scenario with the stray rejection failed. `prep-error` fired at 14 ms with `final=true`. The status went back to `ready` at 14 ms. No `prep-slow` and no `upgrade` came. The model was in the browser cache at 10 068 ms. The later call at 40 201 ms was answered by the cloud, and the cloud got 2 requests.

**VERIFY-DONE: the second pass in real Chrome, 2026-12-05. Leased runs of `playwright/tests/prep-slow.pwtest.ts`. (1) Tree of f204b55: 2 passed. No stray rejection: `prep-slow` at 2 033 ms, progress 0.163, 0.653, 0.980, `upgrade` at 6 874 ms. With the stray rejection at 19 ms: `prep-slow` at 2 016 ms, progress 0.163, 0.653, 0.980, `upgrade` at 6 237 ms, 0 `prep-error`. In both, the local model answered the later call, the cloud got 1 request, and 7 weight files were requested once each. (2) The old rule: 1 passed, 1 failed. The stray rejection gave `prep-error` at 14 ms, no `upgrade`, and 2 cloud requests.

**VERIFY-DONE: the progress of a transformers.js load in real Chrome, 2026-12-05. One leased run of a script that is not in the repository. Tree of e229604, target `transformers-js/onnx-community/SmolLM2-360M-Instruct-ONNX`, budget 2 000, a new empty profile, started with `control.warm()`. `prep-slow` at 2 003 ms, `upgrade` at 9 616 ms, no `prep-error`, no unhandled rejection. `control.progress` took 41 values. It read 0.273 at 957 ms and 0.99997 at 960 ms, and kept that value until 1 at 9 616 ms. So the path works, and the number does not show the download.

### After the last review (98a3429, 4ab210a)

A review of the finished pass found that the owner test was too wide. Commit 98a3429 narrows it to the class and the two messages, with tests first. The numbers at 4ab210a:

- `bun test tests/`: 1355 pass, 0 fail. `bun run build`: success.
- `bash scripts/e2e-full.sh` stamped 4ab210a with 5 passed, 0 failed, 8 skipped.
- The leased Chrome spec, fresh profile: 2 passed in 22.8 s. No stray rejection: `prep-slow` at 2 049 ms with `elapsedMs` 2 001. Progress was 0.163 at 3 849 ms, 0.653 at 3 991 ms and 0.980 at 5 459 ms. `upgrade` came at 6 887 ms. With a stray rejection at 38 ms: `prep-slow` at 2 032 ms, the same three fractions, `upgrade` at 7 062 ms, no `prep-error`. Each scenario made 1 cloud request.
- `bun run gates` stops at `mutation-score`, stale, as before. Every row before it is ok or skip.
- A filtered mutation run of `src/index.ts`: 492 mutants, 73 survived (baseline 83). Every mutant of the owner test was killed. One survivor is on a line of this pass: the body of the model builder in `defaultEngineLoader`. No unit test builds a real local model, and the Chrome spec covers that body.

### Outside the allowlist, second pass

Nothing outside the allowlist was changed.

- `src/adapters/types.ts` was not needed.
- `src/dom-glue/` is unchanged, and one comment in it is now stale. The comment of `addUnhandledRejectionListener` in `src/dom-glue/index.ts` gives a failure of the Cache API in transformers.js as its example. The preparation no longer ends on that rejection. The comment was reported and not changed, because the helper itself needed no change.
- The documentation hook reports the style hits that `docs/DESIGN.md`, `CHANGELOG.md` and `docs/DEPLOYMENT.md` had before this pass: 135, 28 and 43. This pass added none, and they were left.

## Outside the allowlist

- `tests/properties-prepare.test.ts` was changed. The allowlist names `tests/prepare*.test.ts`, which this file does not match. It holds the injected timers that the task points to. Two of its tests asserted the old behavior, so no honest fix leaves it green. A copy of its setup in a new file is a test clone.
- `tests/index-options.test.ts` matches `tests/index-*.test.ts` and gained the moved test.

Three places were out of date after the first pass: the event list of `README.md`, the `Control` block of `docs/DESIGN.md`, and the comment on `budgetMs` in `examples/prep-policies.ts`. The second pass corrected all three.

The documentation hook of this machine reports style hits on lines of `docs/DESIGN.md` and `CHANGELOG.md` that this lane did not write. They were left.

## Gates

`bun run gates` at 07f5936 stops at the row `mutation-score`: FAIL, stale. The baseline was measured at bb2261b, and `src/events.ts`, `src/index.ts` and `src/prepare.ts` changed since. The 20 rows before it: 16 ok, 4 skip (`red-arms`, `breakpoints`, `mirrors`, `test-clones`: each had nothing to hold). No row after it ran.

- `e2e-freshness`: ok. `bash scripts/e2e-full.sh` stamped 07f5936 with 5 passed, 0 failed, 7 skipped.
- Filtered mutation runs of the three changed files at 926efbc, which write no stamp. `src/prepare.ts`: 83 mutants, 1 survived (baseline 3). `src/index.ts`: 491 mutants, 83 survived (baseline 83). `src/events.ts`: 27 mutants, 0 survived (baseline 0). No timeouts. No file rose.
- The baseline file `scripts/mutation-baseline.json` is outside this lane's allowlist. Its update is owed on the main branch: see row 4 below.

Second pass. `bun run gates` at dad4222 stops at the same row, `mutation-score`: FAIL, stale. Five files in the mutation scope changed since bb2261b: `src/adapters/serial-model.ts`, `src/events.ts`, `src/index.ts`, `src/prep-trigger.ts` and `src/prepare.ts`. The 19 rows before it: 15 ok, 4 skip. No row after it ran.

- `e2e-freshness`: ok. `bash scripts/e2e-full.sh` stamped dad4222 with 5 passed, 0 failed, 8 skipped.
- Filtered mutation runs at f204b55, which write no stamp. `src/prepare.ts`: 112 mutants, 1 survived (baseline 3). `src/prep-trigger.ts`: 84 mutants, 2 survived (baseline 2). `src/adapters/serial-model.ts`: 190 mutants, 22 survived, 1 timeout (baseline 22). `src/index.ts`: 482 mutants, 71 survived (baseline 83). No file rose.
- The first filtered runs of this pass left survivors in the new code: 4 in `src/prepare.ts` and 9 in `src/prep-trigger.ts`. Commit f204b55 has the two tests and the one simpler function that removed them.

## Board changes owed

The second pass corrected four rows of the first list, and they are gone: the progress of the default loader, the listener for every unhandled rejection, the comment in `examples/prep-policies.ts`, and the event lists without `'prep-slow'`.

The rows that remain, and two new ones. Each is a defect that this lane found and did not correct. Default on silence for each: the behavior stays.

1. `prepare.abort()` cannot stop a load. If the connection turns constrained during a download, `prep-deferred` fires with reason `network` and the status becomes `downgraded`, and the download goes on. The interface says the download was skipped while it still uses the link. The end of the download goes unnoticed. Cost: medium. Condition: human (the correction is a decision: keep the run and say so, or accept the orphan).
2. A load that never settles leaves `control.status` at `'preparing'` for the life of the page, and `control.warm()` does nothing then. `prep-slow` is the one signal. Since the second pass this also covers a failure that an engine leaves in a detached promise with a plain platform error. Cost: low, the cloud keeps serving. Condition: human.
3. `EventMap` in `src/events.ts` and `ControlEventMap` in `src/index.ts` are the same map, written twice. A new event must be added to both. `tsgo` reports nothing for an event that one of them lacks. Cost: low. Condition: `gone:src/index.ts|export type ControlEventMap = \{`.
4. The mutation baseline is stale for `src/adapters/serial-model.ts`, `src/events.ts`, `src/index.ts`, `src/prep-trigger.ts` and `src/prepare.ts`, and the gate set fails on it. Owed on the main branch after the merge: `bun run mutation` on the clean tree, then `node scripts/check-mutation.mjs --write`. Cost: a push is refused until then. Condition: human (the stale row of the gate goes away with the new baseline, and no file pattern says so).
5. New. With transformers.js, `control.progress` reads near 1 after about one second and stays there until the model is ready. Seen in Chrome: 0.99997 at 960 ms of a load of 9 616 ms. The engine counts a file from the moment the file starts, and `warmUpLoader` passes on only a fraction that rises. An interface shows "100%" for the whole download. Options: count bytes in the adapter with the raw progress events of the provider and the size from the catalog, or let the fraction fall. Cost: medium. Condition: human (the choice between the two is a product decision).
6. New. A load error of a local engine with no handler ends a preparation that is inside its budget. That error is a `LoadSettingError` with the message of a load step. The error can come from another load in the page, and it ends the preparation all the same. The target gets a health mark and the end of its load goes unnoticed. No second download starts beside it. Cost: low, the case needs a second user of the provider packages in the page. Condition: human (no test of the reason can tell the two loads apart).
