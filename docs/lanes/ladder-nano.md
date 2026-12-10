# Lane: ladder-nano (board row ai-router-8gu)

The owner decided three things on 2026-12-09. This lane applied two of them to the catalogs and the docs. The third (devices that report 8 GB stay on the cloud for 1.0, and the page budget share stays 0.5) needed no change.

The work was done on 2026-12-09, on branch `lane/ladder-nano`, base `d29be65` (the local merge of `lane/measure-peak` and `lane/nano-eval`).

## What changed

- `prompt-api/text` (`src/adapters/local-catalogs.ts`): quality 0.4 to 0.67. `qualitySource` stays `'estimated'`. `qualityRef` is `estimated: MMLU-Pro, 280 questions, two calibration models, 2026-12-09, docs/lanes/nano-eval.md`. The comment that said the row sits below the floor on purpose is gone.
- `webllm/Qwen3.5-0.8B-q4f16_1-MLC` (`src/adapters/webllm-catalog.json`): `peakMemoryMB` 4126 to 2884, and `peakMemoryConfidence` `extrapolated` to `measured`.
- `webllm/Qwen3.5-2B-q4f16_1-MLC` stays at 4324. See "The 2B row" below.
- Docs: `README.md`, `CHANGELOG.md`, `CLAUDE.md`, `docs/LADDER.md`, `docs/DESIGN.md` and `examples/quickstart.ts`.

## The 0.8B number

The brief asked for the value that matches the gate's definition, the peak at a baseline of 4096 tokens, as `docs/lanes/measure-peak.md` states it. The report gives two candidates:

- 2884 MB: the highest sample of any 0.8B run (`08b-4096-dedup-t4000-r1`, at 3983 prompt tokens). The report computes the sampled margin of the fit from it: 4096 - 2884 = 1212 MB.
- About 2822 MB (2820 in the summary): the value 2 s after the answer. It is extrapolated from 3983 to 4096 tokens at 105 MB per 1000 tokens.

The row now holds 2884. The field is a peak, and the 2B row holds a highest sample too (4324). A row value below a sample of the same report understates the peak. When the answer started at 3983 tokens, the page process still held about 1800 MB of load memory. So that sample is real memory, held at one time. 2884 was taken 113 tokens short of 4096. At the measured growth, those tokens add about 12 MB. The gate outcome is the same for both numbers: the row fits 4096 MB, and its quality (0.3) is below the floor.

## The 2B row

The row stays at 4324. That number is the run at 6037 tokens on 2026-12-05. The gate reads `peakMemoryMB` as the peak at 4096 tokens. The report puts the prompt phase at 4096 tokens at 4083 to 4201 MB (median 4084, fit 4113). So by the prompt phase, 4324 is above the gate's definition, which is the safe side.

The load spike is another matter. The report's lower bound for the top of the spike was above 4324 MB in 14 of 23 cached loads, up to 5035 MB. If the gate's definition includes the load spike, 4324 understates the peak in most loads. The report does not settle which definition the gate means. The row is unchanged, as the brief says, and this is under "Needs a human".

## Seam-scan answers

### Tests that pinned Nano below the floor

- `tests/ladder.test.ts`: "the built-in Prompt API entry is an estimate below the default floor" pinned 0.4, the old `qualityRef` and `quality < DEFAULT_MIN_LOCAL_QUALITY`.
- `tests/quality-source.test.ts`: "prompt-api entry is estimated and says why" pinned the old `qualityRef`.
- `tests/interactions.test.ts`: "explicit 'quality' + costCeiling='standard'" cached Phi-4-mini (0.53) and expected it to win under `localPreference: 'quality'`. That held only while Nano was 0.4.
- `tests/ranking.test.ts` builds its own Nano rows at 0.4. They are synthetic and test the ranking, so they stay.
- The derived helpers (`belowDefaultFloor` in `tests/index-wiring.test.ts`, `tests/index-options.test.ts` and `tests/index-control.test.ts`) read WebLLM rows only. If the fixture of a guard in `tests/local-floor.test.ts` (the weakest WebLLM row, and `bestFitting`) is no longer below the floor, the guard throws. All still pass, so none went vacuous.

### The comment beside the row

It said "It sits below the default floor on purpose". It now says where the number comes from and that it is above the floor.

### The first call on a device with Nano and a cloud key

The built-in model answers the first call. Since the section "Fixes before the merge", this holds only when Chrome reports the model `available`. This section describes the first round.

- `src/adapters/prompt-api.ts:95` to `:97`: if the page has the `LanguageModel` global, `isSupported` is true. The probe sets `availability.promptApi` from it. `isEntryAvailable` (`:110`) reads that flag.
- `src/pipeline/policy.ts:112`: the floor drops a local row below the floor while a cloud row is eligible. At 0.67 the Nano row is no longer dropped.
- `src/pipeline/ranking.ts:169`: if `promptApi` is true, a built-in row is tier 0. The cloud is tier 2 (`:171`).
- `src/router.ts:383`: `pickCandidates` keeps the ranked rows that are available now, so Nano is the first candidate of every call.
- `src/memory-budget.ts:197`: the Nano row has no `peakMemoryMB`, so the memory gate passes it on any device.

Proved on the real catalogs in `tests/nano-above-floor.test.ts`: `control.current` is `prompt-api/text`, `local: true`, `belowFloor: false`, and it heads `control.candidates`.

In the first round, the flag was the global, not `LanguageModel.availability()`. Since fix 1 of "Fixes before the merge", the flag is true only for `available`, and each call asks Chrome again, so neither case below happens now. `docs/lanes/nano-eval.md` saw Chrome 158 with the global and the states `unavailable` and `downloadable`. What the first call does then:

- `unavailable`: `getSession` in `@browser-ai/core` throws `LoadSettingError` "Built-in model not available in this browser" (`node_modules/@browser-ai/core/dist/index.mjs:1268`). `classifyError` (`src/errors.ts:510`) gives `kind: 'other'`. It is not a refusal (`isLocalRefusal`), so the router marks health, and the cooldown is 30 s (`src/health.ts:5`). The router calls the cloud. `tests/nano-above-floor.test.ts` proves it with a Prompt API builder that throws that error, a fake clock and an Anthropic endpoint that answers. The attempts are Nano, then the cloud. At 29 999 ms the next call goes to the cloud only. At 30 001 ms it tries Nano again.
- `downloadable`: `getSession` calls `LanguageModel.create()` (`index.mjs:1273`) inside the call. The README says the Prompt API has no stall limit and no speed floor. So the call waits for whatever Chrome does: a download of about 4 GB (400 s in the nano-eval lane), or a refusal. Not run in this lane.

### The background download on a device where Nano answers

In the first round it still ran, and with the defaults the downloaded model did not serve. Since fix 3 of "Fixes before the merge", nothing downloads in the default column and in the `'quality'` column at 16 GB. The table shows the first round.

- `src/index.ts:534` to `:541`: `pickPrepTargets` chooses the targets at the construction of the router.
- `src/prep-targets.ts:64`: `pickPrepTargets` leaves built-in rows out. Nothing compares a target with the built-in model.
- `src/config.ts:239`: `localPreference` defaults to `'latency'`. So `src/pipeline/ranking.ts:168` keeps Nano at tier 0 and a cached WebLLM model at tier 1, whatever its quality. The automatic branch (`effectivePreference`) is never reached from `aiRouter()`, as `docs/DESIGN.md` already says.

Proved in `tests/nano-above-floor.test.ts` with `loadEngine` and `control.warm()`:

| Device | Default (`'latency'`) | `localPreference: 'quality'` |
|---|---|---|
| 8 GB (4096 MB) | nothing downloads, Nano answers | not run |
| 16 GB (8192 MB) | Qwen3.5-2B downloads, no `upgrade`, Nano answers | Qwen3.5-2B downloads, no `upgrade`, Nano answers (0.55 < 0.67) |
| 32 GB (16384 MB) | Qwen3.5-4B downloads, no `upgrade`, Nano answers | Qwen3.5-4B downloads, `upgrade` from Nano, 4B answers |

Take a Chrome device with Nano and 16 GB or more. The default router downloads 1032 MB or 2280 MB there and does not use it. If Nano fails or is in a cooldown, the downloaded model answers.

### A rule in docs/LADDER.md that this breaks

No rule ties `qualitySource: 'estimated'` to the floor. The floor test (`tests/ladder.test.ts`, the step rule) covers rows with a size step, and the Nano row has none. Two sentences were wrong and are fixed:

- `docs/LADDER.md:7` said the built-in row is a literal in `src/adapters/prompt-api.ts`. It is in `src/adapters/local-catalogs.ts`.
- `docs/LADDER.md` said `bun run verify-local-catalogs` flags only `sizeMB`. Before this lane it already flagged the 2B `peakMemoryMB` too (7 failed checks). Now it also flags the 0.8B `peakMemoryMB` (8 failed checks). Both runs were made in this lane, before and after the edit.

### No cloud provider, a device that reports 8 GB

The 0.8B change has one effect with no cloud key. A probe in this lane built `aiRouter({ providers: { local: [webllm, transformersJs] } })` on a budget of 4096 MB and called `control.warm()`:

- Before (catalog of `d29be65`): the download target was `webllm/SmolLM2-360M-Instruct-q4f16_1-MLC` (0.11).
- After: the download target is `webllm/Qwen3.5-0.8B-q4f16_1-MLC` (0.30, 427 MB).
- Both times `control.current` was the transformers.js SmolLM2 row, with `belowFloor: true`.

`CHANGELOG.md` states it.

### Context

The Nano row states a context of 4000 tokens. Only `longContext` (`src/pipeline/policy.ts:123`, 8000 tokens at `src/pipeline/constants.ts:10`) drops a row by context. A probe in this lane sent prompts of about 5000 and 7000 tokens with a cloud key: both tried `prompt-api/text` first. At about 9000 tokens Nano was dropped. Before this lane the floor kept Nano out with a cloud key, so this is new exposure. What Chrome does with a prompt over its quota was not run. Since fix 2 of "Fixes before the merge", a prompt above the window of a local row skips the row.

## Changed test assertions

0.8B peak (commit `1cc54fa`). Every case below kept its oracle and moved to a budget where the old property holds with 2884 MB:

- `tests/memory-loaded-models.test.ts`
  - The header list of peaks: 0.8B 4126 to 2884.
  - "0.8B (4126) fits the budget alone, but not the 3868 MB that 2B leaves" is now "6144 MB: 0.8B (2884) fits the budget alone, but not the 1820 MB that 2B leaves" (budget 8192 to 6144).
  - New: "0.8B (2884) fits the 3868 MB that 2B leaves" at 8192 MB. That is the new behavior.
  - "2B on a Worker does not count against another WebLLM model": 8192 to 6144. At 8192 the case passed whether or not the Worker was counted.
  - "two loaded models both count": the comment only (12288 - 1256 - 2884 = 8148).
  - "two models that are both loaded do not shut each other out": 8192 to 6144. At 8192 0.8B fit beside 2B anyway, so the case tested nothing.
  - "two loads of one model ...": 8192 to 6144, both `canLoad` checks.
  - "a model that the page loaded counts against the next router" and "a snapshot that states its own loaded models is used as given": 8192 to 6144.
  - "half of the system memory, less the loaded models, is the budget": `memoryGB` 16 to 12.
  - "a second failed() removes no later load of the same model": 8192 to 6144.
- `tests/memory-failover.test.ts`
  - "8192 MB: 2B loads and fails, and 0.8B is refused" is now "6144 MB: ...".
  - "16384 MB: 0.8B fits beside 2B (8450 MB)" is now "8192 MB: 0.8B fits beside 2B (7208 MB)". The pair is closer to the boundary than before.
  - "pinned 0.8B loads beside a loaded 2B at 8192 MB": 8192 to 6144.
  - `setupObserved`: 8192 to 6144, and `refusal.peakMemoryMB` 4126 to 2884.
- `tests/memory-prep-start.test.ts`: "8192 MB: the target 0.8B (4126) does not fit the 3868 MB" is now "6144 MB: the target 0.8B (2884) does not fit the 1820 MB".
- `tests/local-memory-rule.test.ts`: the measured rows are 0.8B and 2B (was 2B only). The peak list holds 2884 for 0.8B. The check that a measured peak is below the rule still runs for both.
- `tests/ladder.test.ts`: "a WebLLM row states the four memory numbers": 0.8B is `measured` too.

Nano quality (commit `6dea94a`):

- `tests/ladder.test.ts`: "the built-in Prompt API entry is an estimate at or above the default floor": quality 0.4 to 0.67, the new `qualityRef`, and `toBeLessThan(DEFAULT_MIN_LOCAL_QUALITY)` to `toBeGreaterThanOrEqual`.
- `tests/quality-source.test.ts`: the new `qualityRef`.
- `tests/interactions.test.ts`: the `'quality'` case caches Qwen3.5-4B (0.79) in place of Phi-4-mini (0.53). The assertion (`provider` is `webllm`) is unchanged. A stale comment in the case beside it lost its sentence about the floor.
- New file `tests/nano-above-floor.test.ts`: six cases on the real catalogs (see the table above), and one case for a built-in model that is `unavailable`.

## Verification

- `bun run ci`: exit 1, at `lint:no-cast`, on the cast in `scripts/measure/nano-eval-calibrate.ts:166` (see "Needs a human"). `ci` stops there, so each later step ran alone:
  - `biome check .`: clean, 253 files.
  - `bun run typecheck`: exit 0.
  - `bun run typecheck:examples`: exit 0.
  - `bun run test`: 1822 pass, 1 fail, 1823 tests across 92 files. The one failure is `tests/no-cast.test.ts`, "exits 0 on the real source tree", the same cast. Before the lane: 1814 pass, 1 fail, the same failure.
  - `bun run build`: exit 0.
- `bun test tests/examples-model-ids.test.ts`: 8 pass, 0 fail.
- `bun run verify-local-catalogs`: exit 1 before and after. 7 failed checks before, 8 after (the 0.8B peak joins).

## Needs a human

- `bun run ci` fails at this lane's base, before any edit of this lane. `scripts/measure/nano-eval-calibrate.ts:166` holds an `as const`, and `scripts/check-no-cast.ts` refuses it. The file came with the merge of `lane/nano-eval` (commit `28e1c6b`). It is outside this lane's file list, so it is not fixed here. Default on silence: CI stays red on that line until someone edits the script. Cost: every gate run of this branch and of `main` after the merge fails `lint:no-cast`.
- The probe reads the built-in model as present from the `LanguageModel` global alone. With Nano above the floor, a Chrome page whose model is `unavailable` now tries Nano first on a call every 30 s and fails. A page whose model is `downloadable` can wait in its first call for a download of about 4 GB, with no stall limit. The fix is in `src/adapters/prompt-api.ts` or `src/probes/browser.ts` (ask `LanguageModel.availability()` and count only `available`), outside this lane. Default on silence: as today. Cost: an extra failed attempt every 30 s on such a page, and on a `downloadable` page a first call that can take minutes. Fixed by fix 1 of "Fixes before the merge".
- Take a Chrome device with Nano, WebGPU and 16 GB or more. The default router downloads a WebLLM model (1032 or 2280 MB) there that does not serve. The fix is in `src/prep-targets.ts` (leave out a target that cannot rank first) or a change of the `localPreference` default. Default on silence: the download stays. Cost: a download of up to 2.3 GB per such user that brings nothing until Nano fails. Fixed by fix 3 of "Fixes before the merge".
- Prompts between 4000 and 8000 tokens go to Nano first, though its row states 4000. Default on silence: as today. Cost: if Chrome refuses the prompt, each such call has a failed attempt, and Nano goes into a cooldown of 30 s. Fixed by fix 2 of "Fixes before the merge".
- The 2B row and the load spike (see "The 2B row"). Default on silence: 4324 stays. Cost: if the gate must cover the load spike, 4324 understates the peak in most loads. A 16 GB device has 8192 MB, so the gate still passes there.
- `src/schemas.ts:175` says "A cached Phi-4-mini (quality ~0.5) wins over Nano (quality 0.4)" under `localPreference: 'quality'`. With Nano at 0.67, Phi-4-mini loses. The file is outside this lane's list. Default on silence: the comment stays wrong.
- Edge has the `LanguageModel` global too, with Phi Silica. Nothing in the router separates it from Gemini Nano, so it gets the row and the number 0.67. The eval measured Gemini Nano only. Default on silence: Edge serves with the built-in model at 0.67. Cost: if Phi Silica scores below the floor, Edge users with a cloud key get weaker answers than the cloud gives. Fixed by fix 4 of "Fixes before the merge": Edge keeps 0.4.
- `AGENTS.md` does not exist in the lane. `CLAUDE.md` names it. The lane changed `CLAUDE.md` only.

## Deviations from the brief

- The 0.8B row holds 2884, the highest sample, not about 2822, the value that the report gives at 4096 tokens. "The 0.8B number" says why. Default on silence: 2884 stays. Cost of a wrong default: none for routing, because both numbers fit 4096 MB and the row is below the floor.

- `docs/DESIGN.md` and `CHANGELOG.md` each said that every cloud row is `'estimated'` and that no row is `'tier'`. Both sentences were wrong from 2026-12-05 on. The lane fixed both sentences, because they describe the `qualitySource` of the row that this lane changed.
- `tests/nano-above-floor.test.ts` is a new file. The brief asked for the seam answers in the report. The test proves them on the real catalogs.

## Left undone

- The probe treats the `LanguageModel` global as an available model. -> fixed: src/adapters/prompt-api.ts "state.value === 'available'"
- The background download on a device where Nano answers does not serve. -> fixed: src/prep-targets.ts "outranksNow(e, answersNow, availability, config)"
- Prompts of 4000 to 8000 tokens go to Nano first. -> fixed: src/router.ts "fitsContextWindow(e, promptTokens)"
- The cast in `scripts/measure/nano-eval-calibrate.ts:166` fails `bun run ci`. -> dismissed: owed under ## Board changes owed (docs/lanes/ladder-nano.md)
- The stale comment at `src/schemas.ts:175`. -> dismissed: owed under ## Board changes owed (docs/lanes/ladder-nano.md)
- Whether the gate must cover the load spike of the 2B row. -> dismissed: owed under ## Board changes owed (docs/lanes/ladder-nano.md)
- Edge serves Phi Silica with the number of Gemini Nano. -> fixed: src/adapters/local-catalogs.ts "return brand === 'chrome' ? PROMPT_API_CHROME_ROW : PROMPT_API_ROW;"

## Board changes owed

This lane writes no board row.

- `ai-router-8gu`: its description is out of date. It names peaks of 8894 and 12579 and a ladder proposal. The owner decided on 2026-12-09 that 8 GB devices stay on the cloud for 1.0. A Chrome device with Nano now answers on the device at any memory size. The row can close as decided, or keep a condition such as: the 2B row or the budget share changes.
- New row: the probe reads the `LanguageModel` global as an available model. Default: as today. Cost: see "Needs a human". Condition: a test in which `LanguageModel.availability()` answers `unavailable` and the router does not try `prompt-api/text`. No longer owed: fix 1 met the condition.
- New row: the background download runs on a device where Nano outranks every target. Default: the download stays. Cost: up to 2.3 GB per user for nothing. Condition: the 16 GB and 32 GB cases of `tests/nano-above-floor.test.ts` show no load with the default `localPreference`. No longer owed: fix 3 met the condition.
- New row: prompts between the context of the Nano row (4000) and `LONG_CONTEXT_TOKENS` (8000) go to Nano. Default: as today. Condition: a call of 5000 tokens with a cloud key does not try `prompt-api/text`. No longer owed: fix 2 met the condition.
- New row, or a fix before the merge: the cast in `scripts/measure/nano-eval-calibrate.ts:166`. Condition: `bun run lint:no-cast` exits 0.
- The stale comment at `src/schemas.ts:175` can go with the fix of the cast, in one small commit. Condition: `grep -n "Nano (quality 0.4)" src/schemas.ts` prints nothing.
- New row: the gate and the load spike of the 2B row. Default: 4324 stays. Condition: `human` (the owner decides whether `peakMemoryMB` covers the load spike).
- New row: Edge and Phi Silica share the Nano row. Default: 0.67 for both. Condition: `human`, or an eval of Phi Silica as `docs/lanes/nano-eval.md` ran for Nano. No longer owed: fix 4 keeps 0.4 for Edge.
- `ai-router-6u7` (growth across calls) needs no change. `docs/LADDER.md` now names it.

## The browser sweep

`bash scripts/e2e-full.sh` ran once on the clean tree at `e22536d`: 6 passed, 0 failed, 8 skipped. The stamp names `e22536d`. The baseline allows 0 failures. The 8 skipped specs download a model and run only on request. The 6 that ran are the smoke specs, and none of them sends a call to the Prompt API.

This sweep is from the first round. The sweep after the fixes is in "Fixes before the merge", under "Verification". In the first round, no browser ran the new behavior. No Chrome with Gemini Nano `available` ran the default configuration with a cloud key in this lane. The answer about the first call rests on `tests/nano-above-floor.test.ts`. It runs the real catalogs and the real ranking under bun, with the `promptApi` flag set by hand.

The commits after `e22536d` change `tests/nano-above-floor.test.ts` and the docs only. Neither is in `scripts/lib/browser-reach.mjs`, so the stamp stays valid.

## Fixes before the merge

The owner decided on 2026-12-10 to fix four side effects of this lane before the merge. The work was done on 2026-12-10, on branch `lane/ladder-nano`, from `e6b0fd5`. Each fix has a test commit and then a source commit.

### What a first call does now

| Page | First call | Background download |
|---|---|---|
| Chrome, Nano `available`, cloud key | Nano answers (0.67, tier 0). | None with the default `'latency'`. |
| Chrome, Nano `downloadable` or `downloading`, cloud key | The cloud answers. No session opens, so nothing waits for the 4 GB download. | As on a page with no built-in model: WebLLM where the device fits it. |
| Chrome, Nano `unavailable`, cloud key | The cloud answers. Nano is not tried. | As on a page with no built-in model. |
| Edge, Phi Silica `available`, cloud key | The cloud answers. The row holds 0.4, below the floor. | As on a page with no built-in model. |
| Chrome, Nano `downloadable`, `downloading` or `unavailable`, call pinned to `prompt-api/text` | The call fails at once with `RouterError`. Its `cause` is `BuiltInModelNotReadyError` with the state. No session opens. | Not changed by this work, and not run: the pinned cases ran with `prep: 'off'`. `pickPrepTargets` does not read the pin. |

### Seam-scan surprises

- The adapter read the `LanguageModel` global only (`isSupported` in `src/adapters/prompt-api.ts`). `@browser-ai/core` calls `LanguageModel.availability()` itself, but only to throw on `unavailable`. On `downloadable` it calls `LanguageModel.create()` inside the call, and that waits for the download.
- `aiRouter` copies `promptApi` once into its live snapshot (`src/index.ts`). Only `cachedModels` changes later. So a router never sees the state of the built-in model change.
- The cause of fix 2 was neither candidate that the brief named. The Nano row has no `peakMemoryMB`, so `fitsMemoryBudgetAtCtx` returns `true` at its first line, before the `2 × BASELINE_CTX_TOKENS` rule. Every local row of the catalogs has a `kvBytesPerCtxToken`, so that rule fires for no shipped row. Nothing compared the prompt with `capabilities.contextWindow`. Only `longContext` (more than 32 000 characters, a window below 8000) dropped a row by context.
- The same defect applied to every local row. A cached `webllm/Qwen3.5-0.8B-q4f16_1-MLC` (window 4096) took a prompt of 5000 tokens. The fix is the same line for every local row, so it covers them all. No existing test moved when the rule applied to every local row.
- Each call builds a new model of `@browser-ai/core` (`lazyText` in `src/adapters/prompt-api.ts` calls `provider.languageModel('text')`, and the package makes a new model, with its own session manager, each time). So each call opens its own Prompt API session, and the history of one call does not fill the window of the next. Nothing in the router calls `destroy()` on such a session. Not measured here.
- The registry is built in `src/config.ts` (`resolveConfig`), with no snapshot. That file and `src/registry/` are outside the file list. So the row of Edge goes into the registry in `aiRouter` (`forThisBrowser` in `src/index.ts`). Each `with()` child shares `ctx.resolved.registry`, so it reads the same row.
- `classifyBrowserEngine` gives `chromium` for both Chrome and Edge. A brand classifier was needed (`classifyBrowserBrand` in `src/probes/device.ts`).
- Chrome's documentation says that in `downloadable` and `downloading`, `LanguageModel.create()` needs user activation on the page. A router that is built at page load cannot meet that.
- A pin skips the availability gate: `pickCandidates` in `src/router.ts` returns the pinned row with no check. A snapshot built by hand can also say `promptApi: true`. So the probe alone did not keep every call from `create()`. The streaming path (`src/streaming.ts`) calls the same `pickCandidates`.

### The choice: the router does not start the Nano download

The router leaves the download to the page. The reasons:

- Chrome starts the download only from `LanguageModel.create()`, and only after the user interacts with the page. The router has no user gesture. A background `create()` would be refused.
- The download is about 4 GB and is a product decision of the page. The WebLLM preparation is the library's own download, sized to the device. This one is Chrome's.
- A router reads the state once. Even if the download ran, the router would not see it end. After the download, the page probes again and builds a new router, for example on the next page load.

### The fixes

The numbers are those of the brief. The commits came in another order.

1. `LanguageModel.availability()`. The engine's `isSupported` asks Chrome through a new dom-glue accessor (`getBuiltInModelState` in `src/dom-glue/index.ts`), and answers `true` only for `available`. `probeBrowser` reads it into `promptApi`. In every other state, and on an answer the router does not know, `isEntryAvailable` and `canLoadEntry` both read `false`, so the loadable fallback cannot reach `create()` either. A local-only router fails the call at once with `RouterError`. Commits `afa6e1f`, `4b924c0`.
   Each call of the model also asks Chrome again, after the package loads and before a session opens (`assertOnDevice` in `src/adapters/prompt-api.ts`). In any state but `available` the call fails at once with `BuiltInModelNotReadyError`, a `LocalEngineUnusableError` with a `state` field. So a pinned call and a snapshot built by hand do not wait for the download either. The router marks no health for it, as for every local refusal. The package is checked first, so an absent package is still named before the state. Commits `919e2ee`, `b72da41`, `70f366f`, `7ca203d`, and the docs in `3cc9fe3`.
2. The window. `pickCandidates` skips a local row when the prompt is above its `contextWindow` (`fitsContextWindow` in `src/router.ts`). It counts the prompt alone, at four characters per token (`estimatePromptTokens`, which the memory estimate now reads too). It does not add the output budget: with the default 1024, the edge of Nano would move to about 2976 tokens, and a long answer is cut at the window anyway. Cloud rows are not checked. Commits `2fc5f2d`, `963226b`.
3. The download that cannot win. `pickPrepTargets` keeps a target only if `rankByTier`, with the target added to the cached models, puts it above the model that answers now. The ranking uses the root `localPreference`, `quality` and `costPreference`. The whole list is filtered, so the rotation after a failure (`src/index.ts`) never starts a target that cannot win. Commits `9e8ea9e`, `47ca810`.
4. The Edge row. `DeviceCapabilities.browserBrand` is `'edge'` when the user agent names Edge (`Edg/`, `EdgA/`, `EdgiOS/`). `promptApiRowFor` gives the row of Edge (0.4) or of Chrome (0.67). A snapshot with no brand gets the row of Chrome, so the snapshots built by hand in the tests keep 0.67. The `qualityRef` of each row names its browser. Commits `4dd1a27`, `46f05f9`. Superseded by fix 5 of "Review fixes": the brand is now `'chrome'` only, and a snapshot with no brand gets the catalog row, 0.4.

The Playwright spec `playwright/tests/prompt-api-states.pwtest.ts` (commit `79cb61a`) puts a stub `LanguageModel` into the page and runs the browser bundle: the probe, the router, and a call to an Anthropic endpoint in the page. It covers `available`, `downloadable`, `downloading` and `unavailable` in Chrome, and `available` in Edge with and without a cloud key. With the old rule put back in the source for one run, the three cases that must not count Nano failed, and the other three passed.

### Changed test assertions

Fix 1:

- `tests/local-engine-packages.test.ts`: `withPromptApiGlobal` put `{}` on `globalThis`. It now puts a `LanguageModel` whose `availability()` answers `available`. The assertions are unchanged. With `{}` the engine now answers `false`, so the old fixture no longer described a page with the API.
- `tests/nano-above-floor.test.ts`: the describe "Chrome has the LanguageModel global, and its model is unavailable" is now "the snapshot says the model is available, and Chrome no longer has it". Its comment said that the probe reads only the global. The case and its assertions are unchanged.

Fix 4:

- `tests/ladder.test.ts` and `tests/quality-source.test.ts`: the expected `qualityRef` of the Chrome row is the new text, which names Gemini Nano in Chrome and says that Edge keeps 0.4.

Fix 3:

- `tests/nano-above-floor.test.ts`, default configuration: "16 GB: Qwen3.5-2B downloads ... and then does not serve" is now "no WebLLM model downloads". `loaded` was `['webllm/Qwen3.5-2B-q4f16_1-MLC']` and is `[]`. The other three assertions are unchanged.
- The same file, "32 GB: Qwen3.5-4B downloads ... and then does not serve" is now "no WebLLM model downloads". `loaded` was `['webllm/Qwen3.5-4B-q4f16_1-MLC']` and is `[]`.
- The same file, `'quality'` at 16 GB: `loaded` was `['webllm/Qwen3.5-2B-q4f16_1-MLC']` and is `[]`. The `'quality'` case at 32 GB is unchanged: 4B downloads and takes over.
- `tests/properties-routing.test.ts`, "keeps only local, non-built-in, uncached entries ...": the cached entry had quality 0.97, and now has 0.3. The assertion is unchanged (`[good]`). At 0.97, `good` (0.4) would rank below the cached model, so the new rule, not the device gates, would leave it out. The cached entry is still left out for being cached: without that filter, it would rank first against itself. A new property covers the new rule: a target is kept if and only if its quality is above that of the cached model.
- `tests/progressive.test.ts`, "picks transformers-js entry as prep target when all webllm entries are cached": the router now has a `quality` function that ranks every transformers.js row above every WebLLM row, and keeps the catalog order among them. The assertion is unchanged. Without it, a cached Qwen3.5-2B (0.55) answers, and no transformers.js row (0.32 at most) can rank above it.
- `tests/memory-prep-start.test.ts`, "6144 MB: the target 0.8B (2884) does not fit ...": this case changed its expectation. `deferred` was `[{ target: 0.8B, reason: 'memory' }]` and is `[]`. 0.8B (0.30) ranks below the cached 2B (0.55), so it is no target, and no row that ranks above 2B fits 6144 MB. The start gate is still tested by the cases at 12288, 13857 and 13858 MB, which are unchanged.

The call-time check of fix 1 changed no existing assertion. Its cases are new, in `tests/prompt-api-availability.test.ts`.

New files: `tests/prompt-api-availability.test.ts`, `tests/context-window.test.ts`, `tests/built-in-row-per-browser.test.ts` (named `edge-built-in` until the review fixes), `playwright/tests/prompt-api-states.pwtest.ts`. New cases in `tests/device-probe-env.test.ts`, and two progressive-path cases in `tests/nano-above-floor.test.ts` (Chrome with no built-in model, and Edge, at 16 GB: the cloud answers, 2B downloads and takes over). Those two passed before the fix of fix 3 and after it.

### Verification

- `bun run ci` at `7ca203d`: exit 0. Lint checked 257 files with no error. Both typechecks exit 0. Tests: 1871 pass, 0 fail, 1871 tests across 95 files. The build succeeded. At `e6b0fd5` it was 1823 pass, 0 fail.
- `bash scripts/e2e-full.sh` once on the clean tree at `7ca203d`: 12 passed, 0 failed, 8 skipped. The stamp names `7ca203d`. The 12 are the 6 smoke specs and the 6 cases of `prompt-api-states.pwtest.ts`. The 8 skipped specs download a model and run only on request. The commits after it change this report only, which is not in `scripts/lib/browser-reach.mjs`. An earlier sweep at `021c47a`, before the call-time check, gave the same counts.
- No real Chrome with Gemini Nano, and no real Edge, ran in this work. The browser cases use a stub `LanguageModel`. The Playwright spec has no pinned case: the pinned cases are bun tests. That Chrome needs a user gesture for `create()` in `downloadable` comes from Chrome's documentation (developer.chrome.com, "Get started with built-in AI" and "The Prompt API"), not from a run.

Four filtered mutation runs (`bun run mutation --mutate` with files and line ranges). The full baseline (`scripts/mutation-baseline.json`, commit `f9ee1c1`) allows 9 survivors in `src/adapters/prompt-api.ts`, 2 in `src/prep-targets.ts`, 9 in `src/probes/device.ts`, 3 in `src/router.ts` and 50 in `src/index.ts`.

1. The changed files and line ranges: 283 mutants, 258 killed, 25 survived. New tests killed the survivors on the changed lines: the refused package with a global that reports `available` (`prompt-api.ts`), the reasons of `getBuiltInModelState` (4 of 7), and `Edg/` at the start of the user agent (`device.ts`). The early return of `forThisBrowser` had no visible effect, so it is gone.
2. The lines touched after run 1: 41 mutants, 36 killed, 5 survived.
3. `src/adapters/prompt-api.ts` whole, `src/prep-targets.ts` 80 to 89 and `src/probes/device.ts` 146 to 155, after the call-time check: 112 mutants, 97 killed, 15 survived. 5 were on the new check (no test called the model with Nano `available`, and none read the class or its `state`). New tests in `70f366f` kill them.
4. `src/adapters/prompt-api.ts` 28 to 115, after `70f366f`: 34 mutants, 31 killed, 3 survived.

Every survivor that remains, with its reason:

- `src/adapters/prompt-api.ts:85`, `languageModel('text')` to `languageModel('')`: the package keeps the id and does not check it, and the router reports the id of its own lazy model. Equivalent. The line is older than this work.
- `src/adapters/prompt-api.ts:106` and `:112`, `enginePackage.assertImported()` removed: the next line awaits `load()`, which rejects with the same refused `LocalEnginePackageError`. Equivalent. The lines are older than this work.
- `src/adapters/prompt-api.ts:180`, the message of the unknown-suffix error emptied: no test reads that message, and the catalog ships the suffix `text` only. The line is older than this work.
- `src/prep-targets.ts:80`, the no-GPU return removed: a probe with no GPU sets `gpuMaxBuffer` to 0, and every local row has a `vramMB` above 0, so line 89 drops every row. Equivalent for every probed snapshot. The line is older than this work.
- `src/prep-targets.ts:89`, `e.vramMB === null` to `false`: `null * 1024 * 1024` is 0, and `gpuMaxBuffer >= 0` holds. Equivalent. The line is older than this work.
- `src/probes/device.ts:146`, `if (!gpu)` to `if (false)`: with no GPU, `gpu.requestAdapter()` throws inside the `try`, and the `catch` returns the same `memOnly`. Equivalent. The line is older than this work.
- `src/dom-glue/index.ts:88` (3), the `typeof navigator === 'undefined'` check: bun always has a `navigator`, so no test reaches the branch. Without a `navigator` the page has no `LanguageModel` either, so the next check answers `unsupported` too. The check stays because the dom-glue rules ask every accessor for it.
- `src/index.ts:420` (2), the rebuilt `byProvider` emptied: no router code reads `byProvider` of its registry. Only `allWebllmSuffixes` reads one, from a registry of its own. The map stays so that the registry is complete.

In the files of run 3, 4 survivors remain in `prompt-api.ts` (the baseline allows 9), 2 in `prep-targets.ts` (2) and 1 in `device.ts` lines 146 to 155. The per-file counts of a full run are not known: see "Needs a human".

### Needs a human

- On a device where Nano answers, no local model downloads now. Before, with 16 GB or more, a WebLLM model downloaded and served when Nano failed or was in a cooldown of 30 s. Now the cloud answers then. Default on silence: as now. Cost: a page with a cloud key that loses Nano for a while uses the cloud, and a page with no cloud provider has no local model to fall back to.
- Fix 3 judges "cannot rank above" for a plain text call (`NO_CAPS`). The Nano row has no tools, no JSON mode and a window of 4000 tokens. The WebLLM rows at or above the floor have tools and windows of 8192 or 16384 tokens. So on a Chrome device where Nano answers, a call with tools, or with a prompt between 4000 and 8192 tokens, now goes to the cloud, every time. Before fix 3, on 16 GB or more, the WebLLM model that downloaded in the background took those calls on the device. Default on silence: as now. Cost: such calls cost cloud money and leave the device, and with no cloud provider they fail with `no-eligible-candidates`.
- `BuiltInModelNotReadyError` is declared in `src/adapters/prompt-api.ts` and is not exported, because its home is `src/errors.ts` and the export would go in `src/index.ts` beside the other errors. `src/errors.ts` is outside the list of this work, and the core entry does not reach the adapter. A caller tests it today as a `LocalEngineUnusableError` whose `name` is `BuiltInModelNotReadyError`. Default on silence: as now. Cost: a caller cannot use `instanceof` on the class, and reads `state` with no type.
- `examples/quickstart.ts` says that in Chrome with its built-in model, "that model answers every call, the first call included". Since fix 1 that holds only when Chrome reports the model `available`, and since fix 2 a prompt above 4000 tokens goes elsewhere. The file is outside the list of this work. Default on silence: the comment stays loose.
- Every Chromium browser other than Edge reads as Chrome and gets 0.67, for example Opera, Brave or Vivaldi, whose user agents carry `Chrome/`. Nobody knows which built-in model, if any, they serve. Default on silence: 0.67. Cost: if such a browser serves a weaker model, its users with a cloud key get weaker answers than the cloud gives. Superseded by fix 5 of "Review fixes": only Google Chrome gets 0.67.
- A router never sees the built-in model become available. Default on silence: the page probes again and builds a new router. Cost: a page that triggers the download with a user gesture uses the cloud until it builds a new router.
- `bun run gates` stops at `mutation-score` (row 20 of 23). The 19 rows before it: 14 ok, 4 skip, and `board-sync` bypassed on a lane branch. `type-check`, `test` and `build` did not run there, and `bun run ci` covers them. The gate reads the baseline of `f9ee1c1`, and 7 files in its scope changed since then. One of them (`src/adapters/local-catalogs.ts`) changed at `6dea94a`, before this work, so the gate was stale at `e6b0fd5` too. The fix is a full `bun run mutation` on a clean tree (3675 mutants at the baseline) and `node scripts/check-mutation.mjs --write`, which writes `scripts/mutation-baseline.json`. That file is outside the list of this work. Default on silence: the gate stays red, and a push of this branch or of `main` after the merge is refused. Cost: someone runs the full mutation run before the push.
- `src/schemas.ts` says "A cached Phi-4-mini (quality ~0.5) wins over Nano (quality 0.4)". In Edge that is true again. In Chrome it is still wrong. The file is outside the list of this work.

### Left undone

- A built router never sees the built-in model become available. -> dismissed: owed under ## Board changes owed (docs/lanes/ladder-nano.md)
- A row that the window check skips is not in the `capability-mismatch` diagnosis, so a local-only call that no row can take fails as `no-eligible-candidates` with no reason. -> dismissed: owed under ## Board changes owed (docs/lanes/ladder-nano.md)
- The window check counts four characters as one token, which is loose for Chinese, Japanese and Korean text. -> dismissed: owed under ## Board changes owed (docs/lanes/ladder-nano.md)
- Chromium browsers other than Edge get the number of Chrome. -> fixed: src/adapters/local-catalogs.ts "return brand === 'chrome' ? PROMPT_API_CHROME_ROW : PROMPT_API_ROW;"
- On a device where Nano answers, a call with tools or a prompt above 4000 tokens has no local model to go to. -> dismissed: owed under ## Board changes owed (docs/lanes/ladder-nano.md)
- `BuiltInModelNotReadyError` is not in `src/errors.ts` and is not exported. The parent moved and exported it. -> fixed: 63c2acb
- The comment in `examples/quickstart.ts` about the built-in model. The parent rewrote it. -> fixed: 63c2acb

### Board changes owed

No board row was written.

- The four rows that the first round of this report owed for the probe, the background download, the window and Edge are no longer owed. The fixes above close them.
- New row: a built router never sees the built-in model become available. Default: probe again and build a new router. Condition: `human` (the owner decides whether the router re-asks `LanguageModel.availability()`).
- New row: the window check is not in the diagnosis. Default: `no-eligible-candidates` with no reason. Condition: a test in which a local-only call above every window emits `capability-mismatch` with a reason for each row.
- New row: the token estimate of the window check is loose for Chinese, Japanese and Korean. Default: four characters per token. Condition: a test in which a Japanese prompt of 3000 characters skips the Nano row.
- New row: Chromium browsers other than Edge get 0.67. Default: 0.67. Condition: `human`. No longer owed: fix 5 of "Review fixes" closes it.
- New row: on a device where Nano answers, calls that Nano cannot take (tools, a prompt above 4000 tokens) have no local model. Default: the cloud takes them. Condition: `human` (the owner decides whether the preparation ranks with the capabilities of recent calls, or keeps the rule of fix 3).

## Review fixes

An independent review of this lane found six problems. The work was done on 2026-12-10, on branch `lane/ladder-nano`, from `008e29d`, in commits `a758e71` to the last commit of this section. Each fix of source code has a test commit and then a source commit. The test commit fails without the source commit, except fix 3, which pins a behavior that the owner decided to keep.

### Seam-scan surprises

- `control.current` is read again only on a health change, a slow mark or a preparation event (`refresh` in `src/index.ts`). A refusal marks no health, so after a refused call nothing read the ranking again.
- `refresh` keeps the current model unless the new pick outranks it (`moveToward`). The ranking reads `availability.promptApi` from the snapshot (`src/pipeline/ranking.ts:169`, outside the file list). So while the snapshot said `true`, the built-in row stayed tier 0, and `current` kept its name with `degraded: true` even when the engine read the row as unable to serve.
- `canLoadEntry` and `isEntryAvailable` are synchronous, and `src/adapters/types.ts` is outside the file list. So no new engine method could carry an asynchronous check. The router reuses `isSupported()`, which every engine has.
- The engine of `ai-router/prompt-api` is one object for the page, and about 30 test files use it. Once the engine remembers a state, that memory stays for every later case that uses the engine. In this work the cases that failed for it were in the same file as the cases that set the memory, `tests/prompt-api-availability.test.ts`. Whether bun shares the module across test files was not checked. That file now builds an engine per case, and every new case of this work does too.
- `@browser-ai/core` builds a new model for each call, and each model asks `availability()` itself before it opens its session. So a call that reaches the built-in model asks Chrome twice: once in the engine (`assertOnDevice`) and once in the package.
- The package refuses a file that is not an image or audio, and a file in an assistant message, before it asks Chrome (`convertToBrowserAIMessages`). For those calls only the engine asks.
- A file part of `@ai-sdk/provider` 4 holds tagged data (`{ type: 'data', data }`). The package rejects a bare `Uint8Array` or string.
- The Chromium of Playwright lists no Google Chrome brand. So every Chrome case of `playwright/tests/prompt-api-states.pwtest.ts` puts that brand into the list.

### How the engine sees the model come back

The engine remembers the answer to the plain question (`{}`, a text call with no sampling settings) while that answer is not `available` (`away` in `src/adapters/prompt-api.ts`). A call that reaches the model sets it. If the call asked another question (an image, or `topK`) and Chrome refused it, the engine asks the plain question too and remembers that answer. While it is set, `canLoadEntry` and `isEntryAvailable` answer `false`. Before each call, while the snapshot says `promptApi: true` and the engine reads its row as unable to serve, the router calls `isSupported()` (`askBuiltInsBeforeEachCall` in `src/index.ts`). An answer of `available` clears the memory, so that call can go to the model.

The cost, as `tests/built-in-goes-away.test.ts` counts it:

- While the model is ready: no question before the call. The engine asks once at the call, and the package asks once more before it opens the session. That is as before.
- While the model is away: one question per call, before the call routes.
- The call on which the model comes back: two questions of the router (before the call routes and at the call), and the package's own. `tests/built-in-goes-away.test.ts` counts three.
- A refused call with an image or sampling settings: one more question, the plain one.
- When the snapshot says `false`: no question. The memory can only take the model away, so a router built while the model was `downloadable` never sees it. That is the board row of the first round.

The alternative was a check in the background, started from `canLoadEntry`. It needs no change in `src/index.ts`, but the call after the model comes back still goes elsewhere, and the number of questions per call depends on how often the ranking is read.

### The fixes

1. A built-in model that stops being ready. One call tries it and fails over at once. From then on the calls do not try it. `control` reads the ranking again after every attempt (`events.on('attempt', ...)` in `buildControl`). `refresh` now moves `current` off a model that can neither serve nor load, with no `upgrade` event. The call after Chrome reports `available` goes to the model, and `upgrade` fires from the cloud model to it. A pinned control keeps naming its pin, marked `degraded`, because a pin names its model by contract. The memory holds the answer to the plain question only, so a pinned call with an image, or with a `topK`, that Chrome cannot take does not take the model away from plain text calls. A question before the call that rejects leaves the model away, and the call routes without it. Commits `12060ae`, `928288b`, and the comment of the error class in `c8e2370`.
   - The background download: a router whose model goes away starts no download. `pickPrepTargets` runs once, when the router is built. With the model `available` then, no WebLLM target ranks above it, so the list is empty. A scratch run with a Chrome snapshot, Nano `available` at the probe and `downloadable` after it, two calls and `control.warm()`, loaded nothing at budgets of 8192 MB and 16384 MB. `control.current` was `anthropic/claude-sonnet-5-5` both times. That page uses the cloud until the model comes back. No second preparation pass was built.
2. The docs. `docs/LADDER.md` no longer says that the background download runs where Nano answers. It names the calls that Nano does not take (tools, images or audio, prompts above 4000 tokens). The 30-second skip is gone from `README.md` and `docs/LADDER.md`, and both describe fix 1. `README.md` also said, under "See the local path now", that the router still downloads the other model where Chrome has its built-in model. That was wrong since fix 3 of the first round, and it is fixed. Commit `26a2f43`.
3. A local-only page and a prompt above the window of Nano. `tests/context-window.test.ts` pins the owner's decision: on a Chrome page with Nano `available` and WebLLM, a prompt of 5000 tokens skips Nano and builds `webllm/Qwen3.5-2B-q4f16_1-MLC` inside the call, and a prompt of 4000 tokens goes to Nano. The test passed when it was written, because the behavior is kept. `docs/LADDER.md` and `README.md` state it. Commit `76c8253`.
4. The call-time check asks with the options of the call. `availabilityOptionsOf` in `src/adapters/prompt-api.ts` builds what the package builds: `expectedInputs` from the image and audio files of the user messages, in the order of first use, and `temperature` and `topK` when the call sets them. A test records the options of both `availability()` calls of one call and holds them equal. With a stub that reports text `available` and images `downloadable`, a pinned call and a pinned stream with an image fail at once with `BuiltInModelNotReadyError` (`downloadable`), and `create()` is not called. `getBuiltInModelState` takes the options (`src/dom-glue/index.ts`). Commits `33c4537`, `26695c3`.
5. 0.67 for Google Chrome only. The catalog row now holds 0.4, and `PROMPT_API_CHROME_ROW` holds 0.67. `promptApiRowFor` returns the Chrome row only for `browserBrand: 'chrome'`. So a path that does not ask the brand cannot give 0.67. The probe reads the brand list of `navigator.userAgentData` through a new accessor (`getUserAgentBrands`). If the browser has a list, the list decides, also when it does not name Google Chrome. Only without a list does the user agent decide (`classifyBrowserBrand`). `BrowserBrand` is now `'chrome'` only. `'edge'` is gone, because no reader needs it. Commits `ac65f75`, `779d869`.
6. The misnamed test now builds what its name says: a probe with no global (the test checks that it says `false`), then a snapshot `{ ...probed, promptApi: true }` with no pin. With the probed snapshot put back, the test fails. Commit `a758e71`.

### What the user agent fallback can and cannot tell apart

The fallback reads Google Chrome from a `Chrome/` token of its own, with no token of another browser: `Edg`, `EdgA`, `EdgiOS`, `OPR`, `OPT`, `SamsungBrowser`, `YaBrowser`, `UCBrowser`, `Vivaldi`, `Brave`, `Chromium` or `CriOS`. `HeadlessChrome/` is not a token of its own, so headless Chrome does not read as Chrome.

- It can tell apart: Edge, Opera, Samsung Internet, Yandex, UC Browser, a Chromium build that writes `Chromium/`, Chrome on iOS, and every browser without `Chrome/`.
- It cannot tell apart: Brave, current Vivaldi, and many Chromium builds, because they send the user agent of Chrome unchanged. Without a brand list, they read as Chrome and get 0.67.

Chromium browsers have the brand list in a secure context (HTTPS or `localhost`). Whether the Prompt API exists outside a secure context was not checked. If it does not, the fallback decides only for a browser without a brand list, which is a browser without the Prompt API.

### Changed test assertions

Fix 5:

- `tests/device-probe-env.test.ts`: two whole-object probe cases with the user agent of Chrome now expect `browserBrand: 'chrome'`. The describe "classifyBrowserBrand: Edge is told apart from Chrome" is replaced: Edge read `'edge'` and now reads nothing, and Chrome read nothing and now reads `'chrome'`. In "probeDevice carries the browser brand", the Edge case read `'edge'` and now has no field, and the Chrome case had no field and now reads `'chrome'`.
- The test file of the Edge row (`edge-built-in`) is now `tests/built-in-row-per-browser.test.ts`. `promptApiRowFor(undefined)` was 0.67 and is 0.4. The row of `'edge'` is now the row of `'chrome'`, at 0.67. The router with no brand had Nano first at 0.67, and now the cloud answers. The cases that built an Edge snapshot now build one with no brand, and their assertions are unchanged.
- `tests/nano-above-floor.test.ts`: `chromeWithNano` names the brand `'chrome'`. The Edge case now builds a snapshot with no brand. No assertion changed.
- `tests/context-window.test.ts`: the Chrome snapshot names the brand. No assertion changed.
- `tests/ladder.test.ts`: the catalog row was 0.67, at or above the floor, and is 0.4, below it. The 0.67, the floor check and the `qualityRef` are now asserted on `promptApiRowFor('chrome')`. The text of the `qualityRef` changed.
- `tests/quality-source.test.ts`: the same move of the `qualityRef`.
- `tests/prompt-api-availability.test.ts`: the case "the built-in model is the first candidate" now puts a Google Chrome brand list on `navigator`. Its assertions are unchanged.
- `playwright/tests/prompt-api-states.pwtest.ts`: the Chrome cases put a Google Chrome brand list into the page. In the Chrome `available` case, `browserBrand` was `null` and is `'chrome'`. In the Edge case with a cloud key, `browserBrand` was `'edge'` and is `null`, and a new assertion says that the row is not a candidate. Two new cases: Brave, and the Chromium of Playwright with its own list.

Fix 1:

- `tests/prompt-api-availability.test.ts`: every case that probes or builds a router uses an engine of its own (7 places). No assertion changed.

Fixes 4, 3 and 6 changed no existing assertion. New files: `tests/built-in-goes-away.test.ts` (13 cases) and `tests/built-in-row-per-browser.test.ts` (the rename).

### Verification

- `bun run ci` at `df09f02`: exit 0. Lint checked 258 files with no error, both typechecks exit 0, tests 1901 pass and 0 fail across 96 files, and the build succeeded. At `008e29d` the tests were 1871 pass and 0 fail.
- `bun test --randomize` three times at `df09f02` (seeds 3076639989, 3219158390, 2237750333): 1901 pass, 0 fail each time.
- `playwright/tests/prompt-api-states.pwtest.ts` alone, under the lease, on port 3224: 8 passed.
- Three filtered mutation runs (`bun run mutation --mutate` with files and line ranges).
  1. At `26a2f43`, on `src/adapters/prompt-api.ts` whole and the changed lines of `src/adapters/local-catalogs.ts`, `src/dom-glue/index.ts`, `src/index.ts` and `src/probes/device.ts`: 261 mutants, 233 killed, 28 survived. Five survivors showed weak tests, and three came from a line that stored a value nobody read. Commit `85bee29` adds tests, and `433e162` simplifies that line (`isSupported` now only clears the memory).
  2. At `433e162`, on the lines of those survivors: 87 mutants, 80 killed, 7 survived. `src/adapters/prompt-api.ts` scored 100% on its lines.
  3. After `03516b6` changed the check at the call (the memory holds the answer to the plain question), on `src/adapters/prompt-api.ts` 117 to 123: 13 mutants, 12 killed, 1 survived. The survivor (`plain` made `false`) asked the plain question twice on a refused plain call. `6c3bad5` counts the questions of that call and kills it.

  Every survivor that remains, with its reason:

  - `src/dom-glue/index.ts` (`getUserAgentBrands`), the `typeof navigator === 'undefined'` check (3 mutants): bun always has a `navigator`, so no test reaches the branch. It is not equivalent: without the check, the next line reads `navigator` and throws a `ReferenceError` where there is no `navigator`. The check stays because the dom-glue rules ask every accessor for it.
  - The same check of `getBuiltInModelState` (3): no test reaches it either. Without it, the next line reads `globalThis.LanguageModel`, which a page with no `navigator` does not have, so the answer is `unsupported` as with the check.
  - `src/index.ts` (`askBuiltInsBeforeEachCall`), `asks` starting with a string in place of an empty list: `Promise.all` resolves a string at once, and nothing reads the result. Equivalent.
  - The same function, `e.provider === engine.id` made `true`: the Prompt API engine answers `isEntryAvailable` from the snapshot and its memory and does not read the entry, so any row gives the same answer. Equivalent for the one built-in engine.
  - The same function, `.catch(() => false)` made `() => undefined` or `() => true` (2): nothing reads the value. The catch itself is needed, and a rejection of `isSupported()` cannot happen with the shipped engine, so no test reaches it.
  - `src/index.ts` (`refresh`), `if (keptEntry === undefined) return;` made `false`: `prev.id` always comes from `allEntries`, so the branch cannot run.
  - `src/index.ts`, `health.onChange(refresh)` removed. The line is older than this work. It now has no visible effect, because every health mark is followed by an `'attempt'` event (`src/router.ts`) or by a preparation status that also calls `refresh`. It stays, so that a health change from another path still reads the ranking again.
  - `src/index.ts`, the condition of the preparation trigger (`ctx.prepare && ctx.prepTarget && ctx.prepMode !== 'off'`, 3 mutants). The line is older than this work, and only its model changed. `prepare` is built only when `prepMode` is not `'off'` and a target exists, so the condition reduces to `ctx.prepare`.
  - `src/adapters/prompt-api.ts`: `languageModel('text')` to `''`, the two `assertImported()` calls removed, and the message of the unknown-suffix error emptied (4). The lines are older than this work. "Fixes before the merge" gives the reasons.
  - `src/probes/device.ts`, `if (memoryGB === undefined)` in `readTabBudgetMB`: the line is older than this work and is not changed. It was inside the line range of run 1.
- `bash scripts/e2e-full.sh` on the clean tree at `9e595e3`: 14 passed, 0 failed, 8 skipped. Later commits changed `src/`, so it ran again on the clean tree at `4b26dec`: 14 passed, 0 failed, 8 skipped. The stamp names `4b26dec`. The 14 are the 6 smoke specs and the 8 cases of `prompt-api-states.pwtest.ts`. The 8 skipped specs download a model and run only on request. The commit after it changes this report only, which is not in `scripts/lib/browser-reach.mjs`.
- No real Chrome with Gemini Nano, and no real Edge, Brave or Vivaldi, ran in this work. The browser cases use a stub `LanguageModel` and a stub brand list.

### Needs a human

- `control` now reads the ranking after every attempt. Before, only a health change, a slow mark or a preparation event did. So a model that became ready by another path, for example a model cached by another tab, can now take over at the next attempt, with an `upgrade` event. No existing test moved. Default on silence: as now. Cost: an `upgrade` event at a time a page did not see one before.
- `refresh` now moves `current` off any model that can neither serve nor load. That covers a WebLLM or transformers.js engine whose package failed, not only the built-in model. Before, `current` kept such a model with `degraded: true`. Default on silence: as now. Cost: a page that reads `current.id` to show the model sees the next model, not the broken one.
- A router whose built-in model goes away starts no background download. Default on silence: the cloud answers until the model comes back. Cost: such a page uses the cloud for that time. With no cloud provider, calls that only the built-in model can take fail.
- Without a brand list, Brave, Vivaldi and many Chromium builds read as Chrome and get 0.67. Default on silence: as now. Cost: if such a browser has the Prompt API with a weaker model and no brand list, its users with a cloud key get weaker answers than the cloud gives.
- The allowlist assumes that only Google Chrome lists the brand `Google Chrome` in `navigator.userAgentData.brands`. No real Brave, Vivaldi, Opera, Samsung Internet or Edge ran in this work, so their lists come from their documented behavior, not from a run. Default on silence: as now. Cost: a browser that lists `Google Chrome` while it serves another model gets 0.67.
- A built-in model that comes back fires `upgrade` from the cloud model to it. The event was for a finished preparation only. Default on silence: as now. Cost: a page that shows a message on `upgrade` shows it again each time the model comes back.

### Left undone

- A router built from a snapshot that says `promptApi: false` never sees the built-in model become available. -> dismissed: owed under ## Board changes owed (docs/lanes/ladder-nano.md)
- A router whose built-in model goes away starts no background download. -> dismissed: owed under ## Board changes owed (docs/lanes/ladder-nano.md)
- Without a brand list, Brave and Vivaldi read as Google Chrome. -> dismissed: owed under ## Board changes owed (docs/lanes/ladder-nano.md)
- Chromium browsers other than Edge got 0.67. -> fixed: src/adapters/local-catalogs.ts "return brand === 'chrome' ? PROMPT_API_CHROME_ROW : PROMPT_API_ROW;"
- A built-in model that goes away was tried on every call. -> fixed: src/adapters/prompt-api.ts "promptApi === true && !enginePackage.refused() && away === null"

### Board changes owed

No board row was written.

- The row of the first round "a built router never sees the built-in model become available" changes its text: a router now sees the model come back after it went away, but a router built from a snapshot that says `false` still does not. Default: probe again and build a new router. Condition: `human`.
- The row of the first round "Chromium browsers other than Edge get 0.67" is no longer owed. Fix 5 closes it.
- New row: a router whose built-in model goes away starts no background download. Default: the cloud answers until the model comes back. Condition: a test in which a Chrome page of 16 GB, whose Nano goes away after the probe, loads `webllm/Qwen3.5-2B-q4f16_1-MLC` with `control.warm()`.
- New row: without a brand list, Brave, Vivaldi and many Chromium builds read as Google Chrome. Default: 0.67 for them. Condition: `human` (the owner decides whether a browser without a brand list gets 0.4).

## Second review fixes

A second review found two problems in the change of the first "Review fixes" round that moves `control.current` off a model that can neither serve nor load. The work was done on 2026-12-10, on branch `lane/ladder-nano`, from `8bb8a12`, in commits `fdea805` to the last commit of this section.

### Seam-scan surprises

- After a stall, WebLLM clears the interrupt with a call of its own, in the same turn (`clearedAfterInterrupt` in `src/adapters/webllm.ts`). The stall ends only when that call ends too. The reviewer's script answered every later call of the engine, so it did not show this. The first version of the WebLLM test did not answer that call, and the stall never ended. Commit `77cc26d` fixes the test.
- A transformers.js model ranks above the cloud only when its id is in `cachedModels` (tier 1, `tierOf` in `src/pipeline/ranking.ts`). With no id there, it is tier 4, and the cloud ranks first even with `minLocalQuality: 0`. The transformers.js cases put the model in the snapshot's cache.
- In a page with only local engines, a WebLLM model that is not in the cache is no fallback for a stalled transformers.js call. The stall rule moves on only to a model that serves now (`laterServes` in `src/router.ts`). So the transformers.js cases use a cloud fallback.
- No test builds an engine object by hand. Every test engine spreads a real engine (`withBuilder`). So a new required member of `LocalAdapter` changed no test fake.
- `src/schemas.ts` checks an engine in `providers.local` by its members (`LocalEngineShape`). `isOff` is not among them. That file is outside the file list. See "Needs a human".

### The fixes

1. A stall keeps `control.current`. Each engine now says whether it is off (`LocalAdapter.isOff` in `src/adapters/types.ts`): it can serve no model, and no call of the router ends that. WebLLM is off when a package was refused. transformers.js is off when a package was refused or the engine is marked broken. The Prompt API engine is off when its package was refused or Chrome reported the model away (`away`), until Chrome reports it `available` again. No engine reads the snapshot, the stall state or the Worker owners for it. `refresh` in `src/index.ts` moves `current` off its model, with no `upgrade`, only when the engine of that model is off (`isEngineOff`, named `isOff` since the section "Worker hold"). It no longer infers this from `canLoad`. A stall and a health cooldown each can end, so `current` keeps its model, marked `degraded`, and the return of that model fires no `upgrade`. This is the behavior at `008e29d` for a stall. Commits `fdea805` and `77cc26d` (tests), `3137dbe` and `0380b09` (source).
   - This round also said that a held Worker ends. That was wrong: a hold whose load succeeded lasts until the page reloads, and `current` stayed `degraded` on the refused model for the page. The section "Worker hold" fixes it.
   - The method took no entry in this round. The section "Worker hold" changes it to `isOff(entry, av)`.
2. The docs. `README.md` (the paragraph on the built-in model that goes away, the row of `upgrade` in the event table, and the limit on shared events) and `docs/DESIGN.md` now name the four reads of the ranking (an attempt, a health change, a slow mark, the end of a preparation), the return of the built-in model as a source of `upgrade`, the `isOff` rule, and that each control fires its own `upgrade` on the shared events. `CHANGELOG.md` has one new line. Commit `ef66f0d`.

### The cost of `recompute()` per child

Every `with()` child subscribes to `attempt` and is never unsubscribed, so each attempt runs `refresh()` (which runs `recompute()`) once for the root and once for each child. Measured with a scratch test (not committed) in bun 1.4.4 on this machine: a router with eight cloud providers and the three local engines (23 candidates), the cloud answering from an in-memory endpoint, the mean time of one `doGenerate` call after 50 warm-up calls.

| `with()` children | time per call |
|---|---|
| 0 | 43 µs |
| 10 | 70 µs |
| 100 | 385 µs |
| 1000 | 3953 µs |

An earlier run of 2000 calls gave 27 µs to 38 µs with no child and 61 µs to 80 µs with 10. So one `refresh()` with `recompute()` costs about 3.5 µs to 4 µs, and the cost grows linearly with the number of children. With 10 children that is about 35 µs per attempt, which is small next to a network call or a local generation. Nothing was changed for it. A page that calls `with()` per request keeps every child, and after 1000 requests each attempt costs about 4 ms more. That is a board row below.

### Changed test assertions

No existing assertion changed. New assertions in existing tests:

- `tests/local-engine-packages.test.ts`, "the engine is a candidate until a call was refused, and not after", for each of the four packages: `isOff()` is `false` before the refused call and `true` after it.
- `tests/transformers-engine.test.ts`: in "isSupported, canLoadEntry and isEntryAvailable all turn false", `isOff()` is `false` before the failed load and `true` after it. In the Worker case "the holder serves and reads as loadable", `isOff()` is `false` while another model holds the Worker.
- `tests/webllm-engine.test.ts`: the same Worker case, `isOff()` is `false`.
- `tests/built-in-goes-away.test.ts`: one new case. `isOff()` is `false` while the model is ready, `true` after the refused call, and `false` after `isSupported()` sees `available`. The existing cases of that file are unchanged and pass.

New file: `tests/current-off-engine.test.ts` (4 cases), with the real `createWebllmAdapter` and `createTransformersJsAdapter` around test models.

- A WebLLM stall, and a transformers.js stall: `current` stays on the stalled model with `degraded: true`, the engine reads as not loadable and not off, the end of the abandoned call makes it loadable again, and three later calls go to the model with no `upgrade`. Both cases fail at `8bb8a12`: `current` names the fallback model.
- A transformers.js engine marked broken moves `current` to the cloud, and a refused WebLLM package moves `current` to transformers.js. Later calls do not try the model, and no `upgrade` fires. Both cases passed at `8bb8a12` too: they guard the cases that must keep moving.

### Verification

- `bun run ci` at `3137dbe`: exit 0. Lint checked 259 files with no error, both typechecks exit 0, tests 1906 pass and 0 fail across 97 files, and the build succeeded. At `8bb8a12` the tests were 1901.
- The two stall cases fail on the source of `8bb8a12` and pass on `3137dbe`. Checked by putting the old source files in place with the new tests.
- A filtered mutation run on the changed lines (`src/adapters/prompt-api.ts` 221 to 223, `src/adapters/transformers-js.ts` 392, `src/adapters/webllm.ts` 482, `src/index.ts` 948 to 952 and 1100 to 1111): 32 mutants, 30 killed, 2 survived. Line 482 of WebLLM gave no mutant: `isOff: packagesRefused` holds only a name. Its two disjuncts are killed through the four package cases.
  - `src/index.ts` 951, `?.isOff()` made `.isOff()`: equivalent. A local entry of the registry always has its engine in `resolved.localEngines`, because the registry is built from those engines. The `?.` is there for the type of `Map.get`.
  - `src/index.ts` 1106, `if (keptEntry === undefined) return;` made `false`: the line is older than this round, and the first round gave its reason: `prev.id` always comes from `allEntries`.
- `bash scripts/e2e-full.sh` on the clean tree at `6e15536`, on port 3224: 14 passed, 0 failed, 8 skipped. The stamp names `6e15536`. The commit after it changes this report only, which is not in `scripts/lib/browser-reach.mjs`. The sweep covers the 6 smoke specs and the 8 cases of `prompt-api-states.pwtest.ts`. No browser case drives a stall: the stall cases run in bun with the real adapter queues.

### Needs a human

- `src/schemas.ts` is outside the file list. `LocalEngineShape` lists the methods of an engine and does not list `isOff`. So an engine object built by hand without `isOff` passes `isLocalEngine` and the parse of `providers.local`, and `refresh` throws a `TypeError` the first time it keeps a model of that engine. The fix is one line, `isOff: v.function()`, in `LocalEngineShape`. The members of `LocalEngine` are documented as internal, and the three shipped engines have the method. Default on silence: the line is missing. Cost: a hand-built engine fails late, with a `TypeError`, not at the parse.
- Supersedes the second item of "Needs a human" in "Review fixes": `current` no longer moves off every model that can neither serve nor load. It moves only when the engine is off, so a stall keeps `current` on the model, marked `degraded`, as at `008e29d`. A held Worker no longer keeps it once the load of the holder succeeded (section "Worker hold"). A refused package, a broken transformers.js engine and a built-in model that went away still move it. Default on silence: as now. Cost: a page that reads `current.id` to show the model sees the next model after a refused package or a broken engine, not the model that failed.
- The brief's "Fix:" paragraph reads, in its edited form, as if a refused package, a broken engine and a built-in model that went away keep `current`. Its list of tests says that they move it and that a stall keeps it. This work follows the list of tests.

### Left undone

- `ai-router-n1m`, one `upgrade` per control, now also fires on the return of the built-in model and on any upgrade that a read after an attempt finds. -> dismissed: owed under ## Board changes owed (docs/lanes/ladder-nano.md)
- `with()` children are never unsubscribed, so the cost per attempt grows with each child. -> dismissed: owed under ## Board changes owed (docs/lanes/ladder-nano.md)
- `LocalEngineShape` in `src/schemas.ts` does not check `isOff`. The parent added the line and a test. -> fixed: ee0e33a
- A stall moved `control.current` and its end fired a false `upgrade`. -> fixed: src/index.ts "if (isOff(keptEntry)) {"

### Board changes owed

No board row was written.

- `ai-router-n1m` changes its text. Each control, the root and every `with()` child, fires its own `upgrade` on the emitter they share, at every read of the ranking: after an attempt, a health change, a slow mark and the end of a preparation. So a finished preparation, the return of the built-in model, and any other upgrade that a read finds, fire once for each control that is not pinned and whose policy keeps the new model. Every listener gets each event. Default and condition unchanged (`human`).
- New row: `with()` children are never unsubscribed from the events of the router. Each attempt runs `recompute()` once per child, about 3.5 µs to 4 µs each, and a page that calls `with()` per request grows that cost without limit (about 4 ms per attempt after 1000 children). Default: children stay subscribed. Cost if wrong: a page that makes many children pays a growing cost per attempt and keeps the children in memory. Condition: `human`.

## Worker hold

A third review found that a Worker hold kept `control.current` on a refused model for the life of the page. The work was done on 2026-12-10, on branch `lane/ladder-nano`, from `37d9458`, in commits `e479858` to the last commit of this section.

### The defect

`isOff()` answered for the whole engine. A Worker hold refuses the other models of one engine. Once the load of the holder succeeded, only a page reload ends the hold (`createWorkerOwners` in `src/adapters/serial-model.ts`). In the reviewer's sequence, `current` is `webllm/Qwen3.5-4B-q4f16_1-MLC`. A `with({ pin: 2B })` child loads 2B on the Worker, and the root then makes 3 calls that each start on 2B. At `37d9458`, root `current` stayed `{ id: 4B, degraded: true }` for the page. At `8bb8a12` it was `{ id: 2B, degraded: false }`.

### Seam-scan answers

- No code recorded that a load succeeded. `claim` runs when a load starts, and `LoadRules` had no hook for the end of a load. `loadFirst` now calls `LoadRules.loaded` when the load step resolves, also after its caller has left.
- transformers.js never calls `release`. A load that fails marks the engine broken. A load that rejects with an abort error of its own marks nothing and keeps the hold (`rulesFor` in `src/adapters/transformers-js.ts`). So every transformers.js hold lasts until the page reloads.
- The transformers.js tenant key holds the device (`tenantOf(entry.id, deviceFor(entry.id, av))`). So the method needs the snapshot, and its signature is `isOff(entry, av)`. `refresh` passes the live snapshot of the router.
- A pinned control cannot leave its pin. `recompute` names the pinned entry first (`pinned ?? loadable ?? ranked[0]`, `src/index.ts:1013`), so `refresh` keeps it in its first branch.
- `tsc` covers `tests/`. So every `isOff()` call in the tests now names an entry and a snapshot, and each hand-built `LoadRules` has `loaded`.

### The memory-budget block

A row that the memory budget refuses because another loaded model holds memory can pass the gate again in the same page. So it stays "not off".

- A load leaves the record of loaded models only through `LoadHandle.failed` (`src/memory-budget.ts:113-116`). Its only callers are the `loadFailed` rules of the two adapters (`src/adapters/webllm.ts:439`, `src/adapters/transformers-js.ts:292`). The device of the live snapshot is fixed for the router (`src/index.ts:538`). So a load that succeeded holds its memory for the page.
- But a pinned call has one candidate and no gate (`src/router.ts:368-371`, and the comment at `src/router.ts:245`). It loads the refused row. A row that is in the record subtracts nothing (`heldByOthersMB`, `src/memory-budget.ts:151`), so it passes its gate from then on.
- A caller that passes its own `loadedModels` in the snapshot owns that map and can change it (`src/availability.ts:34`, `src/index.ts:543`).

On a page with no pinned control and the page's own record, nothing ends that block. See "Needs a human".

### The fixes

1. `LocalAdapter.isOff(entry, av)` answers per row. It is true when the engine package was refused, when a transformers.js engine is marked broken, when the built-in model is reported away, and when a Worker hold of another model refuses the row and only a page reload ends that hold. `refresh` in `src/index.ts` asks it for the model of `current`. A stall, a health cooldown, a hold whose load still runs and a memory refusal stay "not off". Commits `e479858` and `8d114e7` (tests), `a7ca9d6` (source).
   - `createWorkerOwners` has two new members. `keep(worker, tenant)` marks the hold as one for the page. After it, `release` ends nothing. `blocksForGood(key)` is `blocks(key)` for such a hold only.
   - WebLLM calls `keep` when the load succeeds. transformers.js calls `keep` when the load succeeds and when it fails, because it never gives a Worker back.
   - `isOff` of the Prompt API takes no argument, and TypeScript accepts that for the interface. `LocalEngineShape` in `src/schemas.ts` checks `isOff` as a function and does not count its arguments, so it is unchanged.
2. The docs. `CHANGELOG.md` and `docs/DESIGN.md` no longer say that a Worker hold ends. Both now say that a stall whose call never ends keeps the model `degraded` until the page reloads, as `README.md` says. `docs/DESIGN.md` says why a memory refusal is not off. `README.md` says that `current` leaves a refused model once the holder has loaded. The comments of `src/index.ts`, `src/adapters/types.ts` and `src/adapters/serial-model.ts` say the same. Commit `a8d1bd9`.
3. This report. The sentences of "Second review fixes" that said a held Worker ends now point here. Commit `171b32d`.

### Changed test assertions

- `tests/webllm-engine.test.ts` and `tests/transformers-engine.test.ts`, in "the holder serves and reads as loadable, every other model is refused and reads as not loadable": `isOff()` was `false`. Now `isOff` of the refused model is `true`, and `isOff` of the holder is `false`. The load of the holder succeeded in that case.
- Changed calls, with the same expected values. Each `isOff()` now names an entry and a snapshot: the stall cases and the two "moves current" cases of `tests/current-off-engine.test.ts`, `tests/local-engine-packages.test.ts`, `tests/built-in-goes-away.test.ts` and the broken-engine case of `tests/transformers-engine.test.ts`. The last two ask every row of the catalog. Each hand-built `LoadRules` (`tests/helpers/fake-engine.ts`, `tests/serial-model.test.ts`, `tests/limits-mutants-engine.test.ts`) gets `loaded: () => {}`.

New tests:

- `tests/current-off-engine.test.ts`: the reviewer's sequence with the real WebLLM adapter and a Worker, and the same with the real transformers.js adapter. While the holder loads, the refused row is not loadable and not off. After the load, root `current` is the holder with `degraded: false`, every root call starts on the holder, and no `upgrade` fires. Both fail at `37d9458` on the `current` assertion.
- `tests/current-off-engine.test.ts`: a WebLLM stall whose call never ends. Later calls go to transformers.js, and `current` stays `{ id: 4B, degraded: true }` with no `upgrade`. This pins the behavior as it is.
- `tests/webllm-engine.test.ts`: `isOff` of the other model is `false` while the load of the holder runs and after a failed load gives the Worker back, and `true` after the load succeeded.
- `tests/transformers-engine.test.ts`: a load on the Worker that rejects with an abort error of its own keeps the Worker. The other model is off, the holder is not, and a call on the other model is refused with `LocalWorkerHeldError`. It fails when `loadFailed` does not call `keep`.
- `tests/limits-mutants-engine.test.ts`: `keep` and `blocksForGood` of the owners, and a holder on two Workers that stays the holder until it releases both.

### Verification

- `bun run ci` at `171b32d`: exit 0. Lint checked 259 files with no error, both typechecks exit 0, tests 1914 pass and 0 fail across 97 files, and the build succeeded. At `37d9458` the tests were 1906.
- A filtered mutation run on the changed lines (`src/adapters/serial-model.ts` 371 and 814 to 840, `src/adapters/webllm.ts` 436 and 484, `src/adapters/transformers-js.ts` 289 to 291, 344 to 351 and 401, `src/index.ts` 950 to 951 and 1109): 93 mutants, 89 killed, 4 survived. The test of two Workers then killed two of them (a run of lines 829 to 834: 15 mutants, 14 killed).
  - `src/adapters/serial-model.ts` 829 (`held.add(worker)` removed) and 834 (`held.size === 0` made `true`): killed by the test of two Workers. The lines are older than this round.
  - `src/adapters/serial-model.ts` 832, `worker === undefined` made `false`: equivalent. With no Worker, `held.delete(undefined)` removes nothing. The holder is never null while `held` is empty, so `held.size` is not 0 and the holder stays.
  - `src/index.ts` 951, `?.isOff` made `.isOff`: equivalent, as in "Second review fixes". A local entry of the registry always has its engine in `resolved.localEngines`.
- `bash scripts/e2e-full.sh` on the clean tree at `171b32d`, on port 3224: 14 passed, 0 failed, 8 skipped. The stamp names `171b32d`. The commit after it changes this report only, which is not in `scripts/lib/browser-reach.mjs`. No browser case drives a Worker hold: the hold cases run in bun with the real adapters and test models.

### Needs a human

- A memory refusal stays "not off", because a pinned call can end it. On a page with no pinned control, nothing ends it. Then `current` stays on the refused model, marked `degraded`, for the page, as the Worker hold did before this round. Default on silence: not off. Cost: on such a page, `current` names a model that cannot load until the page reloads.
- transformers.js now treats a load that rejects with an abort error of its own as a hold for the page. The brief named a hold "whose load succeeded". The hold already lasted until the page reloaded in that case, because the engine never gives a Worker back. So the other models now read as off, and `current` leaves them. Default on silence: as now. Cost: none known. The hold cannot end in that case.
- The brief asked that the stall tests pass unchanged. Their expected values are unchanged. Their `isOff` calls now pass an entry and a snapshot, because `tsc` checks the tests.

### Left undone

- A memory refusal with no pinned control keeps `current` degraded for the page. -> dismissed: owed under ## Board changes owed (docs/lanes/ladder-nano.md)
- A Worker hold kept `control.current` on the refused model for the page. -> fixed: src/index.ts "if (isOff(keptEntry)) {"

### Board changes owed

No board row was written.

- New row: a memory refusal keeps `control.current` on the refused model, marked `degraded`, for the page, when the page has no pinned control. The block ends only when a pinned call loads that model. Default: not off. Cost if wrong: `current` names a model that cannot load until the page reloads. Condition: `human`.
