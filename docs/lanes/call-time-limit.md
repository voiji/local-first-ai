# Lane call-time-limit (board row ai-router-0ka)

Seam scan and measurement. No file under `src/`, no catalog and no test changed. This report holds the facts a design needs.

The defect: a local call has no time limit. Seen in a Gecko browser, a transformers.js model on the `webgpu` device never answered. The router emitted no attempt event and no error, and the caller of `generateText` waited without end.

## The call path

One call, from the caller to the engine.

1. `doGenerate` and `doStream` of the router (`src/router.ts:68-69`). When prep is on, `wrapWithPrepTrigger` wraps the router (`src/index.ts:526`) and only awaits the inner call.
2. `runFailover` loops over the candidates. It awaits `model.doGenerate(options)` with no timer (`src/router.ts:83`). `doStream` goes to `tryCandidate`, which awaits `doStream` (`src/streaming.ts:72`) and then awaits `reader.read()` in a loop until the first output part commits the candidate (`src/streaming.ts:86`, commit at `src/streaming.ts:135`). No timer there either.
3. The router emits the `attempt` event only when an attempt has settled (`src/router.ts:94`, `src/router.ts:99`, `src/streaming.ts:48-53`). There is no event for an attempt that has started. A stalled attempt is therefore silent. This is what the owner saw.
4. The local adapter. WebLLM and transformers.js both build their model with `loadFirst` (`src/adapters/webllm.ts:392`, `src/adapters/transformers-js.ts:270`). The prompt API adapter has no `loadFirst` and no queue (`src/adapters/prompt-api.ts:94-101`). It hands the call straight to the provider.
5. Inside `loadFirst` (`src/adapters/serial-model.ts:327-383`) a call takes one turn of the engine queue (`createCallQueue`, line 403). In the turn it runs three awaits in order:
   - `inner.availability()` (line 336),
   - `inner.createSessionWithProgress(onProgress)` when the model is not loaded (line 344). This is the load: download, compile and, for transformers.js, a one-token warm-up generate inside the provider (see below),
   - `calls.doGenerate(o)` or `calls.doStream(o)` (lines 367 and 370). This is the generation.
6. `serialModel` keeps the turn until the generate promise settles, or for a stream until the provider stream ends (`untilEnd`, line 480).

Which waits have a limit today:

| Wait | Where | Limit |
| --- | --- | --- |
| Queue turn behind another call or a prep run | `createCallQueue.take`, line 419 | None. Only the call's own abort leaves the queue. |
| Load | `serial-model.ts:344` | None. The provider load takes no signal. |
| Generation, first token | `router.ts:83`, `streaming.ts:86` | None. |
| Generation, gap between tokens after commit | `streaming.ts` pull of `buildCommittedStream` | None. |
| Cloud call | `@ai-sdk/*` fetch | None in this library. The caller can pass its own `fetch`. |

The only wait that answers an abort at once is the load: `loadFirst` races the call against `left`, so the caller's abort rejects the call during the load (`serial-model.ts:340`, `376`). The turn stays held by the load.

## Abort facts per engine

Sources read: `@browser-ai/web-llm` 3.0.4, `@browser-ai/transformers-js` 3.0.5, `@browser-ai/core` 3.0.4, `@mlc-ai/web-llm` 0.2.83, `@huggingface/transformers` 4.2.0.

**WebLLM, load.** `createSessionWithProgress` takes no signal (`node_modules/@browser-ai/web-llm/dist/index.mjs:1809`). `getEngine` stores `initializationPromise` and a second caller awaits that same promise (lines 1500-1515). A load that never ends keeps every later `getEngine` waiting. A failed load clears the promise. The caller's abort is answered by `loadFirst`, and the load goes on.

**WebLLM, generation.** The provider sets an abort listener that calls `engine.interruptGenerate()` (lines 1676 and 1843). It passes `signal` to `create` only without a Worker, and the MLC engine does not read it in generation (the adapter comment at `webllm.ts:180` says the same). `interruptGenerate` only sets a flag (`@mlc-ai/web-llm/lib/index.js:12524`). The flag is read between decode steps (line 12267) and before each choice (line 12574). So an abort stops a generation that produces tokens. It does not stop a decode step that never returns. With a Worker the interrupt is a message to the Worker, and a Worker that is stuck does not read it.

**WebLLM, after an abort.** `clearedAfterInterrupt` (`webllm.ts:176`) runs a one-token stream after a call whose signal is aborted, before the turn goes on. It awaits the engine, so on a stalled engine it never starts. Its own comment (line 180) says it has no timeout for this reason.

**transformers.js, load.** `_initializeModel` loads the tokenizer and the model and then, in a browser, runs a warm-up `model.generate({ max_new_tokens: 1 })` inside the load (`node_modules/@browser-ai/transformers-js/dist/index.mjs:1710-1712`). So a webgpu generate that never returns also stalls the load, before any caller generation starts. This matches the owner's symptom: no attempt event, because the stall is inside `loadFirst`. The Worker load awaits a `ready` or `error` message and has no limit (`initializeWorker`, line 2020). Nothing in either load path reads a signal.

**transformers.js, generation on the main thread.** An abort calls `stoppingCriteria.interrupt()` (line 1446-1450). The library checks the flag once per token. The generation stream ends only when `model.generate` returns: `waitForChunk` resolves on a chunk or on `generationComplete` and on nothing else (lines 1440-1445). So after an abort, a stalled generate keeps the stream open. The abort alone cannot free the call.

**transformers.js, generation in a Worker.** An abort posts `{ type: 'interrupt' }` (line 1554). The stream ends only on a message with status `complete` or `error` (lines 1531-1546). A stuck Worker ends nothing.

**Prompt API.** `@browser-ai/core` passes the abort signal to the native `LanguageModel` calls (`node_modules/@browser-ai/core/dist/index.mjs:1572-1578` and `1724-1730`). The browser owns the abort. Nothing in this lane tests it.

Can a stalled engine be stopped? With no Worker, no. The engine runs on the page thread or on the GPU process queue of the page, and no public call ends it. MLC has `engine.unload()`, which aborts the fetch controller (`index.js:12250`) and then awaits `pipeline.sync()`, a GPU call, so it can wait on the same stall. The adapter holds no handle on the engine, only on the provider model. With a Worker, `worker.terminate()` ends it, but the Worker belongs to the caller (`localWorkers`), and the library does not own it. So the library can stop waiting. It cannot stop the engine.

## What exists for slowness

- **Prep budget** (`src/prepare.ts:74`, default 60 000 ms). It reports `prep-slow` once and stops nothing. The comment at `prepare.ts:33-38` gives the reason: a load cannot be stopped, so a run that gave up leaves a load that nobody watches. A call limit meets the same fact and needs the same honesty. `playwright/tests/prep-slow.pwtest.ts` pins the report. The budget is time since the start of a run, so it fits a download and does not fit a stall inside a load.
- **`typicalFirstTokenMs`** is stored in the registry (`src/registry/index.ts:63`) and read by no routing code. The catalog values are 250 to 1000 ms for WebLLM and 250 and 300 ms for transformers.js. `docs/lanes/ladder.md:91` says nobody measured them. They are a scale hint at best.
- **Health** (`src/health.ts`). A failed attempt marks the model with a kind and a cooldown. The kind `timeout` exists (`errors.ts:13`) and `classifyError` gives it to any error whose message holds "timeout" or "timed out" (`errors.ts:373`). The cooldown is 30 s by default and 60 s at most for a network kind (`health.ts:5-8`). A model that stays stuck is tried again every 30 s, and each try waits for the limit again.
- **`LocalEngineUnusableError`** (`errors.ts:129`). The transformers.js adapter marks the engine unusable after any non-abort load failure, answers `canLoadEntry` with false and refuses every call at once (`transformers-js.ts:200-242`). It is a refusal, so the router marks no health. It says "until the page reloads". A stall is a candidate for the same mark, with one difference: a slow load is not a failed load, and a stalled call can still end late.
- **`LocalWorkerHeldError`** holds a Worker for one model for the page (`serial-model.ts:572`).
- **ai@7 `timeout`** (`totalMs`, `stepMs`, `firstChunkMs`, `chunkMs`). `streamText` merges these into the caller's `abortSignal` (`ai/dist/index.js:5350-5378`). `firstChunkMs` and `chunkMs` are streaming only. `generateText` has `totalMs` and `stepMs`. `docs/DESIGN.md:274` already ties the commit rule of the router to `firstChunkMs`.

What a limit must not conflate with: the prep budget (it reports and never ends a run), the `LocalEngineUnusableError` meaning "failed" (a slow load did not fail), and a caller abort. A caller abort propagates and marks nothing (`errors.ts:292`). A limit that fires is a candidate failure and moves on.

## Surprises

1. **A stall holds the engine for every later call.** The queue is one per engine, shared by all models of the engine (`webllm.ts:371`, `transformers-js.ts:218`). A stalled call keeps its turn, so the next call, the next model and the next prep run wait behind it. A limit that starts when a call gets its turn never fires for a call that waits in the queue. The limit must start when the call arrives, or the router must skip an engine whose turn is held past the limit.
2. **Prep shares the turn.** The prep loader runs a one-token `doGenerate` through the same model and queue (`prep-trigger.ts:46`). A prep run that stalls (it only reports `prep-slow`) blocks the first user call with no attempt event. This is a second way to meet the owner's symptom.
3. **The abort does not end the call on three of the four waits.** Only the load answers the abort. A stalled generation never settles after an abort on either engine (facts above). A timer that only aborts the signal leaves the router awaiting forever. The router needs a race that settles the attempt at once, the way `loadFirst` does for the load.
4. **`isAbort` is name based.** An error named `AbortError` counts as a caller abort even when the caller's signal is not aborted (`errors.ts:292-295`). A timer that aborts a provider can produce such an error, and the router then stops with no failover and no health mark. The router must test its own timer flag before it calls `isAbort`.
5. **After the first token, "move on" cannot mean the next candidate.** Once a stream commits, parts have reached the caller (`streaming.ts:135`). A stall after the commit can only end the stream with an error part. It cannot switch to another model without a second, different answer. So the limit has two meanings: before the commit it fails the attempt, after the commit it fails the stream.
6. **A late answer can leak, on the transformers.js Worker path.** The Worker message handler of the provider is not tagged by call: each generation adds a listener that reads every `update`, `complete` and `error` message and removes itself only on `complete` or `error` (`index.mjs:1531-1546`). A new `generate` message does not queue in the Worker handler (`onmessage`, line 3255) and it calls `stopping_criteria.reset()`, which clears a pending interrupt. So a new generation on a Worker with a stalled one runs beside it, and the late text of the old call reaches the listener of the new call. On the main thread the chunks are held in a closure per call, so a late answer reaches only the abandoned call. The serial queue prevents the Worker leak only while the abandoned call keeps its turn until it ends. Any design must keep that rule.
7. **A new call on the same WebLLM model waits on the engine lock.** MLC holds a lock per model for a generation. A stalled generation holds it, so a second call on that model waits behind it, with or without our queue.
8. **The mark must outlast the 30 s cooldown.** See "What exists". A health mark alone sends a stuck engine through the limit again every 30 s.
9. **Progress is the only sign of life during a load, and it goes quiet in the compile step.** Measured below: the progress value stops for up to 16 s while the model compiles. A load limit that counts total time cannot tell a long download from a stall. One that counts time since the last sign of life can.
10. **The cold load is not stable.** Two cold runs of one model on one machine took 9.9 s and 41.7 s (SmolLM2) and 34.8 s and 13.2 s (Qwen3.5-2B). A fixed load limit derived from one cold run is wrong. The prep test notes a cold load of 477 s on a slow link (`prep-slow.pwtest.ts`).
11. **A stalled cloud call is the same defect.** There is no limit on a cloud fetch either. The planned fix names local calls. The same router race covers both, and the cloud has no engine to quarantine.
12. **The ai@7 timeout already exists and does not move on.** A caller who sets `timeout` aborts the call through the signal, and the router treats it as a caller abort (rule 1 of `isAbort`). That ends the call with the abort error and tries no other candidate. So the caller's timeout is a different feature from this limit. It needs surprise 3 fixed too, or the abort never frees the call.
13. **There is no way to see a stall.** The `attempt` event is emitted on settle only. A design that moves on after a limit also needs an event for the stall, or a UI cannot say why a call is slow.

## Measured numbers

Chrome 158.0.8127.108 (installed Google Chrome, `channel: 'chrome'`, headless, one macOS machine), through the real router built from this lane. Router config: `providers.local.webllm`, `minLocalQuality: 0`, `prep: 'off'`, the model under test forced to the top by `quality`. A cold run uses an empty profile. A warm run is a new browser launch on the profile of the cold run, so the browser starts new and the model files are cached. Scripts and raw results: `/private/tmp/claude-501/-Users-wporoslo-my-dev-apps-smart-llm/6214b2b7-7a18-4b41-94ad-c6c63d0d720f/scratchpad/call-time-limit/` (`measure-times.mjs`, `measure-progress.mjs`, `smol.json`, `qwen.json`, `prog-smol.json`, `prog-qwen.json`).

Load is the time of the first one-token `doGenerate` minus the time of a second one-token `doGenerate` on the loaded model. First token is the time from the `doStream` call to the first text delta, on the loaded model. The stream asks for 200 output tokens. The gap is the time between two text deltas.

| Measure | SmolLM2-360M | Qwen3.5-2B |
| --- | --- | --- |
| Cold load (run 1) | 9.9 s | 34.7 s |
| Cold load (second cold run, progress script, prep concurrent) | 41.7 s | 13.2 s |
| Warm load, run 1 / 2 / 3 | 0.93 / 0.86 / 0.85 s | 7.2 / 7.0 / 7.9 s |
| First token after load, cold / warm 1 / 2 / 3 | 55 / 56 / 54 / 55 ms | 206 / 230 / 236 / 229 ms |
| Longest gap between tokens, cold / warm 1 / 2 / 3 | 38 / 27 / 27 / 27 ms | 143 / 53 / 52 / 61 ms |
| Median gap between tokens | 16 to 17 ms | 35 to 37 ms |
| Text deltas in the answer | 200 | 196 |
| Longest silence of `control.progress` during a cold load | 5.4 s between changes, 16.2 s after the last change | 4.8 s between changes, 7.9 s after the last change |
| Progress changes during the cold load | 36 | 5 |

The stream finished with reason `stop` in every run and the router recorded `ok=true` for every attempt. The provider reported no output token count (`usage.outputTokens.total` was null), so the token column counts text deltas.

What the numbers say: on this machine a warm load of the 2B model is 7 to 8 s with no download, so a quiet progress bar of that length is normal. Generation never paused for more than 143 ms. A stall of one minute is more than 100 times the longest gap and more than 3 times the longest silence of a load.

## Design options for the limit

All three keep the rule of `prepare.ts`: the library does not claim to stop an engine it cannot stop. The call is ended for the caller, the engine keeps its turn until it ends by itself, and the report says so.

### Option A. One wall-clock limit per local attempt

What is timed: the whole attempt of one local candidate, from the arrival of the call to the first output (stream) or the result (generate). A router race settles the attempt with a `LocalCallTimeoutError`, and the router moves on.

Default derived from: nothing measured fits. A cold load takes 13 to 477 s, a warm call under 10 s. A single number is either too short for a download or too long for a stall. A default that copies `prep.budgetMs` (60 s) breaks the cold first call. A default of several minutes leaves the stall unanswered for that long.

After a timeout: the engine keeps its turn. The model is unavailable until the abandoned call settles.

Trade-off: smallest change (one race in `runFailover` and `tryCandidate`). It cannot tell a slow download from a stall, so it either kills real downloads or waits too long. It does not cover the stall after the first token.

### Option B. Stall limit: time since the last sign of life (recommended)

What is timed: the gap since the last sign of life, in three places with one number. During a load, a sign of life is a change of the load progress (`reportLoadProgress` already reaches every watcher of the model). Before the first token, it is the end of the load. After the first token, it is each text delta. The queue wait counts too: a call that waits for a turn is timed from its arrival, with the signs of life of the call that holds the turn. When the gap passes the limit the attempt fails (before the commit, so the router moves on) or the stream errors (after the commit).

Default derived from: one constant, `STALL_MS = 60_000`, shared with `prep.budgetMs` so that the library holds one number for "a minute of silence" (one fact, one place). The measured evidence: the longest silence of a load was 16.2 s, the longest token gap 143 ms, and the first token 0.2 s. A minute is 3.7 times the longest silence. A caller can lower it. A slower GPU than this one is not measured (see "Not measured").

After a timeout: the model is marked stalled in its adapter. It answers `canLoadEntry` with false while the abandoned call has not settled, so the next call does not queue behind it and goes to the next candidate or the cloud. When the abandoned call settles, the turn is released and the mark is lifted (a slow engine recovers). A call that never settles keeps the mark until the page reloads. The router writes health kind `timeout`, but the adapter mark is what keeps the model out, so the 30 s cooldown does not matter. The abandoned call keeps its turn, which also prevents the Worker leak of surprise 6.

Trade-off: more code. It needs a watchdog in `loadFirst` (progress events), one in the generation guard (token events) and an adapter mark. It answers all three stalls of the owner's case, tells a long download from a stall, and states honestly that the engine is not stopped. The progress signal of transformers.js is not monotonic and reaches 0.99997 early (`prep-trigger.ts:20-24`), so there only a change counts, not a rise. The cost of a wrong default is a good but slow device that reports no progress for a minute and is given up on for the page.

### Option C. Caller owned timeout only

What is timed: nothing in the router. The caller sets `timeout` of ai@7 (`totalMs`, `firstChunkMs`, `chunkMs`). The library only makes an abort win: a race that settles the attempt at once on the caller's abort, on all four waits, plus an event for the start of an attempt.

Default derived from: none. The default stays "no limit".

After a timeout: the same as option B for the engine (the turn stays held), but there is no mark, so the next call queues behind it.

Trade-off: the smallest policy and no number to defend. It does not move on to the next candidate, because a caller timeout is a caller abort. So the owner's defect (no move to the cloud) stays. It is the right second step, because option B needs the race of surprise 3 anyway.

### Recommendation

Option B, built in two steps. Step one is the race that makes an abort win on every wait plus an event for the start of an attempt (this alone is option C and is needed by B). Step two is the stall watchdog with the 60 s constant and the adapter mark. The router tests its own timer flag before `isAbort` (surprise 4). After the commit, a stall ends the stream with an error and never switches candidate (surprise 5).

## Not measured

The stall itself was not reproduced. The Gecko webgpu case is measured by another agent in another browser, and this lane only read the code that matches it. Only WebLLM was measured, and only on one machine in Chrome. The numbers for transformers.js, for a slower GPU, for a device with 8 GB, for a Worker and for a cold download on a slow link are not measured. The silence of load progress for transformers.js was not measured. The measured load progress for the 2B model has only 5 changes, so the longest silence for that model rests on one run per model. The late-answer leak of surprise 6 comes from reading the provider source and no browser run showed it. The claim that `engine.unload()` waits on a stalled GPU rests on its source and was not run. The Prompt API abort was not tested.

## Implementation

This section is the seam confirmation of the plan. The implementer wrote it before task 1.

### Confirmed seams

- **Turns.** `createCallQueue` gives one turn at a time (`src/adapters/serial-model.ts:403-443`). `serialModel` releases the turn at the end of the generate promise (lines 162-164) or of the provider stream (`untilEnd`, line 497). `loadFirst` races the caller against `left` (line 376), so a caller can leave while the queued promise keeps the turn. Nothing reads that state: the adapter still answers `canLoadEntry` with true.
- **Commit.** `tryCandidate` commits on the first output part or on a normal `finish` part (`src/streaming.ts:135`). The committed stream is pull-driven (`buildCommittedStream`, line 178). Each read of the consumer causes one read of the provider.
- **Health and `degraded`.** `degraded` is `!servesAt` (`src/index.ts:738`). `servesAt` is `health.isHealthy` and `isAvailable` (line 713). A health record is a kind and an end time (`src/health.ts:12-15`). A slow mark in that record reads as a cooldown, so the slow mark needs its own store.
- **Clocks in tests.** The router takes `now` in `RouterDeps` (`src/router.ts:59`, `tests/router.test.ts:64`). No source file injects a timer. `src/prepare.ts:136` calls `setTimeout`, and `tests/prepare.test.ts:7` waits real milliseconds.

### Surprises

1. `AGENTS.md` is absent from the lane. `CLAUDE.md` holds the code policy that applies.
2. `src/adapters/types.ts` is not on the allowlist of this lane, so `BuildContext` cannot carry the limit or a callback into an adapter. The router owns the timer. The adapter reports signs of life by model, the way `watchLoadProgress` does (`src/adapters/serial-model.ts:250`).
3. `src/prepare.ts` was not on the allowlist of the first build. Its `DEFAULT_BUDGET_MS` literal stayed until round one of the review removed it. `src/index.ts` passes the shared default to it, so the literal is never reached from `aiRouter()`.
4. No timer is injected anywhere in `src/`. This lane adds `setTimer` beside `now` in `RouterDeps`.
5. The committed stream is pull-driven. A consumer that stops reading looks like a silent engine to a watchdog that counts reads. The watchdog counts time only while a read of the router waits for the provider.
6. The WebLLM provider reports the raw finish reason `stop` for a stream that ended on the token limit. Its `doGenerate` reports `length`. The unified reason is `stop` in both. Both local providers put a text part in every `doGenerate` result, also for empty text. A stream with no text has no text part.
7. The Prompt API adapter has no queue and no load step of its own. The provider creates the session inside the call, with no progress report. A first call that downloads the model is silent for the whole download.

### What was built

The plan is `docs/specs/2026-12-06-local-call-limits-plan.md`. `docs/DESIGN.md` describes the design under "The stall limit and the speed floor". The tests are in `tests/call-limits.test.ts`, with `tests/helpers/fake-clock.ts` and `tests/helpers/fake-engine.ts`. Every test moves a fake clock by hand.

Public names:

| Name | Kind | Default |
| --- | --- | --- |
| `localStallMs` | configuration key | 60 000 ms, `0` turns the limit off |
| `minLocalTokensPerSecond` | configuration key | 1, `0` turns the floor off |
| `DEFAULT_LOCAL_STALL_MS`, `DEFAULT_MIN_LOCAL_TOKENS_PER_SECOND` | exported constants | 60 000 and 1 |
| `LocalCallStalledError` | error class | `model`, `phase`, `silentMs` |
| `LocalCallSlowError` | error class | `model`, `tokensPerSecond`, `floor` |
| `LocalCallPhase` | type | `'queue'`, `'load'`, `'first-token'`, `'generation'` |
| `attempt-start`, `call-stalled`, `call-slow` | events | types `AttemptStartEvent`, `CallStalledEvent`, `CallSlowEvent` |
| `attempt-aborted` | event | type `AttemptAbortedEvent`, `{ id, reason }` |
| `LocalEngineHeldError` | error class | `stall`, plus the fields of `LocalCallStalledError`, which it extends |
| `control.slow` | signal | a list of `{ id, tokensPerSecond }`, empty at the start |
| `RouterError.stalled` | field | set while a local engine is held by a call that stalled |

The speed is measured over a fixed window of 10 seconds (`LOCAL_SPEED_WINDOW_MS`). The window is not a configuration key.

### Decisions that the plan left open

Each one is the reversible choice. The owner can change each one.

1. **The limits apply to WebLLM and transformers.js only.** They apply to a model that `loadFirst` handed out. The Prompt API keeps its behavior. See "Open fork" below.
2. **The mark is for the engine, not for one model.** The plan says "the stalled model is unavailable". The queue is one per engine, so every model of the engine waits behind the call that was left. All of them read as not available.
3. **A caller abort alone marks nothing.** Take a mark that follows every abort. A call right after a pressed stop button then goes to the cloud. On a router with local models only, that call fails. If the engine never answers the abort, the next call stalls in the queue after the limit. If the router then moves on, that stall marks the engine. Since round three, a call behind a WebLLM `doGenerate` is the exception. Round four gives that wait a bound of 5 stall limits.
4. **A stall that makes the router move on marks health with the kind `timeout`.** The cooldown is 30 seconds. After the call that was left ends and the cooldown is over, the router asks the model again.
5. **Slow marks are kept in memory.** They last until the page reloads. They are not written to `sessionStorage`, so a reload measures the model again.
6. **A second error class, `LocalCallSlowError`.** An attempt that the router leaves needs an error for its record and for the `attempt` event. A slow attempt marks no health.
7. **The speed is measured once per call.** The moment is 10 seconds after the first token. A model that slows down later in a long answer is not seen.
8. **One token is four characters of text.** The providers report no token count during a stream. Round one of the review replaced the first rule, "one output part is one token". Round three counts each Chinese, Japanese or Korean character as one token.
9. **The default of the preparation budget comes from `DEFAULT_LOCAL_STALL_MS`.** `src/index.ts` passes it. `localStallMs` does not move the budget. Since round one of the review, `src/prepare.ts` reads the same constant and holds no literal.
10. **Models in tests that are plain objects get no limit.** The 68 existing `createRouter` call sites pass such models. They keep their exact behavior and start no timer.
11. **A call that is refused because the engine is held marks health too.** The refusal is the stall error itself. The candidate gets the 30 second `timeout` cooldown. The two older refusals mark nothing. Only a pinned call or a sibling model in the same call reaches this path.
12. **A slow mark can move `control.current`.** Round one of the review removed the `upgrade` event for this move. The rest of this item is the state before that. Take a slow mark on the model in `control.current`. If another model can serve, `control.current` moves to that model. The event name fits a move to a cloud model only loosely. The other option is to move `control.current` with no event. The README row of `upgrade` now names this case.

### Deviations from the plan

- `doGenerate` on transformers.js runs on `doStream` from step A on, not from step C on. Round three of the review put WebLLM back on the `doGenerate` of the provider. The stall limit needs the tokens too. A healthy answer that takes longer than the limit reads as a stall without them.
- The result of such a `doGenerate` is built from stream parts. On WebLLM that cost the usage and the raw finish reason `length`, which Chrome showed, so round three took WebLLM off this path. An answer with no text has one empty text part, as before.
- If another model can serve, a stall after the first token of a `doGenerate` is a failed attempt, and the next candidate answers. The plan names this case for streams only. Nothing reached the caller, so the router can go on.
- The plumbing in `src/adapters/serial-model.ts` and the error classes were written before their tests. Every test of steps A, B and C was seen to fail before the router code of its step existed. The tests of the configuration keys passed on their first run, because the keys were written in the same edit.
- A call that arrives while the engine is held rejects at once with the stall error. This includes the warm-up call of a preparation. A preparation that is already in the queue keeps waiting, as before.

### Open fork: the Prompt API

The Prompt API adapter has no queue and no load step of its own. The provider creates the session inside the call. If the browser has not downloaded the model, the first call downloads it and reports nothing. A stall limit of 60 seconds ends that call during the download, and each later call does the same.

Option 1: no limit for the Prompt API. This is what the lane built. A stalled Prompt API call waits without end, as before. The rule that an abort wins at once does not apply there either. The browser handles the abort of a Prompt API call.

Option 2: route the Prompt API through `loadFirst`. The load then reports progress, and both limits apply. The cost is that calls on the Prompt API run one at a time, which they do not today.

Option 3: apply the stall limit to the generation only, after a load step that the adapter runs itself with progress. This needs option 2 without the queue, which `loadFirst` does not offer today.

### Review fixes, round one

An independent reviewer read the branch. These are the ten items and what was done.

1. **Speed.** The speed is an estimate from the text length: characters after the first output part, over 4, over the real time since that part. The size of a stream part has no effect. The event field and the docs say that it is an estimate.
2. **A slow attempt.** If no later candidate serves at that moment, the router keeps a slow `doGenerate` attempt. A candidate in a health cooldown does not serve (`laterServes`). If every later candidate then fails, the slow answer is lost, and the README says so.
3. **The pairing of `attempt-start`.** Four existing tests pin that a caller abort fires no `attempt` event. So a new event, `attempt-aborted`, closes an attempt that the caller aborted. Exactly one of the two events closes each `attempt-start`.
4. **Tools.** A `doGenerate` call that carries tools runs on the `doGenerate` of the provider (`generateOnProvider`). The stall limit covers the queue and the load there, and the speed is not measured. An empty answer on the stream path has one empty text part again.
5. **Sleep.** A stall timer that fires more than 5 seconds late starts the count again, one time. A speed window that the device slept through is not measured.
6. **`upgrade`.** `moveOf` in `src/pipeline/ranking.ts` tells a move that only a slow mark explains from an upgrade. `control.current` follows both. The `upgrade` event fires for an upgrade only. `examples/quickstart.ts` needed no change.
7. **One constant.** `src/prepare.ts` reads `DEFAULT_LOCAL_STALL_MS`. Its own literal is gone.
8. **The listener of an unread stream.** Not fixed. See "Not done".
9. **Tests.** The error path of the stream tap has a test. The move of `control.current` has tests of `moveOf` only. See "Not done".
10. **README.** It names the silent prompt processing, the mark that the router never removes, and the stall that holds the whole engine.

The stall decision is in one function, `stallVerdict` in `src/streaming.ts`. Round one left its answer at `'fail'` for every stall. The next section holds the rule that the owner picked.

### The owner rule for a stall

The owner decided: if another model can serve, the router moves on, and otherwise it waits and reports.

- If nothing of the attempt reached the caller and a later candidate serves, `stallVerdict` answers `'fail'`. In every other case it answers `'wait'`.
- To serve, a later candidate must be in no health cooldown and not of the same provider (`laterServes` with `'stall'`). The second half is new in this step. Take a router with two models of one engine and no cloud. Without the second half, it left the first model for a sibling, and the held engine refused the sibling at once.
- A call that waits is not aborted. The engine is not held and health is not marked. `call-stalled` fires again after each further `localStallMs` of the same silence, and `silentMs` holds the whole silence.
- A stream whose first token reached the caller always waits. It does not end with a `LocalCallStalledError`. The health mark for that case is gone, because the case is gone.
- A call that recovers ends as a normal success: `attempt` with `ok: true`, no slow mark from the stall, no timer left.
- A caller abort wins at once, and the events stop.

Three tests of this lane changed for the rule. The test "a stream that stalls after the first token ends with the error" is replaced by a test that the stream reports and waits. The test "with no other candidate, the error of the next call names the engine that is held" has a new setup. A first call moves on to the cloud, and a pinned call then reaches the held engine. The test of a candidate in a cooldown now marks the cloud 45 seconds in, because the cooldown is 30 seconds. No test from before the lane changed.

A window of the speed measure with no text at all decides nothing, and since round three the next window asks again. A model that writes one token and then goes silent is stalled, not slow, so a call that recovers has no slow mark. This is a choice of the lane for item 5 of the owner's message. Before it, such a call got a slow mark 10 seconds after its first token.

A call that waits asks again at each further limit. If a model can serve by then, for example after its cooldown, the router moves on at that limit.

For a stall, `laterServes` leaves out the models of the same provider. The owner's message asked for the same rule as the slow path. The slow path keeps the plain rule.

A call on a local-only router can now wait without end. The application must offer the abort. The README shows a snippet for it.

### Review fixes, round three

A second review and the first Chrome run named eight items. This is what was done.

Item A, the fallback branch. The stream of the WebLLM provider cannot deliver the usage or the finish reason. The evidence is in `node_modules/@browser-ai/web-llm/dist/index.mjs`, in `doStream`. The provider sets `stream_options: { include_usage: true }` itself. Its loop skips a chunk with no choice before it reads `chunk.usage`, and the usage chunk of MLC has no choice. The raw finish reason is fixed to `abort`, `tool-calls` or `stop`. There is no hook for either field. So WebLLM `doGenerate` runs on the `doGenerate` of the provider again, and its result is that of main. The adapter says `generateOn: 'provider'` to `loadFirst`. A test pins the result through the adapter: the usage object, the raw finish reason and the empty text part come back untouched. transformers.js stays on the stream. Its `doGenerate` and its `doStream` read one generation stream, and both report the usage and the raw reason `stop`.

For a call on the `doGenerate` of the provider, the stall limit covers the queue and the load. The speed is read after the call, from `usage.outputTokens` over the time of the generation. The time of the load does not count. A generation shorter than 10 seconds and a result with no token count are not measured. The call is never left.

Item B. `laterServes` also asks the adapter whether the later model is available or can load now. `RouterDeps.canServe` lets a test pass the answer of its own adapter. The test builds the exact case on the transformers.js adapter with a Worker: model A holds the Worker and is slow, model B is refused by the Worker, and the call returns the answer of A. WebLLM `doGenerate` has no mid-call move after item A, so the case cannot occur there.

Item C. A generation on the `doGenerate` of the provider is opaque (`EngineCalls.opaque`). A call that waits in the queue behind it does not count that wait. The test holds a second call for three minutes behind the first. Both succeed with no `call-stalled` and no cooldown.

Item D. A speed window with no text is asked again one window later, and the whole time since the first output counts. One token every 13 seconds is marked slow at the second window and left for the cloud.

Item E. `estimateTokens` in `src/router.ts` counts each Han, Hiragana, Katakana or Hangul character as one token and every four other characters as one token. The rule is stated at `LOCAL_CHARS_PER_TOKEN` and in the README.

Item F. A call that arrives at a held engine and that another model can serve is refused with `LocalEngineHeldError`. The class extends `LocalCallStalledError` and is a refusal, so no health is marked. A call that no other model can serve waits in the queue (`EngineCalls.waitBehindHold`) and reports `call-stalled`. A pinned call and a call whose other candidate is in a cooldown have tests. Only the pinned test runs a path that production can take. The cooldown test passes because its setup asks the adapters of the page, which hold nothing. The real adapter does not offer a model of a held engine, as the paragraph "Open in item F" says.

Item G. The doc of `moveOf` now says who fires `upgrade` for which answer. The code did not change. The README has the sentence on `minLocalQuality`.

Item H. Two local models of one engine on the slow path have a test: the slow model is left, and the other model answers after the engine is free. The test of item D covers a gap between outputs that is longer than the window.

Lane tests that changed in this round are these. Four tests of "the engine of an abandoned call" now make their stalled call a stream call. A WebLLM `doGenerate` shows no stall after the load. The test of the refusal on arrival expects a `LocalEngineHeldError` that carries the first stall, not the same object. Three tests of the arrival rule replace one test. Its name began "a call that is refused because the engine is held". No test from before the lane changed.

The tests of this round were written before the code of their item. They were not run red first. Each rule was then removed in turn, and the test of that rule failed.

Open in item F. If the pool of a call that is not pinned is empty because the engine is held, the call still fails at once. The real adapter answers `canLoadEntry` with false during the hold, so `pickCandidates` never offers the model. The call gets `RouterError` with `no-eligible-candidates` and the stalled note. The fix is a few lines in `pickCandidates`: if the pool is empty, offer the models whose engine is held. It has no honest test today, because `pickCandidates` asks the adapters of the page and a test cannot put a hold on those. Option 1: let `pickCandidates` use `RouterDeps.canServe` too, and then add the fallback with a test. Option 2: leave it, and the call fails at once with an error that names the hold.

The warm-up call of a preparation (`src/prep-trigger.ts`) is refused at a held engine with `LocalEngineHeldError`. The test shows that. Nothing starts that preparation again by itself after the hold ends. `src/index.ts` marks health for the failed target from the classified kind, which is `timeout`, and goes to the next target or stops. A fix needs `src/prepare.ts` or `src/prep-trigger.ts`, which are not on the allowlist for this.

A window of the speed measure counts the whole time since the first output. So a call that stalled after its first token and then wrote on was marked slow at a later window. The last review named this conflict with the owner rule. Now a `call-stalled` event in the generation phase starts the measure again at the next output part, from zero tokens. Two tests cover it: fast text after two minutes of silence gives no slow mark, and slow text after a stall is still marked. Both failed before the change. A gap of 13 seconds never reaches the stall limit, so the test of item D did not change.

Two limits of WebLLM `doGenerate` follow from item A and item C. Round four narrows both, and its section says how. A generation that never ends reports nothing. Before round four, every call behind it in the queue waited with no event. This is the first symptom of the lane, on that one path. The speed after the call counts the time that the engine reads the prompt. So a long prompt with a short answer can mark a healthy model slow.

The section "Chrome check of the limits" describes the build before round three. Its findings 1 and 2 are item A. The unit test through the adapter pins the fix, and no browser run after the fix exists. Cases A, B, D, E, F and H of its table ran WebLLM `generateText` on the stream path, which that call no longer takes.

For transformers.js, the claim that the stream path gives the same usage and finish reason rests on two things. The test of `resultOfParts` asserts that both fields of the finish part pass through untouched. That the provider puts the same values in its finish part is read from its code, not tested.

### Review fixes, round four

A third review named three items. Each new test failed before its code and passes after it.

Item 1, the 64 token branch. The WebLLM provider does not pass on the decode rate of the engine. Its `doGenerate` returns `usage` with the prompt, completion and total counts only, and no provider metadata (`node_modules/@browser-ai/web-llm/dist/index.mjs`, the `return` of `doGenerate`). So `speedAfterCall` measures only an answer of at least `LOCAL_SPEED_MIN_TOKENS` (64) output tokens. A shorter answer marks nothing. A long prompt with an answer of 64 tokens or more can still read as slow.

Item 2. The exemption of a queued call behind an opaque generation has a bound, `OPAQUE_QUEUE_STALL_LIMITS` (5) stall limits. The count runs from the start of that generation, which the call that runs it records. A call that arrives late then waits one stall limit of its own. If the router did not start the generation, the last sign of life of the engine stands in. After the bound the queued call reports `call-stalled` with the phase `queue`. If another model can serve, the call moves on. If none can, it waits.

Item 3. The speed window no longer re-arms without end. When the silence after the last output reaches `localStallMs`, the speed timer stops. The next output part starts the measure again from zero. With `localStallMs: 0` the stall limit is off, and the window still re-arms every 10 seconds. The speed is decided once per call. A call that was slow, then stalled, then wrote on gives one `call-slow`.

One lane test changed. The round three test of the speed after the call now uses 200 seconds and 100 tokens. Its old case, 20 seconds and 10 tokens, is under the new minimum. No test from before the lane changed.

The docs now say that a `doGenerate` with tools on transformers.js is opaque too and gets the measure after the call.

### Existing tests

No test from before the lane was changed: not in the first build, not in any review round, not for the owner rule. One existing test, `createPrepare > a load that ends inside the budget is never reported as slow`, failed once in six full runs. It waits on a real timer of 100 ms. It passes alone and passed in the other five runs.

### Not done

`bun test` does not prove the wiring of `aiRouter()` to a real clock. The tests give `createRouter` a fake clock. The default timer is `setTimeout`, and no test runs it. No browser run was made, as the brief says. So the stall of the Gecko case is not reproduced, and the limit is not seen to fire in a browser.

`control.slow` is tested for its first value only. A test that marks a model through `aiRouter()` needs a local engine, and `bun test` has none. The marks themselves are tested through `createRouter`.

A sleeping device and a throttled background tab are not measured. A timer that the browser delays makes a stall fire later, not sooner. Since round one of the review, one sleep alone is not a stall: the count starts again one time.

The mark of a held engine is seen only by a router that used the engine. `RouterError.stalled` is not set on a second router of the same page that never called the engine.

If the router leaves a slow `doGenerate` attempt and every later candidate then fails, the call fails. The slow model was able to finish the answer. Round one of the review narrowed this case: the router leaves the attempt only for a candidate that is in no health cooldown. A candidate that fails for the first time in this call is still not seen.

The stall limit on a real Worker path is not tested. The rule that the call keeps its turn is the same code as with no Worker.

The token estimate of the stream path is not measured against a tokenizer. Since round three, each Han, Hiragana, Katakana or Hangul character counts as one token. The tool call reader of both providers holds text back while it looks for a tool call. The parts of such an answer arrive in groups, and the estimate does not depend on the groups.

The move of `control.current` after a slow mark has no test through `aiRouter()`. A slow mark needs a call on a local engine, and `aiRouter()` has no seam for a fake engine. The tests cover the decision (`moveOf`). The wiring in `buildControl` is read from the code.

A committed stream that nobody reads and nobody cancels keeps its listener on the engine. It also keeps its turn on the engine, by the queue rule that existed before this lane. Both end with the stream. A fix needs a way to see that a stream has no reader, and the platform gives none short of a `FinalizationRegistry`.

A stall before the first token can leave a generation that nobody reads. The provider call started before the stall and waits for the engine. If the engine wakes up, WebLLM runs that generation to its end. It registers its abort listener after the abort of the signal, so the listener never runs. The engine stays marked for that time and the answer is dropped. Nothing in this lane shortens that generation.

## Chrome check of the limits

This is the second run. It tested commit `11427f7` (after round three) in Google Chrome 158.0.8127.108, headless, installed build, through Playwright, with `--enable-unsafe-webgpu --enable-features=Vulkan`. Each profile was fresh and was deleted after the run. The bundle was rebuilt from the lane first. The page came from the lane fixture server on port 3207, and the device memory budget was set to 1 000 000 MB so that the memory rule held no model back. The first run tested the build before round three. Its two findings, the empty `usage` and the raw finish reason `stop`, are gone, and the sentence in "Review fixes, round three" that says no browser run after the fix exists is out of date. The harness and the result files are in the session scratchpad under `call-limits-check/`. The console held no warning and no error in any case.

Main gave `inputTokens` 42 and `outputTokens` 7 for the France prompt on SmolLM2 (base `5e766c2`, first run).

| Case | Expectation | Observed | Result |
| --- | --- | --- | --- |
| A, SmolLM2 WebLLM, defaults, cold | Readable answers, clean events, no stall, no slow. `doGenerate` usage has counts | "The capital of France is Paris." (6.9 s cold load), a stream of 11 deltas, the same sentence again. `doGenerate` usage 42 in and 7 out, both times, the same as main. Three `attempt-start` and `attempt` pairs. No `call-stalled`, no `call-slow`, `control.slow` empty. | PASS |
| B, Qwen3.5-2B WebLLM, defaults | Same, and no thinking text | Three readable answers, the first after a 24.8 s cold load. `doGenerate` usage 35 in and 15 out, then 35 in and 7 out. No `<think>` and no text with "think". No stall, no slow. | PASS |
| C, SmolLM2 transformers.js, webgpu | Same as A | `doGenerate`, `doStream`, `doGenerate` answered after an 11.0 s cold load. Usage has counts (42 and 6 for generate, 34 and 10 for the stream). Clean events. | PASS |
| D, `maxOutputTokens: 5`, SmolLM2 WebLLM `doGenerate` | Raw finish reason `length`, usage present | Unified `stop`, raw `length`, usage 38 in and 4 out. This is the same as main. | PASS |
| E, `localStallMs: 300`, cold | The call succeeds, `call-stalled` during the load, no error | The call answered after 6.5 s with usage 42 and 7. 15 `call-stalled` events fired, all with phase `load`. No error. | PASS |
| F1, floor 100000, Qwen3.5-2B `doGenerate`, 600 tokens | The answer returns, `call-slow` after the call, `control.slow` lists the model | The 2 534 character answer returned after 19.9 s. One `call-slow` fired at 19.9 s, at the end of the call, with 34.4 tokens per second. `control.slow` held the model. Usage was 31 in and 595 out, and the finish reason raw was `length`. | PASS |
| F2, same floor, `doStream` | `call-slow` during the stream, the stream completes | First token at 3.9 s. `call-slow` fired at 13.9 s, 10 s after the first token and 7.3 s before the stream ended at 21.2 s, with 30.6 tokens per second. The stream finished with 596 deltas. | PASS |
| F3, defaults, Qwen3.5-2B `doGenerate`, 600 tokens | No `call-slow`, `control.slow` empty | The 2 393 character answer returned after 20.6 s. No `call-slow`, `control.slow` empty. | PASS |
| G, abort after 1 s, SmolLM2 warm | Quick rejection or stream end, `attempt-aborted`, the next call works | `doGenerate`: rejected with `AbortError` at the abort, `attempt-aborted` fired, the next call answered in 165 ms. `doStream`: after 82 deltas the read rejected with `AbortError` at the abort, the next call answered in 137 ms. No `attempt-aborted` fired for the stream. | PASS for generate, see finding 2 for the stream |
| H, one `doGenerate` and one `doStream` at once | Both succeed with their own text, no `call-stalled` | H1 answered "The capital of France is Paris." with usage 42 and 7. H2 streamed "1. Blue 2. Red 3. Green;". Two `attempt-start` events, then two `attempt` ok events. No `call-stalled`. | PASS |

### Findings

1. **The speed of the `doGenerate` check matches the usage.** In F1 the router reported 34.4 tokens per second. Usage held 595 output tokens, so the router measured 17.3 s of generation. The call took 19.9 s, and the rest, about 2.6 s, is the load from the warm cache and the prompt. The tokens over the whole call give 29.9, which is the number a caller sees without the split. In F2 the router reported 30.6 and the delta rate was 34.3 tokens per second, so the stream estimate is 11 percent below the delta count. The estimate in the first run was 4 percent above.
2. **A caller abort of a committed stream fires no `attempt-aborted`.** In G the stream had its first output before the abort, so `attempt` ok had already closed the attempt. The event log shows `attempt-start` then `attempt` ok, and nothing at the abort. The README says that `attempt` for a stream fires at the first output, so this is as documented. A listener that counts aborts does not see a stream abort after the first token.
3. **The healthy long answer was not marked.** F3 ran 20.6 s with a 2 393 character answer and was not marked slow. The speed of that call was not read out, so the margin to the floor of 1 is not known, but the speed is far above it.
4. **The events carry the model id and no call id.** In H the two `attempt-start` events and the two `attempt` events have the same shape, so a listener cannot tell which call each belongs to. The README documents `{ id }`.
5. **WebLLM stream usage is empty.** The streams in A, B, F2 and H return `usage` with empty objects. This was the same on the base commit and the lane doc names it in item A.

### Not measured

The default stall limit of 60 s never fired, because no call in Chrome was silent for that long. The move to another model after a stall or a slow mark needs a second model, and this machine has no cloud key, so only the wait path of both limits ran in a browser. A call that waits in the queue behind a long WebLLM `doGenerate` was not run alone with a long generation, only the short pair of case H. The slow mark of the after-call measure on a long prompt with a short answer was not tried. Transformers.js ran on WebGPU only. All cases ran on one machine and one Chrome build.
