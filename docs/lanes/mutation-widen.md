# Lane report: wider mutation scope (branch lane/mutation-widen)

Tracking issue: `ai-router-tqe`. It answers part of board row `ai-router-5gk`.

## What changed

- Five files joined the `mutate` list in `stryker.config.json`: `src/router.ts`, `src/events.ts`,
  `src/prep-trigger.ts`, `src/prep-targets.ts`, `src/signal.ts`.
- New test file `tests/properties-routing.test.ts` (27 tests) for those files.
- `scripts/mutation-baseline.json` is raised for the five new files, with the reason in `why`.

## Verification

- The five files before the new tests: 41 surviving of 224 mutants (81.70%).
- The five files after, at commit 36abd2f on a clean tree: 5 surviving of 224.
- The full scope at 36abd2f: 57 surviving of 972 mutants (94.14%), 0 timeouts.
  No file that was already in the scope changed its count.
- The 5 survivors: 2 in `src/prep-trigger.ts` and 1 in `src/prep-targets.ts` are equivalent mutants.
  2 in `src/router.ts` change the `modelId` string and the shape of an absent mark option,
  and no documented contract names either.
- An independent review read the test file. Its four findings are fixed: an abort test that pinned
  an open question, an input that no device can report, a loose count, and two assertions on
  implementation details.
- No browser sweep ran on this lane. The sweep is owed after the merge.

## Board changes owed

- **Edit** `ai-router-5gk`, cell `what`: mutation testing covers the logic modules only. The adapters,
  the probes, `src/index.ts`, `src/streaming.ts`, `src/prepare.ts` and `src/cross-tab.ts` are outside
  the `mutate` list in `stryker.config.json`. A full-source run at 3bd6b0d scored the adapters at 38%,
  the probes at 58% and `src/index.ts` at 62%, with timed-out mutants in `src/streaming.ts` and `src/index.ts`.
- **New row**, label `needs-human`:
  - What: the router treats an error as an abort only when it is a `DOMException` named `AbortError`
    (`src/router.ts`, `src/streaming.ts`, `src/errors.ts`). An `Error` named `AbortError` that is not
    a `DOMException`, and a `DOMException` named `TimeoutError` from `AbortSignal.timeout`, count as a
    candidate failure: the candidate is marked unhealthy and the call fails over. `docs/DESIGN.md`
    says that aborted calls do not count against candidate health.
  - Default on silence: only a `DOMException` named `AbortError` is an abort.
  - Cost if the default is wrong: medium. A caller's own timeout or a polyfilled abort marks a
    healthy model as failed and sends the call to the next candidate.
  - Condition: `human`
- **Close** `ai-router-tqe` after the merge.
