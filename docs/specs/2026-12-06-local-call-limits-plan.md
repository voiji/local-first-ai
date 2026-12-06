# A local call that stalls or crawls is seen and reported

Tier: arc (it touches the router, the adapters and the serial queue). Board row: `ai-router-0ka`. Lane: `call-time-limit`. Owner decision of 2026-12-06: build a stall limit and a speed floor.

## The facts this plan rests on

`docs/lanes/call-time-limit.md` holds the seam scan and the Chrome numbers. Read it before any code. The points that shape the design:

- No engine can be stopped from outside unless the library owns its Worker. The library can only stop waiting.
- A stalled call holds the one queue turn of its engine. Later calls and preparation runs wait behind it.
- When an attempt settles, the router emits `attempt`. It emits nothing before that, so a stall is silent.
- A caller abort frees a load wait only. A stalled generation never settles after an abort.
- `isAbort` reads the error name. An abort that a timer of the router causes must not read as a caller abort.
- After the first token reached the caller, the router cannot switch to another model. It can only end the stream with an error.
- A healthy engine on this Mac is never silent for long: 16.2 s is the longest silence of load progress, 143 ms the longest gap between two tokens (WebLLM, Chrome 158).
- The case that started this work was not a stall. transformers.js Qwen2.5-1.5B produced one token every 13.8 s in a Gecko browser (0.07 tokens/s). A stall limit of 60 s does not catch it. The speed floor exists for it.

## Behavior to build

### Step A: a stall is visible and an abort always wins

- When an attempt starts, the router emits an event with the model id.
- A caller abort ends the wait of the router at once on every wait (queue, load, generation). If the engine does not settle, the abort still wins. The engine side is abandoned as in step B.

### Step B: the stall limit

- The time since the last sign of life is counted. Signs of life are: the grant of the queue turn, a load progress report, the end of the load, a token.
- The limit has one default (60 s) and one configuration key. Preparation uses its existing budget, and the two share one source where that is possible without changing preparation behavior.
- Waiting in the queue behind another call counts too: a call that waits longer than the limit behind a silent engine stalls the same way.
- Owner decision after the review: if another model can serve, the router moves on, and otherwise it waits and reports with the `call-stalled` event.
- To move on before the first token, the attempt fails with a new error class. The error names the model, the phase (queue, load, first token) and the seconds. The router goes on to the next candidate. The `attempt` event carries it.
- A call that waits fires `call-stalled` again after each further limit of silence.
- On a stall after the first token the stream waits and reports too. No switch, and no error.
- The stalled model is unavailable until its abandoned call settles. A late answer of an abandoned call never reaches a later call. If the Worker path cannot guarantee that today, the adapter refuses the model for the rest of the page and the error says so.
- A stall caused by the router's own timer is never treated as a caller abort.

### Step C: the speed floor

- For a local model the router measures tokens per second, from the first token on.
- The floor has one default (1 token/s) and one configuration key. The measure is taken only after a minimum window, for example 10 s after the first token. A short answer then does not trip it.
- `doGenerate` on a local model runs on the engine's stream inside the adapter or the router, so that tokens are visible. Nothing reaches the caller before the end. If the speed is below the floor after the window, and another candidate can serve the call, the router abandons the slow attempt and goes on. If no other candidate exists, the call continues to its end.
- `doStream`: tokens already reached the caller, so the call continues. 
- In both cases the router emits one event with the model id and the measured speed. It marks the model slow on this device for the session. A slow model ranks after every model that is not marked slow. If nothing else can serve, the slow model still serves.
- `control` exposes the mark, so an application can tell its user.

## Not in scope

- Stopping an engine by ending a Worker that the library does not own.
- Cloud calls. They keep today's behavior.
- The device choice of transformers.js. Lane `tjs-firefox-device` owns it.

## Seam scan before task 1

The scan is done (`docs/lanes/call-time-limit.md`). Confirm these before coding and write any new surprise at the top of the lane report:

- how `serial-model.ts` hands out turns, and where an abandoned call can keep its turn while the adapter reads as unavailable
- how the streaming commit logic in `src/streaming.ts` marks "first token reached the caller"
- how health marks and `degraded` are computed in `src/index.ts`, to place the slow mark without conflating it with a cooldown
- the existing fake models and fake clocks in `tests/`, so that no test waits on a real timer

## Tasks

1. Step A: tests first, then code.
2. Step B: tests first, then code.
3. Step C: tests first, then code.
4. `README.md`, `CHANGELOG.md`, `docs/DESIGN.md` where the pipeline is described, and the configuration reference.

Each step ends in its own commits. If a step needs a behavior that this plan does not state, stop and report the fork.

## Test intent

- An attempt-start event arrives before a fake engine settles.
- A fake engine that never settles, with a cloud candidate: the attempt fails after the limit with the new error class, with the right phase, and the next candidate answers. One test for each phase: queue, load, first token.
- The same engine with no other candidate, or with one in a cooldown: the call waits, and `call-stalled` fires after each limit.
- A load that reports progress every 30 s for 5 minutes does not trip a 60 s limit.
- A caller abort during a never-settling generation rejects at once with an abort, and the router does not go on to another candidate.
- A timer stall is not reported as an abort, and the router does go on.
- After a stall the same model reads as unavailable. When the abandoned call settles later, its answer reaches no call, and the model reads as available again.
- A stream that stalls after the first token reports, waits and does not switch.
- `doGenerate` at 0.1 tokens/s with a cloud candidate present: after the window the cloud answers, the slow event carries the measured speed, and the model is marked slow.
- `doGenerate` at 0.1 tokens/s with no other candidate: the call finishes, and the event and the mark are there.
- A fast answer shorter than the window trips nothing.
- A model marked slow ranks after an unmarked model. If it is alone, it still serves.
- All of these use a fake clock.

## Progress ledger

- [x] seam confirmation (`docs/lanes/call-time-limit.md`, section "Implementation")
- [x] step A (`tests/call-limits.test.ts`. The engine signs of life in `src/adapters/serial-model.ts` and the error classes landed with it. Step B reads them)
- [x] step B (`localStallMs`, `LocalCallStalledError`, `call-stalled`, the engine mark in `CallQueue.stalled`)
- [x] step C (`minLocalTokensPerSecond`, `LocalCallSlowError`, `call-slow`, `control.slow`, `slowLast`)
- [x] docs (`README.md`, `CHANGELOG.md`, `docs/DESIGN.md`, the lane report)
- [x] review fixes, round one (the ten items of the reviewer. The lane report lists them under "Review fixes, round one")
- [x] the owner rule for a stall (if another model can serve, move on, otherwise wait and report. The lane report has it under "The owner rule for a stall")
- [x] review fixes, round three (items A to H. The lane report lists them under "Review fixes, round three")
- [x] after round three: a stall in the generation starts the speed measure again, and the docs name the two limits of WebLLM `doGenerate`
- [x] review fixes, round four (items 1 to 3. The lane report lists them under "Review fixes, round four")
- [ ] review
- [ ] merge, sweep, gates
