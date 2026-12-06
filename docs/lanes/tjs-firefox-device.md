# Lane tjs-firefox-device (board row ai-router-8k3)

A measurement lane. It changed no file under `src/`, no catalog and no test. This report is the only file it adds.

## The claim under test

The owner saw this in a Gecko browser on this Mac (Apple M1 Pro, 32 GB): `maxStorageBuffersPerShaderStage` is 9, `transformers-js/onnx-community/Qwen2.5-1.5B-Instruct` on `webgpu` never answers, and the same model answers on `wasm`.

## Short answer

- Observed: the adapter limit is 9 in Zen and in Playwright Firefox.
- Observed: Qwen2.5-1.5B on `webgpu` with the catalog dtype `uint8` loads and generates in Zen. The first token arrives after 79.6 s. After that it produces 0.07 tokens per second (one token every 13.8 s). It did not finish 60 tokens in 6 minutes. No error arrives. One `attempt ... ok=true` control event arrives with the first token, and nothing after it. The browser is almost idle the whole time.
- Observed: Qwen2.5-1.5B on `wasm` with the catalog dtype `q8` produces 0.26 tokens per second in Zen, 3.5 times the `webgpu` rate. The run did not complete, because something outside the run unloaded the page at 97 s.
- Observed: SmolLM2-360M answers on both devices. `webgpu` with `q4` gives 8.3 tokens per second. `wasm` with `uint8` gives 0.8 tokens per second.
- Observed: the two other builds of Qwen2.5-1.5B that the lane tried do not give a usable answer on `webgpu` in Zen. `q4` fails at session creation with `std::bad_alloc`. `q4f16` returned unreadable text in one run, and the page was hidden in that run.
- Inferred: the owner's "never answered" is a generation that is too slow to end, not a load that hangs. An answer of 500 tokens at this rate takes about 2 hours. The lane ran `doStream` only, so the match with "no event" for the owner's call is inferred.

## Browser and version

All numbers in the case table come from Zen, the owner's browser application.

- Application: `/Applications/Zen.app`, `Mozilla Zen 1.25.1b`, Gecko milestone 161.0.1, build 20261204042412.
- `navigator.userAgent` has the Firefox form with `rv:161.0` and `Firefox/161.0` and the platform `Macintosh, Intel Mac OS X 10.15`. The exact string is in `zen-probe.json`.
- Profile: a fresh profile directory that the lane created. The owner's profile was not used, read or changed.
- Preferences: the lane set only first-run, telemetry and update preferences. It did not set `dom.webgpu.enabled`. WebGPU is on by default in this Zen.
- Window: headed. No Playwright and no remote protocol. The page drives itself and posts its state to a local script.
- Page: the lane's built bundle `playwright-dist/ai-router.js`, served on port 3219. The page calls the library's real router: `aiRouter({ providers: { local: { transformersJs: true } }, pin: <model> }, { availability, prep: 'off' })`, then `model.doStream` with `maxOutputTokens: 60`.
- `crossOriginIsolated` is false on this page. `navigator.deviceMemory` is absent. `navigator.hardwareConcurrency` is 8.
- Libraries in the bundle: `@huggingface/transformers` 4.2.0, `@browser-ai/transformers-js` 3.0.5, `onnxruntime-web` 1.26.0-dev.20260416.

Playwright's own Firefox (build 1543, Firefox 155.0, a Nightly build) was tried first. It is not the owner's Zen. Its results are in the section "Earlier runs" below.

## Adapter values

| Value | Zen 1.25.1b (Gecko 161) | Playwright Firefox 155.0, headed |
| --- | --- | --- |
| `navigator.gpu` | present | present |
| `requestAdapter()` | an adapter | an adapter |
| `maxStorageBuffersPerShaderStage` | 9 | 9 |
| `maxComputeWorkgroupStorageSize` | 32768 | not recorded |
| `maxStorageBufferBindingSize` | 2147483644 | not recorded |
| `maxBufferSize` | 2147483644 | 2147483644 |
| `shader-f16` in `adapter.features` | yes | yes |
| `probeDevice().webllmGpuBlocked` | `maxStorageBuffersPerShaderStage`, required 10, actual 9 | the same |
| `probeDevice().memoryGB` and `tabBudgetMB` | 8 and 4096 | 8 and 4096 |

Playwright Firefox 155.0 headless returns no adapter. The console says "WebGPU is disabled by blocklist." The preference `gfx.webgpu.ignore-blocklist` did not change that.

The owner's reading of the limit (9), of `hasGPU: true`, of the 2048 MB maximum buffer and of the absent `deviceMemory` is confirmed.

## Cases

Each case is one browser launch and one page. The limit is 6 minutes from the first report of the page. The device is forced through the availability snapshot (`hasGPU` false for `wasm`). `tabBudgetMB` is set to 1000000 in every case. Each case starts with an empty web cache, so the first call includes the download.

`doStream` resolves at the first token. The load is therefore not a separate number. "Load s" is the cold first token time minus the warm first token time. "First token s" is cold, then warm.

| Model | Device | dtype | Download s | Load s | First token s | Tokens/s | Outcome |
| --- | --- | --- | --- | --- | --- | --- | --- |
| SmolLM2-360M-Instruct-ONNX | webgpu | q4 (catalog) | 6.5 | 9.5 | 10.0, then 0.5 | 8.3, then 5.6 | answered, 44 and 6 tokens, cold call 15.2 s in total |
| SmolLM2-360M-Instruct-ONNX | wasm | uint8 (catalog) | 6.8 | 12.7 | 20.8, then 8.1 | 0.80, then 0.51 | answered, 52 and 39 tokens, cold call 84.5 s in total |
| Qwen2.5-1.5B-Instruct | webgpu | uint8 (catalog) | 23.1 | no warm call | 79.6 | 0.07 | no finish in 360 s, 21 tokens at the limit, no error, one `attempt ok=true` event at the first token |
| Qwen2.5-1.5B-Instruct | wasm | q8 (catalog) | 22.0 | no warm call | 57.5 | 0.26 | 10 tokens, then the page was unloaded at 97.4 s by something outside the run |
| Qwen2.5-1.5B-Instruct | webgpu | q4 (variation) | 25.2 | fails | none | none | error at 45.0 s: `RouterError: all-exhausted`, session creation fails with `ERROR_CODE: 6, ERROR_MESSAGE: std::bad_alloc` |
| Qwen2.5-1.5B-Instruct | webgpu | q4f16 (variation) | 17.5 | not valid | 69.4, then 31.9 | not valid | "answered" with unreadable text, the page was hidden from 3.3 s |

Notes on the rows:

- Rows 1, 2, 3 and 5 ran with the page visible from start to end and no unload event.
- Row 4 is the second attempt. The first attempt was unloaded 9.1 s after the start, before the download.
- Row 6 is the third attempt. The first two were hidden and unloaded before the session existed. In the third the page was hidden from 3.3 s, so its times are not valid. Its text is valid as an observation: one text part of 61 characters such as `'Ex"'(#)./*+(/'(4&/!0"44*2!+!/` for the first prompt, and `Please'4-/,02)("'2$--+,4)0*%!` for the second.
- Rows 5 and 6 bypass the catalog. The lane served a copy of the bundle in which the `webgpu` dtype of the Qwen row is replaced. The copy is in the scratchpad, not in the repository. The router path is otherwise the same.
- The Hugging Face repository ships these single-file builds for Qwen2.5-1.5B: `bnb4`, `int8`, `q4`, `q4f16`, `quantized`, `uint8`. `fp16` and the full model use an external data file of 3.1 GB and 6.2 GB.

## Where the webgpu stall sits

It sits in generation. It is not in the download, and it is not in session creation.

Observed in the undisturbed Zen run of Qwen2.5-1.5B, `webgpu`, `uint8` (`zen-qwen-webgpu.json`):

- Download: the resource entry of `model_uint8.onnx` (1.58 GB) ends at 23.1 s.
- Session: `requestDevice` at 40.1 s, the first `createBuffer` at 45.0 s, 43 shader modules and 43 compute pipelines, all resolved. No `uncapturederror`, no error scope error, no device loss.
- Generation: the `attempt ... ok=true` control event and the first token arrive at 79.6 s. Tokens then arrive every 13.8 s on average (21 tokens between 79.7 s and 355.3 s).
- The text is readable English. It begins "To provide an accurate explanation, I need more context".
- GPU calls: `GPUBuffer.mapAsync` is called 3086 times and resolves 3085 times in the run. That is 9.8 calls per second during generation and about 136 calls per token.
- CPU, sampled with `ps` every 3 s for the processes of this browser only: the content process of the page averages 3.5 percent (maximum 9.2). The GPU process averages 3.0 percent. The parent process is at 0.1 percent. The browser is idle, not busy.
- Main thread: a 100 ms timer in the page never ran more than 167 ms late during generation. The page stays responsive.
- Console and page errors: none.

Observed for comparison, SmolLM2-360M, `webgpu`, `q4` (`zen-smol-webgpu.json`): 66 `mapAsync` calls for 50 tokens, which is 1.3 calls per token, and 8.3 tokens per second. The count rises from 4 to 44 in 4 s of generation, which is 10 calls per second. The GPU process is at about 40 percent.

Observed for the Qwen `q4f16` build: 121 `mapAsync` calls for the two calls together.

Inferred from these numbers:

- The `uint8` build reads data back from the GPU about 136 times per token. The `q4` build of SmolLM2 does it about once per token.
- One read back with the work around it takes about 0.1 s in this browser. The rate is about 10 per second in both models, for a small graph and for a large one. For Qwen the CPU and the GPU process are idle at that rate. 136 read backs at 0.1 s each is the 13.8 s per token.
- The likely cause: part of the `uint8` graph does not run on the WebGPU provider. Each layer then moves tensors between the GPU and the CPU. The lane did not read the node assignment of the session. This cause is not observed.
- The wait is on read backs, which is why nothing is busy and nothing fails.
- With `doGenerate` the caller gets the text only at the last token. At 13.8 s per token an answer of 500 tokens takes about 1 hour 55 minutes. That fits "hours, no error". The lane did not run `doGenerate`, so it did not observe which events that call gives and when.

## What the two variations show

1. Qwen `webgpu` with `q4` (1.79 GB): session creation fails at 45.0 s with `std::bad_alloc`. The router reports `all-exhausted (1 attempts)`. This is a clear error, and the peak memory of the content process is 5607 MB.
2. Qwen `webgpu` with `q4f16` (1.22 GB): the session loads and the call ends, and the text is unreadable. `shader-f16` is present on the adapter. This is one run, with the page hidden.

The base cases add one comparison. SmolLM2 with `q4` runs well on `webgpu` in this browser, so WebGPU itself works. The slow path follows the `uint8` build of Qwen.

A Worker was not tried. The builds `bnb4` and `int8` were not tried on `webgpu`.

## What wasm does to the page

Observed: with no Worker, `wasm` runs on the main thread of the page. In the Qwen `wasm` run a 100 ms timer of the page ran 48 s late. In the SmolLM2 `wasm` run the page sent no state report for 147 s, between 24 s and the end of the run. The per-token beacons still arrived. A page that uses `wasm` this way does not respond to the user during generation.

## What the unmodified snapshot does

Observed: `probeDevice()` in Zen gives `memoryGB: 8` and `tabBudgetMB: 4096`, because `deviceMemory` is absent. The Qwen row has `peakMemoryMB` 4529. With the unmodified snapshot and the model pinned, `control.current` for the Qwen row has `degraded: true`. For the SmolLM2 row it has `degraded: false`. The lane did not run a call with the unmodified snapshot.

## Disturbances during the session

These are observed facts about the machine, and they limit what the numbers mean.

- The disk filled up during the first Zen batch (124 MB free of 460 GB). The lane's own browser profiles held 4.8 GB of model files at that moment. The lane deleted its profiles. Later the free space was 59 GB, which the lane did not cause.
- The session scratchpad was emptied by something outside the lane while a case ran. All raw files of the first runs were lost. The lane wrote its scripts again and ran every Zen case again.
- Before the lane added lifecycle beacons, three Zen launches on fresh profiles lost their page 4 s, 19 s and 61 s after the start. Two of those browsers then exited without a signal from the lane. Their files were overwritten by the later runs.
- With the beacons, 6 of 11 Zen launches had the page hidden or unloaded during the run. The page reported `visibilitychange hidden`, `beforeunload` and `pagehide` through `sendBeacon`. In one launch Zen printed "Window move completed without beginning". No other Zen instance was running on the machine.
- A hidden page ran its timers at one per second or slower. One hidden SmolLM2 `wasm` run produced 6 tokens in 4 minutes. The lane deleted the file of that run before the second attempt.
- Inferred: a person or another tool acted on the lane's browser window. The lane did not observe who.
- A disturbed case ran again. The table marks the rows that are not from an undisturbed run.

## Earlier runs, raw files lost

The lane read these numbers from its own summaries before the scratchpad was emptied. No file backs them now. Free disk space was not recorded for them.

Playwright Firefox 155.0 (build 1543), headed, through the same router calls:

| Model | Device | dtype | First token s | Tokens/s | Outcome |
| --- | --- | --- | --- | --- | --- |
| SmolLM2-360M | wasm | uint8 | 31.3, then 3.5 | 0.74, then 1.6 | answered |
| SmolLM2-360M | webgpu | q4 | 10.7, then 0.8 | 6.8, then 6.1 | answered, files from the cache |
| SmolLM2-360M | webgpu | q4 | 17.8, then 0.6 | 6.0, then 5.5 | answered, fresh profile |
| SmolLM2-360M | webgpu | q4 | none | none | the page target was lost about 30 s after the start, once, with no crash file |
| Qwen2.5-1.5B | webgpu | uint8 | none | none | the download failed at 97.5 s with `NS_ERROR_NET_PARTIAL_TRANSFER`, then `RouterError: all-exhausted` at 142.6 s |
| Qwen2.5-1.5B | wasm | q8 | none | none | the page closed at 26 s, during the download |

Inferred: Playwright Firefox does not get through a 1.58 GB download on this machine. Its parent process grew past 2 GB during the download. Both devices failed in the same phase, so this says nothing about `webgpu` against `wasm`.

The first Zen batch, before the disk filled up:

- SmolLM2 `webgpu`: first token 14.3 s, 8.2 tokens per second. This agrees with the table.
- SmolLM2 `wasm`: first token 11.5 s, 3.4 tokens per second, content process at about 100 percent CPU. The later run in the table gives 0.8 tokens per second with the content process at 28 percent. Other agents used the machine at the same time. The `wasm` rate on this machine is not stable between runs.
- Qwen `webgpu` `uint8`: first token 83.7 s, 7 tokens by 152.9 s, 1093 `mapAsync` calls, content process at 2 to 5 percent CPU. Then the content process was gone at about 164 s. This agrees with the table.
- Qwen `wasm` `q8`: no finish in 360 s. The download ended at 22.2 s. The last state report of the page came at 71.8 s and showed no token. The content process was at 20 to 100 percent CPU until the limit. That run had no per-token beacons, so the number of tokens is not known.

## Not measured

A complete Qwen2.5-1.5B answer on `wasm` was not measured. The best run gave a first token at 57.5 s and 10 tokens at 0.26 tokens per second before the page was unloaded. The owner's statement that `wasm` answers is supported by that rate and is not confirmed to the last token. At that rate 60 tokens need about 4 minutes after the first token.

`doGenerate` was not run. The events and their times for a call that does not stream were not measured.

Valid times for the `q4f16` build on `webgpu` were not measured, because the page was hidden in the only run that reached generation. Whether its unreadable text repeats with a visible page was not measured.

The node assignment of the ONNX session was not read, so the cause of the 136 read backs per token is inferred and not observed.

No run used a Worker. No run used a page with cross-origin isolation, so `wasm` ran without threads. The owner's application was not run, and it is not known whether it uses a Worker or cross-origin isolation.

Stock Firefox was not measured, because none is installed. Chrome was not measured, as instructed. Whether the same `uint8` build is also slow on `webgpu` outside Gecko is therefore not known.

Playwright Firefox was not run again after the scratchpad was emptied, so its numbers have no raw file. Its values of `maxComputeWorkgroupStorageSize` and `maxStorageBufferBindingSize` were not recorded.

The cause of the lost pages (content process gone, page unloaded, page hidden) was not found. No crash file was written in any of those runs.

## Raw result files

Directory: `/private/tmp/claude-501/-Users-wporoslo-my-dev-apps-smart-llm/6214b2b7-7a18-4b41-94ad-c6c63d0d720f/scratchpad/tjs-firefox/`

The result files are in its subdirectory `results`. The scripts and `bundles` are at its top level.

- `zen-probe.json`: adapter limits and features in Zen.
- `zen-smol-webgpu.json`, `zen-smol-wasm.json`, `zen-qwen-webgpu.json`: table rows 1 to 3.
- `zen-qwen-wasm-retry.json`: table row 4. `zen-qwen-wasm.json` is the first attempt.
- `zen-qwen-webgpu-q4.json`: table row 5.
- `zen-qwen-webgpu-q4f16-try3.json`: table row 6. `zen-qwen-webgpu-q4f16.json` and `zen-qwen-webgpu-q4f16-retry.json` are the two disturbed attempts.
- `*.summary.txt`: one line of summary for each case.
- `zen-case.mjs`, `run-zen.sh`, `batch.sh`, `sum.py`: the scripts. `bundles/`: the two bundle copies with a changed dtype.

Each JSON holds the page state, the beacon of each token with its time, and the counts and times of the WebGPU calls. It also holds the `ps` samples of the browser processes every 3 s, the free disk space, the page lifecycle events and the stderr of the browser.

This directory is a session scratchpad. It was emptied once during this session, and it can be emptied again.

## Process notes

- Browser runs took the lease with `scripts/e2e-lease.sh with tjs-firefox-device`. The lease is free now.
- The lane stopped only processes that it started. No browser process of the lane is running. The lane's browser profiles are deleted.
- `playwright-dist/ai-router.js` was built from the lane's `src/` at `5e766c2`. It is ignored by git.
- No `bd` command, no push, no merge and no gate run.

## Chrome control run

Observed: the same Qwen2.5-1.5B row on `webgpu` with `uint8` answers at 1.8 tokens per second in Google Chrome. Zen gave 0.07. The count of `mapAsync` readbacks per token is the same in both browsers.

Browser: Google Chrome 158.0.8127.108, driven by Playwright with `channel: 'chrome'`, headless, with `--enable-unsafe-webgpu`, on the same Apple M1 Pro. Each case ran in a fresh profile, so the first call includes the download. The page, the router calls and the 60 token limit are the same as in the Zen cases. The limit per case was 5 minutes. Adapter in Chrome: `maxStorageBuffersPerShaderStage` 10, `maxBufferSize` 4294967292, `shader-f16` present. `probeDevice()` gives `memoryGB` 32 and `tabBudgetMB` 16384. Raw files are in `tjs-chrome/results/` of the session scratchpad.

| Case | Model | Device | dtype | Load and first token s (cold, warm) | Tokens/s (cold, warm) | Outcome | First 100 characters |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Qwen2.5-1.5B-Instruct | webgpu | uint8 (catalog) | 44.3, 3.4 | 1.79, 1.35 | answered, 54 and 45 tokens, finished with `stop`, cold call 74.0 s in total | `The color of the sky can vary depending on atmospheric conditions and weather patterns.` followed by `One reason that th` |
| 2 | Qwen2.5-1.5B-Instruct | wasm | q8 (catalog) | 59.7, 7.3 | 0.52, 0.39 | answered, 50 and 35 tokens | `The sky appears blue due to scattering of sunlight. When sunlight enters Earth's atmosphere and reac` |
| 3 | SmolLM2-360M-Instruct-ONNX | webgpu | q4 (catalog) | 11.8, 0.1 | 32.0, 30.4 | answered, 43 and 49 tokens | `The sky is blue because the Earth reflects sunlight in the direct path we see it from, whi` |
| 4 | not run | | | | | case 1 is above 1 token per second | |

Console errors: none in any case except one `404` for a resource that is not a model file, probably the favicon. No `uncapturederror`, no device loss, no `RouterError`.

Observed for case 1: `mapAsync` was called 13673 times for 99 generated tokens, which is 138 calls per token. Zen showed about 136 calls per token. The content process of the page used 98 to 323 percent CPU during generation, and Zen showed 3.5 percent. SmolLM2 on `webgpu` in Chrome produced 109 `mapAsync` calls for 92 tokens.

Inferred: the `uint8` build of Qwen2.5-1.5B has the same readback pattern in both browsers, so a part of its graph likely does not run on the WebGPU provider. Chrome runs each readback about 25 times faster than Zen, so Chrome stays usable at 1.8 tokens per second and Zen does not.

Answer: the slowness of case 1 is mostly specific to Gecko in its size, since Chrome runs the same row 25 times faster, but the row is also slow in Chrome, with 18 times fewer tokens per second than SmolLM2 and 138 readbacks per token, so the `uint8` dtype is a second cause.

Not measured: case 4 (`q4f16` and `q4` on `webgpu` in Chrome) was not run, because the rule for it needed a rate under 1 token per second. The `doGenerate` call was not run. Only one run per case was made, so the spread between runs is not known. Headed Chrome was not tried.

### Chrome control run, other builds of Qwen2.5-1.5B on webgpu

The repository `onnx-community/Qwen2.5-1.5B-Instruct` ships these files in `onnx/`: `model_bnb4` 1706 MB, `model_int8` 1579 MB, `model_q4` 1788 MB, `model_q4f16` 1222 MB, `model_quantized` 1579 MB, `model_uint8` 1579 MB, `model_fp16.onnx` with an external `model_fp16.onnx_data` of 3104 MB, and `model.onnx` with `model.onnx_data` of 6208 MB. The fp16 data file is over 2 GB, so fp16 was not run. Same Chrome 158, same harness, fresh profile per case, dtype replaced in a copy of the bundle. The browser does not report the transfer size of the model file (the value is 0), so the size column is the repository file size.

| Build | Files fetched MB | First token s (cold, warm) | Tokens/s (cold, warm) | `mapAsync` per token | Outcome | First 100 characters |
| --- | --- | --- | --- | --- | --- | --- |
| uint8 (catalog, case 1) | 1579 | 44.3, 3.4 | 1.79, 1.35 | 138 | readable | `The color of the sky can vary depending on atmospheric conditions and weather patterns.` |
| q4f16 | 1222 | 30.8, 0.8 | not valid, 2 tokens in each call | 30 (121 calls for 4 tokens) | unreadable, the calls end after 2 tokens | `.';\n1"!/F.00%34.,..--/43,).'3(/%!-#0'&-/!'#'&"'$%#,4%33#!.%1+.)` |
| q4 | 1788 | none | none | none | session creation fails with `std::bad_alloc`, `RouterError: all-exhausted`, device destroyed | none |

Console errors: only the same `404` as before. No `uncapturederror`.

Observed: the two other builds do what they did in Zen. `q4f16` gives unreadable text and `q4` fails at session creation, so the failure follows the build and not the browser. The `mapAsync` count per token of `q4f16` rests on 4 tokens and is not reliable.

Not measured: `bnb4`, `int8` and `quantized` on `webgpu`, fp16 with its external data file, and a repeat of any case.

## Implementation

The seam scan ran before task 1, at commit `a4f8420`. It found these surprises.

The file `AGENTS.md` is not in this worktree. Git untracked it in commit `ee744aa`. The five code rules were read from `CLAUDE.md` instead.

The adapter does not see the snapshot at build time. `pickTransformersDevice` has three callers: `buildTransformersSettings` (through `modelFor`), and `canLoad` (twice, through `tenantOf`). `modelFor` receives a `BuildContext` that holds only `hasGPU` and the Workers. `src/index.ts` builds that context in two places from `availability.device.hasGPU`: `prepBuildCtx` and `buildModelAndControl`. The browser engine reaches the adapter at build time only if those two places pass it on. That edit is outside the files that this lane may change.

The memory gate does not depend on the device. `fitsMemoryBudget` reads `peakMemoryMB`, which the catalog states for the larger build. Only the dtype and the Worker tenant key depend on the device.

The catalog schema is `CatalogJsonEntrySchemaImpl` in `src/adapters/catalog.ts`, with the hand-kept interface `CatalogJsonEntry`. The adapter reads `dtype` through `DTYPE_BY_SUFFIX`. The `BuildContext` type is in `src/adapters/types.ts`. `DeviceCapabilities` is in `src/probes/device.ts`.

`src/probes/device.ts` reads the user agent in `readNavigatorMemory`, `readTabBudgetMB` and `isSafari`. Tests in `tests/device-probe-env.test.ts` compare the whole capabilities object with `toStrictEqual`. A new engine field changes those expected objects wherever the test sets a known user agent.

`scripts/verify-local-catalogs.ts` parses rows with `CatalogJsonSchema`. It does not list row keys, so a new optional field cannot break it.

### What the lane changed

The lane added the catalog field `measuredTokensPerSecond`, the device field `browserEngine`, and the build context field `browserEngine`. `pickTransformersDevice(hasGPU, measured, engine)` is the one function that decides the device. `buildTransformersSettings` and the `canLoad` gate both call it. The tenant key and the dtype follow its answer.

The catalog holds the warm values of the measurements. SmolLM2-360M has Chrome `webgpu` 30.4 and Gecko `webgpu` 5.6 and `wasm` 0.51. Qwen2.5-1.5B has Chrome `webgpu` 1.35 and `wasm` 0.39, and Gecko `webgpu` 0.07 and `wasm` 0.26. The Gecko `wasm` value of Qwen is a cold value, because no warm call exists. SmolLM2 has no Chrome `wasm` cell, because nobody measured it.

The `typicalFirstTokenMs` of Qwen2.5-1.5B is now 3400. It is the warm first token time of the Chrome `webgpu` run, 3.4 s. The cold times are 44.3 s in Chrome and 79.6 s in Zen.

### Not done

The two places in `src/index.ts` that build a `BuildContext` do not pass `browserEngine` yet. They are `prepBuildCtx` and `buildModelAndControl`. This lane may not edit that file. Until each place adds `...(device.browserEngine !== undefined && { browserEngine: device.browserEngine })`, a model that the router builds gets no engine, and it loads on WebGPU as before. The availability gate already reads the engine from the snapshot. A browser run in Zen has not been done, because this lane ran no browser.

The existing expectations of `tests/device-probe-env.test.ts` now include `browserEngine` where the test sets a known user agent.

## Zen second run

This run measures Qwen2.5-1.5B again in Zen, on both devices, with one cold call and one warm call in the same page. It replaces row 4 of the first table, which came from a disturbed run.

Setup:

- Zen 1.25.1b, headed, a new profile for each case. The lane held the profile open for 45 s on the page before the case, as in the first run. Each case started with an empty web cache.
- The bundle `playwright-dist/ai-router.js` was built from the lane at `62585e7`.
- The calls go through the router, with `doStream` and `maxOutputTokens: 60`. The cold prompt and the warm prompt are the prompts of the first run.
- Each call has a limit of 10 minutes. At the limit the page aborts the call through `abortSignal`.
- `wasm`: the snapshot has `hasGPU: false`. The file is `model_quantized.onnx` (dtype `q8`), and no WebGPU device was requested.
- `webgpu`: the adapter at `62585e7` picks `wasm` for this model in Gecko, from the measured speeds in the catalog. To measure `webgpu`, the lane removed `browserEngine` from the snapshot. The file is `model_uint8.onnx`, and `requestDevice` was called once.
- `tabBudgetMB` is 1000000 in both cases.
- Free disk space before the downloads: 51.0 GB and 50.9 GB.

| Device | dtype | Call | First token s | Tokens | Tokens/s | Call time s | Ended by | Visible and loaded for the whole call |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| wasm | q8 | cold | 41.4 | 53 | 0.61 | 127.3 | the model (`stop`) | yes |
| wasm | q8 | warm | 5.8 | 47 | 0.25 | 187.9 | the model (`stop`) | yes |
| webgpu | uint8 | cold | 69.1 | 37 | 0.068 | 607.8 | the 10 minute limit | yes |
| webgpu | uint8 | warm | 35.4 | 43 | 0.075 | 608.7 | the 10 minute limit | yes |

"Tokens/s" is the number of tokens minus one, divided by the time from the first token to the last token. The cold first token time includes the download (about 22 s) and the load.

Tries: each case took one try. No run was discarded. In both runs the page reported `visible` in every state report, sent no `visibilitychange`, `pagehide` or `beforeunload` event, and its content process was present at the last sample.

Observed:

- `wasm` is faster than `webgpu` in Zen for this model. The factor is 8.9 for the cold call (0.605 against 0.068) and 3.4 for the warm call (0.253 against 0.075).
- The `webgpu` rate is stable: 0.068 and 0.075 here, and 0.07 in the first run. The content process is at 3.4 and 4.7 percent CPU on average, and the GPU process at about 3.4 percent. `mapAsync` was called 11526 times for 80 tokens.
- The `wasm` rate is not stable. The cold call ran at 0.61 tokens per second with the content process at 94 percent CPU on average. The warm call ran at 0.25 tokens per second with the content process at 49 percent CPU on average. The first run gave 0.26.
- Both `wasm` answers ended before 60 tokens, because the model stopped. Both `webgpu` answers ended at the limit, and the abort worked: the stream closed 8 to 9 s after the limit.
- No error, no device loss and no console message in either run.

Inferred: the lower `wasm` rate in the warm call comes from less CPU time for the page, not from the call being warm. Other work ran on the machine at the same time. The lane did not observe what took the CPU time.

Not measured: a second clean run of each case, so the spread of the `wasm` rate between 0.25 and 0.61 has two points only. A `webgpu` answer of 60 tokens was not completed, because it needs about 14 minutes at this rate.

Raw files, in the `results` directory of the scratchpad named in "Raw result files": `second-wasm-t1.json` and `second-webgpu-t1.json`, each with a `.summary.txt`. The scripts are `zen-case2.mjs` and `run2.sh` at the top level of that scratchpad. The profiles and the model files are deleted. The lease is free.
