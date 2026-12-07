# Lane p2-mutants

Tests for the new surviving mutants that the merge of lane p2-gates (643b024) left in six files. A mutant is one small deliberate bug that Stryker writes into a source file. If no test fails, the mutant survives. The lane branched from main at 9d1c464.

## Counts

"Main" is the full run on main at 9d1c464 that the brief handed over. "Lane" is a filtered run (`bun run mutation --mutate <file>`) of each file on a clean tree in this lane. A filtered run writes a report and no stamp.

| File | Allowed | Main, 9d1c464 | Lane | Lane run at | New on main | Killed | Removed | Equivalent and left | Old ones killed |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `src/errors.ts` | 7 | 9 | 7 | 5b1d105 | 2 | 2 | 0 | 0 | 0 |
| `src/index.ts` | 54 | 55 | 52 | 5b1d105 | 1 | 0 | 0 | 1 | 3 |
| `src/memory-budget.ts` | 1 | 6 | 2 | c96d5b6 | 5 | 3 | 1 | 1 | 0 |
| `src/probes/device.ts` | 6 | 10 | 9 | c96d5b6 | 4 | 0 | 1 | 3 | 0 |
| `src/router.ts` | 3 | 6 | 3 | 3738973 | 3 | 2 | 1 | 0 | 0 |
| `src/streaming.ts` | 49 | 50 | 50 | 3738973 | 1 | 0 | 0 | 1 | 0 |

Three files are at or below their allowed numbers: `src/errors.ts`, `src/index.ts` and `src/router.ts`. Three files are above them by the equivalent mutants in the "Equivalent and left" column: `src/memory-budget.ts` by 1, `src/probes/device.ts` by 3, `src/streaming.ts` by 1. See "Left undone".

The commits after each "Lane run at" commit change only tests, or files that the measured file does not import. Commit 3738973 changes only `src/router.ts` and `src/streaming.ts`. Commits f98b87e, 5b1d105 and df0b73f change only tests, and each test change was checked by hand against the mutants it holds. Commit df0b73f changes one type annotation in a test, and no behavior.

The main evidence that no kill is false is the set of survivors. Take the survivors of main for a file, by line, column and mutator. Remove the mutants that this report names as killed or removed. For each of the six files, the result is the survivor set of the lane run. A line number that an edit moved counts as the same mutant (`src/memory-budget.ts` 96:7 and 212:49 on main are 97:7 and 211:49 now). The load average of the machine was between 56 and 118 during the runs. If the machine is under load, a timeout or a failed test that depends on real time can make a mutant read as killed (`docs/lanes/limits-mutants.md` names both). Neither shows here: no kill is outside the named set, and the four timeouts of `src/streaming.ts` (187:16, 640:13, 640:19, 706:14) are the same four as on main.

## Killed

Each kill was checked by hand first: the exact replacement was written into the source, the named test was run and failed, and the source was restored. Then the filtered run showed the kill.

| Mutant | Replacement | Test that kills it |
| --- | --- | --- |
| `src/memory-budget.ts` 95:9 `live === undefined` | `false` | `tests/memory-loaded-models.test.ts`, "a handle whose load already failed", first test: a second `failed()` throws nothing and leaves the record empty. Commit fd8bb17 later rewrote this line, see "Source changes" |
| `src/memory-budget.ts` 116:11 `loads.get(entry.id)?.delete` | `.delete` | the same first test only. The second test of the block starts a new load between the two calls, so the set exists and nothing throws. That test holds a different rule: the second `failed()` removes no later load |
| `src/memory-budget.ts` 220:26 `budgetMB - held` | `budgetMB + held` | `tests/memory-loaded-models.test.ts`, "the gate subtracts loaded models from the budget of a device with no tab budget": 16 GB, no `tabBudgetMB`, 2B loaded. SmolLM2 can load, 0.8B cannot |
| `src/router.ts` 172:32 the attempt event of a refusal | `{}` | `tests/memory-failover.test.ts`, "doGenerate: what the refusal tells the caller", first test: the refused 0.8B closes with an `attempt` event with `ok: false` and a `LocalMemoryBudgetError` |
| `src/router.ts` 172:52 `ok: false` | `true` | the same test |
| `src/errors.ts` 315:7 the message of `LocalMemoryBudgetError` | an empty template | `tests/memory-failover.test.ts`, "the refusal names the model and says why it was not tried": the message contains the model id with "was not tried" and "too little memory", as the tests of the sibling errors hold their messages. It also checks `name`, `model` and `peakMemoryMB` |
| `src/errors.ts` 317:17 `'LocalMemoryBudgetError'` | `""` | the same test |

The tests in `tests/memory-failover.test.ts` run for `doGenerate` and for `doStream`. The `doStream` cases kill nothing new, because `src/streaming.ts` already emitted the event through its shared failed-attempt line. They hold the same rule on the second path.

### Compensation in `src/index.ts`

The new survivor of `src/index.ts` is equivalent (see below). The count rule allows a kill of an older survivor of the same file in its place. One test kills three:

| Mutant | Replacement |
| --- | --- |
| 893:7 `available ?? ranked.find(...)` | `available && ranked.find(...)` |
| 894:19 the predicate of step 2 of the pick | `() => undefined` |
| 894:26 `health.isHealthy(e.id, now) && canLoad(e, availability)` | `false` |

The test is `tests/index-control.test.ts`, "current prefers a healthy model that needs a download over a better one in a cooldown". On `midDevice` the best fitting WebLLM model fails its download, and every other load never ends. After the `prep-error` of the failure, `control.with({})` builds a child, whose `current` must name another fitting model, degraded because it is not cached. Step 2 of the four-step pick in `recompute` is the only step that prefers that model over the better one in its cooldown. If the next pick is no improvement, `current` of the first router keeps its model (`refresh`). So the test reads a child. The test passed three runs in a row, and it uses no real time.

## Source changes: dead branches removed

The brief allows one kind of source change. If a dead branch makes a mutant equivalent and the behavior stays the same without it, the lane can remove that branch. Each change is its own commit, so each one can be reverted alone. The whole test suite passes after each one. Two of the three are more than a deletion, and are named as such.

1. `src/memory-budget.ts`, commit fd8bb17. More than a deletion: the function is rewritten. In `update` of `createLoadedModelsRecord`, the check `first === undefined` (101:9) came after `live === undefined || live.size === 0`. A set that is not empty always has a first item, so the second check was never true. The function now spreads the live loads into an array and asks one question, "is there a first load". That one check covers the missing set and the empty set. Mutant 101:9 no longer exists, and the line of 95:9 is gone too. The mutants of the new lines are all killed, by the tests above and by older tests.
2. `src/probes/device.ts`, commit c96d5b6. A deletion. In `knownToLack`, the catch of the read of `adapter.features` returned `false` (183:11). A throwing read leaves `features` undefined, and the schema check on the next line returns `false` for it. The catch now holds a comment and no return. Mutant 183:11 no longer exists.
3. `src/router.ts` and `src/streaming.ts`, commit 3738973. More than a deletion: it changes the signature of `memoryRefusal`. The function took the list of candidates and an index, and read the candidate again with `candidates[index]`. That read needed a check for `undefined` (250:22) that no input makes true, because both callers loop over `candidates.entries()` and hold the candidate already. The function now takes the candidate (`entry`) and the index. Mutant 250:22 no longer exists. `memoryRefusal` has no other caller in `src/` or `tests/`.

## Mutants left alive

No test was written for these. Five are equivalent: no input can tell them apart from the code. One (186:7) differs only for an input that no browser gives.

- `src/memory-budget.ts` 97:7, `loads.delete(id);` removed (it was 96:7 on main). Without it, the map of loads keeps an empty set for a model whose loads all failed. Every reader goes through `update`, which spreads the set and finds no first load, as it does for a missing set. The only difference is one empty set per catalog id in memory.
- `src/probes/device.ts` 172:37, the schema `{ has: v.function() }` replaced by `{}`. The schema then accepts any object, and it still refuses a function and `undefined`. For an object with no `has` function, the call `features.has(feature)` throws inside the second `try`, and its catch returns `false`, the same answer.
- `src/probes/device.ts` 186:7, `!v.is(SetLikeSchema, features)` replaced by `false`. This one is not strictly equivalent. A `features` that is a function and carries a `has` method that returns `false` tells it apart: `v.looseObject` refuses a function (checked with valibot in this lane), so the code answers "unknown" and the mutant answers "lacks". No browser gives a function for `GPUAdapter.features`, which is a `GPUSupportedFeatures` object. For every object and for `undefined`, the call `features.has(feature)` works as in the code, or it throws a `TypeError`. The catch of the second `try` then returns `false`. A test of a function-valued `features` asserts nothing that a user can see, so none was written.
- `src/probes/device.ts` 190:11, the second catch of `knownToLack` emptied. The function then returns `undefined`, and its only caller reads it with `if`. `undefined` and `false` take the same branch. The `return false` cannot go, because the function must return a `boolean` on every path.
- `src/index.ts` 661:11, `entry !== undefined` replaced by `true` in `checkMemoryAtStart`. Every target that reaches `prepare.start` is a registry entry: `prepTargets` and `ctx.prepTarget` both come from `resolved.registry.byId`. So `byId.get(target)` always finds one. The check is there for the type checker, and removing it needs a change to the `Prepare` interface, which is more than a dead branch.
- `src/streaming.ts` 76:19, `'attempt'` replaced by `""` in the outcome of a refusal. The loop tests only `outcome.kind === 'committed'` and `outcome.kind === 'aborted'`. Every other kind takes the failed-attempt path, so `""` behaves as `'attempt'`. The survivors 613:18 and 703:20 on main are the same pattern in older code.

No older survivor of the three files that stay above their numbers was killed as compensation. For `src/streaming.ts`, `docs/lanes/limits-mutants.md` classes each of the 49 old survivors as equivalent or as a guard that stays. In `src/probes/device.ts`, 306:7 and 306:35 are the `Edg/` line of `isSafari`. They die only with a user agent that has `Safari` and `Edg/` and no `Chrome`. No real browser sends that. The other four old survivors of the file (124:7, 133:11, 160:13, 232:7) each give the same result as the line after them. In `src/index.ts` more older survivors were examined before the three kills above. `prepare.exhaust()` (571:7) and the status checks of line 546 were read, and they are invisible from the public surface: `control.status` reads only `'ready' | 'preparing'`, and no reader of the downgrade reason `'all-exhausted'` exists outside `src/prepare.ts`. The filter of the preparation targets (486:23) and the throw for no choice (897:9) were applied by hand, and both survived the whole suite.

## Verification

- A filtered mutation run of each of the six files. The counts are in the table above.
- `bun run ci` at df0b73f: lint, type check, type check of `examples/`, 1765 tests with 0 failures, and the build. Exit code 0. A run at 5b1d105 failed the type check on the new test in `tests/index-control.test.ts`, and df0b73f fixes it.
- `git status` was clean before each filtered run and each commit, with no hand mutant left in `src/`.
- No full mutation run, no gate run, and no browser sweep was made in this lane. The baseline is written on main after a full run.

## Left undone

- Three files stay above their allowed numbers in `scripts/mutation-baseline.json` because of mutants that no test can kill: `src/memory-budget.ts` 2 against 1, `src/probes/device.ts` 9 against 6, `src/streaming.ts` 50 against 49. Each survivor above the number is listed under "Mutants left alive" with its reason. Default on silence: the `mutation-score` gate stays red on main until the baseline is written. The cost of a wrong default is low: the gate blocks a push, and no behavior changes. -> dismissed: the brief forbids an edit of the baseline in this lane. `docs/MUTATION.md` says the step: a full `bun run mutation` on main, then `node scripts/check-mutation.mjs --write --raise-baseline` with the reasons above in the `why` field
