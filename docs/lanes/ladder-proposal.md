# Lane: ladder (task T9, proposal for the owner)

This file is a proposal. It changes no catalog. The owner reviews it, and task T16 applies what the owner approves.

All web data was fetched on 2026-12-04 with an unauthenticated client and no API key. Where a page was read through a summarizing fetch and not as raw data, the text says so.

## 0. Findings that change the plan

1. **The package range is too wide for the new ladder.** The Qwen3.5 records and the Phi-4-mini record are absent from `@mlc-ai/web-llm` 0.2.79 to 0.2.82. They first appear in 0.2.83, which is the installed version. The peer range in `package.json` is `^0.2.79`. The ladder below needs `>=0.2.83`. Source: `https://unpkg.com/@mlc-ai/web-llm@0.2.79/lib/index.js` and the same path for 0.2.80, 0.2.81, 0.2.82.
2. **The latest published WebLLM differs from the installed one.** Installed: 0.2.83 with 165 records. Latest: 0.2.89 with 175 records (`https://registry.npmjs.org/@mlc-ai/web-llm/latest`). The 10 new records are the two builds each of `gemma-4-E2B-it`, `SmolLM3-3B`, `MiniCPM5-2B`, `LFM2.5-1.2B-Instruct` and `LFM2.5-350M`. No record was removed. Every id proposed below exists in both versions. I read the 0.2.89 list from `https://unpkg.com/@mlc-ai/web-llm@0.2.89/lib/index.js`.
3. **I propose a floor of 0.5, not exactly the 2B number.** See section 2.
4. **No transformers.js entry reaches the floor.** Each transformers.js build of a current model of 2B or more has one of two problems. Its weights are split into several data chunks, or it uses a layout that the text pipeline does not load. A device without WebGPU stays on the cloud by default.
5. **Most cloud ids in the catalogs are stale.** All three OpenRouter entries are gone from the live list. Google lists both current entries as deprecated. The OpenAI, Anthropic and SambaNova entries name models that the providers no longer list as current. The one NVIDIA entry is missing from the live NVIDIA list.
6. **Ranking never compares a local score with a cloud score.** `tierOf` in `src/pipeline/ranking.ts` puts a cached local model in a tier above every cloud model. A local score is compared only with other local scores and with the built-in Prompt API entry. So the local scale and the cloud step numbers do not need to match.

## 1. Local ladder

### 1.1 The quality rule

**Measure: MMLU-Pro overall accuracy.** It is the only general-text measure that covers every candidate that matters. GPQA Diamond covers fewer small models and sits at chance (0.25) for most models below 4B.

**Rule: `quality` = MMLU-Pro overall accuracy on the 0 to 1 scale, rounded to two decimals.** No correction for 4-bit quantization. No source measures the browser builds, so every number describes the full-precision base model.

Sources for the numbers:

- The TIGER-Lab leaderboard file: `https://huggingface.co/datasets/TIGER-Lab/mmlu_pro_leaderboard_submission/resolve/main/results.csv`. Last commit 2026-03-11, so it is stale but usable. Its `Data Source` column says `TIGER-Lab` (measured by the benchmark authors) or `Self-Reported` (measured by the vendor).
- Evaluation results on the Hub: `https://huggingface.co/api/models/<base id>?expand[]=evalResults`. For the Qwen3.5 models the source is the vendor model card.
- For comparison only: GPQA Diamond from the Epoch AI Benchmarking Hub, `https://epoch.ai/data/benchmark_data.zip` (CC BY 4.0). Epoch runs these itself.

Doubts about the measure, in order of weight:

1. **The four Qwen3.5 scores are vendor numbers.** They are unverified entries on the Hub. Only the 9B has an independent run: Epoch measured GPQA Diamond 0.789 with reasoning off and 0.790 with reasoning on. The vendor card says 0.817. That is close, so the vendor numbers are plausible, but the 0.8B, 2B and 4B have no independent run.
2. **The mode of the Qwen3.5 scores is unknown.** The model card says the models run in thinking mode by default. It does not say in which mode MMLU-Pro was measured (`https://huggingface.co/Qwen/Qwen3.5-4B`, read through a summarizing fetch). Nobody in this project has seen whether the WebLLM build emits thinking text into a stream.
3. **Scores of 0.11 and 0.12 are at chance.** MMLU-Pro has 10 options. The SmolLM2-360M score says only that the model is weak. It sits far below the floor, so its exact value does not change routing.
4. **The file does not say whether a row is the base or the instruct variant.** The rows are named `Qwen2.5-1.5B` and `SmolLM2-360M`.

### 1.2 The table

Eight entries. Five WebLLM, three transformers.js. The 0.4B step holds two builds of one model. Step tags are for the catalog field `step`.

| # | Step | Engine | Catalog id | Base model | Family | License | Quality | Source | `qualityRef` |
|---|---|---|---|---|---|---|---|---|---|
| 1 | 0.4B | `webllm` | `webllm/SmolLM2-360M-Instruct-q4f16_1-MLC` | `HuggingFaceTB/SmolLM2-360M-Instruct` | SmolLM2 | apache-2.0 | 0.11 | `published` | `MMLU-Pro 0.114, TIGER-Lab 2026-03` |
| 2 | 0.4B | `transformers-js` | `transformers-js/onnx-community/SmolLM2-360M-Instruct-ONNX` | `HuggingFaceTB/SmolLM2-360M-Instruct` | SmolLM2 | apache-2.0 | 0.11 | `published` | `MMLU-Pro 0.114, TIGER-Lab 2026-03` |
| 3 | 1B | `webllm` | `webllm/Qwen3.5-0.8B-q4f16_1-MLC` | `Qwen/Qwen3.5-0.8B` | Qwen3.5 | apache-2.0 | 0.30 | `published` | `MMLU-Pro 0.297, vendor card 2026-03` |
| 4 | 1B | `transformers-js` | `transformers-js/onnx-community/Qwen2.5-1.5B-Instruct` | `Qwen/Qwen2.5-1.5B-Instruct` | Qwen2.5 | apache-2.0 | 0.32 | `published` | `MMLU-Pro 0.321, vendor via TIGER-Lab 2026-03` |
| 5 | 2B | `webllm` | `webllm/Qwen3.5-2B-q4f16_1-MLC` | `Qwen/Qwen3.5-2B` | Qwen3.5 | apache-2.0 | 0.55 | `published` | `MMLU-Pro 0.553, vendor card 2026-03` |
| 6 | 4B | `webllm` | `webllm/Qwen3.5-4B-q4f16_1-MLC` | `Qwen/Qwen3.5-4B` | Qwen3.5 | apache-2.0 | 0.79 | `published` | `MMLU-Pro 0.791, vendor card 2026-03` |
| 7 | 4B | `webllm` | `webllm/Phi-4-mini-instruct-q4f16_1-MLC` | `microsoft/Phi-4-mini-instruct` | Phi-4 | mit | 0.53 | `published` | `MMLU-Pro 0.528, vendor via TIGER-Lab 2026-03` |
| 8 | 8B | `webllm` | `webllm/Qwen3.5-9B-q4f16_1-MLC` | `Qwen/Qwen3.5-9B` | Qwen3.5 | apache-2.0 | 0.83 | `published` | `MMLU-Pro 0.825, vendor card 2026-03` |

No entry is `estimated`. Every candidate without an MMLU-Pro score lost its place to a scored model of the same size.

Quality rises with the step inside each family: Qwen3.5 goes 0.30, 0.55, 0.79, 0.83. The other families hold one entry each, or two builds of one model.

Notes on single rows:

- **Row 4 is tagged 1B although it has 1.54B parameters.** The reason is the floor. Task T16 tests that every 2B entry is at or above the floor and every 1B entry is below it. A score of 0.32 is far from the 2B score of 0.55, and the model runs slowly without a GPU. With a 2B tag, the floor cannot exceed 0.32. See the decisions list.
- **Row 7 is a hedge, not a pick.** Row 5 scores higher (0.55 against 0.53) and needs less memory (2245 MB against 3438 MB). So the router chooses row 7 only after row 5 fails to load. Row 7 is the only entry above the floor that is not Qwen3.5. Its number does not come from the Qwen team. Dropping it is safe.

Licenses come from the `cardData.license` field of each base model (`https://huggingface.co/api/models/<base id>?expand[]=cardData`).

### 1.2a Evidence links per row

Each `published` number has a score link and a build link. All were fetched on 2026-12-04.

| # | Score link | Build link |
|---|---|---|
| 1 | `https://huggingface.co/datasets/TIGER-Lab/mmlu_pro_leaderboard_submission/resolve/main/results.csv`, row `SmolLM2-360M` | `https://huggingface.co/mlc-ai/SmolLM2-360M-Instruct-q4f16_1-MLC` |
| 2 | same as row 1 | `https://huggingface.co/onnx-community/SmolLM2-360M-Instruct-ONNX` |
| 3 | `https://huggingface.co/api/models/Qwen/Qwen3.5-0.8B?expand[]=evalResults` | `https://huggingface.co/mlc-ai/Qwen3.5-0.8B-q4f16_1-MLC` |
| 4 | the TIGER-Lab file above, row `Qwen2.5-1.5B` | `https://huggingface.co/onnx-community/Qwen2.5-1.5B-Instruct` |
| 5 | `https://huggingface.co/api/models/Qwen/Qwen3.5-2B?expand[]=evalResults` | `https://huggingface.co/mlc-ai/Qwen3.5-2B-q4f16_1-MLC` |
| 6 | `https://huggingface.co/api/models/Qwen/Qwen3.5-4B?expand[]=evalResults` | `https://huggingface.co/mlc-ai/Qwen3.5-4B-q4f16_1-MLC` |
| 7 | the TIGER-Lab file above, row `Phi-4-mini`. Also `https://huggingface.co/api/models/microsoft/Phi-4-mini-instruct?expand[]=evalResults` | `https://huggingface.co/mlc-ai/Phi-4-mini-instruct-q4f16_1-MLC` |
| 8 | `https://huggingface.co/api/models/Qwen/Qwen3.5-9B?expand[]=evalResults`. Epoch file `gpqa_diamond.csv` in `https://epoch.ai/data/benchmark_data.zip`, rows `qwen3.5-9B` and `qwen3.5-9B_none` | `https://huggingface.co/mlc-ai/Qwen3.5-9B-q4f16_1-MLC` |

The Qwen3.5 rows of the TIGER-Lab file carry the same four numbers, marked `Self-Reported`.

### 1.3 WebLLM rows: build facts

`vramMB`, `low_resource_required`, the context window and `required_features` come from the prebuilt record in the installed package. The download size is the sum of all file sizes in the weights repository (`https://huggingface.co/api/models/mlc-ai/<id>?blobs=true`).

| # | `model_id` in the prebuilt list | In 0.2.83 (installed) | In 0.2.89 (latest) | First version | Download MB | `vramMB` | Low resource | Needs `shader-f16` | Prebuilt context | Proposed `contextWindow` |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | `SmolLM2-360M-Instruct-q4f16_1-MLC` | yes | yes | 0.2.79 or older | 198 | 376 | true | yes | 4096 | 8192 (as today) |
| 3 | `Qwen3.5-0.8B-q4f16_1-MLC` | yes | yes | 0.2.83 | 427 | 1629 | true | no | 4096 | 4096 |
| 5 | `Qwen3.5-2B-q4f16_1-MLC` | yes | yes | 0.2.83 | 1032 | 2245 | false | no | 4096 | 16384 |
| 6 | `Qwen3.5-4B-q4f16_1-MLC` | yes | yes | 0.2.83 | 2280 | 3868 | false | no | 4096 | 16384 |
| 7 | `Phi-4-mini-instruct-q4f16_1-MLC` | yes | yes | 0.2.83 | 2079 | 3438 | false | no | 4096 | 16384 (as today) |
| 8 | `Qwen3.5-9B-q4f16_1-MLC` | yes | yes | 0.2.83 | 4827 | 6433 | false | no | 4096 | 16384 |

- The prebuilt `vramMB` is measured at a context of 4096. The adapter in `src/adapters/webllm.ts` overrides the context from the catalog, so a window of 16384 needs more memory than the table shows. The existing rule with `kvBytesPerCtxToken` covers that. I did not compute `peakMemoryMB` or `kvBytesPerCtxToken`. Task T16 derives them with the existing rule, which reads the `config.json` of each base model. See item 6 in section 4.
- The current catalog says 320 MB for row 1. The repository holds 198 MB today.
- Row 1 needs `shader-f16`. A `q4f32_1` build exists (`SmolLM2-360M-Instruct-q4f32_1-MLC`, 580 MB of memory) for a GPU without that feature. I do not propose it, to keep the list short.
- The Qwen3.5 base models take images. The prebuilt records carry no `model_type`, so WebLLM treats them as text models.

### 1.4 transformers.js rows: build facts

File sizes come from `https://huggingface.co/api/models/onnx-community/<repo>?blobs=true`. "Single file" means the weights are inside the `.onnx` file. "One data file" means a small `.onnx` graph and one `.onnx_data` file.

| # | Repository | WebGPU dtype and file | Size MB | Layout | wasm dtype and file | Size MB | Layout | Proposed `sizeMB` | Context |
|---|---|---|---|---|---|---|---|---|---|
| 2 | `onnx-community/SmolLM2-360M-Instruct-ONNX` | `q4f16`, `onnx/model_q4f16.onnx` | 260 | single file | `q8`, `onnx/model_quantized.onnx` | 346 | single file | 346 | 8192 |
| 4 | `onnx-community/Qwen2.5-1.5B-Instruct` | `q4f16`, `onnx/model_q4f16.onnx` | 1165 | single file | `q8`, `onnx/model_quantized.onnx` | 1506 | single file | 1506 | 32768 |

- The plan says that the memory fields describe the larger build. The larger build is `q8` in both rows. The current catalog carries the `q4f16` sizes.
- No transformers.js record gives a memory requirement. `vramMB` stays an extrapolation from the file size.
- `q4` also exists in both repositories (369 MB and 1705 MB). I propose `q8` for wasm for two reasons. The `q8` file is smaller in both. And `q8` is the default for wasm in the installed `@huggingface/transformers` 4.2.0 (`DEFAULT_DEVICE_DTYPE_MAPPING`). I did not measure speed or quality of either.

### 1.5 Considered and left out

| Candidate | Why it is out |
|---|---|
| `onnx-community/Phi-4-mini-instruct-ONNX-GQA` | Left out as instructed. `q4f16` has two data chunks (1497 MB and 1429 MB) and `q4` has three. A model with two chunks failed to load in this project. |
| `onnx-community/Qwen3.5-0.8B-Text-ONNX` | Best candidate for the 1B transformers.js slot: MMLU-Pro 0.297, `q4f16` 448 MB and `q8` 895 MB, one data file each. The repository has no library tag and no pipeline tag, and nobody has seen it load. Add it after one leased load, as a second 1B entry on transformers.js. |
| `onnx-community/Qwen3.5-2B-ONNX`, `onnx-community/Qwen3.5-4B-ONNX` | Split into `decoder_model_merged` and `embed_tokens` files (the vision layout). The 4B `q4f16` decoder has two data chunks. Not a text-generation repository. |
| `onnx-community/gemma-4-E2B-it-ONNX` | Pipeline tag `any-to-any`. Decoder and embedding files are separate, about 3 GB together at `q4f16`. |
| `onnx-community/Qwen3-4B-ONNX`, `onnx-community/Llama-3.2-3B-Instruct-ONNX` | `q4f16` has two data chunks in each. |
| `onnx-community/Llama-3.2-1B-Instruct-ONNX` (in the catalog today) | MMLU-Pro 0.120 (TIGER-Lab), which is at chance. Its files (1039 MB and 1179 MB) are close in size to the Qwen2.5-1.5B files, and that model scores 0.32. The repository changed on 2026-10-28: the `q4f16` weights moved to one data file. Llama 3.2 license, gated base model. |
| `onnx-community/gemma-3-1b-it-ONNX` | Loads as one data file (728 MB and 1455 MB). MMLU-Pro 0.147 (vendor), below Qwen3.5-0.8B. Gemma license, gated base model. |
| `onnx-community/Qwen3-0.6B-ONNX`, `onnx-community/Qwen3-1.7B-ONNX` | Single files. No MMLU-Pro score in any source. Epoch GPQA for Qwen3-1.7B with reasoning off is 0.306, near chance. |
| Qwen3 on WebLLM (`Qwen3-0.6B`, `1.7B`, `4B`, `8B`) | In the installed list. No MMLU-Pro score. Epoch GPQA with reasoning off: 4B 0.436, 8B 0.475. Qwen3.5-9B scores 0.789 on the same run. Qwen3.5 replaces the family. |
| `gemma-4-E2B-it-q4f16_1-MLC` | Only in 0.2.89. MMLU-Pro 0.60 (vendor card), apache-2.0, 2700 MB download, 3387 MB of memory, needs `shader-f16`. It beats row 7 on both score and memory. Add it after the package floor moves to 0.2.89 and a person sees it load. |
| `LFM2.5-350M-q4f16_1-MLC` and `onnx-community/LFM2.5-350M-ONNX` | MMLU-Pro 0.200 (vendor card), better than SmolLM2-360M. The WebLLM build is only in 0.2.89. The license is `lfm1.0`, which I did not read. Both rows sit below the floor, so the gain is small. |
| `SmolLM3-3B-q4f16_1-MLC` | Only in 0.2.89. No MMLU-Pro score. |
| `Qwen2.5-7B-Instruct-q4f16_1-MLC` (in the catalog today) | MMLU-Pro 0.450 (vendor). Lower score and more memory (5107 MB) than rows 5 and 6. The router never chooses it. |
| `Llama-3.1-8B-Instruct-q4f16_1-MLC` | MMLU-Pro 0.443 (TIGER-Lab). Same reason. |
| `Llama-3.2-1B-Instruct-q4f16_1-MLC` (in the catalog today) | 0.12 at 879 MB. It serves only a local-only caller whose GPU fits 879 MB but not the 1629 MB of row 3. The owner can keep it as a tenth entry. |
| `Qwen2.5-1.5B-Instruct-q4f16_1-MLC` (in the catalog today) | 0.32 at 1630 MB. Row 3 has the same memory need and a newer family. Row 4 keeps the model on transformers.js. |

### 1.6 Which engine serves which step

| Step | WebLLM (needs WebGPU) | transformers.js (WebGPU or wasm) |
|---|---|---|
| 0.4B | row 1 | row 2 |
| 1B | row 3 | row 4 |
| 2B | row 5 | none |
| 4B | rows 6 and 7 | none |
| 8B | row 8 | none |

Steps 2B and up come from WebLLM only. No current model of that size has a transformers.js build with at most one data file per dtype. This is consistent with the ranking code: a `slowOnCpu` entry on a device without a GPU already ranks below the cloud.

## 2. The default floor and the Prompt API entry

### The floor: `DEFAULT_MIN_LOCAL_QUALITY = 0.5`

The 2B step scores 0.55. I propose 0.5 and not 0.55, for three reasons.

1. The scores around the boundary are vendor numbers from different teams: 0.553 for Qwen3.5-2B and 0.528 for Phi-4-mini. A floor of exactly 0.55 lets the third digit of two unverified numbers decide. It also puts a 4B model (row 7) below the floor.
2. The gap below is wide. The best entry under the floor scores 0.32. Any floor from 0.33 to 0.52 gives the same routing with this table. A round number in that range survives the next edit of the ladder.
3. The test in task T16 holds: every 2B entry (0.55) is at or above 0.5 and every 1B entry (0.30 and 0.32) is below it.

This departs from the wording of the spec ("the default is the quality of the 2B step"). The strict alternative is 0.55 with row 7 removed.

Effect with the default: a cached model from rows 5 to 8 serves. Rows 1 to 4 never serve while a cloud model is eligible. Every transformers.js row is in the second group.

### The Prompt API entry: keep 0.4, below the floor

What the Chrome documentation says (`https://developer.chrome.com/docs/ai/prompt-api`, page dated 2026-10-21, read through a summarizing fetch): the API uses Gemini Nano. The page gives no version and no size. The model runs on a GPU with more than 4 GB of memory, or on a CPU with 16 GB of RAM and 4 cores. I found no published MMLU-Pro score for it.

| Position | Reasons |
|---|---|
| At or above the floor (for example 0.5) | It costs no download. The answer starts fast and stays on the device. Its GPU requirement (more than 4 GB) is the class of the 4B step. Google ships it for production use. |
| Below the floor (0.4, as today) | It has no version and no published score, so any number is a guess, and Chrome can change the model under the same API. It can run on a CPU, where it is slow. The entry declares a 4000-token context and no tools. The spec says the built-in model follows the same rule as other local models. A guess must not pass a gate that scored models have to pass. |

**Recommendation: keep `quality: 0.4`, with `qualitySource: 'estimated'` and `qualityRef: 'estimated: Gemini Nano in Chrome, no version, no published score'`.** A caller who wants the built-in model sets `minLocalQuality: 0.4`.

The number 0.4 also fits the one place where it is compared. In `effectivePreference` in `src/pipeline/ranking.ts`, a cached local model outranks the built-in model only with a higher score. With 0.4, rows 5 to 8 outrank it and rows 1 to 4 do not.

## 3. Cloud lists

How to read the tables:

- **Id** is the exact API model id. The catalog id is the provider name, a slash, and this id.
- **Step** follows the spec: best sets `frontier: true` and quality 0.9, standard 0.7, cheap 0.5.
- **Context, tools, vision** come from the provider page where it states them. Otherwise they come from the public OpenRouter list (`https://openrouter.ai/api/v1/models`), which describes the same model on OpenRouter and can differ from the provider. The column "Capability source" says which.
- Prices are US dollars per million tokens, input then output, from the OpenRouter list. They are there to explain the step, not for the catalog.

### 3.1 Providers with their own models

**anthropic.** Verified on `https://platform.claude.com/docs/en/about-claude/models/overview` (raw page). The page states that all current models take images and tools.

| Step | Id | Context | Tools | Vision | Price | Capability source |
|---|---|---|---|---|---|---|
| best | `claude-fable-5-2` | 1000000 | yes | yes | 8 / 40 | provider |
| best | `claude-opus-5-5` | 1000000 | yes | yes | 4 / 20 | provider |
| standard | `claude-sonnet-5-5` | 1000000 | yes | yes | 2 / 10 | provider |
| cheap | `claude-haiku-5-5` | 1000000 | yes | yes | 0.10 / 0.50 | provider |

Out: `claude-opus-4-7`, `claude-sonnet-4-6` and `claude-haiku-4-5-20251001` are older generations. `claude-sonnet-4-5-20250929` is retired on the Claude API. The page recommends Opus 5.5 as the starting model, so the owner can prefer it in the standard step. I put it in best because of its price.

**openai.** Verified on `https://developers.openai.com/api/docs/models` (summarizing fetch). `https://platform.openai.com/docs/models` redirects there. The page says all four take images and functions and have a 1.05M context.

| Step | Id | Context | Tools | Vision | Price | Capability source |
|---|---|---|---|---|---|---|
| best | `gpt-6.2-astra` | 1050000 | yes | yes | 8 / 40 | provider |
| standard | `gpt-6.2-sol` | 1050000 | yes | yes | 2 / 10 | provider |
| cheap | `gpt-6.1-terra` | 1050000 | yes | yes | 1 / 5 | provider |
| cheap | `gpt-6-luna` | 1050000 | yes | yes | 0.10 / 0.50 | provider |

Out: `gpt-5`, `gpt-5-mini`, `gpt-4.1`, `gpt-4.1-mini`. The page does not list them among current models. I did not open the page of deprecated models.

**google.** Verified on `https://aistudio.google.com/docs/models` (summarizing fetch). `https://ai.google.dev/gemini-api/docs/models` redirects there. The page gives the ids and a 1M context for the Gemini 4 models. It does not state function calling.

| Step | Id | Context | Tools | Vision | Price | Capability source |
|---|---|---|---|---|---|---|
| best | `gemini-4-carbon` | 1048576 | yes | yes | 4 / 20 | id provider, rest OpenRouter |
| standard | `gemini-4-hydrogen` | 1048576 | yes | yes | 1.50 / 7.50 | id provider, rest OpenRouter |
| cheap | `gemini-3.8-flash` | 1048576 | yes | yes | 0.83 / 4.13 | id provider, rest OpenRouter |
| cheap | `gemini-3.5-flash-lite` | 1048576 | yes | yes | 0.30 / 2.50 | id provider, rest OpenRouter |

Out: `gemini-2.5-pro` and `gemini-2.5-flash` (both in the catalog today) are deprecated, and requests to them are rerouted. `gemini-4-neon` (3 / 15) sits between carbon and hydrogen. The page does not say how it differs from carbon, so I left it out. `gemini-4-argon` is deprecated with an end date of 2026-12-15.

**mistral.** Verified on `https://docs.mistral.ai/getting-started/models/models_overview/` and three model pages under `https://docs.mistral.ai/models/model-cards/` (summarizing fetches).

| Step | Id | Context | Tools | Vision | Price | Capability source |
|---|---|---|---|---|---|---|
| best | `mistral-large-4-0` | 1048576 | yes | yes (see note) | 0.70 / 2.10 | id and tools provider, rest OpenRouter |
| standard | `mistral-small-latest` | 262144 | yes | yes | 0.15 / 0.60 | provider |
| cheap | `ministral-8b-latest` | 262144 | yes | yes (see note) | 0.15 / 0.15 | id and tools provider, rest OpenRouter |

Notes: the model page of Mistral Large 4 lists image input, but its table of weights says the vision encoder is not applicable. Treat `vision` for it as unverified. The page for Ministral 8B shows an image icon without words. The alias `mistral-large-latest` (in the catalog today) is not on the page I read, so I propose the pinned id. `mistral-small-latest` resolves to `mistral-small-4-0-26-03`, also named `mistral-small-2603`. `ministral-8b-latest` resolves to `ministral-3-8b-25-12`. One doubt: `mistral-large-4-0` costs less than Claude Sonnet 5.5, yet the best step marks it `frontier`, and the default cost ceiling then excludes it. Out: `codestral-latest` is a code model and I did not look it up. `mistral-medium-latest` was deprecated on 2026-10-31.

### 3.2 Hosts and aggregators

A host serves open-weight models. Its best model is not in the class of `claude-fable-5-2`, yet the step numbers are shared by all providers. So the tables give two steps: the step inside the host, as the task asks, and the step I propose for the catalog. The rule is simple: the best model of a host enters the catalog as standard, and the rest as cheap. No host then holds a `frontier` entry, and every host has an eligible entry under the default `costCeiling`. This is decision 4 for the owner.

**groq.** Verified on `https://console.groq.com/docs/models` (summarizing fetch). The API list needs a key (HTTP 401).

| Step in host | Catalog step | Id | Context | Tools | Vision | Status | Capability source |
|---|---|---|---|---|---|---|---|
| best | standard | `openai/gpt-oss-120b` | 131072 | yes | no | production | context provider, rest OpenRouter |
| standard | cheap | `llama-3.3-70b-versatile` | 131072 | yes | no | production | context provider, rest OpenRouter |
| cheap | cheap | `openai/gpt-oss-20b` | 131072 | yes | no | production | context provider, rest OpenRouter |
| cheap | cheap | `llama-3.1-8b-instant` | 131072 | yes | no | production | context provider, rest OpenRouter |

Out: `qwen/qwen3-32b` (in the catalog today) is not on the page. `qwen/qwen3.8-27b` is on the page as a preview model, which Groq says can be withdrawn at short notice.

**cerebras.** Verified on `https://api.cerebras.ai/public/v1/models` (raw JSON, no key) and `https://inference-docs.cerebras.ai/models/overview`. The catalog is empty today.

| Step in host | Catalog step | Id | Context | Tools | Vision | Capability source |
|---|---|---|---|---|---|---|
| best | standard | `qwen-3.8-27b` | 65536 | yes | yes | provider |
| cheap | cheap | `gpt-oss-120b` | 65536 | yes | no | provider |

The documentation page gives two context sizes per model: one for the free tier and one for paid. They are 64k and 128k for the Qwen model, and 65k and 131k for `gpt-oss-120b`. The public endpoint reports 65536 for the Qwen model and 131072 for `gpt-oss-120b`. I propose the free-tier number, 65536, for both rows.

**sambanova.** Verified on `https://api.sambanova.ai/v1/models` (raw JSON, no key) and `https://docs.sambanova.ai/docs/en/models/sambacloud-models` (summarizing fetch).

| Step in host | Catalog step | Id | Context | Tools | Vision | Capability source |
|---|---|---|---|---|---|---|
| best | standard | `GLM-5.3` | 1048576 | unverified | no | context provider, vision provider |
| cheap | cheap | `MiniMax-M3.1-Flash` | 1048576 | unverified | yes | context provider, vision provider |
| cheap | cheap | `gpt-oss-120b` | 131072 | unverified | no | context provider, vision provider |

The documentation calls all four of its models preview models, for evaluation only. It does not state function calling. The OpenRouter list says the base models support tools, which does not prove that this host passes them through. `Meta-Llama-3.3-70B-Instruct` (in the catalog today) is gone from the list. `GLM-5.3` costs 2.80 / 8.80 on this host, more than Claude Sonnet 5.5 on input.

**nvidia.** Verified on `https://integrate.api.nvidia.com/v1/models` (raw JSON, no key, 31 ids) and `https://docs.api.nvidia.com/nim/reference/llm-apis` (summarizing fetch).

| Step in host | Catalog step | Id | Context | Tools | Vision | In live list | On reference page | Capability source |
|---|---|---|---|---|---|---|---|---|
| best | standard | `nvidia/nemotron-3-ultra-550b-a55b` | 262144 | yes | no | yes | yes | OpenRouter |
| cheap | cheap | `nvidia/nemotron-3.5-lightning-30b-a3b` | 262144 | yes | no | yes | yes | OpenRouter |

The two sources disagree. `meta/llama-3.3-70b-instruct` (in the catalog today) is on the reference page and not in the live list. `nvidia/nemotron-3.5-super-vl-120b-a12b` and `moonshotai/kimi-k3.1-pro` are in the live list and not on the reference page. I propose only ids that both sources show. The live list gives capabilities for one model only, so context and tools come from OpenRouter and are unverified for this host.

**openrouter.** Verified on `https://openrouter.ai/api/v1/models` (raw JSON, no key, 470 models). The catalog holds only free models today, and I kept that pattern. OpenRouter also serves every paid model above, which duplicates the other catalogs.

| Step in host | Catalog step | Id | Context | Tools | Vision | Capability source |
|---|---|---|---|---|---|---|
| best | standard | `nvidia/nemotron-3-ultra-550b-a55b:free` | 1000000 | yes | no | provider |
| cheap | cheap | `nvidia/nemotron-3.5-super-vl:free` | 1000000 | yes | yes | provider |
| cheap | cheap | `google/gemma-4-31b-it:free` | 262144 | yes | yes | provider |

All three ids in the catalog today are gone from the live list: `deepseek/deepseek-v4-flash:free`, `nvidia/nemotron-3-super-120b-a12b:free` and `meta-llama/llama-3.3-70b-instruct:free`. Free ids on OpenRouter do not last. The list also holds a router id, `openrouter/free` (context 200000, tools yes), which is likely to outlive single free models. I did not verify how it behaves, so it is not in the table.

**github.** Not verified. A call without a token to `https://models.github.ai/catalog/models` returns the two letters `OK` and no list. The catalog page on github.com did not render for an anonymous client. The catalog holds three ids today: `openai/gpt-4o-mini`, `meta/llama-3.3-70b-instruct` and `microsoft/phi-4`. They are from an older generation. I verified none of them.

**hyperbolic.** Not verified. `https://api.hyperbolic.xyz/v1/models` needs a key (HTTP 401). The documentation moved to `https://hyperbolic.ai/docs/` and names no model id on the pages I read. The one id in the catalog today (`meta-llama/Llama-3.3-70B-Instruct`) is not verified.

### 3.3 Hosts that are not worth keeping in the first release

| Host | Keep? | Why |
|---|---|---|
| groq | keep | Four production models, ids on a public page. |
| cerebras | keep | Two models, a public endpoint with full capability data. |
| openrouter | keep | Public list. Review the free ids before each release. |
| nvidia | keep, after one run | Two ids verified in both sources. Capabilities unverified. Run `bun run verify-catalogs` with a key first. |
| sambanova | doubtful | Every model is a preview model, and tools are unverified. Keep it only after `bun run verify-catalogs` passes with a key. |
| github | leave out | No id can be verified without a token, and the current ids look stale. |
| hyperbolic | leave out | No id can be verified without a key, and the catalog holds one model. |

Leaving a host out means an empty catalog file, as cerebras has today. The adapter stays.

### 3.4 The rule from the plan

Every provider with entries holds at least one entry that is not in the best step. This holds in all tables above, under both the host step and the catalog step.

## 4. What I could not verify

1. Whether any proposed build loads in a browser. I ran no model. This matters most for the four Qwen3.5 builds and for `q8` on wasm.
2. Whether the Qwen3.5 builds on WebLLM write thinking text into the stream, and in which mode the vendor measured MMLU-Pro.
3. What the WebLLM adapter does with a catalog id that the installed package lacks. A caller on 0.2.79 hits this with five of the eight rows unless the peer range changes.
4. The three Qwen3.5 scores below 9B. They are vendor numbers with no independent run.
5. Base or instruct variant for the TIGER-Lab rows of Qwen2.5-1.5B and SmolLM2-360M.
6. `peakMemoryMB` and `kvBytesPerCtxToken` for the new rows. I did not compute them. The rule lives in `scripts/refresh-local-catalogs.ts`. Task T14 deletes that script before task T16 applies this table. The rule needs a new home first.
7. The `lfm1.0` license text.
8. Every GitHub Models id and every Hyperbolic id.
9. Tools on SambaNova. Context and tools on NVIDIA. Vision on `mistral-large-4-0` and `ministral-8b-latest`. Function calling on the Google page (taken from OpenRouter).
10. The pages of OpenAI, Google, Mistral, Groq, SambaNova, NVIDIA and Chrome were read through a summarizing fetch. The ids in the tables are the ids that fetch returned. I compared each with the OpenRouter list where OpenRouter serves the model. A run of `bun run verify-catalogs` with keys remains the real test.
11. The version and size of Gemini Nano in Chrome today.
12. The Epoch GPQA numbers come from the zip fetched today. I did not read Epoch's run logs.

## 5. Decisions for the owner

1. **Floor value.** I recommend 0.5 in place of exactly 0.55, which keeps Phi-4-mini above the floor.
2. **Step of Qwen2.5-1.5B.** I recommend the 1B tag, because a 2B tag forces the floor down to 0.32.
3. **Prompt API.** I recommend 0.4, below the floor and marked `estimated`, because the model has no version and no published score.
4. **Hosts and the best step.** I recommend no `frontier` entry on a host: its best model enters as standard and the rest as cheap.
5. **WebLLM version.** I recommend the peer range `>=0.2.83` now, and 0.2.89 with Gemma 4 E2B only after a person sees it load.
6. **Hosts to drop.** I recommend empty catalogs for github and hyperbolic, and sambanova only after `bun run verify-catalogs` passes with a key.
