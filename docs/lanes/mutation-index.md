# Lane: mutation-index (new survivors in src/index.ts)

Base: `0c3598f`. Branch: `lane/mutation-index`.

## Result in short

Stryker on `src/index.ts` alone, with the configuration of `stryker.config.json` (`bun run mutation --mutate src/index.ts`):

| run | commit | mutants | killed | survived |
|---|---|---|---|---|
| before | `0c3598f` | 641 | 584 | 57 |
| after | `3e78289` | 638 | 587 | 51 |

Six of the eight survivors are gone. No new survivor came in. The comparison is by mutator and source text, not by line number. The target was 49 or less. The count is 51, because survivors 5 and 6 stay. Their guards are on paths that the router cannot reach, and this lane found no change inside its allowlist that removes them and reads well. The section "Board changes owed" names the fix for each.

The baseline (`scripts/mutation-baseline.json`) records 49 for `src/index.ts`. This lane did not write the baseline.

`bun run ci` at `3e78289` exited 0. Biome checked 261 files, and tsgo passed for `src/` and `examples/`. 1976 tests passed and 0 failed, across 99 files with 27548 `expect()` calls. The build succeeded.

## Each survivor

Line numbers are those at `0c3598f`.

1. Line 442, ArrayDeclaration, twice (`[...resolved.registry.byProvider]` and `rows.map(swap)` replaced by `[]`) in `forThisBrowser`. Gone.
   The only reader of `byProvider` in `src/` is `allWebllmSuffixes` in `src/probes/browser.ts`, on a registry of its own. No reader of the router reads `byProvider`, so no test can observe the swapped row through it. `forThisBrowser` now builds `byProvider` first and builds `byId` from its rows. The two maps hold the same rows, and each mutant now empties `byId`, which every routing test reads.
   The change relies on one fact: `buildRegistry` puts the rows of `byId` in the order of `byProvider`. Ranking is a stable sort, so that order is part of what the router serves. A new test in `tests/registry.test.ts` holds the fact for every provider.
2. Line 733, ArrayDeclaration (`const asks = []` replaced by a non-empty array) in `askBuiltInsBeforeEachCall`. Gone.
   The mutant was equivalent, because nothing read the list. `askAgain` now builds its list with `filter` and `map` and waits with `Promise.allSettled`, as the brief proposed.
3. Line 736, ConditionalExpression. Gone, killed by a test.
   The brief describes this mutant as `away` replaced by `true`. The report shows otherwise. That mutant, at line 737, was killed. The survivor was `e.provider === engine.id` replaced by `true`, at columns 37 to 61. The Prompt API engine ignores the row in `isEntryAvailable`, so with the real engine the mutant cannot be told apart.
   A new test in `tests/built-in-goes-away.test.ts` wraps the engine. Its name starts "while its model is ready, the built-in engine is not asked". The wrapper reads every row of another provider as unable to serve, and counts the calls of `isSupported`. The page is Google Chrome with an Anthropic key and the model ready. Three calls go to the built-in model, and the test asserts zero calls of `isSupported`.
   I applied the mutant by hand on the base code. This test failed, and the other 15 tests in the file passed.
4. Line 741, twice (`.catch(() => false)` replaced by `() => undefined` and by `true`). Gone.
   Equivalent, because the answer was not read. The `allSettled` form has no catch value. Its callback is `async`, so an `isSupported` that throws with no promise still becomes a rejection and the call still routes.
   Before the change, I added a test for that case ("a question before the call that throws ..."). It passed on the base code and passes after the change. A test for a question that rejects was already in the file.
5. Line 977, OptionalChaining (`resolved.localEngines.get(e.provider)?.isOff` without `?.`) in `isOff`. Left.
   `resolveConfig` builds the registry from the keys of `localEngines` (`src/config.ts`, lines 306 and 307). So every local row has its engine, and the `undefined` branch cannot be reached. A `with()` child shares `ctx.resolved`.
   An in-file rewrite that loops over `localEngines.values()` and matches `engine.id` removes this mutant but makes others. Two of them (`some` to `every`, and `engine.id === e.provider` to `true`) then need new tests. Those tests put a cloud model in a cooldown while the built-in engine is off. That is more surface for one equivalent mutant. The clean fix is outside the allowlist of this lane (see "Board changes owed").
6. Line 1135, ConditionalExpression (`if (keptEntry === undefined) return;` replaced by `false`) in `refresh`. Left.
   `current` names an entry of `allEntries` at every `set`. `recompute` picks from `ranked`, which comes from `allEntries`. The prepare path (line 1220 at the base) sets `to` from `byId.get(s.target)`, after a check for `undefined`. So `keptEntry` is never `undefined`, and the mutant is equivalent.
   Every form that handles the `undefined` type keeps an equivalent mutant. A loop over `allEntries.filter((e) => e.id === prev.id)` has no such branch, but it reads as a loop over one item to avoid a branch that cannot run. The same pattern survives at lines 1081 and 1116 from before this lane. The clean fix is a larger change (see "Board changes owed").

No Stryker disable comment was added. No test was weakened.

## Commits

- `f5856f4`: `tests: the built-in engine is not asked while ready; a throwing question; byId follows byProvider`
- `5152da9`: index: forThisBrowser builds byId from the swapped byProvider
- `3e78289`: index: askAgain asks with filter, map and Promise.allSettled

## Files

- `src/index.ts`: `forThisBrowser` and `askBuiltInsBeforeEachCall`, with their doc comments.
- `tests/built-in-goes-away.test.ts`: two tests.
- `tests/registry.test.ts`: one test.
- `docs/lanes/mutation-index.md`: this report.

No other file changed. `reports/` and `scripts/mutation-baseline.json` are not committed.

## Board changes owed

This lane writes no board row. Three candidates for the orchestrator:

1. The ratchet: the next full `bun run mutation` on main will count 51 for `src/index.ts` against a baseline of 49, unless rows 2 and 3 below land first. The orchestrator raises the baseline with this report as the reason, or kills two more. Default on silence: the `mutation-score` gate reports RATCHET BROKEN at the next stamped full run. If that default is wrong, the cost is: a red gate on main with no row that explains it.
2. Survivor 5 (line 977). Move `isOff` to `src/availability.ts` as `isOff(entry, av, local)`, beside `canLoad` and `isAvailable`, so that it uses `engineOf`. There, a missing engine is a branch that a unit test can reach. Condition: `gone:src/index.ts|localEngines\.get\(e\.provider\)\?\.isOff`. Default on silence: one equivalent survivor stays in the count. If that default is wrong, the cost is: none to behavior, one in the ratchet.
3. Survivor 6 (line 1135), and the same pattern at lines 1081 and 1116. If `current` carries its registry entry, `refresh` and `moveToward` need no lookup by id. That change touches every `current.set`. Condition: `gone:src/index.ts|keptEntry === undefined`. Default on silence: three equivalent survivors stay. If that default is wrong, the cost is: none to behavior, three in the ratchet.
