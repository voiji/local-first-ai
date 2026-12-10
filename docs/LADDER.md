# The model ladder

The ladder is the short list of models that the router chooses from. This page says how the list is kept, what its quality numbers mean, and how to change it.

## The catalogs are kept by hand

Each provider has one catalog file, `src/adapters/<provider>-catalog.json`. The built-in browser model is a literal in `src/adapters/local-catalogs.ts`. A person edits these files. No script writes them.

A benchmark pipeline wrote the catalogs before. Its two sources stopped in 2026, and the pipeline was removed. `docs/specs/2026-12-04-curated-ladder-design.md` gives the reasons.

The rule is: the list is short and curated, and every quality number states where it comes from.

## Where a quality number comes from

`quality` is one number from 0 to 1 for general text. Every row states its source in `qualitySource`, and names the evidence in `qualityRef`.

| `qualitySource` | Meaning | `qualityRef` |
|---|---|---|
| `published` | The number follows a published score. | Names the score and its source. |
| `estimated` | No published score backs the number. | Says where the number comes from. |
| `tier` | The number is the value of the row's price step: 0.9, 0.7 or 0.5. | Not needed. |

The catalog schema (`src/adapters/catalog.ts`) refuses a row with no `qualitySource`. A test (`tests/quality-source.test.ts`) fails in two cases: a `published` or `estimated` row has no `qualityRef`, or a `tier` row has a number that is not a step value.

## The ladder today

The owner approved this ladder. It was applied to the catalogs on 2026-12-05. The proposal with every source link is `docs/lanes/ladder-proposal.md`.

### Local rows

The quality of a local row is its MMLU-Pro overall accuracy, rounded to two decimals. Every local row is `published`.

| Step | Engine | Row | Family | Quality | `qualityRef` |
|---|---|---|---|---|---|
| 0.4B | WebLLM | `webllm/SmolLM2-360M-Instruct-q4f16_1-MLC` | SmolLM2 | 0.11 | MMLU-Pro 0.114, TIGER-Lab 2026-03 |
| 0.4B | transformers.js | `transformers-js/onnx-community/SmolLM2-360M-Instruct-ONNX` | SmolLM2 | 0.11 | MMLU-Pro 0.114, TIGER-Lab 2026-03 |
| 1B | WebLLM | `webllm/Qwen3.5-0.8B-q4f16_1-MLC` | Qwen3.5 | 0.30 | MMLU-Pro 0.297, vendor card 2026-03 |
| 1B | transformers.js | `transformers-js/onnx-community/Qwen2.5-1.5B-Instruct` | Qwen2.5 | 0.32 | MMLU-Pro 0.321, vendor via TIGER-Lab 2026-03 |
| 2B | WebLLM | `webllm/Qwen3.5-2B-q4f16_1-MLC` | Qwen3.5 | 0.55 | MMLU-Pro 0.553, vendor card 2026-03 |
| 4B | WebLLM | `webllm/Qwen3.5-4B-q4f16_1-MLC` | Qwen3.5 | 0.79 | MMLU-Pro 0.791, vendor card 2026-03 |
| 4B | WebLLM | `webllm/Phi-4-mini-instruct-q4f16_1-MLC` | Phi-4 | 0.53 | MMLU-Pro 0.528, vendor via TIGER-Lab 2026-03 |
| 8B | WebLLM | `webllm/Qwen3.5-9B-q4f16_1-MLC` | Qwen3.5 | 0.83 | MMLU-Pro 0.825, vendor card 2026-03 |

What these numbers are and are not:

- The four Qwen3.5 scores are vendor numbers. The Qwen team measured them. Only the 9B model has an independent run, on a different benchmark.
- Every score describes the full-precision base model. Nobody measured the 4-bit browser builds.
- `Qwen2.5-1.5B` has 1.54B parameters and carries the 1B tag. Its score (0.32) is far below the 2B score.
- Phi-4-mini is a second choice on the 4B step. Qwen3.5-2B scores higher and needs less memory, so the router prefers it.
- The Qwen3.5 rows need `@mlc-ai/web-llm` 0.2.83 or later, because older versions do not hold these builds. local-first-ai asks for `^0.2.89`, which meets that.
- No transformers.js row reaches the 2B step. A device without WebGPU stays on the cloud by default.

The built-in row is `prompt-api/text`, with `qualitySource: 'estimated'`. In Google Chrome its quality is 0.67, and in every other browser it is 0.4 (see the rule below). Gemini Nano in Chrome has no version and no published score. The owner set the number on 2026-12-09 from an eval (`docs/lanes/nano-eval.md`):

- The eval asked 280 MMLU-Pro questions, 20 from each category, in Chrome 158 on one Mac. Nano answered 100 (35.7%).
- Two calibration models answered the same questions as the router serves them: Qwen3.5-2B 83 (29.6%) and Phi-4-mini 86 (30.7%). Their published scores are 0.553 and 0.528.
- A mapping fixed before the Phi-4-mini run puts Nano at 0.67 on the vendor scale. The bootstrap range is 0.56 to 0.80.
- The mapping assumes that Nano loses as much to this protocol as the two 4-bit calibration models. The eval cannot test that.

The number is above the default floor. So the built-in model serves beside a cloud provider, and it ranks above Qwen3.5-2B (0.55) and Phi-4-mini (0.53). Chrome chooses the Nano build from the device and can update it without notice. The eval holds for `v3Nano` 2025.06.30.1229 only.

The number 0.67 is for Google Chrome only, by the owner's decision of 2026-12-10. Other browsers can have the same `LanguageModel` global with another model: Edge serves Phi Silica, and nobody knows what Opera, Brave, Vivaldi or Samsung Internet serve. Nobody measured those models. So the rule is an allowlist:

- The catalog row holds 0.4, the number before the eval. That is below the floor: with a cloud provider, the cloud answers.
- The device probe sets `browserBrand: 'chrome'` only when it identifies Google Chrome (`readBrowserBrand` in `src/probes/device.ts`).
- `createRouter` then puts the row of Google Chrome, 0.67, into its registry (`promptApiRowFor` in `src/adapters/local-catalogs.ts`). The id stays `prompt-api/text`.
- Every other case reads the catalog row: Edge, Opera, Brave, Vivaldi, Samsung Internet, a plain Chromium, and a snapshot built by hand with no brand.

The probe reads the brand list of `navigator.userAgentData` first. The list names Google Chrome only in Chrome, and each other browser names itself or names Chromium only. When the browser has a list, the list decides, also when it does not name Google Chrome. The user agent decides only where there is no list. It names Edge, Opera, Samsung Internet and some others by a token of their own, but Brave, Vivaldi and many Chromium builds send the user agent of Chrome unchanged. So without a list, those browsers read as Chrome. Chrome has the list in a secure context (HTTPS or `localhost`).

To give another browser a number of its own, measure its model as `docs/lanes/nano-eval.md` measured Gemini Nano, and add a brand and a row for it.

### Cloud rows

Every cloud row is a `tier` row. Its number is the value of its price step.

| Step | Quality | `frontier` |
|---|---|---|
| best | 0.9 | `true` |
| standard | 0.7 | `false` |
| cheap | 0.5 | `false` |

A provider that makes its own models holds all three steps, except `mistral`, which has no best row:

| Provider | best | standard | cheap |
|---|---|---|---|
| anthropic | `claude-fable-5-2`, `claude-opus-5-5` | `claude-sonnet-5-5` | `claude-haiku-5-5` |
| openai | `gpt-6.2-astra` | `gpt-6.2-sol` | `gpt-6.1-terra`, `gpt-6-luna` |
| google | `gemini-4-carbon` | `gemini-4-hydrogen` | `gemini-3.8-flash`, `gemini-3.5-flash-lite` |
| mistral | none | `mistral-small-latest` | `ministral-8b-latest` |

A host serves open-weight models. A host holds no `frontier` row. Its best model enters as standard, and the rest as cheap:

| Host | standard | cheap |
|---|---|---|
| groq | `openai/gpt-oss-120b` | `openai/gpt-oss-20b` |
| cerebras | `qwen-3.8-27b` | `gpt-oss-120b` |
| nvidia | `nvidia/nemotron-3-ultra-550b-a55b` | `nvidia/nemotron-3.5-lightning-30b-a3b` |
| openrouter | `nvidia/nemotron-3-ultra-550b-a55b:free` | `nvidia/nemotron-3.5-super-vl:free`, `google/gemma-4-31b-it:free` |

So each provider with rows has a row that the default `costCeiling: 'standard'` accepts.

The catalogs of `hyperbolic` and `sambanova` are empty. Nobody verified a model id of these hosts. The adapters stay. If one of them is the only configured provider, `createRouter()` throws `EmptyCandidatePoolError` and names it. If it is configured beside a provider with rows, it adds no candidate.

`bun run verify-catalogs` ran with provider keys on 2026-12-08. What it verified depends on what the listing of each provider states:

- `anthropic`, `openai`, `cerebras` and `nvidia`: the id only. These listings state no capabilities, so the context, tools and vision of these rows are not verified, with two exceptions. On 2026-12-08, one paid call per `nvidia` row returned a tool call, so `tools` of both `nvidia` rows is verified. On 2026-12-10, `scripts/probe-cloud-flags.ts nvidia-ctx` verified the context of both `nvidia` rows. Each row accepted a prompt of 300017 tokens. A prompt of 2000017 tokens answered 400, and the error stated the limit: 1048576 tokens for `nemotron-3-ultra-550b-a55b` and 1000000 for `nemotron-3.5-lightning-30b-a3b`. The catalog holds these numbers. The `openrouter` row of the same ultra model is a different host. It holds 1000000, the number that the OpenRouter listing states, and `verify-catalogs` checked it on 2026-12-08.
- `groq` and `google`: the id and the context. The `google` rows were checked with a new key on 2026-12-08.
- `openrouter` and `mistral`: the id, the context, tools and vision. For `mistral`, that is `mistral-small-latest` and `ministral-8b-latest`.

Every cloud id in the catalogs is verified. The owner removed `mistral/mistral-large-4-0` on 2026-12-08, because the Mistral key that ran the check cannot see any Large model (404 for `mistral-large-4-0`, `mistral-large-latest` and `mistral-large-2512`).

On 2026-12-08, one paid call per `google` row asked for a function call. `gemini-3.5-flash-lite` returned one. `gemini-4-hydrogen` and `gemini-3.8-flash` answered 503 (high demand), and `gemini-4-carbon` answered 429 (no free-tier quota for the key). Function calling of those three rows is not verified. On 2026-12-10, `scripts/probe-cloud-flags.ts google-fc` tried each of the three rows five times between 12:55 and 13:27 UTC. `gemini-4-hydrogen` and `gemini-3.8-flash` answered 503 (high demand) every time. `gemini-4-carbon` answered 429 every time, and the error names a free-tier quota of `limit: 0` for the key, so a wait does not change it. A control call to `gemini-3.5-flash-lite` at 13:28 UTC returned a function call. The rows keep `tools: true`, and function calling of the three rows stays not verified.

`docs/lanes/catalog-ids.md` holds the evidence for each id.

Groq retired `llama-3.3-70b-versatile` and `llama-3.1-8b-instant` on 2026-08-16, and both rows are removed. Groq names `openai/gpt-oss-120b` or `qwen/qwen3.8-27b` as the successors of the first. `openai/gpt-oss-120b` is already the standard row. The owner chose not to add `qwen/qwen3.8-27b` on 2026-12-08, because Groq marks it as a preview model and it is a reasoning model whose output nobody checked. Groq names `openai/gpt-oss-20b` as the successor of the second, and it is already a row.

The Mistral listing states `vision` for `ministral-8b-latest`, so that row is `true`. The Cerebras rows state the context of the free tier, 65536.

GitHub retired GitHub Models on July 30, 2026, and its listing answered a bare `OK` as text/plain on 2026-12-08. The `github` provider is removed, so the check no longer asks that listing.

Two best models of one provider tie at 0.9. With `costCeiling: 'high'`, the catalog order decides between `claude-fable-5-2` and `claude-opus-5-5`.

## The floor and the ladder

The floor is the option `minLocalQuality`: a number from 0 to 1 that separates local models from the cloud. The owner set the default to 0.5, in `DEFAULT_MIN_LOCAL_QUALITY` (`src/pipeline/constants.ts`).

The floor is a position on the ladder. It sits between the 1B step and the 2B step. A test (`tests/ladder.test.ts`) fails if a 2B row is below the default floor or a 1B row is at or above it.

The rule of the floor:

- If a cloud model is eligible, a local model with a score below the floor does not serve. The router does not download it.
- The floor reads policy, not health. If the cloud is down, a local model below the floor still does not serve, and the call fails.
- If no cloud model is eligible, the floor does not apply. The best local model that fits the device serves, and `control.current` reports `belowFloor: true`.
- A score equal to the floor passes. `minLocalQuality: 0` turns the floor off. A pinned model bypasses the floor.

So a quality number near the floor decides more than a rank. It decides whether a device with a cloud provider uses that model at all.

With the default floor, five local rows pass:

| Row | Quality | `sizeMB` | `vramMB` | `peakMemoryMB` | `contextWindow` |
|---|---|---|---|---|---|
| `prompt-api/text` (Google Chrome) | 0.67 (estimated) | 0 | 0 | none | 4000 |
| `webllm/Qwen3.5-2B-q4f16_1-MLC` | 0.55 | 1032 | 2245 | 5935 (measured, load spike) | 8192 |
| `webllm/Phi-4-mini-instruct-q4f16_1-MLC` | 0.53 | 2079 | 3438 | 8894 | 16384 |
| `webllm/Qwen3.5-4B-q4f16_1-MLC` | 0.79 | 2280 | 3868 | 9534 | 16384 |
| `webllm/Qwen3.5-9B-q4f16_1-MLC` | 0.83 | 4827 | 6433 | 15638 | 16384 |

The measured peak of the 2B row was measured with web-llm 0.2.83 and its `v0_2_83` model libraries. The lockfile now holds 0.2.89, which loads `v0_2_87`, and the peak was not measured again. `docs/lanes/webllm-bundle.md` owes a board row: measure the peaks of Qwen3.5 0.8B and 2B again with web-llm 0.2.89.

Every other local row is below the floor: the two other WebLLM rows, both transformers.js rows, and the built-in row in every browser that is not Google Chrome (0.4).

### Which device gets a local model above the floor

Google Chrome with its built-in model on the device answers calls with that model on any device. With a cloud model, the router first warms the built-in model up, and the cloud answers until the warm-up ends (`docs/lanes/nano-warm.md`). With `prep: 'off'` there is no warm-up, and the first call waits for the built-in model. With no cloud model, the first call waits for it. The built-in row is tier 0 in the ranking, above the cloud. It has no `peakMemoryMB`, so the memory gate passes it. Chrome decides on which device Gemini Nano runs.

The built-in model does not answer these calls:

- A call with tools. The row states no tools.
- A call with an image or audio. The row states no vision.
- A prompt above 4000 tokens, the window of the row.

With a cloud provider, the cloud answers them. With only local engines, see the window rule below.

The router counts the built-in model only when `LanguageModel.availability()` answers `available` (`isSupported` in `src/adapters/prompt-api.ts`). In the nano-eval lane, Chrome 158 had the global with the states `unavailable` and `downloadable`. The rules:

- `available`: the built-in model serves.
- `downloadable` or `downloading`: the cloud answers. In these states `LanguageModel.create()` waits for a download of about 4 GB, so the router opens no session. It does not start the download either: Chrome starts it only from a page that has had a user gesture, and the page can do that. A call that reaches the model anyway, because it is pinned or because its snapshot was built by hand, asks Chrome again and fails at once. The attempt error is a `LocalEngineUnusableError` whose `name` is `BuiltInModelNotReadyError`.
- `unavailable`, or an answer the router does not know: the built-in model does not serve.

A router built from a snapshot that says `false` does not ask again. After the download ends, a new probe and a new router see the model.

The model can also go away after a probe that saw it `available`. Then the next call that reaches it asks Chrome, fails at once, and the router calls the next candidate, for example the cloud. That failure marks no health, so no cooldown applies. The engine remembers the state, and from then on its row reads as unable to serve: calls do not try it, and `control.current` names the next model. Before each call while the model is away, the router asks Chrome again (`isSupported`). The call after Chrome reports `available` goes to the model again, and `control` fires `upgrade`. While the model is ready, the router asks once per call, at the call, and `@browser-ai/core` asks once more before it opens the session. While the model is away, the router asks once per call, before the call routes, and on the call where the model comes back it asks both times.

A router whose model went away does not start a background download. It chose its download targets when it was built, against the model that answered then (`pickPrepTargets` in `src/prep-targets.ts`), and with the defaults there were none. Such a page uses the cloud until the model comes back.

A prompt above the `contextWindow` of a local row skips that row (`fitsContextWindow` in `src/router.ts`). The built-in row states 4000 tokens, and the WebLLM 0.8B row 4096. The router counts the prompt only, at four characters per token. Before 2026-12-10 nothing compared the prompt with the window: the memory gate passed the built-in row, which has no `peakMemoryMB`, and only a prompt above 8000 tokens dropped a row by context.

On a page with only local engines, a prompt above the window of the built-in model skips that model. The call can then load a WebLLM model inside the call, as the first call of a local-only page does when no model is in the cache. On a device that reports 16 GB, that is `webllm/Qwen3.5-2B-q4f16_1-MLC` (window 8192), and the call waits for its download. The owner decided on 2026-12-10 to keep this. `tests/context-window.test.ts` states the case.

On a device where the built-in model answers, no WebLLM model downloads with the default `localPreference: 'latency'`. A background download needs a target that, once in the cache, ranks above the model that answers now (`pickPrepTargets` in `src/prep-targets.ts`). Tier 0 ranks above every cached WebLLM model. With `'quality'`, a WebLLM row above 0.67 downloads: Qwen3.5-4B (0.79) and Qwen3.5-9B (0.83), where they fit.

The rest of this section is about the WebLLM rows.

The memory gate (`src/memory-budget.ts`) gives a page half of the device memory that the probe reports. Chrome 158 on a Mac with 32 GB reported 32 GB, so the page there got 16384 MB. A desktop browser that reports no memory is taken as 8 GB and gets 4096 MB. Safari on a Mac gets 1500 MB at most.

`webllm/Qwen3.5-2B-q4f16_1-MLC` is the smallest row at or above the floor. Its `peakMemoryMB` is 5935, and it is measured. The measurement used web-llm 0.2.83 and its `v0_2_83` model libraries, not the 0.2.89 of the lockfile (see below). The number includes the load spike of the model (see "What `peakMemoryMB` covers" below). So:

- A device that reports 16 GB (a budget of 8192 MB) downloads this model in the background and then answers on the device. Seen in Chrome 158 with the device set to 16 GB. 8192 - 5935 = 2257 MB is left for other models.
- A device that reports 32 GB downloads `webllm/Qwen3.5-4B-q4f16_1-MLC` (2280 MB), the best model that passes the gates there. Seen in Chrome 158 on a Mac with 32 GB: `upgrade` after 51 s, and the next answer came from the 4B model with no thinking text. The page can hold the 2B and 4B models together: 5935 + 9534 = 15469 MB, under the budget of 16384 MB.
- A page that already holds another local model has less room for the 2B model. The gate subtracts the peak memory of each loaded model from the budget (`heldByOthersMB` in `src/memory-budget.ts`). On a device that reports 16 GB, the 2B model does not load beside a loaded 0.8B model (8192 - 2884 = 5308 MB is left). The 0.8B model does not load beside a loaded 2B model (2257 MB is left). `webllm/SmolLM2-360M-Instruct-q4f16_1-MLC` (1256 MB) still loads beside it. With 4324 MB, both pairs fitted 8192 MB. `tests/memory-loaded-models.test.ts` states these cases.
- A device that reports 8 GB, a browser that reports no memory, and Safari stay on the cloud. Chrome with its built-in model is the exception. The owner decided on 2026-12-09 that this stays so for 1.0 and that the page keeps half of the device memory.

On a Chrome device where the built-in model answers, these downloads do not run with the default `localPreference: 'latency'`, because no WebLLM model would rank above the built-in model (see above). With `localPreference: 'quality'`, the 4B model (0.79) downloads on 32 GB and serves after its download, and the 2B model (0.55) does not download on 16 GB. `tests/nano-above-floor.test.ts` states each case.

The measurement, on 2026-12-05:

- Machine and browser: Apple M1 Pro, Google Chrome 158, headless, WebGPU, no Worker, a context window of 8192.
- Engine: `@mlc-ai/web-llm` 0.2.83 and its `v0_2_83` model libraries.
- Method: the sum of the memory footprint (`footprint` on macOS) of every process of that browser, sampled every 1.5 seconds. This sum includes the GPU process. The number is the highest sample minus the browser before the load (262 MB).
- With a prompt of 2837 tokens, two runs: 3968 MB and 4011 MB.
- With a prompt of 6037 tokens, one run: 4324 MB. The row held this number until 2026-12-10.
- At the highest sample of a short run, the GPU process held about 2880 MB and the page process about 1240 MB.

The measurement is from one machine. A GPU of another vendor can need a different amount. The memory grows with the length of the prompt by more than the key-value cache (the memory that holds the context) explains: about 310 MB for 3200 more tokens.

A second measurement, on 2026-12-09 (`docs/lanes/measure-peak.md`), used the same machine, method and engine, with a sample every 500 ms and 31 runs:

- `webllm/Qwen3.5-2B-q4f16_1-MLC` at a prompt of 4096 tokens: 4083 to 4201 MB in the prompt phase, median 4084 MB. At 6004 tokens the prompt phase gave 4321 and 4322 MB. All of these are below the load spike, so the row holds the spike (see below).
- `webllm/Qwen3.5-0.8B-q4f16_1-MLC` at 3983 tokens and a window of 4096: the highest sample was 2884 MB. The row holds that number now, as `measured`. The value after the answer, extrapolated to 4096 tokens, is about 2822 MB. The sum of the lifetime peaks of every process was at most 3917 MB.
- The memory grows by about 102 MB per 1000 prompt tokens. `kvBytesPerCtxToken` (12288 bytes) gives 12 MB per 1000 tokens. So the gate adds too little for a long prompt.

Both peaks (5935 MB and 2884 MB) are from web-llm 0.2.83 and its `v0_2_83` model libraries. The lockfile now holds 0.2.89, which loads `v0_2_87`, and nobody measured the peaks again. `docs/lanes/webllm-bundle.md` owes a board row: measure the peaks of Qwen3.5 0.8B and 2B again with web-llm 0.2.89.

### What `peakMemoryMB` covers

`peakMemoryMB` of a local row is the most memory the model needs at any time, its load included. It is not only the memory of the prompt phase. The owner decided this on 2026-12-10.

The load spike of the 2B model is the reason. While the model loads, the page process holds 2.7 to 4.1 GB for a few seconds, before the prompt. So the size of the spike does not depend on the prompt. The report gives two numbers for each of 23 cached loads:

- The highest sample of the load phase: 3126 to 5935 MB. It was above 4096 MB in 14 of the 23 loads.
- The load floor, a lower bound for the top of the spike: 3343 to 5035 MB. It was above 4096 MB in 18 of the 23 loads.

The row holds 5935 MB, the highest sample of the load phase over the 23 loads. The method is the same as for the old number (4324 MB): the highest sample minus the browser before the load. The samples came every 500 ms, and the spike is shorter than that. So the true top of the spike can be above 5935 MB. No margin is added, because no measurement gives one. To find the true top, a person needs a faster sampler or a trace of the allocations of the page.

The 0.8B row (2884 MB) covers its load by the same method. Its load floor is 1424 to 2074 MB, under its prompt phase. 2884 MB is the highest sample of any 0.8B run, and that sample was the end of a load. In any 0.8B run, the sum of the lifetime peaks of every process was at most 3917 MB. So the true peak of a 0.8B run is at most 3917 MB.

One finding is not in any row:

- The growth across calls. In one load of the 2B model, each call of 4096 tokens left about 375 MB more, with no end in eight calls. After eight calls the browser held 6726 MB. The router showed the same growth as MLC called directly. The gate counts one call. Board row `ai-router-6u7` records this.

The Qwen3.5 models are hybrids. Only every fourth layer keeps a key-value cache, as `layer_types` in the `config.json` of each model says. The memory rule counts those layers only. That gives 12288 bytes per token for the 0.8B and 2B rows and 32768 for the 4B and 9B rows.

The rule gives 4126 MB for the 0.8B row, above every sample of that model. It gives 5593 MB for the 2B row. That is above the prompt phase of the 2B model and below the highest sample of its load (5935 MB).

The rule has no term for a load spike. It adds the weights, the activations, the key-value cache at 4096 tokens and a fixed 200 MB (`peakMemoryMB` in `scripts/local-memory-rule.ts`). Its activation term was calibrated on Llama-3.2-1B and Qwen2.5-1.5B at 4096 tokens of context, and nothing records whether that calibration saw a load. So nothing shows that an extrapolated row covers the load spike of its model. This applies to every row that is not `measured`: SmolLM2-360M, Phi-4-mini, Qwen3.5-4B and Qwen3.5-9B on WebLLM, and both transformers.js rows. `tests/local-memory-rule.test.ts` states that the 0.8B row is below the rule and the 2B row is above it.

One run loaded a second model beside the 2B model at a window of 16384, and that added about 6700 MB. By the target rule that model was `webllm/Qwen3.5-4B-q4f16_1-MLC`, for which the rule gives 9534 MB. The rows of Phi-4-mini, Qwen3.5-4B and Qwen3.5-9B keep the extrapolated numbers until a person measures them. With those numbers, the two 4B rows need a device that reports 32 GB. The 9B row is no download target in Chrome: it needs a GPU buffer of 6433 MiB, and Chrome 158 states a largest buffer of 4096 MiB.

### Thinking text

The Qwen3.5 builds think by default: they write their thoughts into the answer as text, inside `<think>` tags. Seen in Chrome 158: with an answer budget of 120 tokens, the answer ended inside the thoughts.

The WebLLM adapter turns thinking off for these builds and removes the empty `<think>` block that MLC then puts at the start of the answer (`src/adapters/webllm-thinking.ts`). If you want the thoughts, pass an `extra_body` for `web-llm` in `providerOptions`. The adapter then changes nothing.

Nobody knows in which mode the vendor measured MMLU-Pro. So the quality numbers of the Qwen3.5 rows can be too high for the mode that the adapter uses.

## How to add or change a model

1. Find the build. A WebLLM row needs a build in the prebuilt list of MLC. A transformers.js row needs an ONNX repository on Hugging Face.
2. Edit the catalog file of the provider. Write the fields of the list below.
3. Run the checks of the next section.
4. Before a release, load each new local model in a browser, with and without WebGPU. A model that passes every script can still fail to load.

If you remove a row, search `examples/`, `README.md`, `CHANGELOG.md` and `docs/` for its id. A test (`tests/examples-model-ids.test.ts`) reads the examples, the README, and the code blocks of `CHANGELOG.md`, `docs/DESIGN.md`, `docs/DEPLOYMENT.md` and this page. If one of them names an id that no catalog holds, the test fails.

### The fields of a row

Every row:

- `id`: the provider name, a slash, and the model name of the provider. Example: `webllm/Qwen3.5-2B-q4f16_1-MLC`.
- `quality`, `qualitySource`, `qualityRef`: see above.
- `contextWindow`, `tools`, `vision`: what the model can do. The router reads them to drop a model that cannot serve a call.
- `costTier`: `free`, `low`, `medium` or `high`, from the published prices of the provider. A local row is `free`.
- `frontier`: `true` for a model that `costCeiling: 'standard'` excludes. Only the best step of a provider that makes its own models is `frontier`.
- `typicalFirstTokenMs`: an approximate time to the first token.
- `step` and `family`: the step of the row on the ladder and its model family. A local row has a size step (`0.4B`, `1B`, `2B`, `4B`, `8B`) and a family. A cloud row has a price step (`best`, `standard`, `cheap`). They stay in the catalog and do not reach the router.

A local row also has:

- `baseModelId`: the Hugging Face id of the base model.
- `sizeMB`, `vramMB`, `peakMemoryMB`, `kvBytesPerCtxToken`: the memory numbers. See the next section.
- `peakMemoryConfidence`: `extrapolated`, unless a person measured the number in a browser.
- `slowOnCpu`: `true` for a model that is too slow without WebGPU. The router ranks such a model below the cloud on a device with no GPU.
- `dtype` (transformers.js only): the ONNX build for each device kind, for example `{ "webgpu": "q4f16", "wasm": "q8" }`.
- `measuredTokensPerSecond` (transformers.js only): the speed that a person measured, by browser engine and device, for example `{ "gecko": { "webgpu": 0.075, "wasm": 0.25 } }`. The engines are `chromium` and `gecko`. The devices are `webgpu` and `wasm`. Write only cells that a run measured, and write the warm value if a cold and a warm value exist. If both devices of one engine have a speed, the adapter loads the row on the faster device in that engine. In every other case it loads on WebGPU when the device has a GPU. The numbers exist in this file only. `docs/lanes/tjs-firefox-device.md` holds the measurements of today.

### Where the memory numbers come from

The memory rule is in one file, `scripts/local-memory-rule.ts`. It computes the four memory numbers from the size of the build and from the configuration of the model. No browser measured them.

Do not compute the numbers by hand. Run `bun run verify-local-catalogs`. It prints the numbers that the rule expects beside the numbers of the catalog, and flags a difference above 2%. Copy the expected numbers into the row.

One field of a WebLLM row is an exception: `sizeMB`. It holds the size of the weights repository on Hugging Face, which is the download a user pays for. The rule expects 85% of the GPU memory instead, which is far more for every row of today. `vramMB`, `peakMemoryMB` and `kvBytesPerCtxToken` of a WebLLM row follow the rule. The exception is `peakMemoryMB` of a row whose `peakMemoryConfidence` is `measured`: it holds the number that a person measured in a browser. A measured number is the highest sample over the whole run, the load included (see "What `peakMemoryMB` covers").

If a transformers.js row has two builds, write the memory numbers of the larger build.

## How to check the catalogs

```sh
bun run verify-local-catalogs   # local rows against the prebuilt list of MLC and against Hugging Face
bun run verify-catalogs         # cloud rows against the model listing of each provider (needs provider API keys)
bun test tests/                 # the shape of every catalog, and the source of every quality number
```

Both scripts print what they find and write no file.

`verify-local-catalogs` checks that each build exists and that each `dtype` file exists. For each family in a local catalog, it also prints the prebuilt builds that the catalog lacks. When you look for a newer model, read that list.

The memory check needs the `config.json` of the base model. A gated repository answers 401 or 403 without a token, and the row then counts as not checked. The last line of the output states how many rows the memory check ran for. With an unchecked row and no failed check, the script exits with code 3. `bun run verify-local-catalogs --allow-unchecked` accepts unchecked rows. No row is unchecked today.

The script exits with code 1 today, with 8 failed checks. It flags `sizeMB` of all six WebLLM rows, for the reason given in the section on the memory numbers. The flag stays until the size constant of the rule is corrected. It also flags `peakMemoryMB` of the two measured rows, `webllm/Qwen3.5-0.8B-q4f16_1-MLC` and `webllm/Qwen3.5-2B-q4f16_1-MLC`. A measured number is not the number of the rule. Every other check passes.

`verify-catalogs` needs the provider keys in the environment, so it is a manual step before a release.

## How a caller disagrees with the ladder

A caller does not edit the catalogs. The `quality` option replaces the number of a model for one router, as a map or as a function. The floor compares the replaced number. See the README.
