# Lane report: the abort rule, test timing, and a wider mutation scope (branch lane/abort-and-scope)

Board rows answered: `ai-router-8dl`, `ai-router-9cx`, and part of `ai-router-5gk`.

## What changed

- **The abort rule (`ai-router-8dl`).** `isAbort(err, signal)` in `src/errors.ts` is the one rule.
  An error is an abort when the caller's own `abortSignal` is aborted, or when the error is named
  `AbortError` (a `DOMException` or a plain `Error`). A `TimeoutError` with no aborted caller signal
  stays a candidate failure. The router, `classifyError` and four paths in `src/streaming.ts` use it:
  `doStream` rejects, a read rejects, the provider sends an error part, the provider closes the stream empty.
- **Stream cancel.** The committed stream cancels the upstream reader first and releases it second.
  Before, it released first, `reader.cancel()` rejected, and the provider stream was never cancelled.
- **Stale prep runs.** In `src/prepare.ts` each run is identified by its `AbortController`.
  A result or a progress value from an earlier run no longer touches the current run.
  Before, a loader that settled late cleared the new run's budget timer, listener and controller,
  and could end a new run of the same target as aborted.
  The state-and-target checks that this made dead are removed.
- **Test timing (`ai-router-9cx`).** `tests/progressive.test.ts` waits on signals and events
  (`tests/helpers/await-signal.ts`). No real-time sleep remains in it.
- **Mutation scope.** `src/prepare.ts`, `src/cross-tab.ts` and `src/streaming.ts` joined the `mutate` list.
  New test files: `tests/properties-prepare.test.ts`, `tests/properties-cross-tab.test.ts`,
  `tests/properties-streaming.test.ts`.

## Verification

- Unit suite: 821 pass, 0 fail.
- `tests/progressive.test.ts`: 23 tests before and after, 20 runs in a row green, 10 runs green under
  8 parallel test loops. Wall time 0.19 s, down from 2.26 s.
- The three new files before their tests: 99 surviving of 292 mutants (5 more timed out).
- Full scope at 61fdc52 on a clean tree: 67 surviving of 1256 mutants (94.67%), 3 timeouts.
  No file that was already in the scope rose.
- Each defect fix had a failing test first: 11 tests for the abort rule, 3 for the cancel and the stale run,
  4 for the two streaming abort paths and the stale progress.
- The dead-check removal in `src/prepare.ts` passed the suite with no test edited.
- An independent whole-branch review found two blocking gaps (two streaming paths skipped the abort rule;
  stale progress reached a new run of the same target) and four smaller ones. All six are fixed.
- No browser sweep ran on this lane. The sweep is owed after the merge.

## Board changes owed

- **Close** `ai-router-8dl`: the abort rule landed in 39366f2 and 73e3858.
- **Close** `ai-router-9cx`: the sleeps are gone in 6a82f5f. Its condition reads SATISFIED on this lane,
  so the `parked-items` gate is red here until the close lands on the main branch.
- **Edit** `ai-router-5gk`, cell `what`: mutation testing covers the logic modules only. The adapters,
  the probes and `src/index.ts` are outside the `mutate` list in `stryker.config.json`. A full-source run
  at 3bd6b0d scored the adapters at 38%, the probes at 58% and `src/index.ts` at 62%.
