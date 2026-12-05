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

## Outside the allowlist

- `tests/properties-prepare.test.ts` was changed. The allowlist names `tests/prepare*.test.ts`, which this file does not match. It holds the injected timers that the task points to. Two of its tests asserted the old behavior, so no honest fix leaves it green. A copy of its setup in a new file is a test clone.
- `tests/index-options.test.ts` matches `tests/index-*.test.ts` and gained the moved test.

Not changed, and out of date after this lane:

- `README.md`, the comment after `on(event, handler)` in the `Control` block: the event list lacks `'prep-slow'`. The line is not about the budget.
- `docs/DESIGN.md`, the `Control` block: no `on(event: 'prep-slow', ...)` line. The block is outside the preparation section.
- `examples/prep-policies.ts`: the comment on `budgetMs` says "wall-clock cap per prep attempt (default 60s)".

The documentation hook of this machine reports style hits on lines of `docs/DESIGN.md` and `CHANGELOG.md` that this lane did not write. They were left.

## Gates

`bun run gates` at 07f5936 stops at the row `mutation-score`: FAIL, stale. The baseline was measured at bb2261b, and `src/events.ts`, `src/index.ts` and `src/prepare.ts` changed since. The 20 rows before it: 16 ok, 4 skip (`red-arms`, `breakpoints`, `mirrors`, `test-clones`: each had nothing to hold). No row after it ran.

- `e2e-freshness`: ok. `bash scripts/e2e-full.sh` stamped 07f5936 with 5 passed, 0 failed, 7 skipped.
- Filtered mutation runs of the three changed files at 926efbc, which write no stamp. `src/prepare.ts`: 83 mutants, 1 survived (baseline 3). `src/index.ts`: 491 mutants, 83 survived (baseline 83). `src/events.ts`: 27 mutants, 0 survived (baseline 0). No timeouts. No file rose.
- The baseline file `scripts/mutation-baseline.json` is outside this lane's allowlist. Its update is owed on the main branch: see the last row below.

## Board changes owed

New rows, one per defect that this lane found and did not fix. Default on silence for each: the behavior stays.

1. With the default loader `control.progress` reads 0 for the whole download and 1 at its end. Both providers offer real fractions (`createSessionWithProgress(onDownloadProgress)`), and `loadFirst` in `src/adapters/serial-model.ts` calls it with no argument. With loads of 63 s to 482 s, an interface has no number to show. Cost: medium. Condition: `gone:src/adapters/serial-model.ts|await inner\.createSessionWithProgress\(\)`.
2. `prepare.abort()` cannot stop a load either. When the connection turns constrained during a download, `prep-deferred` fires with reason `network` and the status becomes `downgraded`, and the download goes on. The interface says the download was skipped while it still uses the link. When it ends, nothing notices, as with the budget before this lane. Cost: medium. Condition: human (the fix is a decision: keep the run and say so, or accept the orphan).
3. The `unhandledrejection` listener of `src/prepare.ts` is attached for the whole run. It ends the run as `error` for any unhandled rejection in the page, also one that has nothing to do with the load. The target gets a health mark and the next target starts while the first load still runs: behind it in the queue for the same engine, beside it for another engine. The first load then belongs to a run that is over. Its end is ignored, and the model reaches the cache with nothing to notice it. That is the defect of this lane again, by another door. Before this lane a run lasted at most 60 s. Now the door is open for as long as the load. Cost: medium to high. Condition: human (the listener cannot tell whose rejection it sees).
4. A load that never settles leaves `control.status` at `'preparing'` for the life of the page, and `control.warm()` does nothing then. `prep-slow` is the one signal. Before this lane the status went back to `'ready'` after the budget. Cost: low, the cloud keeps serving. Condition: human.
5. `examples/prep-policies.ts` describes `budgetMs` as a cap. Cost: low. Condition: `gone:examples/prep-policies.ts|wall-clock cap`.
6. The event lists in `README.md` and in the `Control` block of `docs/DESIGN.md` lack `'prep-slow'`. Cost: low. Condition: human (the fix adds text and removes none, so no pattern goes away).
7. `EventMap` in `src/events.ts` and `ControlEventMap` in `src/index.ts` are the same map, written twice. A new event must be added to both. `tsgo` reports nothing for an event that one of them lacks. Cost: low. Condition: `gone:src/index.ts|export type ControlEventMap = \{`.
8. The mutation baseline is stale for `src/events.ts`, `src/index.ts` and `src/prepare.ts`, and the gate set fails on it. Owed on the main branch after the merge: `bun run mutation` on the clean tree, then `node scripts/check-mutation.mjs --write`. Cost: a push is refused until then. Condition: human (the stale row of the gate goes away with the new baseline, and no file pattern says so).
