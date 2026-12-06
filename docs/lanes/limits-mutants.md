# Lane limits-mutants

Tests for the call limits of a local call, written from the survivors of a mutation run. A mutation run changes the code in small ways. Each change is a mutant. If no test fails, the mutant survives.

The run is Stryker with the test command of `stryker.config.json`, restricted to six files. No baseline and no stamp was written. The lane branched from main at 203271a.

## Survivors before and after

| File | Allowed | Given, 203271a | Lane run, 203271a | Lane run, 91795f0 | Final run, e48562a | Now, d9364f1 |
| --- | --- | --- | --- | --- | --- | --- |
| `src/streaming.ts` | 5 | 140 | 146, and 4 timeouts | 53, and 4 timeouts | 52, and 4 timeouts | 49 |
| `src/adapters/serial-model.ts` | 22 | 44 | 39, and 1 timeout | 17, and 2 timeouts | 16, and 1 timeout | 16 |
| `src/router.ts` | 2 | 9 | 9 | 4 | 3 | 3 |
| `src/config.ts` | 21 | 23 | 23 | 21 | not run again | 21 |
| `src/errors.ts` | 7 | 9 | 16 | 7 | not run again | 7 |
| `src/pipeline/ranking.ts` | 4 | 5 | 6 | 5 | not run again | 5 |

"Given" is the list that the coordinator handed over. "Lane run, 203271a" is a run of the six files in this lane before any change. "Lane run, 91795f0" is a run of the six files on a clean tree at that commit. A timeout is a mutant that made a loop endless. Stryker counts it as killed.

"Final run, e48562a" is a run of three files on a clean tree at that commit. The one minute load average was 6.50 at its start and 5.38 at its end. Before that the machine was busy with the Spotlight index of the system. The load average was 34.21 at 20:59 and 18.09 at 21:19, and the run waited. It fell to 6.46 at 21:25, and the run began then. The three other files have no change after 91795f0.

The last column is not a full run. One test came after the final run, at d9364f1. A run restricted to lines 722 to 724 of `src/streaming.ts` at that commit killed all 8 mutants of those lines. Three of the 8 were survivors of the final run, so the count is 52 less 3. The load average was 18.37 during that short run, so each kill was read by name. The new test killed three, and tests of a failed finish after tokens killed five. None of those tests depends on real time.

The final count of `src/streaming.ts` is 52 and not 51. The run at 91795f0 had one false kill, which the next section names. So the true count at 91795f0 was 54. Two tests at 71f12d3 killed two of the 54. No deletion in this lane removed a survivor of `src/streaming.ts`.

Every survivor that is left has a class below.

| File | Survivors | Equivalent | Guards that stay |
| --- | --- | --- | --- |
| `src/streaming.ts` | 49 | 25 | 24 |
| `src/adapters/serial-model.ts` | 16 | 16 | 0 |
| `src/router.ts` | 3 | 1 | 2 |

`src/streaming.ts` and `src/router.ts` are above the allowed numbers. The cause is the 26 guards, which stay by the rule of the lane. The survivors of old code in `src/config.ts`, `src/errors.ts` and `src/pipeline/ranking.ts` are inside the allowed numbers and have no class.

## Finding: a mutation run under load reports false kills

The two runs at 203271a disagree. 18 mutants survived in the lane run and not in the given list. 8 survived in the given list and not in the lane run. For the lane run the cause is known: two tests that depend on real time.

- `tests/prepare.test.ts`, "a load that ends inside the budget is never reported as slow". It has a real budget of 30 ms. In the lane run at 203271a it failed for 14 mutants of the six files.
- `tests/local-floor.test.ts`, "property: the floor holds back every local entry below it while a cloud entry is eligible, and no other entry". Under load it ran for more than the 5 seconds that a test has. It failed for 10 mutants.

Six of those kills were looked at one by one. All six are survivors in the given list, and each was killed by one of the two tests above. So all six are false kills. Three are equivalent by proof, for example `{ once: true }` to `{}` at `src/adapters/serial-model.ts:359`. Three were real survivors that the new tests now kill, at `src/adapters/serial-model.ts:404`, `410` and `800`. The lane run at 203271a had load: other commands ran beside it. The run at 91795f0 had none, and no mutant was killed by either test. So a count from a loaded machine is too low, and the ratchet can move with no change to the tree.

A third test that depends on real time gave one false kill in the run at 91795f0. It is `tests/prepare.test.ts`, "progress callbacks update status incrementally and end on 'ready'", which waits 50 ms of real time. It killed the mutant that makes the whole test of `wait` true, now at `src/streaming.ts:571`. That mutant survives in the final run and is one of the guards below. In the final run no mutant was killed by a test of `tests/prepare.test.ts` or by the property test.

Why the given list lacks 18 survivors is not known. This lane has no report of that run. Load is one candidate. One example is `src/errors.ts`: the given count is 9 and the lane run found 16. Three of the extra ones were at the new line `src/errors.ts:463`. The first of them was put into the source by hand, and the whole suite of that commit passed.

## Category 3: bugs that the survivors showed, fixed

The three fixes are in `src/streaming.ts`. Each had a failing test first.

1. A caller abort from inside a listener of `call-stalled` or `call-slow` did not win. The event listener aborted the caller, and the watch left with the reason of the abort. Then the watch recorded its own limit all the same. With a cloud candidate, the stalled attempt was recorded as failed, health was marked, and the cloud answered a caller that had left. On the slow path the call rejected with a `LocalCallSlowError` in place of the reason of the abort. The mutant at `src/streaming.ts:164` pointed there: with the test of the own limit removed, the abort rule gave the right answer. The fix is one line after each event, at `src/streaming.ts:473` and `src/streaming.ts:519`. A watch that left stops there. Commit b868069. Three tests in `tests/limits-mutants.test.ts`, block "a caller abort from inside a listener of a limit event wins".
2. A generation on the `doGenerate` of the provider lost its start time. This happened to each generation that began at the end of another one. The engine gives the turn to the next call before the `finally` of the call that ended runs. So the call that ended deleted the time that the next call had just written. A call in the queue behind the second generation then counted the bound of its exemption from its own arrival. The rule is the start of the generation. It reported up to five stall limits late. The fix: the time is kept as an object, and a call deletes only the object that it wrote (`src/streaming.ts:361`, `src/streaming.ts:774`). Commit 91795f0. Two tests in the block "the start of the generation that shows no token".
3. The start time of a generation that shows no token was kept per model, and the queue is per engine. `loadFirst` makes one `EngineCalls` object per model, and that object was the key of the time. A call on a second model of the engine found no time. Its exemption ran for five limits from its own arrival. The fix changes the interface between the two files by one member. `EngineCalls` now carries `queue`, which is one object for every model of the engine (`src/adapters/serial-model.ts:505`). `opaqueSince` in `src/streaming.ts:361` has that object as its key, so the time is in one place and per queue. Commit 803b0dc. One test in the block "two models of one engine share the start of a generation that shows no token". The generation of model A begins at t0. A call on model B arrives at t0 plus four limits. It reports and moves to the cloud at t0 plus five limits.

## Category 3: code that was deleted

Each deletion removed whole lines and nothing else. Lint, typecheck and all 1681 tests stayed green after each one.

1. `src/adapters/serial-model.ts`, the `cancel` handler of `tapped`, one survivor. Commit e477bcf. `loadFirst` hands the stream of `tapped` to `withQueue`, and the only reader of it is `untilEnd`. `untilEnd` never cancels its source. So the handler had no caller.
2. `src/router.ts`, the short `RouterError` branch, one survivor. Commit e48562a. With three values undefined, the branch returned `new RouterError(attempts, reason)`. The line after it gives the same error for the same values, because the three are optional parameters of the constructor.

## Category 3: guards that stay

These 26 survivors are in guards. A guard is a test that has an effect only after a caller, a timer or a provider breaks a rule. No test in the suite breaks those rules, so the mutants live. The code stands as it was.

1. `src/streaming.ts:416`, `432`, `439` (two), `441`, `496` (two), `556` and `571` (five), thirteen survivors. `if (gone) return` in `leave`. `cancelStall()` in `armStall`. `if (over || gone) return` in both timer checks. `if (waits === 0) return`. `over = true`. The test in `wait`. Today `end()` cancels both timers and removes the listener, and the last wait that ends cancels the stall timer. The guards hold the same rules against a timer that fires twice, a watch that leaves twice and a wait that starts after the end.
2. `src/streaming.ts:413`, one survivor. `gaveUp.catch(() => undefined)` is for a watch that leaves while nothing waits. Both callers of `watchEngineCall` call `wait` in the same step today. A later caller that waits one step later gets an unhandled rejection without this line.
3. `src/streaming.ts:189` (three), `647` (three) and `587`, seven survivors. After the watch left, the router cancels the stream of the provider. `leave` aborts the signal that the provider holds, so a provider that obeys the signal sees nothing new. The cancel reaches the stream of `untilEnd`, which stops its buffer and never cancels its source. So no caller sees the cancel today. It stays for a stream that is not behind `untilEnd`.
4. `src/streaming.ts:758`, three survivors. The test `sign.kind !== 'generating'` repeats the test of the next line. The first sign that a call hears while its phase is `generation` is its own `generating` sign. The line guards against an engine that sends another sign first. Its removal needs an edit of the line, which the rule of the lane does not allow.
5. `src/router.ts:210`, two survivors. `onStream?.kind === 'aborted'` repeats `isAbort(err, options.abortSignal)`. Every `aborted` outcome was made while that test was true, and a signal does not go back. The line guards against a later change of one of the two tests. Its removal also needs an edit of the line.

## A line that the first report called dead, and that is not

`src/streaming.ts:723` is the test `signal?.aborted === true` after a failed finish in `generateOnStream`. It had three survivors. The first report said that the test is never true. That was wrong. A caller that aborts at the end sign of the engine reaches the line. With the line, the call rejects with the reason of the caller. Without it, the call rejects with a `FailedFinishError`. The line stays, and one test now holds it. Commit d9364f1, block "a caller abort at the end of a stream that failed its finish".

## Equivalent mutants

An equivalent mutant behaves the same for every input the code can receive. No test was written for these. The line numbers are those of the final run at e48562a.

`src/streaming.ts`, 25 survivors.

- `124:49`, `377:25`, `478:65`. The value `'fail'` is only compared with `'wait'`, and the argument `'stall'` is only compared with `'slow'`. An empty string gives the same answers.
- `608:18`, `698:20`. No code compares an outcome with `'attempt'`. It is the outcome that is neither committed, generated nor aborted.
- `566:57`, `566:65`. `{ once: true }` on an abort listener. A signal aborts once.
- `423:43`. `onCallerAbort` runs only from a listener on `caller`, or after a test that `caller` exists.
- `406:22`, `474:9`. `measureAgain` before the first output part is not read: the first part starts the measure whatever its value.
- `321:9`, `321:15`. `left` of `NO_WATCH`. `undefined` is false in the one place that reads it. With `true`, the router cancels a stream that has already failed, which does nothing.
- `630:13`. An item of the replay list is never undefined.
- `621:9`, `622:16`. A second `releaseLock` on a reader does nothing.
- `758:39`. The signal of the watch is never undefined.
- `759:52`. A call hears one `generating` sign while it generates.
- `765:9`. A result means that the generation began, so its start is known.
- `770:5`. A listener that stays returns at its first two tests: the phase of its call is `over`, or its start is known.
- `802:7`, twice. With a floor of 0 the next test, `tokensPerSecond >= floor`, returns in every case.
- `580:13`. The count of open waits is 0 or 1, so it is 0 whenever a wait ends.
- `164:9`, `586:10`. When the watch left with its own limit, the rejection of the wait is that same error, and the caller is not aborted. So the abort rule gives the same failed attempt.
- `221:9`. The signal of the caller is aborted there, so `leave` ended the watch before.

`src/adapters/serial-model.ts`, 16 survivors.

- `357:39`, `606:43`, `638:19`, `639:16`. `signal?.reason` inside a listener that only that signal can call.
- `359` (two), `607` (two), `646` (two). `{ once: true }` on an abort listener.
- `380:19`. With no signal, `holdWaiters.has(undefined)` is false, which is what the removed test gave.
- `408:49`. The count is 1 whenever a call that was counted ends, so `?? 1` and `&& 1` both give 1.
- `706:11`, `709:11`. After a cancel of the consumer, `controller.close()` throws into the catch below, and `controller.error()` on a closed stream does nothing. `release()` runs in both cases.
- `708:15`. A stream that failed does not call `cancel`, so `ended` is not read after a failure.
- `806:11`. With no Worker, `held.delete(undefined)` removes nothing, and the set of the holder is not empty.

`src/router.ts`, 1 survivor: `244:20`. `index` is the place of a candidate of the loop, so the entry exists.

`src/pipeline/ranking.ts`, 1 survivor: `117:10`. The line runs only for a target that is the first entry of the ranking after `slowLast`, so the ranking is not empty.

## Tests added, by behavior

82 tests in two new files. The test setup of `tests/call-limits.test.ts` moved to `tests/helpers/limits-harness.ts` with no change to a test. It gained three options: a router with no event emitter and no slow marks, a clock that starts at a given time, and a router with no timer. `tests/helpers/fake-engine.ts` counts how often the provider model is asked for its load state.

`tests/limits-mutants.test.ts`, 60 tests through the router.

- The speed estimate counts reasoning and tool input text, and a tool call part adds no token.
- Cleanup on every exit. The exits are an error part before output, a failed finish before output, and a caller abort before and after the first token. Two more are a caller abort of a stream that nobody reads, and a cancel of the consumer. After each, the engine writes on, the fake clock holds no timer, and no event follows.
- A caller that was aborted on arrival never reaches the engine, on all three paths.
- An abort of the caller after a call ended does not reach the provider: `doStream`, `doGenerate` on the stream, `doGenerate` on the provider, a stream that failed, a stream that closed before output.
- The stall timer: a queued call that hears no sign starts again once after a sleep. A timer that is exactly five seconds late counts as on time. No timer waits while nobody reads. After the consumer read the first token, the router reads on, and a silent engine is reported. A generation that shows no token is watched no longer after its first limit. The bound of the queue exemption that falls inside a limit.
- The default timer: with no timer given, `setTimeout` is set and cleared. The two functions of the page are replaced for the test, so no real timer runs.
- The speed window. A timer that is exactly five seconds late. The restart after a sleep. The restart after a stall between tokens, with one timer only. The tokens of another call. The stall limit off. A clock that reads the time of day. A silence exactly as long as the limit.
- A router with no listeners still fails over after a stall and after a slow call, and marks no health for the slow one.
- `doGenerate` on the stream. A caller abort after the first token. An error part after the first token. A stream with no finish part. An answer of reasoning alone. The words of a failed finish.
- The result of the parts. No key beyond the four fields. The response metadata and the provider metadata. A block that ended and an id that comes again. Raw and ping parts, and an error part.
- The speed after a call: a generation shorter than the window, exactly as long as the window, a model exactly at the floor, the time in the queue.
- The start time of a generation. It is forgotten at the end of the generation. It is kept after a queued call leaves, and across two generations in a row. Two models of one engine share it.
- A later candidate serves only with the yes of its adapter. One test has a model that can load and is not in the cache. One has a model whose engine went away during the call.
- A caller abort from a listener of a limit event wins.
- A caller abort at the end of a stream that failed its finish gives the caller its own reason.

`tests/limits-mutants-engine.test.ts`, 22 tests on what a local adapter hands the router.

- The signs of life in order, with the phase of the call at each sign. One test is for `doStream` with a load, and one for `doGenerate` on the provider. One is for a call that the caller left during the load.
- The load step asks the rules again in the turn, before and after it asks the provider.
- An abort after the load is the business of the provider.
- The count of generations that show no token: a call that left before its generation takes nothing off, and a generation that ended counts no more.
- The queue. A second release does nothing. A stall after the turn ended holds nothing. A call that waited and was then aborted takes no other call out of the queue.
- A Worker runs one model: a second claim, a release by another model, a release with nothing held.
- The small ones. The words of the stall error per phase, the words of the slow error, and the names of the errors. A stall is a timeout in the attempt record. No configuration key for a limit that was not given. The name of the router. An empty ranking.

## Verification

`bun run lint` and `bun run typecheck` are green at d9364f1. `bun test` ran three times there: 1682 pass and 0 fail each time. At e48562a, the commit of the final run, it was 1681 pass and 0 fail three times. Each new test was also run against the mutants that it is for, changed by hand in the source. The test of the start time per queue failed before its fix, with no stall event at t0 plus five limits.

## Three choices near the rules of the lane

One test replaces `globalThis.setTimeout` and `globalThis.clearTimeout` for its own time, to hold the default timer of the router with no real timer. Five tests call `createCallQueue` and `createWorkerOwners` directly: the queue and the Worker rule are what the adapters are made of, and the router cannot reach those cases. One test calls `resultOfParts` with an error part, which the router never passes to it.

## Not done

The 26 guards stand as they were, and their mutants survive. The survivors of old code in `src/config.ts` (21), `src/errors.ts` (7) and `src/pipeline/ranking.ts` (4) are inside the allowed numbers and have no class here. Those three files were not run again after 91795f0. The three tests that depend on real time are named and not changed. No baseline, no stamp, no board row and no gate was run or written: those belong to the coordinator on main.
