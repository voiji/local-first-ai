# Lane load-proof-tests

Two tasks. First, make the unit tests that depend on real time independent of machine load (board row ai-router-9op). Second, kill the surviving mutants of `src/health.ts`. The lane branched from main at d9b67e4. Nothing was pushed or merged. No baseline and no stamp of the mutation run was written.

## Time-dependent tests

I searched `tests/` for these things. Real `setTimeout` waits. `Bun.sleep`. `Date.now`. Real budgets in milliseconds. Spawned processes. Large property runs. First imports of big packages. The second column names what the test waits on.

| Test | What it depends on | Change |
| --- | --- | --- |
| `prepare.test.ts` `a load that ends inside the budget is never reported as slow` | A real 30 ms budget timer against a loader made of four real 2 ms timers, and a real 100 ms wait. A slow machine made the budget pass before the load ended. | Fake clock. The loader takes no clock time. After `ready` the test checks that no timer is pending, moves the clock 100 ms and reads no report. |
| `prepare.test.ts` `progress callbacks ... end on ready` | Real 2 ms loader steps against a real 50 ms wait. | The test waits on the status signal. |
| `prepare.test.ts` `a load that outlasts the budget ...` | Real 30 ms budget and a real 120 ms wait. | Fake clock. The test now reads no report at 29 ms and one report at 30 ms. |
| `prepare.test.ts` `a load that fails after the budget ...` | Real 10 ms budget and a real 40 ms wait. | Fake clock. The test also asserts the report. |
| `prepare.test.ts`, the other 12 tests | Real waits of 5 and 20 ms to let a rejection settle, and a real 60 s timer that some tests left pending. | The waits became `settle()` or a wait on the status. Every `createPrepare` has a fake clock, so no real timer is left. |
| `progressive.test.ts`, 5 tests of `a preparation that outlasts its budget` and 1 of `an unhandled rejection ...` | A real 20 ms budget that `aiRouter` sets with `setTimeout`. The line `expect(slow).toEqual([])` right after `doGenerate` ran after the budget had passed on a slow machine. Real waits of four budgets and 30 ms. | New helper `tests/helpers/budget-timer.ts` holds the one timer with the delay 20017 ms and the test fires it by hand. Every other timer goes to the real functions. The waits became `settle()`. |
| `progressive.test.ts`, the 10 000 ms limit of one test | A limit only. The test is 0.02 s of work. | Left. |
| `local-floor.test.ts` property `the floor holds back every local entry ...` | 1000 runs of pure CPU work, 0.6 s on a quiet machine, a limit of 5000 ms. It timed out under load. Nothing in it waits on real time. | The limit is 120 000 ms. The run count stays 1000 because the test asserts `cases >= 1000`. |
| `no-cast.test.ts`, 3 tests | One `bun` process each, and one parses the whole source tree. 0.1 to 0.2 s of CPU, a limit of 5000 ms. | The limit is 60 000 ms. |
| `adapters-local.test.ts` `outside a browser no local engine is supported ...` | The first import of the engine packages, 0.97 s on a quiet machine, a limit of 5000 ms. | The limit is 60 000 ms. |
| `local-engine-packages.test.ts` `the real import of an installed engine package resolves` | The same first import. | The limit is 60 000 ms. |
| `local-engine-packages.test.ts` `a failed import that nobody waits for ...` | A real 5 ms wait to let an unhandled rejection surface. | `settle()`. |
| `control.test.ts` `candidates signal fires when health is updated through the router` | A real 5 ms wait after the call had ended. | `settle()`. |
| `device-probe.test.ts` `returns hasGPU=false when requestAdapter hangs ...` | A real 50 ms timer and `expect(elapsed).toBeLessThan(200)`. A pause of 150 ms in the event loop failed it. | The test holds the `setTimeout` of the probe, fires it by hand and restores the global in a `finally`. |
| `errors.test.ts` the two HTTP-date Retry-After tests | `Date.now()` read twice with a slop of 5 s. | `setSystemTime` pins the clock, and `afterEach` resets it. |
| `cross-tab.test.ts` (8 waits of 10 to 20 ms) | The waits only simulate work inside a lock. The order comes from the lock and not from the clock. | Left. No load can change the result. |
| `prepare.test.ts` and `progressive.test.ts` `wait` as a settle step before a check that nothing happens | A timer fires only after all promise work has run, so such a wait is safe. | Replaced anyway where the file was already changed. |
| `properties-prepare.test.ts`, `index-wiring.test.ts`, `index-options.test.ts`, `index-control.test.ts`, `limits-mutants*.test.ts`, `call-limits.test.ts` | Fake timers or `setSystemTime` already. | Left. |
| Property tests with 100 to 500 runs (`properties*.test.ts`, `serial-model.test.ts`, `properties-pipeline.test.ts`) | CPU only. Each runs in under 0.1 s on a quiet machine. | Left. |
| `drift-referents.test.ts` | The git scan runs at collection, where no test limit applies. | Left. |

Assertions that changed:

1. `prepare.test.ts`: `expect(slow[0]?.elapsedMs).toBeGreaterThanOrEqual(30)` became `expect(slow[0]?.elapsedMs).toBe(30)`. The fake clock stands still, so the value is exactly the budget.
2. `errors.test.ts`: `expect(r.retryAfterMs).toBeGreaterThan(85_000)` and `expect(r.retryAfterMs).toBeLessThan(95_000)` became `expect(r.retryAfterMs).toBe(90_000)`. The clock is pinned to a whole second.
3. `device-probe.test.ts`: `expect(elapsed).toBeLessThan(200)` became `expect(delays).toEqual([50])`, then the timer is fired and `hasGPU` is false. The old line was a proxy for "the probe uses the timeout that was passed and not the default 3000 ms". The new line states that directly.

All other assertions are the same. No test was deleted.

## The change in `src/`

`src/prepare.ts` got two optional fields in `PrepareDeps`: `now?(): number` and `setTimer?(run, ms): () => void`. They have the shape of `RouterDeps.now` and `RouterDeps.setTimer`. The default is `Date.now` and `setTimeout`, read at the call as before. `createPrepare` keeps the function that cancels the timer in place of the timer handle. `properties-prepare.test.ts`, which swaps the `setTimeout` global, passes unchanged. `src/index.ts` is not changed, so `aiRouter` has no seam for the budget timer. That is why `progressive.test.ts` holds the global.

## Proof

`bun run lint` and `bun run typecheck` are green. The full `bun test tests/` ran 10 times in a row while the machine was loaded. Each run had 1688 pass and 0 fail.

| Run | Load average, 1 minute, at the start | Time |
| --- | --- | --- |
| 1 | 108.84 | 16.5 s |
| 2 | 109.88 | 18.3 s |
| 3 | 100.49 | 17.3 s |
| 4 | 94.54 | 12.7 s |
| 5 | 88.54 | 9.3 s |
| 6 | 87.05 | 7.7 s |
| 7 | 79.99 | 9.5 s |
| 8 | 74.72 | 13.5 s |
| 9 | 70.58 | 18.7 s |
| 10 | 68.45 | 18.3 s |

`uptime` before the runs read 108.84 97.82 83.22, and after the runs 68.84 86.74 81.08. A quiet run takes 4.5 s, so the load slowed the suite by a factor of 2 to 4.

Each changed file ran 30 times alone, from 75 to 84 load average: `prepare`, `progressive`, `errors`, `device-probe`, `control`, `local-engine-packages`, `local-floor`, `no-cast`, `adapters-local` and `health`. All 300 runs passed.

## The survivors of `src/health.ts`

A run restricted to `src/health.ts` at the head of this lane before any new test gave 98 mutants, 88 killed and 10 survived. The list that I was given has 8 lines. The run has 10.

Origin by line, from `git blame`:

| Lines | Code | Origin | Class |
| --- | --- | --- | --- |
| 74 | `if (r.until === undefined) return false;` | 2026-05-06, 592df81 | Equivalent |
| 136 | `if (raw === null) return null;` | 2026-05-06, 592df81 | Equivalent |
| 145 | `if (r.isErr()) return;` | 2026-05-06, 592df81 | Equivalent |
| 178 to 191 | `createSlowMarks`, the `mark` loop and `onChange` | 2026-12-06, step C, the speed floor | Killed by new tests |

So three of the survivors are old. They are the 3 that the baseline allows (`scripts/mutation-baseline.json`, `src/health.ts: 3`). The seven others are new today, and all of them are in `SlowMarks`. No test was removed or rewritten today in a way that matters here. The mutants of lines 136 and 145 are equivalent, so no test ever killed them. The code of `SlowMarks` had no test of `onChange` at all. `git log` for `tests/health.test.ts` and `tests/properties-contracts.test.ts` shows no removal of such a test.

Proofs for the three that stay:

1. Line 74. With the mutant the code falls to `now > r.until`, which is `now > undefined`, which is `false`. The original returns `false`. Same result.
2. Line 136. With the mutant the code runs `JSON.parse(null)`, which reads the text `"null"` and returns `null`. The original returns `null`. Same result.
3. Line 145. With the mutant the code reads `r.value.setItem` on an error result. `r.value` is `undefined` (checked in a probe), so the access throws a `TypeError` inside the `try`, and the `catch` drops it. Nothing is written and nothing is thrown, as in the original.

## Tests added for the seven

`createSlowMarks onChange` in `tests/health.test.ts`, six tests:

1. The mark is already stored when the subscriber runs, and a mark calls it once.
2. Every subscriber is called, in the order they subscribed.
3. A subscriber that ended its subscription is not called again, and the others are.
4. The same function subscribed twice is called once per mark, and one end stops it.
5. A subscriber that throws does not stop the next one, and the mark stays.
6. A mark with no subscriber is stored, and a later subscriber is not called for it.

These tests use the interface of `SlowMarks` and not `aiRouter`. The task asked for the public path (`control.current`, `control.candidates`, `refresh`). That path is not reachable. The only caller of `slow.mark` is the speed check of a call on a local engine in `src/streaming.ts`. In `aiRouter` the model of that engine comes from the real provider package, and `AiRouterOptions` has no seam to give it a fake engine. `tests/call-limits.test.ts` reaches the speed check through `createRouter` and its test helper, where `control` does not exist. A test of `slow.onChange` in `src/index.ts` (the line that sets `control.slow` and calls `refresh`) is still missing, see "Not done".

Mutation result, run restricted to `src/health.ts` at 617a67d, load average 117 at its start: 98 mutants, 95 killed, 3 survived, no timeout. The survivors are lines 74, 136 and 145, the equivalent ones. The run at the same commit before the tests had 10 survivors. The count is back at the baseline of 3. The report is in `reports/mutation/`, which git ignores.

## Not done

The `slow.onChange` subscription in `src/index.ts` has no test through `aiRouter`. `aiRouter` has no way to mark a model slow without a real local engine. A seam closes this. The seam is a fake engine builder, or a `setTimer` and `now` pair in `AiRouterOptions`. Both are changes in `src/index.ts`, which this lane is not allowed to edit. The mutants of the lines `index.ts:922` to `925` are not in the scope of this task and I did not run them. The mutation run of the whole scope is also not repeated, so the baseline is untouched. The waits in `cross-tab.test.ts` stay as they are, with the reason in the table above.
