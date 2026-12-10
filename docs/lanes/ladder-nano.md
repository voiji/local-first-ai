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
- Edge serves Phi Silica with the number of Gemini Nano. -> fixed: src/adapters/local-catalogs.ts "const PROMPT_API_EDGE_ROW: RegistryEntry"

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
4. The Edge row. `DeviceCapabilities.browserBrand` is `'edge'` when the user agent names Edge (`Edg/`, `EdgA/`, `EdgiOS/`). `promptApiRowFor` gives the row of Edge (0.4) or of Chrome (0.67). A snapshot with no brand gets the row of Chrome, so the snapshots built by hand in the tests keep 0.67. The `qualityRef` of each row names its browser. Commits `4dd1a27`, `46f05f9`.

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

New files: `tests/prompt-api-availability.test.ts`, `tests/context-window.test.ts`, `tests/edge-built-in.test.ts`, `playwright/tests/prompt-api-states.pwtest.ts`. New cases in `tests/device-probe-env.test.ts`, and two progressive-path cases in `tests/nano-above-floor.test.ts` (Chrome with no built-in model, and Edge, at 16 GB: the cloud answers, 2B downloads and takes over). Those two passed before the fix of fix 3 and after it.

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
- Every Chromium browser other than Edge reads as Chrome and gets 0.67, for example Opera, Brave or Vivaldi, whose user agents carry `Chrome/`. Nobody knows which built-in model, if any, they serve. Default on silence: 0.67. Cost: if such a browser serves a weaker model, its users with a cloud key get weaker answers than the cloud gives.
- A router never sees the built-in model become available. Default on silence: the page probes again and builds a new router. Cost: a page that triggers the download with a user gesture uses the cloud until it builds a new router.
- `bun run gates` stops at `mutation-score` (row 20 of 23). The 19 rows before it: 14 ok, 4 skip, and `board-sync` bypassed on a lane branch. `type-check`, `test` and `build` did not run there, and `bun run ci` covers them. The gate reads the baseline of `f9ee1c1`, and 7 files in its scope changed since then. One of them (`src/adapters/local-catalogs.ts`) changed at `6dea94a`, before this work, so the gate was stale at `e6b0fd5` too. The fix is a full `bun run mutation` on a clean tree (3675 mutants at the baseline) and `node scripts/check-mutation.mjs --write`, which writes `scripts/mutation-baseline.json`. That file is outside the list of this work. Default on silence: the gate stays red, and a push of this branch or of `main` after the merge is refused. Cost: someone runs the full mutation run before the push.
- `src/schemas.ts` says "A cached Phi-4-mini (quality ~0.5) wins over Nano (quality 0.4)". In Edge that is true again. In Chrome it is still wrong. The file is outside the list of this work.

### Left undone

- A built router never sees the built-in model become available. -> dismissed: owed under ## Board changes owed (docs/lanes/ladder-nano.md)
- A row that the window check skips is not in the `capability-mismatch` diagnosis, so a local-only call that no row can take fails as `no-eligible-candidates` with no reason. -> dismissed: owed under ## Board changes owed (docs/lanes/ladder-nano.md)
- The window check counts four characters as one token, which is loose for Chinese, Japanese and Korean text. -> dismissed: owed under ## Board changes owed (docs/lanes/ladder-nano.md)
- Chromium browsers other than Edge get the number of Chrome. -> dismissed: owed under ## Board changes owed (docs/lanes/ladder-nano.md)
- On a device where Nano answers, a call with tools or a prompt above 4000 tokens has no local model to go to. -> dismissed: owed under ## Board changes owed (docs/lanes/ladder-nano.md)
- `BuiltInModelNotReadyError` is not in `src/errors.ts` and is not exported. -> dismissed: owed under ## Board changes owed (docs/lanes/ladder-nano.md)
- The comment in `examples/quickstart.ts` about the built-in model. -> dismissed: owed under ## Board changes owed (docs/lanes/ladder-nano.md)

### Board changes owed

No board row was written.

- The four rows that the first round of this report owed for the probe, the background download, the window and Edge are no longer owed. The fixes above close them.
- New row: a built router never sees the built-in model become available. Default: probe again and build a new router. Condition: `human` (the owner decides whether the router re-asks `LanguageModel.availability()`).
- New row: the window check is not in the diagnosis. Default: `no-eligible-candidates` with no reason. Condition: a test in which a local-only call above every window emits `capability-mismatch` with a reason for each row.
- New row: the token estimate of the window check is loose for Chinese, Japanese and Korean. Default: four characters per token. Condition: a test in which a Japanese prompt of 3000 characters skips the Nano row.
- New row: Chromium browsers other than Edge get 0.67. Default: 0.67. Condition: `human`.
- New row: on a device where Nano answers, calls that Nano cannot take (tools, a prompt above 4000 tokens) have no local model. Default: the cloud takes them. Condition: `human` (the owner decides whether the preparation ranks with the capabilities of recent calls, or keeps the rule of fix 3).
- New row: `BuiltInModelNotReadyError` moves to `src/errors.ts` and is exported from `src/index.ts`. Default: a caller reads `name`. Condition: `grep -n "class BuiltInModelNotReadyError" src/errors.ts` prints one line.
- New row: the comment in `examples/quickstart.ts` says that the built-in model answers every call. Default: the comment stays. Condition: `grep -n "answers every call" examples/quickstart.ts` prints nothing.
