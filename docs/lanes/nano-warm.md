# Lane nano-warm: the cloud answers while Nano warms up

Branch `lane/nano-warm`, base `993bf56`. Tracer tier. Work done on 2026-12-10.

## The finding

In Google Chrome with Gemini Nano `available` and a cloud key, Nano answered call 1. Right after Chrome starts, that answer took 16 s to 21 s (`lane/handover:docs/lanes/handover.md`). Later Nano calls took about 3 s. Groq answered in 0.3 s.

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
- A warm-up that fails fires `prep-error` with the id of the built-in row and `final: true`. The model stays cold for that router, so the cloud keeps answering. The warm-up is not tried again.
- `prep` does not turn the warm-up off. `prep` governs downloads, and the warm-up downloads nothing.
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

The warm-up rejects, `prep-error` fires with the id of the built-in row and `final: true`, and the model stays cold for that router. If the failure was `BuiltInModelNotReadyError`, the engine also remembers the model as away, as for any call. While the model is cold, it goes last in each call. So if every cloud model fails, it still answers.

### Surprises

- A warm-up on a snapshot made by hand, in a test with no `LanguageModel` stub, fails with `BuiltInModelNotReadyError`. The engine of `ai-router/prompt-api` is one object for the process, and bun shares it across test files. So the failed warm-up of one file made the built-in model away for later files: `tests/index-wiring.test.ts` passed alone and failed in the full run. Three cases built such a router (`tests/interactions.test.ts` twice, `tests/local-floor.test.ts` once, `tests/built-in-row-per-browser.test.ts`). They now use `warmPromptApi`, a test model that answers at once (`tests/helpers/local-engines.ts`).
- The Anthropic endpoint in memory (`tests/helpers/anthropic-endpoint.ts`) answers JSON and no stream. So the stream case of `tests/nano-warm.test.ts` checks the order of the attempts, not the text of a cloud stream.
- The handover check had changed on `lane/handover` after the brief was written: `waitForPrep` keeps its first outcome. So an `upgrade` to the built-in model settles it before the download of the `nano-quality` case ends. The copy here adds `waitForWarm` for the built-in model, and `waitForPrep` no longer settles on it.

## What changed

- `src/index.ts`: `startWarmUp`, `WarmUp`, `waitForWarmUpOfPin`. `aiRouter` starts the warm-up. `servesAt` reads a cold model as not serving. At the end of the warm-up, each control runs `refresh`.
- `src/router.ts`: `RouterDeps.cold`. `pickCandidates` puts a cold model after every other model that serves now.
- `tests/nano-warm.test.ts`: eleven cases. Nine fail before the change. The local-only case and the `downloadable` case are guards that pass before it. The pinned stream case came after the first Stryker run, which found the stream wait of `waitForWarmUpOfPin` untested.
- `scripts/handover/`: the check of `lane/handover`, copied. The `nano` case now expects the cloud for call 1, waits for the warm-up, idles 90 s, and expects Nano for call 2 with its first text within 5 s. `scripts/handover/nano-cold.ts` is the timing script above.
- Docs: `README.md`, `CHANGELOG.md`, `CLAUDE.md`, `docs/LADDER.md`, `docs/DEPLOYMENT.md`, `docs/DESIGN.md`.

### Changed test assertions

Each case below asserted that Nano answers at once with a cloud key. The owner's decision changes that.

- `tests/nano-above-floor.test.ts`: the engines are `warmPromptApi`. The first case checks the cloud at construction and Nano after the warm-up. The cases with no download now expect one `upgrade`, from the cloud to Nano (`WARM`), where they expected none. The `'quality'` case at 32 GB expects `WARM` before the upgrade to Qwen3.5-4B. The case of a model that went away after the probe now states that the warm-up fails with a final `prep-error`, and the cloud answers each call. Before, Nano was tried by the first call and again after a 30 s cooldown. A failed warm-up marks no health and is not tried again.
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

All 7 checks passed. No `prep-deferred`, one `upgrade`, no download (storage usage 0), status `ready`. The proxy saw one request, call 1. The console had the four lines that the handover runs had: a 404 for `/favicon.ico`, Chrome's warning on an `availability()` call with no output language, Chrome's note on its built-in AI, and the AI SDK warning that the Prompt API ignores `maxOutputTokens`. The last came from call 2 only: the warm-up calls the model directly, not through `streamText`.

Call 2 waited about 125 s after the warm-up, more than the 75 s after which Chrome unloads a model with no session. Its first text came in 1.2 s. So the session that the router keeps holds the model loaded.

## Deviations from the brief

- The brief asks that each unit test fail before the change. Two cases of `tests/nano-warm.test.ts` are guards of what must not change, and they pass before it: a page with no cloud provider, and a model in `downloadable`.
- `examples/quickstart.ts` says twice that the built-in model answers the first call. The file is outside the file list, so it is not changed. See "Board changes owed".
- The handover check ran the `nano` case only. The `cloud-first` and `small-device` cases have no built-in model, so this change does not reach them. The `nano-quality` case downloads 2.3 GB, and its checks changed (call 1 now from the cloud, then `waitForWarm`, then the download). It was not run.

## Needs a human

- A failed warm-up is not tried again. The router stays on the cloud for its life, also when Chrome's model serves later. A page reload ends it.
- The probe's first `LanguageModel.availability()` took 2 s to 28 s in a Chrome that had just started. A page awaits `probeBrowser` before it builds the router, so call 1 waits for the probe, before any cloud call. This lane did not change the probe.
- The session of the warm-up keeps Gemini Nano loaded for the life of the router, also when the page stops calling. Its memory belongs to Chrome, and the router does not count it.

## Left undone

- `control.status` stays `ready` during the warm-up, and `control.progress` stays `null`. A page that shows "preparing" for a download shows nothing for the warm-up. The time until Nano serves shows only as the `upgrade` event. -> dismissed: owed under ## Board changes owed (docs/lanes/nano-warm.md)
- The `nano-quality` case of the handover check, as said above. -> dismissed: owed under ## Board changes owed (docs/lanes/nano-warm.md)

## Board changes owed

This lane writes no board row.

- New row: a failed warm-up is not tried again. Default: as today, the cloud answers until the page reloads. Cost: a page whose warm-up failed once never uses Nano in that page load. Condition: `human` (the owner decides whether the router tries the warm-up again, and when).
- New row: the first `availability()` of the probe takes up to 28 s in a Chrome that just started, and call 1 waits behind it. Default: as today. Cost: the first answer of the page can wait as long as before this lane, in the probe and not in the call. Condition: `human` (the owner decides whether the probe gets a time limit for the Prompt API).
- New row: the session of the warm-up holds Nano in memory for the life of the router. Default: as today. Cost: GPU memory of Chrome's model while the page does not call. Condition: `human`.
- New row: `examples/quickstart.ts` says the built-in model answers the first call. Default: the comment stays until someone edits the file. Cost: a reader of the reference example expects Nano on call 1 and sees the cloud. Condition: `gone:examples/quickstart.ts|the first call included`.
- New row: the warm-up shows in no status signal (`control.status`, `control.progress`). Default: as today. Cost: a page cannot show that Nano is warming up. Condition: `human`.
- New row: the `nano-quality` case of `scripts/handover/run.ts` was not run after its checks changed. Default: as today. Cost: the case can fail the next time someone runs it. Condition: `human`.
