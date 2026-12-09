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

The built-in model answers the first call.

- `src/adapters/prompt-api.ts:95` to `:97`: if the page has the `LanguageModel` global, `isSupported` is true. The probe sets `availability.promptApi` from it. `isEntryAvailable` (`:110`) reads that flag.
- `src/pipeline/policy.ts:112`: the floor drops a local row below the floor while a cloud row is eligible. At 0.67 the Nano row is no longer dropped.
- `src/pipeline/ranking.ts:169`: if `promptApi` is true, a built-in row is tier 0. The cloud is tier 2 (`:171`).
- `src/router.ts:383`: `pickCandidates` keeps the ranked rows that are available now, so Nano is the first candidate of every call.
- `src/memory-budget.ts:197`: the Nano row has no `peakMemoryMB`, so the memory gate passes it on any device.

Proved on the real catalogs in `tests/nano-above-floor.test.ts`: `control.current` is `prompt-api/text`, `local: true`, `belowFloor: false`, and it heads `control.candidates`.

The flag is the global, not `LanguageModel.availability()`. `docs/lanes/nano-eval.md` saw Chrome 158 with the global and the states `unavailable` and `downloadable`. What the first call does then:

- `unavailable`: `getSession` in `@browser-ai/core` throws `LoadSettingError` "Built-in model not available in this browser" (`node_modules/@browser-ai/core/dist/index.mjs:1268`). `classifyError` (`src/errors.ts:510`) gives `kind: 'other'`. It is not a refusal (`isLocalRefusal`), so the router marks health, and the cooldown is 30 s (`src/health.ts:5`). The router calls the cloud. `tests/nano-above-floor.test.ts` proves it with a Prompt API builder that throws that error, a fake clock and an Anthropic endpoint that answers. The attempts are Nano, then the cloud. At 29 999 ms the next call goes to the cloud only. At 30 001 ms it tries Nano again.
- `downloadable`: `getSession` calls `LanguageModel.create()` (`index.mjs:1273`) inside the call. The README says the Prompt API has no stall limit and no speed floor. So the call waits for whatever Chrome does: a download of about 4 GB (400 s in the nano-eval lane), or a refusal. Not run in this lane.

### The background download on a device where Nano answers

It still runs, and with the defaults the downloaded model does not serve.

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

The Nano row states a context of 4000 tokens. Only `longContext` (`src/pipeline/policy.ts:123`, 8000 tokens at `src/pipeline/constants.ts:10`) drops a row by context. A probe in this lane sent prompts of about 5000 and 7000 tokens with a cloud key: both tried `prompt-api/text` first. At about 9000 tokens Nano was dropped. Before this lane the floor kept Nano out with a cloud key, so this is new exposure. What Chrome does with a prompt over its quota was not run.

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
- The probe reads the built-in model as present from the `LanguageModel` global alone. With Nano above the floor, a Chrome page whose model is `unavailable` now tries Nano first on a call every 30 s and fails. A page whose model is `downloadable` can wait in its first call for a download of about 4 GB, with no stall limit. The fix is in `src/adapters/prompt-api.ts` or `src/probes/browser.ts` (ask `LanguageModel.availability()` and count only `available`), outside this lane. Default on silence: as today. Cost: an extra failed attempt every 30 s on such a page, and on a `downloadable` page a first call that can take minutes.
- Take a Chrome device with Nano, WebGPU and 16 GB or more. The default router downloads a WebLLM model (1032 or 2280 MB) there that does not serve. The fix is in `src/prep-targets.ts` (leave out a target that cannot rank first) or a change of the `localPreference` default. Default on silence: the download stays. Cost: a download of up to 2.3 GB per such user that brings nothing until Nano fails.
- Prompts between 4000 and 8000 tokens go to Nano first, though its row states 4000. Default on silence: as today. Cost: if Chrome refuses the prompt, each such call has a failed attempt, and Nano goes into a cooldown of 30 s.
- The 2B row and the load spike (see "The 2B row"). Default on silence: 4324 stays. Cost: if the gate must cover the load spike, 4324 understates the peak in most loads. A 16 GB device has 8192 MB, so the gate still passes there.
- `src/schemas.ts:175` says "A cached Phi-4-mini (quality ~0.5) wins over Nano (quality 0.4)" under `localPreference: 'quality'`. With Nano at 0.67, Phi-4-mini loses. The file is outside this lane's list. Default on silence: the comment stays wrong.
- Edge has the `LanguageModel` global too, with Phi Silica. Nothing in the router separates it from Gemini Nano, so it gets the row and the number 0.67. The eval measured Gemini Nano only. Default on silence: Edge serves with the built-in model at 0.67. Cost: if Phi Silica scores below the floor, Edge users with a cloud key get weaker answers than the cloud gives.
- `AGENTS.md` does not exist in the lane. `CLAUDE.md` names it. The lane changed `CLAUDE.md` only.

## Deviations from the brief

- The 0.8B row holds 2884, the highest sample, not about 2822, the value that the report gives at 4096 tokens. "The 0.8B number" says why. Default on silence: 2884 stays. Cost of a wrong default: none for routing, because both numbers fit 4096 MB and the row is below the floor.

- `docs/DESIGN.md` and `CHANGELOG.md` each said that every cloud row is `'estimated'` and that no row is `'tier'`. Both sentences were wrong from 2026-12-05 on. The lane fixed both sentences, because they describe the `qualitySource` of the row that this lane changed.
- `tests/nano-above-floor.test.ts` is a new file. The brief asked for the seam answers in the report. The test proves them on the real catalogs.

## Left undone

- The probe treats the `LanguageModel` global as an available model. -> dismissed: owed under ## Board changes owed (docs/lanes/ladder-nano.md)
- The background download on a device where Nano answers does not serve. -> dismissed: owed under ## Board changes owed (docs/lanes/ladder-nano.md)
- Prompts of 4000 to 8000 tokens go to Nano first. -> dismissed: owed under ## Board changes owed (docs/lanes/ladder-nano.md)
- The cast in `scripts/measure/nano-eval-calibrate.ts:166` fails `bun run ci`. -> dismissed: owed under ## Board changes owed (docs/lanes/ladder-nano.md)
- The stale comment at `src/schemas.ts:175`. -> dismissed: owed under ## Board changes owed (docs/lanes/ladder-nano.md)
- Whether the gate must cover the load spike of the 2B row. -> dismissed: owed under ## Board changes owed (docs/lanes/ladder-nano.md)
- Edge serves Phi Silica with the number of Gemini Nano. -> dismissed: owed under ## Board changes owed (docs/lanes/ladder-nano.md)

## Board changes owed

This lane writes no board row.

- `ai-router-8gu`: its description is out of date. It names peaks of 8894 and 12579 and a ladder proposal. The owner decided on 2026-12-09 that 8 GB devices stay on the cloud for 1.0. A Chrome device with Nano now answers on the device at any memory size. The row can close as decided, or keep a condition such as: the 2B row or the budget share changes.
- New row: the probe reads the `LanguageModel` global as an available model. Default: as today. Cost: see "Needs a human". Condition: a test in which `LanguageModel.availability()` answers `unavailable` and the router does not try `prompt-api/text`.
- New row: the background download runs on a device where Nano outranks every target. Default: the download stays. Cost: up to 2.3 GB per user for nothing. Condition: the 16 GB and 32 GB cases of `tests/nano-above-floor.test.ts` show no load with the default `localPreference`.
- New row: prompts between the context of the Nano row (4000) and `LONG_CONTEXT_TOKENS` (8000) go to Nano. Default: as today. Condition: a call of 5000 tokens with a cloud key does not try `prompt-api/text`.
- New row, or a fix before the merge: the cast in `scripts/measure/nano-eval-calibrate.ts:166`. Condition: `bun run lint:no-cast` exits 0.
- The stale comment at `src/schemas.ts:175` can go with the fix of the cast, in one small commit. Condition: `grep -n "Nano (quality 0.4)" src/schemas.ts` prints nothing.
- New row: the gate and the load spike of the 2B row. Default: 4324 stays. Condition: `human` (the owner decides whether `peakMemoryMB` covers the load spike).
- New row: Edge and Phi Silica share the Nano row. Default: 0.67 for both. Condition: `human`, or an eval of Phi Silica as `docs/lanes/nano-eval.md` ran for Nano.
- `ai-router-6u7` (growth across calls) needs no change. `docs/LADDER.md` now names it.

## The browser sweep

`bash scripts/e2e-full.sh` ran once on the clean tree at `e22536d`: 6 passed, 0 failed, 8 skipped. The stamp names `e22536d`. The baseline allows 0 failures. The 8 skipped specs download a model and run only on request. The 6 that ran are the smoke specs, and none of them sends a call to the Prompt API.

So no browser ran the new behavior. No Chrome with Gemini Nano `available` ran the default configuration with a cloud key in this lane. The answer about the first call rests on `tests/nano-above-floor.test.ts`. It runs the real catalogs and the real ranking under bun, with the `promptApi` flag set by hand.

The commits after `e22536d` change `tests/nano-above-floor.test.ts` and the docs only. Neither is in `scripts/lib/browser-reach.mjs`, so the stamp stays valid.
