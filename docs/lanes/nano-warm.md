# Lane nano-warm: the cloud answers while Nano warms up

Branch `lane/nano-warm`, base `993bf56`. Tracer tier. Work done on 2026-12-10.

## The finding

In Google Chrome with Gemini Nano `available` and a cloud key, Nano answered call 1. Right after Chrome starts, that answer took 16 s to 21 s (the report of the handover lane, merged to main). Later Nano calls took about 3 s. Groq answered in 0.3 s.

## The owner's decision (2026-12-10)

Configure a cloud provider. Then the router starts Nano in the background as soon as it is made. Until Nano is warm, calls go to the cloud. After that, Nano answers.

## Spec

- If all of these hold, a warm-up of the built-in model starts as `aiRouter()` returns:
  - the snapshot says `promptApi: true` (Chrome reported `available`),
  - the root configuration has an eligible cloud model (`filterEligible`, no capability required),
  - the built-in row is eligible under the root configuration.
- The warm-up asks for no download. It runs only from `available`, and the call-time check (`assertOnDevice`) refuses every other state before a session opens.
- While the warm-up has not ended well, the built-in model is "cold". In the candidates of a call (`pickCandidates`), a cold model goes after every other model that serves now. `control.current` and `control.candidates[].available` read it as not serving. So the cloud answers. The cold model stays a candidate: when every other model fails, it answers last.
- When the warm-up ends well, each control reads the ranking again. `control.current` moves to the built-in model, and `upgrade` fires once per control. This is the path of a finished WebLLM load (`refresh`, `moveToward`).
- A call pinned to the built-in model waits for the warm-up, then goes to the model. It never goes to the cloud.
- With no eligible cloud model, the router starts no warm-up and nothing changes: Nano answers call 1, and the call waits for Chrome.
- A warm-up that fails fires `prep-error` with the id of the built-in row and `final: true`. The warm-up is not tried again. Round 3 changed the rest: the model is then no longer cold, and the router counts it as it does with no warm-up. See "Round 3".
- Since round 6, the router starts no warm-up when the page passes `prep: 'off'`. A constrained connection does not stop it (see "Round 6"). Then Nano answers call 1, and the call waits for Chrome, as before this lane. The owner decided this on 2026-12-10. See "Round 6".
- The router keeps the model of the warm-up for its life, so the session of the warm-up stays open. The reason is in "What makes the first call slow".

## Seam scan

### What makes the first call slow

`scripts/handover/nano-cold.ts` talks to `LanguageModel` with no router and times each step. Each run clones the Nano profile and starts a new headless Google Chrome 158.0.8127.108, on port 3205, under `scripts/e2e-lease.sh`. Three runs:

| Step | `steps` | `create-only` | `hold` |
|---|---|---|---|
| First `availability()` | 2148 ms | 27521 ms | 2329 ms |
| First `create()` | 13256 ms | 22008 ms | 18763 ms (held open) |
| First prompt on the first session | 1926 ms | not run | not run |
| Second prompt on it | 628 ms | not run | not run |
| Second `create()`, first still open | 2 ms | not run | not run |
| Second `create()`, first destroyed at once without a prompt | not run | 3 ms | not run |
| First prompt on that second session | 667 ms | 1663 ms | not run |
| `create()` after 0 s and 15 s with no session open | 1 ms, 1 ms | not run | not run |
| `create()` after 75 s with no session open | 15799 ms | not run | not run |
| `create()` after 75 s and 150 s, one session held | not run | not run | 4 ms, 12 ms |

The answers:

- `LanguageModel.create()` is the slow step: 13 s to 22 s. The first prompt on the model takes 1.7 s to 1.9 s. A later prompt takes 0.6 s to 0.7 s.
- Chrome unloads the model between 15 s and 75 s after its last session closes. The next `create()` then takes as long as the first one.
- One session held open keeps the model loaded. After 75 s and after 150 s, a new session opened in 4 ms and 12 ms.
- The first `availability()` after Chrome starts also took 2 s to 28 s. The probe asks it, before any router exists. Nothing here changes that.

### Can a session made ahead of time serve call 1?

No. Each call builds a new model of `@browser-ai/core` (`lazyText` in `src/adapters/prompt-api.ts`). Each model has its own session manager, and its session options come from the call: the system prompt becomes `initialPrompts`, and `expectedInputs`, `temperature` and `topK` come from the call (`node_modules/@browser-ai/core/dist/index.mjs`, `SessionManager.getSession` and `prepareSessionOptions`). A session made before the call cannot carry those. So the warm-up warms Chrome's model, not a session for a call. The package never destroys a session, so the session of the warm-up stays open while its model object lives.

### How the router handles a model that is not ready

- `pickCandidates` (`src/router.ts`) returns the ranked rows that are available now. If no row is available now, it returns the loadable rows. A pin skips both.
- `buildControl` (`src/index.ts`) has one rule for "serves now" (`servesAt`). `control.candidates[].available`, the first step of the pick in `recompute`, and `degraded` read it. If the new pick outranks the old one (`moveToward`), `refresh` moves `control.current` and fires `upgrade`. Four events start a `refresh`: an attempt, a health change, a slow mark and the end of a preparation.
- The preparation (`createPrepare`, `pickPrepTargets`) has one target at a time. It leaves built-in rows out. It starts at call 1 (`'sequential'`, after the call) and only for a WebLLM or transformers.js row. Its status is `control.status`. Its loader is `warmUpLoader` in `src/prep-trigger.ts`: one generation of one output token.
- `BuiltInModelNotReadyError` and the engine's memory (`away`) handle a model that is not `available`. `isEntryAvailable` reads the snapshot and that memory. It has no notion of a slow first session.

The choice: the warm-up is not a second target of `createPrepare`. That machine has one target, one status signal and a rotation after an error. A second job in that machine mixes the status of a download with the warm-up. The warm-up reuses its loader (`warmUpLoader`). It also reuses `refresh` and `moveToward`, so the `upgrade` comes from the path of a finished WebLLM load. It adds one predicate to `RouterDeps` (`cold`) and reuses `slowLast` to put a cold model last. No new state machine.

### A page with no cloud provider

If no eligible row is a cloud row, `startWarmUp` returns nothing. Then `cold` is never set, and every path reads as before: Nano answers call 1, and the call waits for Chrome. `tests/nano-warm.test.ts` holds it. A second router on the same page shares the engine, but the cold state belongs to each router.

### A failed warm-up

The warm-up rejects, `prep-error` fires with the id of the built-in row and `final: true`, and the model stays cold for that router. If the failure was `BuiltInModelNotReadyError`, the engine also remembers the model as away, as for any call. While the model is cold, it goes last in each call. So if every cloud model fails, it still answers. (Rounds 1 and 2. Round 3 ends the cold state at a failure: see "Round 3", defect 2.)

### Surprises

- A warm-up on a snapshot made by hand, in a test with no `LanguageModel` stub, fails with `BuiltInModelNotReadyError`. The engine of `ai-router/prompt-api` is one object for the process, and bun shares it across test files. So the failed warm-up of one file made the built-in model away for later files: `tests/index-wiring.test.ts` passed alone and failed in the full run. Four cases built such a router (`tests/interactions.test.ts` twice, `tests/local-floor.test.ts` once, `tests/built-in-row-per-browser.test.ts` once). They now use `warmPromptApi`, a test model that answers at once (`tests/helpers/local-engines.ts`).
- The Anthropic endpoint in memory (`tests/helpers/anthropic-endpoint.ts`) answers JSON and no stream. So the stream case of `tests/nano-warm.test.ts` checks the order of the attempts, not the text of a cloud stream.
- The handover check had changed on `lane/handover` after the brief was written: `waitForPrep` keeps its first outcome. So an `upgrade` to the built-in model settles it before the download of the `nano-quality` case ends. The copy here adds `waitForWarm` for the built-in model, and `waitForPrep` no longer settles on it.

## What changed

- `src/index.ts`: `startWarmUp`, `WarmUp`, `waitForWarmUpOfPin`. `aiRouter` starts the warm-up. `servesAt` reads a cold model as not serving. At the end of the warm-up, each control runs `refresh`.
- `src/router.ts`: `RouterDeps.cold`. `pickCandidates` puts a cold model after every other model that serves now.
- `tests/nano-warm.test.ts`: eleven cases. Nine fail before the change. The local-only case and the `downloadable` case are guards that pass before it. The pinned stream case came after the first Stryker run, which found the stream wait of `waitForWarmUpOfPin` untested.
- `scripts/handover/`: the check of `lane/handover`, copied. The `nano` case now expects the cloud for call 1 and waits for the warm-up. Then it idles 90 s and expects Nano for call 2, with its first text within 5 s. `scripts/handover/nano-cold.ts` is the timing script above.
- Docs: `README.md`, `CHANGELOG.md`, `CLAUDE.md`, `docs/LADDER.md`, `docs/DEPLOYMENT.md`, `docs/DESIGN.md`.

### Changed test assertions

Each case below asserted that Nano answers at once with a cloud key. The owner's decision changes that.

- `tests/nano-above-floor.test.ts`: the engines are `warmPromptApi`. The first case checks the cloud at construction and Nano after the warm-up. The cases with no download now expect one `upgrade`, from the cloud to Nano (`WARM`), where they expected none. The `'quality'` case at 32 GB expects `WARM` before the upgrade to Qwen3.5-4B. One case has a model that went away after the probe. In rounds 1 and 2, the warm-up failed with a final `prep-error`, and the cloud answered each call. Round 3 restored this case to its text at `993bf56`: Nano is tried by the first call and again after a 30 s cooldown.
- `tests/built-in-goes-away.test.ts`: `chromePage` waits for the warm-up and checks its `upgrade`. Three counts of `create()` grow by one, the session of the warm-up.
- `tests/prompt-api-availability.test.ts`: "the built-in model is the first candidate, as before" is now "ranks first, and the cloud is current while it warms up". The stub never ends `create()`.
- `tests/built-in-row-per-browser.test.ts`: two cases wait for the warm-up. The first checks the cloud before it.
- `tests/interactions.test.ts`: one case checks the cloud, then Nano after the warm-up. Two cases use `WARM_LOCAL`, for the reason in "Surprises".
- `tests/local-floor.test.ts`: the built-in case checks the cloud, then Nano after the warm-up.

## Measurements: the real run

`HANDOVER_E2E=1 ... bash scripts/e2e-lease.sh with nano-warm -- bun scripts/handover/run.ts nano`, on 2026-12-10, at `3e4a336` plus the check of `18a5498`. Google Chrome 158.0.8127.108, headless, a clone of the Nano profile, port 3205. Groq through the proxy of the driver. The report is `scripts/handover/runs-nano-warm-2026-12-10.jsonl`. It holds no key.

| Time after setup | Event |
|---|---|
| 5 ms | `control.current`: `groq/openai/gpt-oss-120b` |
| 12 ms | Call 1 starts |
| 873 ms | Call 1 ends: `groq/openai/gpt-oss-120b`, first text 810 ms, total 861 ms |
| 24039 ms | `control.current`: `prompt-api/text`. `upgrade`: `groq/openai/gpt-oss-120b -> prompt-api/text` |
| 149140 ms | Call 2 starts, after about 125 s with no call |
| 151671 ms | Call 2 ends: `prompt-api/text`, first text 1189 ms, total 2531 ms |

All 7 checks passed. No `prep-deferred`, one `upgrade`, no download (storage usage 0), status `ready`. The proxy saw one request, call 1. The console had the four lines that the handover runs had. They are a 404 for `/favicon.ico` and Chrome's warning on an `availability()` call with no output language. The other two are Chrome's note on its built-in AI and the AI SDK warning that the Prompt API ignores `maxOutputTokens`. The last came from call 2 only: the warm-up calls the model directly, not through `streamText`.

Call 2 waited about 125 s after the warm-up, more than the 75 s after which Chrome unloads a model with no session. Its first text came in 1.2 s. So the session that the router keeps holds the model loaded.

Two more runs of the `nano` case came later at `25fd99a`, with the same setup and a new clone of the profile each time. Their reports are lines 2 and 3 of the same file. All 7 checks passed in each run.

| Run | Call 1 (Groq), first text | Call 1, total | Warm-up ends | Call 2 (Nano), first text | Call 2, total |
|---|---|---|---|---|---|
| 1 | 810 ms | 861 ms | 24039 ms | 1189 ms | 2531 ms |
| 2 | 370 ms | 431 ms | 29146 ms | 1241 ms | 2686 ms |
| 3 | 765 ms | 809 ms | 28304 ms | 1270 ms | 3184 ms |

In three runs, call 1 took 431 ms to 861 ms. The handover runs (the report of the handover lane, merged to main) had no warm-up, and call 1 took 296 ms to 573 ms. The ranges overlap. Three runs are too few to show an effect of the warm-up on call 1. The margin to the 1 s check is about 140 ms in the slowest run.

## Deviations from the brief

- The brief asks that each unit test fail before the change. Two cases of `tests/nano-warm.test.ts` are guards of what must not change, and they pass before it: a page with no cloud provider, and a model in `downloadable`.
- `examples/quickstart.ts` said twice that the built-in model answers the first call. The file was outside the file list of round 1. Round 2 changed it. See "Round 2".
- The handover check ran the `nano` case only. The `cloud-first` and `small-device` cases have no built-in model, so this change does not reach them. The `nano-quality` case downloads 2.3 GB, and its checks changed (call 1 now from the cloud, then `waitForWarm`, then the download). It was not run.

## Needs a human

- A failed warm-up is not tried again. Round 3 made the model serve again after a failure (defect 2), so the router no longer stays on the cloud for its life. Since round 4, a failure that is not a refusal puts the model in a health cooldown of 30 s first. The warm-up itself still runs once.
- The probe's first `LanguageModel.availability()` took 2 s to 28 s in a Chrome that had just started. A page awaits `probeBrowser` before it builds the router, so call 1 waits for the probe, before any cloud call. This lane did not change the probe.
- The session of the warm-up keeps Gemini Nano loaded for the life of the router. The page can stop calling, and the model stays loaded. Its memory belongs to Chrome, and the router does not count it.

## Round 2: the Playwright case and the examples

Round 1 left one sweep case red and `examples/quickstart.ts` unchanged, because both files were outside its file list. Round 2 had them in its list.

- `playwright/tests/prompt-api-states.pwtest.ts`, "Google Chrome › \`available\` with a cloud key: the built-in model ranks at 0.67, its warm-up starts, and the cloud is current while it warms up". This is the patch of round 1. The stub's `create()` never ends, so the case expects `anthropic/claude-sonnet-5-5` as `control.current`, the score 0.67, and one `create()`. The count waits for the page, because the adapter imports its package before it opens a session.
- A new case in the same file: "... when the warm-up ends, the built-in model takes over with one \`upgrade\`, and it answers the next call". The stub holds `create()` until the page fires an event. Before the event, the case expects the cloud as `control.current` and no `upgrade`. After it, the case expects `prompt-api/text` as `control.current`, exactly one `upgrade` (`anthropic/claude-sonnet-5-5 -> prompt-api/text`), and the next call on `prompt-api/text` only. The count of `create()` is then 2: the session of the warm-up and the session of the call.
- The spec now keeps the router in the page through a Playwright handle (`buildRouter`, `callOnce`). The old cases read the same values as before through `route`.
- With `ctx.warmUp?.onWarm(refresh)` removed from `src/index.ts`, the new case failed: `control.current` stayed `anthropic/claude-sonnet-5-5` for 5 s. `src/index.ts` was restored, and `git diff --stat src` was empty.
- `examples/quickstart.ts`: both comments now say that the cloud answers while the router warms the built-in model up, and that one `upgrade` fires when the warm-up ends. They no longer say that the built-in model answers the first call. No other file under `examples/` made the claim.
- `README.md`: the limit for a device that reports 8 GB now says that the built-in model answers once its warm-up ends. The other sections of the README were changed in round 1.

## Round 3: review fixes

A review of the source found six defects and confirmed each one with a probe test. Each probe is now a case in `tests/nano-warm.test.ts` or `tests/signal.test.ts`. 16 cases fail on the source of `b963771` and pass after the fix, the restored 30 s case of `tests/nano-above-floor.test.ts` included. The case "two routers on one page" is a guard of the docs, and it passes before the fix.

1. A pinned call could not be aborted during the warm-up.
   - Fix: `untilEndedOrAborted` in `src/index.ts`. A pinned call waits for `ended` or for its abort signal, and rejects with `signal.reason`. A signal that is aborted already rejects at once. When the wait ends, the call takes its listener off the signal.
   - The limit: `WARM_UP_LIMIT_MS`, 60 s, the same as `DEFAULT_LOCAL_STALL_MS`. A WebLLM load past its budget fires `prep-slow` and goes on (`createPrepare`), so the warm-up does the same. `prep-slow` fires once, with `target` and `elapsedMs`. Then `ended` settles, and pinned calls stop waiting and open their own session. The warm-up goes on, and the model stays cold until it ends. A late end makes the model serve, with one `upgrade`. The timer is the clock of the router (`timerOf`, now exported from `src/streaming.ts`), and it is cancelled when the warm-up ends.
   - Tests: "a call pinned to the built-in model can be aborted during the warm-up" (four cases) and "a warm-up that still runs after 60 s" (three cases, a fake clock).
2. A model that was away during the warm-up never served again for that router.
   - Fix: wider than the brief asked. See "Deviation in defect 2" below. Every end of the warm-up clears `cold`, a failure too, and runs `refresh`. Then the existing logic decides. A refusal leaves the model away until `askBuiltInsBeforeEachCall` finds it `available`. Another failure leaves the next call to try it, as before the warm-up. The warm-up marks no health.
   - The oracle: the 30 s case of `tests/nano-above-floor.test.ts` is back to its text at `993bf56`, and it passes.
   - A consequence: after a failure that is not a refusal, `refresh` moves `control.current` to the built-in model and fires `upgrade`, right after `prep-error`. The failed-warm-up case of `tests/nano-warm.test.ts` holds it. That case was rewritten, because its old oracle said the model stays cold.
   - Tests: "a built-in model that is away during the warm-up" and the failed-warm-up case.
3. A subscriber that throws broke the other controls and rejected pinned calls.
   - Fix: `createSignal` in `src/signal.ts` calls each listener in a `try`. A caught error went to `rethrowLater`, which threw it again in a later microtask, so the page saw it (round 4 removed `rethrowLater`: see "Round 4"). The router reported no listener error before: the event emitter (`fire` in `src/events.ts`) swallows them. So the later microtask is the route. `ended` now settles before any listener runs, and nothing in its chain throws.
   - Tests: "a subscriber that throws" and the new case of `tests/signal.test.ts`. `tests/helpers/rethrown.ts` recorded the errors, because bun fails a test on any uncaught error (round 4 removed that file; `tests/helpers/reported.ts` replaces it).
4. The warm-up ran for a router pinned to another model.
   - Fix: `startWarmUp` returns nothing if `pin` names another row. A `with()` child of that router pinned to the built-in model then gets no warm-up, and it behaves as before the lane: its call opens its own session and waits for it, and it reads as serving.
   - Tests: "a router pinned to a cloud model" (two cases).
5. Resource cost and a false comment.
   - The comment of `waitForWarmUpOfPin` now says that the pinned call opens its own session after the warm-up.
   - Reuse of the session of the warm-up: not a small change, so not made. `@browser-ai/core` keeps one session per model object (`SessionManager.getSession`). It returns that session before it reads the options of the call, so a call on the model of the warm-up would lose its system prompt and expected inputs. The Chrome session also keeps every turn, so the call would carry the "." turn of the warm-up. A reuse needs a clone of the session per call (`session.clone()`), or a session made with the options of the call. "Can a session made ahead of time serve call 1?" above reached the same answer.
   - Docs: README, CHANGELOG and DESIGN now say that a router keeps one session for its life, that each call opens its own, and that two routers on one page each warm up and keep a session. The case "two routers on one page" holds the count of two sessions.
6. `degraded` read `true` for a model that serves.
   - Fix: `coldCounts` in `buildControl`. A cold model reads as not serving only for a control with no pin and with a cloud model in its policy. That is where the router puts the model after a cloud model. A pinned control, or a `with({ privacy: 'local' })` child, reads it as serving, and `candidates[].available` follows the same rule. The pinned control after a failed warm-up is fixed by defect 2.
   - README.md:7 now gives its conditions: four runs on one Mac with Chrome 158, 24 s to 33 s. The brief asked for three runs. The real run of this round gave 33 s, so the range now names four.
   - Tests: "controls whose calls the built-in model serves during the warm-up" (two cases).

### Deviation in defect 2

The brief asked to clear `cold` when the warm-up fails with a local refusal (`isLocalRefusal`). The fix clears it at every failure. The reason: `isLocalRefusal` is false for the `LoadSettingError` of the 30 s case of `tests/nano-above-floor.test.ts` (`@browser-ai/core` throws it when `availability()` answers `unavailable`). With the refusal-only fix, that warm-up keeps the model cold, and the oracle of `993bf56` stays false. With this fix it is true again. `BuiltInModelNotReadyError` is a local refusal, so probe B passes with either fix.

The cost: after a failure that is not a refusal, with a cloud key, the next call goes to the built-in model first. If Chrome's model is not loaded, that call waits for a cold `create()`, the wait that this lane removes. No session is kept after a failed warm-up, so the wait can come back after an idle time. `upgrade` also fires right after `prep-error`.

To narrow it to the brief's fix: in `startWarmUp`, the failure handler calls `end()`, which clears `cold`. Clear `cold` there only when `isLocalRefusal(err)` is true. Then two cases flip: the 30 s case of `tests/nano-above-floor.test.ts`, and the failed-warm-up case of `tests/nano-warm.test.ts`. Commit `1739169` holds four of the six fixes, so this decision cannot be reverted alone. The board row below names it.

Not changed: `prep: 'off'` does not turn the warm-up off. The owner decides. See "Needs a human". (Round 6 changed this after the owner's decision.)

Probe F of the review (a `quality` override that puts a cloud model above the built-in model) is not a case. The probe printed the built-in model first in the ranking, so it did not reach the case it was named for, and it found no defect.

### Verification of round 3

- `bun run ci` at `f292a22`: exit 0. 2002 pass, 0 fail, of 2002 tests in 100 files. An earlier run at `77d9b9f` had the same counts.
- `bash scripts/e2e-full.sh` at `f292a22`: exit 0. 15 passed, 0 failed, 8 skipped, of 23. The run stamped `f292a22`. An earlier run at `59d4f78` had the same counts.
- Stryker on the comment-only change of `f292a22`'s parent (`src/router.ts`, `src/events.ts`):
  - `src/router.ts`: 245 mutants, 242 killed, 3 survived. The baseline is 3.
  - `src/events.ts`: 27 mutants, 27 killed, 0 survived. The baseline is 0.
- `bun run gates` at `3e6fb85`: exit 1, at the row `mutation-score`. That row says that the baseline of `scripts/mutation-baseline.json` is stale: 12 files in the scope changed since `717cc4b`. It was stale already at the base `993bf56`, where 16 files under `src/` differ from `717cc4b`. The baseline file is outside the file list of this round. Its rows before it passed (`board-sync` is a bypass on a lane branch). The rows after it did not run, and the run stopped the unit tests that ran beside it.
- Stryker, with the source of `1739169` (the warm-up code is the same at the head):
  - `src/index.ts`: 729 mutants, 680 killed, 49 survived. The baseline is 49.
  - `src/signal.ts`: 19 mutants, 19 killed, 0 survived. The baseline is 0.
  - `src/streaming.ts`: 693 mutants, 639 killed, 4 timed out, 50 survived. The baseline is 50. Its change is one `export` and a narrower parameter type.
- The real run: the `nano` case of `scripts/handover/run.ts` at `59d4f78`, under the e2e lease, port 3205. Google Chrome 158.0.8127.108, headless, a new APFS clone of the Nano profile. Groq through the proxy of the driver. All 7 checks passed. Line 4 of `scripts/handover/runs-nano-warm-2026-12-10.jsonl` holds the report. It holds no key.

| Time after setup | Event |
|---|---|
| 6 ms | `control.current`: `groq/openai/gpt-oss-120b` |
| 19 ms | Call 1 starts |
| 830 ms | Call 1 ends: `groq/openai/gpt-oss-120b`, first text 760 ms, total 811 ms |
| 33246 ms | `control.current`: `prompt-api/text`. `upgrade`: `groq/openai/gpt-oss-120b -> prompt-api/text` |
| after 90 s with no call | Call 2: `prompt-api/text`, first text 1093 ms, total 3224 ms |

The warm-up took longer than in the three runs before (24039 ms to 29146 ms). It ended before the 60 s limit, so no `prep-slow` fired. The proxy saw one request, call 1.

### Files outside the list

- `examples/quickstart.ts:50` says "about 25 s in Chrome 158", the same claim with no conditions as README.md:7 had. The file is outside the file list of round 3, so it was not changed. It needs the same conditions: four runs on one Mac, 24 s to 33 s.

## Round 4: second review fixes

A second review of round 3 found four items. The brief of round 4 gave a decision for each. The review's probe printed `prep-error`, then `upgrade anthropic/claude-sonnet-5-5->prompt-api/text`, for a warm-up that failed.

### Deviation in item 2: `reportError` ends the process in Bun and Deno

The brief said: use `globalThis.reportError` where it exists, and `console.error` where it does not. These runs showed that the rule breaks the decision "report the error, do not crash":

| Runtime | `reportError` | What `reportError(new Error('x'))` did |
|---|---|---|
| Bun 1.4.4 | a function | The process printed `error: x` and ended with exit code 1. A timer after it did not run. With an `error` listener that calls `preventDefault()`, the result was the same. In `bun test`, the case failed. |
| Deno 2.1.5 | a function | `error: Uncaught Error: x`, exit code 1. |
| Node 24.22.1 | `undefined` | Not called. |

So the router gives the error to `reportError` only in a browser page, where a `document` exists (`getPageReportError` in `src/dom-glue/index.ts`). Where no `document` exists, Bun, Deno, Node and Web Workers included, it writes the error with `console.error`. A runtime with a global `document` and a `reportError` that ends the process (Bun with happy-dom registered, for example) would still end. (Round 5 fixed this: a server runtime is refused too.) A worker of a browser could use `reportError`, but no run showed that a worker of each runtime survives the call, so the rule does not count on it.

### What changed

1. A failed warm-up follows the rule of a failed preparation (option B).
   - Fix: `startWarmUp` in `src/index.ts` takes `health`. At a failure, it classifies the error. If `isLocalRefusal(classified.cause)` is false, it calls `health.mark(entry.id, classified.kind, clock.now())`. Then it fires `prep-error` and calls `end`. The mark comes before `end`, so each `refresh` reads a model in its cooldown, `current` stays on the cloud, and no `upgrade` fires. A refusal marks no health, as before.
   - The 30 s case of `tests/nano-above-floor.test.ts`: call 1 now goes to the cloud only, and the first call after 30 001 ms tries the built-in model and then the cloud. The reason, written in the case too: the warm-up is now the first attempt on the built-in model, and it fails with the same error and marks the cooldown. So the oracle moves by one call.
   - The failed-warm-up case of `tests/nano-warm.test.ts` is rewritten, with a fake clock. It asserts that `prep-error` fires with `final: true`, that no `upgrade` fires, that `current` stays on the cloud, that calls at 0 ms and 29 999 ms go to the cloud, and that the call at 30 001 ms tries the built-in model and gets its answer.
   - Observed, not presumed: the end of the cooldown alone moves nothing. `current` stays on the cloud until a call. The call at 30 001 ms tries the built-in model, and when it answers, `current` moves and `upgrade` fires once. The case asserts both.
   - A health cooldown is 30 s for most errors. An error whose message names `unauthorized` or `forbidden` classifies as `auth`, which `createHealth` marks with no end, as for a failed download.
   - Observed with a pin (a probe, not kept): a router pinned to the built-in model whose warm-up fails. The call that waited for the warm-up tried the built-in model and got its answer, with no wait past the failure. The next call did the same. `control.current` read the built-in model with `degraded: true` during the cooldown, because a pin stays subject to health. Neither call hung or went to the cloud.
   - The refusal path: the case "a built-in model that is away during the warm-up" already holds it. Chrome answers `available` again with no time passed, and the next call goes to the built-in model. A health mark at a refusal would send that call to the cloud. Its comment now says so.
   - Docs: README (the warm-up paragraph and the `prep-error` row), CHANGELOG, `docs/DESIGN.md` and the comment of the warm-up in `src/index.ts` no longer say that a failed warm-up leaves the router "as it does with no warm-up". `docs/DESIGN.md` said "Until the warm-up ends well, the model is cold". The model stops being cold at any end, so it now says "Until the warm-up ends", and `upgrade` fires only if the warm-up ended well.
2. A subscriber that throws does not end a server.
   - Fix: `reportListenerError` in `src/signal.ts` replaces `rethrowLater`. It gives the error to the `reportError` of a browser page, or else to `console.error` with the message `ai-router: a subscriber threw. The other subscribers still ran.` `createSignal` calls it for each listener that throws. `fire` in `src/events.ts` calls it too: before, a `control.on` handler that threw was dropped with no report. Without that change, the README line "a subscriber that throws, of a signal or of `on`, is reported" would be false for `on`.
   - Round 4 removed `tests/helpers/rethrown.ts`. `tests/helpers/reported.ts` records the calls of `console.error`, and `asBrowserPage` gives `globalThis` a `document` and a `reportError` that records.
   - Docs: one line in CHANGELOG and in the README text under `control`.
3. The listener loop of the warm-up.
   - Fix: `end` in `startWarmUp` runs each listener in a `try` and gives its error to `reportListenerError`. So one `refresh` that throws stops no later control, and `end` does not throw, which left an unhandled rejection from `.then(end, ...)`.
   - The input that makes `refresh` throw: a `quality` function. Signals and event handlers catch their own errors, so a subscriber cannot do it. The root router gets a `quality` function that throws while a flag is set, and a `with()` child gets its own. The root control is first in the list.
4. `examples/quickstart.ts` now says "In four runs on one Mac with Chrome 158, the warm-up took 24 s to 33 s", as README.md:7 does.
5. A guard for listener errors in the unit suite (found by Stryker, not asked by the brief).
   - The first Stryker run of this round gave 51 survivors in `src/index.ts`, above the baseline of 49. A run on the source of `37b4312` gave 49, and the two new survivors were in the subscriber of failed preparations: `if (next !== undefined)` made `true` (line 672), and the whole return condition at line 651 made `false`. Each mutant makes that subscriber throw. Before round 4, the signal threw the error again in a microtask, and bun failed the test. With item 2, the error goes to `console.error`, and no test failed.
   - Fix: `tests/helpers/unexpected-listener-errors.ts`, loaded by `tests/helpers/no-network.ts` (the only preload of `bunfig.toml`). It keeps each `console.error` call whose first argument is `LISTENER_ERROR_MESSAGE` (now exported from `src/signal.ts`) and fails the test in an `afterEach`. A test that expects such an error records it with `recordReported`, which replaces `console.error` while it records. Both mutants, applied by hand, now fail tests of `tests/progressive.test.ts` and `tests/nano-above-floor.test.ts`. The full suite has no unexpected report.

### Which test fails without each fix

| Fix | Test that fails without it | How it fails |
|---|---|---|
| 1 | `tests/nano-warm.test.ts` "a failed warm-up is a final prep-error, fires no upgrade, and the cloud answers until the cooldown ends" | `upgrades` holds `anthropic/claude-sonnet-5-5 -> prompt-api/text`. |
| 1 | `tests/nano-above-floor.test.ts` "the call fails on the built-in model, the cloud answers, and the built-in model is tried again after 30 s" | Call 1 tries `prompt-api/text` first. |
| 2 | `tests/signal.test.ts` "a listener that throws stops no other listener, and outside a browser page its error goes to console.error" | An unhandled error between tests (the old microtask throw), and no `console.error` call. |
| 2 | `tests/signal.test.ts` "in a browser page, the error of a listener goes to reportError and not to console.error" | The same: the old code throws the error again in a microtask. |
| 2 | `tests/nano-warm.test.ts` "a subscriber that throws" | An unhandled error `a bug in the page`. |
| 2 (events) | `tests/events.test.ts` "a throwing handler does not block other handlers from running, and its error is reported" | `reported.errors` is empty. |
| 3 | `tests/nano-warm.test.ts` "a control whose ranking throws when the warm-up ends" | An unhandled error `a bug in a quality function`, and the child stays on `anthropic/claude-sonnet-5-5`. |

Each row was run on the source before its fix (`git show HEAD:<file>` for 2 and a stash for the events change), with the new tests.

### Verification of round 4

- `bun run ci` at `b55778e`: exit 0. 2004 pass, 0 fail, of 2004 tests in 100 files. An earlier run at `02002a6` had the same counts.
- `bash scripts/e2e-full.sh` at `02002a6`, port 3205: exit 0. 15 passed, 0 failed, 8 skipped, of 23. The run stamped `02002a6`.
- `bash scripts/e2e-full.sh` at `88eabc1` (the source of `b55778e`), port 3205: exit 0. 15 passed, 0 failed, 8 skipped, of 23. The run stamped `88eabc1`.
- Stryker at `b55778e`, one run with `--mutate src/index.ts,src/signal.ts,src/events.ts`:
  - `src/index.ts`: 737 mutants, 688 killed, 49 survived. The baseline is 49.
  - `src/signal.ts`: 24 mutants, 24 killed, 0 survived. The baseline is 0.
  - `src/events.ts`: 29 mutants, 29 killed, 0 survived. The baseline is 0.
- Stryker at `02002a6`, before the guard: `src/index.ts` 51 survived (above the baseline), `src/signal.ts` 0 of 23, `src/events.ts` 0 of 29. Stryker on the source and tests of `37b4312`: `src/index.ts`, 729 mutants, 680 killed, 49 survived.
- `src/dom-glue/index.ts` changed too. It is not in the `mutate` list of `stryker.config.json`, so it has no count.
- No real Chrome run. On the success path of the warm-up, only the listener loop changed: each `refresh` now runs in a `try`. With no listener that throws, it does the same as before.

## Round 5: third review fixes

A third review found no Critical or Important defect. The brief of round 5 named four small items, each with its own commit.

### What changed

1. A server runtime with a `document` stub gets no `reportError` (`c0bbfee`).
   - Fix: `getPageReportError` in `src/dom-glue/index.ts` also returns `'unavailable'` when a sign of a server runtime is present: a global `Bun`, a global `Deno` (each an object or a function), or a `process.versions.node` that is a string. Each is read through `v.is` with `v.object`. A run with valibot of the lockfile showed that `v.object` reads only the keys it names: an object with an enumerable getter that throws on an unnamed key passed `v.is` for `v.object({})` and for the `process` schema, and the getter did not run.
   - A consequence: a real page that has a `process.versions.node` (an Electron renderer with Node integration, for example) now gets `console.error`, not `reportError`. The error is still reported, and nothing ends. This lane writes no board row for it, and the orchestrator decides whether one is owed.
   - Bun's own `Bun` global is not configurable and not writable, so no test can remove it from `globalThis`. Thus `getPageReportError` and `reportListenerError` (`src/signal.ts`) take a `scope` of the named type `ReportErrorScope`, which is `globalThis`. A test gives a plain object. The callers in `src/` give one argument, and neither function is exported from `src/index.ts`. The slop hook refused the type `object` for `scope`, so the type is named.
   - Tests: `tests/dom-glue.test.ts` reads each sign on its own (`Bun` as an object and as a function, `Deno`, `process.versions.node`), and also a page with none, a page with no `document` or no `reportError` function, and shims that are no server runtime (`process` with no `versions.node`, `Bun: null`, `Deno: undefined`). `tests/signal.test.ts` has three cases: a page scope sends the error to its `reportError`, called on the scope; a page scope with a fake `Bun` sends it to `console.error`; and the real `globalThis` of Bun with a `document` stub and a recording `reportError` sends it to `console.error`, and the stub gets nothing. `tests/helpers/reported.ts` replaces `asBrowserPage` with `browserPageScope` (a plain object) and `withDocumentStub` (the real `globalThis`).
   - Which test fails without the fix: with the `src/dom-glue/index.ts` of `ecfa715` and the new tests, 4 of 20 fail. The case of the real `globalThis` with a `document` stub is the one that does not depend on the new `scope` parameter: the old code gave the error to the stub `reportError`.
   - README and CHANGELOG: the clause "so a server process does not end" now has the case that makes it true: "Where no `document` exists, or where a server runtime runs (Bun, Deno or Node, also with a `document` stub such as happy-dom)".
2. The listener-error guard (`96fc237`).
   - `tests/helpers/unexpected-listener-errors.ts` says that an error reported after its test ended (from a timer or a promise that the test left running) fails the next test, or `afterAll` after the last one. The failure message keeps the stack of each reported Error (else the value as text), and says that an earlier test can be the source. The `afterEach` message is "during this test, or after the previous test ended".
3. A router pinned to Nano after a failed warm-up that is not a refusal (`990d1a3`). The new case in `tests/nano-warm.test.ts`, with a fake clock:
   - `prep-error` fires with `final: true`. `current` reads `{ id: 'prompt-api/text', degraded: true }` at once and at 29 999 ms.
   - A pinned call at 29 999 ms tries only `prompt-api/text`, gets its answer, and opens the second session (`create` was called twice).
   - Observed: an answer inside the cooldown does not end it, and `current` still reads `degraded: true`. At 30 001 ms with no call, it still reads `degraded: true`. After the next call, it reads `degraded: false`. The case asserts each. This matches the round-4 board row about a pinned control that reads `degraded`.
   - The case passed on the first run. No source change was needed.
4. `tests/nano-above-floor.test.ts:157` is now "the warm-up fails on the built-in model, the cloud answers, and the built-in model is tried again after 30 s" (`6c2a9fd`). The old title is kept in the round-4 table above, because that table names the test as it was then.

### Verification of round 5

- The review's probe `re.ts` (a `document` stub, then a subscriber that throws), with real `bun` 1.4.4: at `ecfa715`, `error: sub bug` and exit code 1, with "alive after set" printed before the end. At `c0bbfee`, the `console.error` line, "alive after set" and exit code 0.
- The same probe, with `src/signal.ts` bundled by `bun build --target browser`, in Deno 2.1.5: the source of `ecfa715` gave `error: Uncaught Error: sub bug` and exit code 1. The source of `c0bbfee` gave the `console.error` line, "alive after set" and exit code 0.
- In Node 24.22.1 the bundled probe printed the `console.error` line and "alive after set". Node has no `reportError`, so this proves only that nothing changed there.
- The review's probe `guard.test.ts`, copied into `tests/` for one run and removed, with the preload: A fails, B passes, C fails. The message of C holds the stack `Error: late` at `zz-guard-probe.test.ts:11:33`, which is the subscriber of B.
- `bun run ci` at `6c2a9fd`: exit 0. 2012 pass, 0 fail, of 2012 tests in 100 files. Again at `07dcf74`: exit 0, with the same counts.
- Stryker at `6c2a9fd`, `--mutate src/signal.ts`: 24 mutants, 24 killed, 0 survived. The baseline is 0.
- `src/dom-glue/index.ts` is not in `scripts/mutation-baseline.json`, so the brief's condition for Stryker on it was not met. A run anyway, on the new lines only (`--mutate src/dom-glue/index.ts:277-310`), at `6c2a9fd`: 21 mutants, 20 killed, 1 survived. The survivor made the first `Result.err('unavailable')` into `Result.err("")`, because the case with no `document` checked only `isErr()`. `07dcf74` checks the value, and the run after it gave 21 killed, 0 survived. No baseline was written.
- No real browser ran in this round. The page branch of `getPageReportError` rests on plain-object scopes only, as in round 4.
- No e2e sweep ran in this round, as the brief asked. The e2e stamp names a commit before `c0bbfee`, and `src/` changed after it, so the `e2e-freshness` gate is stale until a sweep runs at the head of this lane.

## Round 6: `prep: 'off'` turns the warm-up off

The owner decided on 2026-12-10 that `prep: 'off'` turns off all background work, the warm-up of the built-in model included. The other prep modes keep the warm-up.

### What changed

- `aiRouter()` in `src/index.ts` calls `startWarmUp` only when the declared prep mode (`declaredPrepMode`) is not `'off'`. With `prep: 'off'`, Chrome with Nano `available` and a cloud key, no session opens when the router is made. Call 1 goes to Nano and waits for its first session, as before this lane. No `upgrade` fires.
- The rule for `with()`: the root decides. `prep` is a field of `AiRouterOptions`, not of `Config`. `CONFIG_KEYS` (`src/schemas.ts`) does not list it, so `with({ prep })` throws for an unknown key. The root makes the warm-up, and each child shares it, or its absence, through `ctx`. A child pinned to Nano under a root with `prep: 'off'` has no warm-up to wait for. Its call opens the first session and waits for it.
- The lane first used the resolved mode, so a constrained connection (`2g`, `slow-2g`, `3g` or `saveData`) also turned the warm-up off. The orchestrator changed it to the declared mode (`declaredPrepMode`) at the merge review: the warm-up downloads nothing, and without it call 1 on a slow connection waits 13 s to 22 s for Nano. The 2g test now expects one `create()`.

### Tests

- `tests/nano-warm.test.ts`: `chromePage` now uses the default prep. Before, it passed `prep: 'off'`, so every warm-up case would have lost its warm-up.
- New cases in "prep: 'off' turns the warm-up off". With the gate removed (`false` in place of `prepMode === 'off'`), three fail with `Expected: 0, Received: 1` for `create`: the `prep: 'off'` case, the `2g` case and the `with()` child case. The `'sequential'`, `'concurrent'` and `respectsConnection: false` cases cannot fail before the change, because the warm-up ran in every mode then. With a gate that always skips, those three fail.
- The lane had adapted cases with `prep: 'off'` to the warm-up. Those cases get main's oracles back: `tests/built-in-goes-away.test.ts`, `tests/built-in-row-per-browser.test.ts` and `tests/prompt-api-availability.test.ts` are as at the merge base. `tests/nano-above-floor.test.ts` keeps its warm-up case under the default prep and adds a `prep: 'off'` case beside it. Its 30 s cooldown case is back to main's oracle: call 1 tries Nano, then the cloud. A failed warm-up stays covered in `tests/nano-warm.test.ts`.
- `docs/lanes/nano-warm.md` cited the handover report on the branch of the handover lane. That branch is gone, and the drift guard failed on it at `2be9cea`. The report now names the handover report, merged to main, without a path.

### Files outside the list

Not committed. Each one needs a change that the brief did not allow.

- `playwright/tests/prompt-api-states.pwtest.ts`: `buildRouter` passes `prep: 'off'`, so its two warm-up cases fail now. The fix removes `prep: 'off'` from that one line. With the fix, the file alone under the e2e lease gave 9 passed of 9. The patch is in the report to the orchestrator.
- `examples/prep-policies.ts:51` says that `'off'` "turns off the background download only". That is no longer true.
- `docs/LADDER.md:154` says that with a cloud model the router first warms the built-in model up. With `prep: 'off'` it does not.

### Verification of round 6

- `bun run ci` at `8e57ada`: exit 0. 2019 pass, 0 fail, of 2019 tests in 100 files.
- `bash scripts/e2e-full.sh` at `8e57ada`: exit 1. 13 passed, 2 failed, 8 skipped, of 23. The two failed cases are the warm-up cases of `prompt-api-states.pwtest.ts`, as said above. The run stamped `8e57ada`.
- Stryker at `8e57ada`, `--mutate src/index.ts`: 741 mutants, 690 killed, 7 timed out, 44 survived. The baseline in `scripts/mutation-baseline.json` of the main checkout is 49. The run was filtered, so it wrote no stamp.
- The Playwright file with the patch of "Files outside the list", alone under the e2e lease: 9 passed of 9. The patch was not committed, and the working tree was restored.

## Verification

- `bun run ci` at `25fd99a`: exit 0. 1987 pass, 0 fail, of 1987 tests in 100 files.
- `bash scripts/e2e-full.sh` at `25fd99a`: exit 1. 13 passed, 1 failed, 8 skipped, of 22. The failed case is the first case of "Round 2", before its change.
- `bun run ci` at `dbd0dbe` (round 2): exit 0. 1987 pass, 0 fail, of 1987 tests in 100 files.
- `bash scripts/e2e-full.sh` at `dbd0dbe` (round 2): exit 0. 15 passed, 0 failed, 8 skipped, of 23. The run stamped `dbd0dbe`.
- `prompt-api-states.pwtest.ts` alone, under the e2e lease, at `73bc9a5`: 9 passed of 9.
- Stryker, `src/router.ts`, at `3e4a336`: 245 mutants, 242 killed, 3 survived. The baseline is 3.
- Stryker, `src/index.ts`, with the tests of `925cced` (`src/` is the same from `3e4a336` on): 688 mutants, 639 killed, 49 survived. The baseline is 49. The first run gave 50. The survivor was the stream wait of `waitForWarmUpOfPin`, and the pinned stream case kills it.
- The real run: three runs of the `nano` case, all 7 checks passed in each. See "Measurements".
- A scan for polluters, at `25fd99a`: a temporary log in the failure path of the warm-up, then the full unit suite. Exactly two warm-ups failed, and both are meant to fail. One is the `LoadSettingError` fake of `tests/nano-above-floor.test.ts`, and one is the crash case of `tests/nano-warm.test.ts`. `src/index.ts` was restored, and `git diff --stat src` was empty.
- Downloads during the warm-up: `pickPrepTargets` (`src/prep-targets.ts`) ranks against the model that serves by the snapshot, not against `control.current`. During the warm-up that is Nano, so no WebLLM model becomes a target. The three real runs had no download.

## Left undone

- `control.status` stays `ready` during the warm-up, and `control.progress` stays `null`. A page that shows "preparing" for a download shows nothing for the warm-up. The time until Nano serves shows only as the `upgrade` event. -> board: "control.status stays ready during the Nano warm-up"
- The `nano-quality` case of the handover check, as said above. -> board: "The nano-quality case of scripts/handover/run.ts was not run after its checks changed"
- `createHealth` and `createSlowMarks` (`src/health.ts`) still drop a listener error with no report. Their listeners are the `refresh` of each control, so a `quality` function that throws there is lost. Round 4 changed the warm-up loop, the signals and the event emitter only, as the brief named. -> board: "createHealth and createSlowMarks in src/health.ts drop a listener error with no report"
- A Web Worker gets `console.error`, not `reportError`, for a listener error. No run showed which runtimes survive `reportError` in a worker. -> board: "A listener error in a Web Worker goes to console.error, not to reportError"

## Board changes owed

This lane writes no board row.

- (Round 1 owed a row for "a failed warm-up is not tried again, and the cloud answers until the page reloads". Round 3 fixed the cost of that row: after a failure the router counts the built-in model as it does with no warm-up. The row is no longer owed.)
- (Round 3 owed a row for "`prep: 'off'` does not turn the warm-up of the built-in model off". The owner decided on 2026-12-10 that it does, and round 6 made that change. The row is no longer owed.)
- (Round 3 owed a row for "after a warm-up that fails with an error that is not a refusal, the router counts the built-in model at once". Round 4 took option B: such a failure marks the health of the model, and no `upgrade` fires. The row is no longer owed.)
- New row: the mutation baseline (`scripts/mutation-baseline.json`) is stale since `717cc4b`, and `bun run gates` fails at `mutation-score`. Default: the merge to main runs `bun run mutation` and writes the baseline. Cost: no gate holds the mutation counts of 12 files. Condition: `bun run gates` passes the row `mutation-score`.
- (Round 3 owed a row for the warm-up time of `examples/quickstart.ts` with no conditions. Round 4 gave it the conditions of README.md:7. The row is no longer owed.)
- New row: the first `availability()` of the probe takes up to 28 s in a Chrome that just started, and call 1 waits behind it. Default: as today. Cost: the first answer of the page can wait as long as before this lane, in the probe and not in the call. Condition: `human` (the owner decides whether the probe gets a time limit for the Prompt API).
- New row: the session of the warm-up holds Nano in memory for the life of the router. Default: as today. Cost: GPU memory of Chrome's model while the page does not call. Condition: `human`.
- New row: the warm-up shows in no status signal (`control.status`, `control.progress`). Default: as today. Cost: a page cannot show that Nano is warming up. Condition: `human`.
- New row: the `nano-quality` case of `scripts/handover/run.ts` was not run after its checks changed. Default: as today. Cost: the case can fail the next time someone runs it. Condition: `human`.
- New row: `createHealth` and `createSlowMarks` in `src/health.ts` drop a listener error with no report. Default: as today. Cost: a `refresh` that throws in a health or slow-mark change, for example from a `quality` function, is lost, and that control's `current` does not move. Condition: `atmost:src/health.ts|catch \{|2` (four bare `catch {` today: two listener catches that drop the error and two of the session storage).
- New row: a listener error in a Web Worker goes to `console.error`, not to `reportError`. Default: as today. Cost: a worker's `error` event does not see it, so an error monitor that listens there misses it. Condition: `human` (a run in a worker of each target runtime shows whether `reportError` ends it).
- New row: after a failed warm-up, a control pinned to the built-in model reads `degraded: true` for the cooldown, while the model answers its calls. Round 3 (defect 6) treated such a reading as a defect. Default: as today, because option B marks health and a pin stays subject to health. Cost: a page that shows `degraded` shows the built-in model as unhealthy for 30 s while it answers. Condition: `human` (the owner decides whether a pinned control reads a model in a cooldown as degraded).
- (Round 4 owed a row for "a runtime with a global `document` and a `reportError` that ends the process (Bun with happy-dom registered) ends at a listener error". Round 5 refuses `reportError` where a server runtime is present, and a real Bun and a real Deno with a `document` stub survived the probe. The row is no longer owed.)
