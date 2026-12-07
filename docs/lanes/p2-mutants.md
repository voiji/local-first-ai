# Lane p2-mutants

Tests for the new surviving mutants that the merge of lane p2-gates (643b024) left in six files. A mutant is one small deliberate bug that Stryker writes into a source file. If no test fails, the mutant survives. The lane branched from main at 9d1c464.

## Counts

"Main" is the full run on main at 9d1c464 that the brief handed over. "Lane" is a filtered run (`bun run mutation --mutate <file>`) of each file on a clean tree in this lane. A filtered run writes a report and no stamp.

| File | Allowed | Main, 9d1c464 | Lane | Lane run at | New on main | Killed | Removed | Equivalent and left |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `src/errors.ts` | 7 | 9 | 7 | 3738973 | 2 | 2 | 0 | 0 |
| `src/index.ts` | 54 | 55 | 55 | 3738973 | 1 | 0 | 0 | 1 |
| `src/memory-budget.ts` | 1 | 6 | 2 | fd8bb17 | 5 | 3 | 1 | 1 |
| `src/probes/device.ts` | 6 | 10 | 9 | c96d5b6 | 4 | 0 | 1 | 3 |
| `src/router.ts` | 3 | 6 | 3 | 3738973 | 3 | 2 | 1 | 0 |
| `src/streaming.ts` | 49 | 50 | 50 | 3738973 | 1 | 0 | 0 | 1 |

Two files are at their allowed numbers: `src/errors.ts`, `src/router.ts`. Four files are above them by the equivalent mutants in the last column: `src/index.ts` by 1, `src/memory-budget.ts` by 1, `src/probes/device.ts` by 3, `src/streaming.ts` by 1. See "Left undone".

The runs of `src/memory-budget.ts` and `src/probes/device.ts` came before commit 3738973. That commit changes only `src/router.ts` and `src/streaming.ts`, which those two files do not import.

For `src/index.ts` and `src/streaming.ts` the lane run has the same set of survivors, by line, column and mutator, as the run on main. For `src/streaming.ts` the four timeouts (187:16, 640:13, 640:19, 706:14) are the same four as on main. The load average of the machine was between 60 and 118 during the runs. Stryker counts a timeout as killed, so a run under load can only read too low. No new timeout appeared in any of the six files.

## Killed

Each kill was checked by hand first: the exact replacement was written into the source, the named test was run and failed, and the source was restored. Then the filtered run showed the kill.

| Mutant | Replacement | Test that kills it |
| --- | --- | --- |
| `src/memory-budget.ts` 95:9 `live === undefined` | `false` | `tests/memory-loaded-models.test.ts`, "a handle whose load already failed": a second `failed()` throws nothing and leaves the record empty |
| `src/memory-budget.ts` 116:11 `loads.get(entry.id)?.delete` | `.delete` | the same two tests. The second test also starts a new load of the same model between the two calls and checks that the second `failed()` removes nothing |
| `src/memory-budget.ts` 220:26 `budgetMB - held` | `budgetMB + held` | `tests/memory-loaded-models.test.ts`, "the gate subtracts loaded models from the budget of a device with no tab budget": 16 GB, no `tabBudgetMB`, 2B loaded. SmolLM2 can load, 0.8B cannot |
| `src/router.ts` 172:32 the attempt event of a refusal | `{}` | `tests/memory-failover.test.ts`, "doGenerate: what the refusal tells the caller", first test: the refused 0.8B closes with an `attempt` event with `ok: false` and a `LocalMemoryBudgetError` |
| `src/router.ts` 172:52 `ok: false` | `true` | the same test |
| `src/errors.ts` 315:7 the message of `LocalMemoryBudgetError` | an empty template | `tests/memory-failover.test.ts`, "the refusal names the model and says why it was not tried": the exact message, `name`, `model` and `peakMemoryMB` |
| `src/errors.ts` 317:17 `'LocalMemoryBudgetError'` | `""` | the same test |

The tests in `tests/memory-failover.test.ts` run for `doGenerate` and for `doStream`. The `doStream` cases kill nothing new, because `src/streaming.ts` already emitted the event through its shared failed-attempt line. They hold the same rule on the second path.

## Source changes: dead branches removed

The brief allows one kind of source change. If a dead branch makes a mutant equivalent and the behavior stays the same without it, the lane can remove that branch. Each change is its own commit, so each one can be reverted alone. The whole test suite passes after each one.

1. `src/memory-budget.ts`, commit fd8bb17. In `update` of `createLoadedModelsRecord`, the check `first === undefined` (101:9) came after `live === undefined || live.size === 0`. A set that is not empty always has a first item, so the second check was never true. The function now spreads the live loads into an array and asks one question, "is there a first load". That one check covers the missing set and the empty set. Mutant 101:9 no longer exists. The new mutants of the changed lines are all killed.
2. `src/probes/device.ts`, commit c96d5b6. In `knownToLack`, the catch of the read of `adapter.features` returned `false` (183:11). A throwing read leaves `features` undefined, and the schema check on the next line returns `false` for it. The catch now holds a comment and no return. Mutant 183:11 no longer exists.
3. `src/router.ts` and `src/streaming.ts`, commit 3738973. This one is more than a deletion, so it is named here: it changes the signature of `memoryRefusal`. The function took the list of candidates and an index, and read the candidate again with `candidates[index]`. That read needed a check for `undefined` (250:22) that no input makes true, because both callers loop over `candidates.entries()` and hold the candidate already. The function now takes the candidate (`entry`) and the index. Mutant 250:22 no longer exists. `memoryRefusal` has no other caller in `src/` or `tests/`.

## Equivalent mutants left

No input can tell these mutants apart from the code. No test was written for them.

- `src/memory-budget.ts` 97:7, `loads.delete(id);` removed (it was 96:7 on main). Without it, the map of loads keeps an empty set for a model whose loads all failed. Every reader goes through `update`, which spreads the set and finds no first load, as it does for a missing set. The only difference is one empty set per catalog id in memory.
- `src/probes/device.ts` 172:37, the schema `{ has: v.function() }` replaced by `{}`. The schema then accepts any object. For an object with no `has` function, the call `features.has(feature)` throws inside the second `try`, and its catch returns `false`, the same answer.
- `src/probes/device.ts` 186:7, `!v.is(SetLikeSchema, features)` replaced by `false`. For any value that is not set-like, the call `features.has(feature)` throws a `TypeError` inside the second `try`, and its catch returns `false`. The check is there for the type checker.
- `src/probes/device.ts` 190:11, the second catch of `knownToLack` emptied. The function then returns `undefined`, and its only caller reads it with `if`. `undefined` and `false` take the same branch. The `return false` cannot go, because the function must return a `boolean` on every path.
- `src/index.ts` 661:11, `entry !== undefined` replaced by `true` in `checkMemoryAtStart`. Every target that reaches `prepare.start` is a registry entry: `prepTargets` and `ctx.prepTarget` both come from `resolved.registry.byId`. So `byId.get(target)` always finds one. The check is there for the type checker, and removing it needs a change to the `Prepare` interface, which is more than a dead branch.
- `src/streaming.ts` 76:19, `'attempt'` replaced by `""` in the outcome of a refusal. The loop tests only `outcome.kind === 'committed'` and `outcome.kind === 'aborted'`. Every other kind takes the failed-attempt path, so `""` behaves as `'attempt'`. The survivors 613:18 and 703:20 on main are the same pattern in older code.

No pre-existing survivor of the four files above their numbers was killed as compensation. For `src/streaming.ts`, `docs/lanes/limits-mutants.md` classes each of the 49 old survivors as equivalent or as a guard that stays. In `src/index.ts`, `prepare.exhaust()` (571:7) and the status checks of line 546 were the likeliest. Both turned out to be invisible from the public surface: `control.status` reads only `'ready' | 'preparing'`, and no reader of the downgrade reason `'all-exhausted'` exists outside `src/prepare.ts`. In `src/probes/device.ts`, 306:7 and 306:35 are the `Edg/` line of `isSafari`. They die only with a user agent that has `Safari` and `Edg/` and no `Chrome`. No real browser sends that, so a test of it asserts nothing that a user can see.

## Verification

- A filtered mutation run of each of the six files. The counts are in the table above.
- `bun run ci` at 3738973: lint, type check, type check of `examples/`, 1764 tests with 0 failures, and the build. Exit code 0.
- `git status` was clean before each filtered run and each commit, with no hand mutant left in `src/`.
- No full mutation run, no gate run, and no browser sweep was made in this lane. The baseline is written on main after a full run.

## Left undone

- Four files stay above their allowed numbers in `scripts/mutation-baseline.json` because of equivalent mutants: `src/index.ts` 55 against 54, `src/memory-budget.ts` 2 against 1, `src/probes/device.ts` 9 against 6, `src/streaming.ts` 50 against 49. Each survivor above the number is listed under "Equivalent mutants left" with its reason. Default on silence: the `mutation-score` gate stays red on main until the baseline is written. The cost of a wrong default is low: the gate blocks a push, and no behavior changes. -> dismissed: the brief forbids an edit of the baseline in this lane. `docs/MUTATION.md` says the step: a full `bun run mutation` on main, then `node scripts/check-mutation.mjs --write --raise-baseline` with the reasons above in the `why` field
