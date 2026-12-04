# Lane report: mutation testing and property tests (branch lane/mutation)

Tracking issue: `ai-router-6kk`.

## What changed

- `bun run mutation` runs Stryker 10.1.1 over the `mutate` list in `stryker.config.json`.
  Stryker has no test runner plugin for `bun test`, so it uses its command runner.
  Each mutant runs the full suite.
- The `mutation-score` gate (`scripts/check-mutation.mjs`) holds the number of surviving mutants
  for each file against `scripts/mutation-baseline.json`. `docs/MUTATION.md` has the procedure.
- Three new fast-check test files: `tests/properties-pipeline.test.ts`,
  `tests/properties-config.test.ts`, `tests/properties-contracts.test.ts`.
- `resolveConfig` takes `unknown`. It is the trust boundary and it parses its input.
- `src/registry/quality.ts` exports `benchmarkModels`, the parsed benchmark table. The file was deleted later with the benchmark pipeline.
- The pre-commit `drift-referents` run leaves out the Stryker sandbox directory.
  The sandbox holds a copy of each test file during a run, and a failed run leaves it on disk.

## Verification

- Scope score before the new tests: 80.21% (148 surviving of 748 mutants).
- Scope score after, at commit 6412332 on a clean tree: 93.05% (52 surviving of 748).
- Two full runs on one tree gave the same status for all 748 mutants.
- In a throwaway clone, the gate failed on a changed scope file and on a higher count.
  `--write` refused a rise, and it refused to record without a stamp.
- An independent review read the three test files and the gate. Its findings are fixed:
  the stamp carries a hash of the report, a test that passed ill-typed input through
  `Reflect.apply` is gone, a plain-number example holds the long-context boundary,
  and the test copy of the benchmark schema is gone.
- No browser sweep ran on this lane. The sweep is owed after the merge.

## Board changes owed

- **New row**, label `needs-human`:
  - What: mutation testing covers the pure logic modules only. The adapters, the probes,
    `src/index.ts`, `src/streaming.ts`, `src/prepare.ts`, `src/cross-tab.ts`, `src/router.ts`,
    `src/events.ts`, `src/prep-targets.ts`, `src/prep-trigger.ts` and `src/signal.ts` are outside
    the `mutate` list in `stryker.config.json`. A full-source run at 3bd6b0d scored the adapters
    at 38%, the probes at 58% and `src/index.ts` at 62%.
  - Default on silence: those modules stay outside the scope, and no gate holds their tests.
  - Cost if the default is wrong: medium. A test for that code can lose its assertion and stay green.
  - Condition: `human`
- **Close** `ai-router-6kk` after the merge: mutation testing and the properties landed.
