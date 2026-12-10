# Lane handover: the main case in a real browser

The main case of 1.0: the cloud answers the first call, a local model downloads in the background, and later calls are answered on the device. This lane ran it in Google Chrome with a real cloud provider and a real model download, on 2026-12-10.

## The setup

| Item | Value |
|---|---|
| Machine | Apple Silicon Mac, 32 GB |
| Browser | Google Chrome 158.0.8127.108, driven by Playwright 1.59.1 (`channel: 'chrome'`) |
| Driver | `scripts/handover/run.ts` and its page `scripts/handover/page.ts` |
| Origin | `http://localhost:3242`, a secure context |
| Cloud provider | `groq`, through a proxy of the driver (pattern C of `docs/DEPLOYMENT.md`) |
| Profile | A new user data directory for each run. For the cases with the built-in model, an APFS clone (`cp -c`) of a profile that holds Gemini Nano. |

The cloud provider: three providers in the catalogs have a row with the cost tier `free` and a key in the env file: `groq`, `cerebras` and `openrouter`. The tie has no cheaper member. The lane chose `groq`, because its row at the default `costCeiling` is `free` and Groq answers fast.

The key: the driver starts one Bun server for the page, its bundle and a proxy route `/proxy/groq/`. The server reads the key from the env file at run time. The page gets a session token of the form `handover-session-<uuid>` and the `baseURL` of the proxy. The proxy refuses any other token, and it puts the key into the request to Groq. The key is never printed, logged, or written to a file.

## The probe (before any call)

`probeBrowser({ local })` in this Chrome, with no cloud call:

| Field | Headless, new profile | Headless, clone of the Nano profile |
|---|---|---|
| `navigator.deviceMemory` | 32 | 32 |
| `device.memoryGB` / `tabBudgetMB` | 32 / 16384 | 32 / 16384 |
| `device.gpuMaxBuffer` | 4294967292 (4 GiB) | same |
| brand list | `Chromium`, `Not.A/Brand`, `Google Chrome` | same |
| `device.browserBrand` | `chrome` | `chrome` |
| `LanguageModel.availability()` | `downloadable` | `available` (see the note below) |
| `promptApi` | false | true |
| `cachedModels` | none | none |
| `storage.estimate()` | usage 0, quota 10240 MB | usage 0, quota 10240 MB |

The `LanguageModel.availability()` row came from the first two `probe` runs. The tracked page does not reproduce it: a `probe` run at the head read `null` (see "Board changes owed").

Three facts from the probe:

- Chrome 158 reports `navigator.deviceMemory` as 32 on this machine. The brief says that Chrome reports at most 8. That was true of older Chrome versions, which capped the value at 8. Chrome 158 does not cap it at 8 here.
- Headless Chrome 158 names `Google Chrome` in its brand list, though its user agent says `HeadlessChrome`. The probe reads the brand list first, so headless Chrome reads as Google Chrome. `docs/lanes/ladder-nano.md` says that headless Chrome does not read as Chrome: that holds for the user-agent fallback only.
- The GPU buffer limit is 4 GiB. `webllm/Qwen3.5-9B-q4f16_1-MLC` states `vramMB` 6433, so it is not a download target. `webllm/Qwen3.5-4B-q4f16_1-MLC` (`vramMB` 3868, `peakMemoryMB` 9534, budget 16384) is.

## The expectations, written before the runs

From the code (`pickPrepTargets` in `src/prep-targets.ts`, `wrapWithPrepTrigger` in `src/prep-trigger.ts`) and the probe above:

1. `cloud-first` (built-in model off, `promptApi: false`): `control.current` names a Groq row at the start. Call 1 is answered by `groq/openai/gpt-oss-120b`, the best cloud row at the default `costCeiling: 'standard'`. At call 1 `prep-deferred` fires with the target `webllm/Qwen3.5-4B-q4f16_1-MLC`, reason `sequential`. When the stream of call 1 closes, the download starts, and `control.status` reads `preparing`. If the download still runs after 60 seconds, `prep-slow` fires. About 2.3 GB downloads. Then `upgrade` fires (`groq/openai/gpt-oss-120b -> webllm/Qwen3.5-4B-q4f16_1-MLC`), `control.current` names the 4B model, and call 2 is answered by it.
2. `nano` (built-in model on, defaults): `control.current` names `prompt-api/text` at the start. Calls 1 and 2 are answered by it. No `prep-deferred`, no download, no `upgrade`. The brief expected a download above Nano. The docs and the code say otherwise: with the default `localPreference: 'latency'`, the built-in model is tier 0 and ranks above every cached WebLLM model, so there is no target. That is an owner decision of 2026-12-10 (`docs/lanes/ladder-nano.md`), so the lane does not change it.
3. `nano-quality` (built-in model on, `localPreference: 'quality'`): `prompt-api/text` answers call 1. `prep-deferred` names `webllm/Qwen3.5-4B-q4f16_1-MLC` (0.79, above 0.67), and the download runs. Then `upgrade` fires (`prompt-api/text -> webllm/Qwen3.5-4B-q4f16_1-MLC`), and the 4B model answers call 2.
4. `small-device` (built-in model off, `memoryGB: 8` and the budget the probe derives from it, 4096 MB): no WebLLM row at or above the floor fits 4096 MB, so there is no target. Calls 1 and 2 by the cloud, no `prep-deferred`, no download.

The memory of a device with more than 8 GB: the router reads `navigator.deviceMemory` only (`getNavigatorMemoryGB` in `src/dom-glue/index.ts`), and derives `tabBudgetMB` from it (`classifyTabBudgetMB` in `src/probes/device.ts`). Case 4 sets both fields, because the gate reads `tabBudgetMB` first: a snapshot with only `memoryGB: 8` keeps the budget of 16384 MB and still downloads the 4B model.

## What each run showed

All runs: Chrome 158.0.8127.108, headless, port 3242, each under `scripts/e2e-lease.sh`. The times come from the page (`performance.now()` from `setup`). "First text" is the time from the call to its first chunk of text. The model of a call is the `id` of its `attempt` event with `ok: true`. The full reports are one JSON line per run, in `scripts/handover/runs-2026-12-10.jsonl`: the two probes and the four cases, in the order of the runs, then the four runs of the review fixes (see "Review fixes"). The file holds no key.

Every run of the first six printed the same two lines on the console at the start. The runs of the review fixes printed them too:

- `Failed to load resource: ... 404`: the page has no `/favicon.ico`.
- `No output language was specified in a LanguageModel API request ...`: Chrome warns on a `LanguageModel.availability()` call with no `expectedOutputs`. The router asks with `{}` (`getBuiltInModelState` in `src/dom-glue/index.ts`). The tracked driver page makes no `availability()` call of its own (see "Review fixes"), and the warning still printed in every run. So the warning came from a call of the library.

### Case 3: `small-device` (8 GB, no built-in model)

Verdict: as expected. 4 of 4 checks passed.

| Step | Value |
|---|---|
| Snapshot | `memoryGB` 8, `tabBudgetMB` 4096, `promptApi` false, no cached model |
| `control.current` at the start | `groq/openai/gpt-oss-120b` |
| Call 1 | `groq/openai/gpt-oss-120b`, first text 499 ms, total 545 ms |
| The next 30 s | no `prep-deferred`, no `upgrade`, status `ready`, storage usage 0 |
| Call 2 | `groq/openai/gpt-oss-120b`, first text 518 ms, total 573 ms |
| Proxy | 2 requests, both 200 |

### Case 1: `cloud-first` (32 GB, no built-in model)

Verdict: as expected. 5 of 5 checks passed.

| Time | Event |
|---|---|
| 12 ms | `control.current`: `groq/openai/gpt-oss-120b`. Status `ready`. |
| 40 ms | Call 1 starts. `prep-deferred`: target `webllm/Qwen3.5-4B-q4f16_1-MLC`, reason `sequential`. |
| 215 ms | `attempt`: `groq/openai/gpt-oss-120b`, ok |
| 328 ms | The stream closes. Status `preparing`, progress 0. |
| 331 ms | Call 1 ends: first text 239 ms, total 296 ms. |
| 8.8 s to 40.3 s | Progress 0.11, 0.21, 0.36, 0.41, 0.51, 0.61, 0.71, 0.81, 0.91 |
| 55.2 s | Progress 1. `control.current`: `webllm/Qwen3.5-4B-q4f16_1-MLC`, `local: true`, `belowFloor: false`. `upgrade`: `groq/openai/gpt-oss-120b -> webllm/Qwen3.5-4B-q4f16_1-MLC`. Status `ready`. Progress `null`. |
| 55.3 s | Call 2: `webllm/Qwen3.5-4B-q4f16_1-MLC`, first text 512 ms, total 2221 ms. |

The download: 2277 MB by `storage.estimate()` (usage 0 before, 2387129088 bytes after), in 54.9 s from the end of call 1 to `upgrade`. The fetch of the weights took about 40 s. The last 15 s, from progress 0.91 to 1, were the load on the GPU and the warm-up generation. `prep-slow` did not fire, because the download ended before 60 s. The proxy saw one request (200): the WebLLM call does not go to the cloud.

About two seconds before `upgrade`, the profile held 4.8 GB: 2.2 GB in `Service Worker` (the Cache Storage of WebLLM), 1.9 GB in `blob_storage`, and 0.7 GB in the HTTP cache. The lane did not measure the profile after the load, so it does not know whether `blob_storage` is freed. The quota of the origin rose from 10240 MB to 12517 MB.

Call 2 answered: `Running a model on the device reduces latency and improves data privacy by eliminating the need to send sensitive data to the cloud for inference.` It has no thinking text.

### Case 2: `nano` (32 GB, built-in model on, defaults)

Verdict: as the docs say. 4 of 4 checks passed. The brief expected a download above Nano, which the docs rule out with the default `localPreference: 'latency'`. The `nano-quality` run shows that download.

| Step | Value |
|---|---|
| Profile | An APFS clone of a profile that holds Gemini Nano. `availability()` answered `available`. No cached model for this origin, storage usage 0. |
| `control.current` at the start | `prompt-api/text`, `local: true` |
| Call 1 | `prompt-api/text`, first text 21310 ms, total 22177 ms |
| The next 30 s | no `prep-deferred`, no `upgrade`, status `ready`, storage usage 0 |
| Call 2 | `prompt-api/text`, first text 1462 ms, total 3133 ms |
| Proxy | no request |

Console, beside the two lines above: Chrome's note `This page uses Chrome's Built-In AI features (LanguageModel)!`, and for each call `AI SDK Warning (ai-router / router): The feature "maxOutputTokens" is not supported. maxOutputTokens is not supported by Prompt API`. The page asked for 200 output tokens. Both answers of Nano end with four newlines.

### Case 2 with `localPreference: 'quality'` (`nano-quality`)

Verdict: as expected. 5 of 5 checks passed.

| Time | Event |
|---|---|
| 4 ms | `control.current`: `prompt-api/text` |
| 16 ms | Call 1 starts. `prep-deferred`: target `webllm/Qwen3.5-4B-q4f16_1-MLC`, reason `sequential`. |
| 15.9 s | `attempt`: `prompt-api/text`, ok |
| 17.0 s | Call 1 ends: first text 15877 ms, total 16975 ms. Status `preparing`. |
| 25.3 s to 47.6 s | Progress 0.11 to 0.91 |
| 62.1 s | Progress 1. `control.current`: `webllm/Qwen3.5-4B-q4f16_1-MLC`. `upgrade`: `prompt-api/text -> webllm/Qwen3.5-4B-q4f16_1-MLC`. Status `ready`. |
| 62.1 s | Call 2: `webllm/Qwen3.5-4B-q4f16_1-MLC`, first text 474 ms, total 4904 ms. |

The download: 2277 MB, 45.1 s from the end of call 1 to `upgrade`. The proxy saw no request.

Call 2 did not keep to one sentence. The 4B model added a note in parentheses with a second sentence.

### What a device with more than 8 GB reports

The router reads the memory of the device from `navigator.deviceMemory` only. Chrome 158 on this Mac reports 32, and the probe turns that into a budget of 16384 MB. So a real 32 GB device in Chrome 158 reports 32. The lane did not run a 16 GB machine. If Chrome reports the real value there, the same code path reads 16 and gives a budget of 8192 MB. Older Chrome versions capped `deviceMemory` at 8. In such a Chrome, every device reads as 8 GB, the budget is 4096 MB, and no WebLLM model downloads.

## The verdicts

| Case | Expected | Seen |
|---|---|---|
| 1, `cloud-first` | cloud, download of the 4B model, `upgrade`, device | Same. `upgrade` after 55 s, 2277 MB. |
| 2, `nano` | Nano for both calls, no download | Same. The first call waited 21 s for its first text. |
| 2, `nano-quality` | Nano, download of the 4B model, `upgrade`, 4B | Same. `upgrade` after 45 s, 2277 MB. |
| 3, `small-device` | cloud for both calls, no download | Same. |

No case failed, so the lane made no change in `src/`.

## What changed

- `scripts/handover/run.ts` and `scripts/handover/page.ts`: the repeatable check. It skips unless `HANDOVER_E2E=1` and the key are set. The case `probe` needs no key. It is not a `*.pwtest.ts` file, so the sweep does not run it, and no `package.json` script runs it.
- `docs/DEPLOYMENT.md`: two lines said that a typical browser downloads no local model with a cloud key. The runs show a download on a device that reports 32 GB. The lines now name the devices that download. A new line gives the disk use of a download. A new section says how to run the check.
- `README.md`: the times of the first call of Nano and of the `upgrade`, from these runs.

## Verification

- The skip path, in three runs. Run 1 had no `HANDOVER_E2E`. Run 2 had `HANDOVER_E2E=1` and no `HANDOVER_ENV_FILE`. Run 3 had an env file with no `GROQ_API_KEY`. Each run printed `handover: skipped: <reason>` and exited 0. No run made a profile.
- The cleanup of the bundle directory: one `probe` run after the change left no new `handover-*` directory in the temp directory.
- The key: a search for the value of the key in the run log, the scratch files and the commits of the lane found it nowhere.
- `bun run ci` at `09b3902`: 1973 pass, 0 fail, of 1973 tests across 99 files. Lint, type checks and the build passed.
- `bash scripts/e2e-full.sh` with `E2E_PORT=3242`: 14 passed, 0 failed, 8 skipped, of 22. The 8 skipped specs download a model and run only on request.
- `bun run gates` at `725ab79`: of 23 rows, 15 ok, 4 skip, 1 fail. The failed row is `mutation-score`, a stale baseline (see "Board changes owed"). The run stopped there, so `type-check`, `test` and `build` did not run as gate rows. `bun run ci` ran all three. No gate stamp was written.

## Seen, and not changed

- The cold first call of the built-in model. In two runs, the first call after Chrome started waited 21.3 s and 15.9 s for its first text. The cloud answered in 0.3 s. With the defaults, Chrome with Nano gives call 1 to Nano. The docs promise that Nano answers the first call, and it does. They did not say how long it takes. Whether the router keeps call 1 on Nano is a product decision, so it is a board row below.
- `examples/local-first.ts:39` and `examples/prep-policies.ts:28` say that a typical browser has no download target with a cloud key. That is the claim that this lane corrected in `docs/DEPLOYMENT.md`. The two files are outside the files that this lane can change.
- `docs/lanes/ladder-nano.md:360` says that headless Chrome does not read as Chrome. That holds for the user-agent fallback only. Headless Chrome 158 names `Google Chrome` in its brand list, and the probe reads the list first.
- `AGENTS.md` is not in the lane worktree, though `CLAUDE.md` names it first. It is gitignored on purpose (commit `ee744aa`), and the main checkout holds it. `scripts/lane.sh list` shows this lane as `(main)` with no port. The lane used port 3242, from the dispatch.

## Left undone

The first five items and the item on `probe.languageModel` are rows under "Board changes owed". The first and the third are also items under "Seen, and not changed". The next three are the other items of that section. The last two come from the runs of the review fixes.

- The first call of the built-in model waits 16 to 21 s in a newly started Chrome. -> dismissed: owed under ## Board changes owed (docs/lanes/handover.md)
- Chrome 158 warns `No output language was specified` on each page of the runs. -> dismissed: owed under ## Board changes owed (docs/lanes/handover.md)
- `examples/local-first.ts:39` and `examples/prep-policies.ts:28` say that a typical browser has no download target with a cloud key. -> dismissed: owed under ## Board changes owed (docs/lanes/handover.md)
- The router does not read the free disk or the quota before a download. -> dismissed: owed under ## Board changes owed (docs/lanes/handover.md)
- The `mutation-score` gate fails on main with a baseline from `717cc4b`. -> dismissed: owed under ## Board changes owed (docs/lanes/handover.md)
- `docs/lanes/ladder-nano.md:360` says that headless Chrome does not read as Chrome. -> dismissed: the sentence is under the heading of the user-agent fallback and is true for it; the header of scripts/handover/run.ts now says that headless Chrome 158 reads as Google Chrome through its brand list
- `AGENTS.md` is not in the lane worktree, though `CLAUDE.md` names it first. -> dismissed: AGENTS.md is gitignored on purpose since commit ee744aa, and the main checkout holds it; a new worktree does not get it
- `scripts/lane.sh list` shows this lane as `(main)` with no port. -> dismissed: the dispatch named port 3242, and every run of this lane used that port, so the listing changed no result
- `probe.languageModel` in the driver report reads `null` in every run except the first two `probe` runs, also in `nano`, where the router's snapshot has `promptApi: true`. -> dismissed: owed under ## Board changes owed (docs/lanes/handover.md)
- Chrome 158 warned `The model was available but there was not an execution config available for the feature` twice in the first `cloud-first` run of the review fixes, and in no other run. -> dismissed: that case turns the built-in model off with `promptApi: false`, all five checks passed, and one run is not enough to name a cause; the run log holds the console lines

## Board changes owed

This lane writes no board row.

- New row: the first call of the built-in model waits 16 to 21 s in a newly started Chrome, while the cloud answers in 0.3 s. Default: as today, Nano answers call 1. Cost: a user of Chrome with Nano waits about 20 s for the first answer on each start of Chrome. Condition: `human` (the owner decides whether call 1 goes to the cloud while the session of the built-in model is cold).
- New row: Chrome 158 warns `No output language was specified` on each page of the runs. The router asks `LanguageModel.availability()` with `{}`. The tracked driver page makes no such call of its own, and the warning still printed, so the call of the library caused it. Default: as today. Cost: one console warning per page in Chrome 158. Condition: a page that calls only `probeBrowser({ local: [promptApi] })` in Chrome 158 prints no `No output language was specified` warning.
- New row: `examples/local-first.ts:39` and `examples/prep-policies.ts:28` say that a typical browser has no download target with a cloud key. Default: as today. Condition: `grep -n "typical browser has no" examples/` prints nothing.
- New row: during the load of the 4B model (2277 MB), the profile held 4.8 GB. The router does not read the free disk or the quota before a download. Default: as today. A download that fails fires `prep-error`, but no run here filled a disk, so that path was not seen. Cost: on a nearly full disk a download can fail after it fetched gigabytes. Condition: `human` (the owner decides whether the target gate reads `navigator.storage.estimate()`).
- New row: the `mutation-score` gate fails on main. Its baseline is from `717cc4b`, and 16 files in `src/` changed between `717cc4b` and `0c3598f`. This lane changed none of them. Default: the gate stays red, and `bun run gates` writes no stamp, so a push needs `--no-verify`. Condition: `node scripts/check-mutation.mjs` exits 0 on main.
- New row: the driver page reads `probe.languageModel` through `v.looseObject({ LanguageModel: v.looseObject(...) })`. `LanguageModel` is a class, so its `typeof` is `function`, and valibot's `looseObject` accepts only `typeof input === "object"`. The parse fails, and the field reads `null`. A `probe` run at `6d6cf29` read `null`. The two first `probe` runs read `downloadable` and `available`, so the tracked page does not reproduce that row of the probe table. Default: as today. No check reads the field, and every check reads the router's snapshot, whose `promptApi` matched the profile in all ten runs. Cost: a reader of the run log sees `null` where Chrome has the global. Condition: a `probe` run of `scripts/handover/run.ts` in Chrome 158 reports `probe.languageModel` that is not `null`.

## Review fixes

A review of the branch at `d3a99dd` found eight items. Each fix is its own commit.

| Item | Fix | Commit |
|---|---|---|
| 1 | A `## Left undone` section gives each of the five owed rows and each item of "Seen, and not changed" a disposition. `node scripts/check-review-undone.mjs` read 54 items before and 62 after, with 0 undisposed. At the head, with the items of the review runs, it reads 64, with 0 undisposed. With one disposition removed, it reported `docs/lanes/handover.md:170 UNDISPOSED`. | `f266ae9` |
| 2 | The header of `run.ts` says that headless Chrome 158 names `Google Chrome` in its brand list. `HANDOVER_HEADED` matters only where the probe falls back to the user agent. | `9696c4c` |
| 3 | `docs/DEPLOYMENT.md`: `cloud-first` makes one cloud call and downloads about 2.3 GB. `small-device` makes two and downloads nothing. | `515db78` |
| 4 | `README.md` gives each time its conditions: the browser, the device, the provider, the proxy, and the number of runs. | `a2b2fa5`, `2ec0e71`, `1bcadc3` |
| 5 | The `HANDOVER_E2E` skip comes before the argument check. The header, `docs/DEPLOYMENT.md` and this report say that the case `probe` reads no key. | `d5cdd5e` |
| 6 | The page keeps the first `upgrade` or final `prep-error`. A later `waitForPrep` resolves with it at once. | `2dac052` |
| 7 | The page takes the budget of `small-device` from `classifyTabBudgetMB` in `src/probes/device.ts`, the function the probe uses. | `08ccf5a` |
| 8 | The `nano` case checks that no `upgrade` fires. | `61c8b39` |

The run of `cloud-first` asked for by the review does not execute item 7, because that case sets no memory. The `upgrade` of that run also fired after the driver called `waitForPrep`, so the run did not reach the new branch of item 6. Commit `628fde7` adds two checks: the download cases call `waitForPrep` a second time and expect the same outcome in less than 1 s, and `small-device` checks the `memoryGB` and `tabBudgetMB` of its snapshot.

### The runs

Four runs on 2026-12-10, each in headless Chrome 158.0.8127.108, port 3242 and a new profile. The three cases used Groq through the proxy. The first run waited for the e2e lease of the lane `nano-cold`. The next two shared one lease. The four reports are the last four lines of `scripts/handover/runs-2026-12-10.jsonl`.

| Run | Commit | Checks | Values |
|---|---|---|---|
| `cloud-first` | `f266ae9` | 5 of 5 passed | Call 1 `groq/openai/gpt-oss-120b`, first text 512 ms. `upgrade` to `webllm/Qwen3.5-4B-q4f16_1-MLC` 56.6 s after call 1 ended, 2277 MB. Call 2 on the device, first text 473 ms. |
| `cloud-first` | `628fde7` | 6 of 6 passed | Call 1 by Groq, first text 301 ms. `upgrade` 51.7 s after call 1 ended, 2277 MB. The second `waitForPrep` returned the same `upgrade` after 76 ms. Call 2 on the device, first text 496 ms. |
| `small-device` | `628fde7` | 5 of 5 passed | The snapshot held `memoryGB` 8 and `tabBudgetMB` 4096. Both calls by Groq, first text 452 ms and 569 ms. No `prep-deferred`, no `upgrade`, storage usage 0. |
| `probe` | `6d6cf29` | none (no checks) | No key read, no cloud call. `browserBrand: 'chrome'`, `deviceMemory` 32, `promptApi` false, `probe.languageModel` `null`. The console printed `No output language was specified`. |

The key: a search for the value of the key in the new reports, the outputs of the runs, and the diff from `main` to the head of the commit of this sentence found it nowhere. The four profiles are deleted.

No run executed the `upgrade` check of `nano` (item 8) or the second `waitForPrep` check of `nano-quality`. Both need a profile that holds Gemini Nano. They passed the lint and the type check only.

### The skip paths, at `1bcadc3`

| Run | Printed | Exit |
|---|---|---|
| No argument, no `HANDOVER_E2E` | `handover: skipped: HANDOVER_E2E=1 is not set` | 0 |
| `cloud-first`, no `HANDOVER_E2E` | `handover: skipped: HANDOVER_E2E=1 is not set` | 0 |
| `HANDOVER_E2E=1`, no `HANDOVER_ENV_FILE` | `handover: skipped: HANDOVER_ENV_FILE is not set` | 0 |
| `HANDOVER_E2E=1`, an env file that does not exist | `handover: skipped: HANDOVER_ENV_FILE does not exist: <path>` | 0 |
| `HANDOVER_E2E=1`, an env file with no `GROQ_API_KEY` | `handover: skipped: GROQ_API_KEY is not set in HANDOVER_ENV_FILE` | 0 |
| `HANDOVER_E2E=1`, no argument | the usage error. This is not a skip. | 1 |

No skip run made a profile.

### CI

`bun run ci` at `1bcadc3`: 1973 pass, 0 fail, of 1973 tests across 99 files. Lint, the type checks and the build passed. The commit of this section changes only this report.
