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
| `LanguageModel.availability()` | `downloadable` | `available` |
| `promptApi` | false | true |
| `cachedModels` | none | none |
| `storage.estimate()` | usage 0, quota 10240 MB | usage 0, quota 10240 MB |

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
