# The model ladder

The ladder is the short list of models that the router chooses from. This page says how the list is kept, what its quality numbers mean, and how to change it.

## The catalogs are kept by hand

Each provider has one catalog file, `src/adapters/<provider>-catalog.json`. The built-in browser model is a literal in `src/adapters/prompt-api.ts`. A person edits these files. No script writes them.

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

TODO(owner): put the approved ladder table here. The decision that fills it is the review of the ladder: which models sit on each size step and each price step, and the quality number of each.

Until then, the catalogs hold these rows:

- 25 cloud rows for 10 providers. The Cerebras catalog is empty.
- 8 local rows: 5 for WebLLM and 3 for transformers.js.
- 1 built-in row, `prompt-api/text`, with quality 0.4.

Every row is `estimated` today. Each `qualityRef` says that the number is carried over from the retired benchmark data. No row is `published` or `tier`.

## The floor and the ladder

The floor is the option `minLocalQuality`: a number from 0 to 1 that separates local models from the cloud. The default is 0.5 today, in `DEFAULT_MIN_LOCAL_QUALITY` (`src/pipeline/constants.ts`).

TODO(owner): set the final value of the default floor. The decision that fills it is the approved ladder, because the floor is a position on the ladder.

The rule of the floor:

- If a cloud model is eligible, a local model with a score below the floor does not serve. The router does not download it.
- The floor reads policy, not health. If the cloud is down, a local model below the floor still does not serve, and the call fails.
- If no cloud model is eligible, the floor does not apply. The best local model that fits the device serves, and `control.current` reports `belowFloor: true`.
- A score equal to the floor passes. `minLocalQuality: 0` turns the floor off. A pinned model bypasses the floor.

So a quality number near the floor decides more than a rank. It decides whether a device with a cloud provider uses that model at all.

With the rows of today and the default floor, two local rows pass:

| Row | Quality | `peakMemoryMB` |
|---|---|---|
| `webllm/Phi-4-mini-instruct-q4f16_1-MLC` | 0.503 | 8894 |
| `webllm/Qwen2.5-7B-Instruct-q4f16_1-MLC` | 0.602 | 12579 |

Every other local row is below the floor: the three other WebLLM rows, every transformers.js row and the built-in row.

The memory gate (`src/memory-budget.ts`) gives a page half of the device memory that the probe reports. A device that reports 16 GB or less has a budget of 8192 MB or less. Neither row fits that budget. So with a cloud provider and the default floor, such a device downloads no local model and stays on the cloud. When you set the floor or the memory numbers of the rows above it, keep this limit in mind.

## How to add or change a model

1. Find the build. A WebLLM row needs a build in the prebuilt list of MLC. A transformers.js row needs an ONNX repository on Hugging Face.
2. Edit the catalog file of the provider. Write the fields of the list below.
3. Run the checks of the next section.
4. Before a release, load each new local model in a browser, with and without WebGPU. A model that passes every script can still fail to load.

If you remove a row, search `examples/`, `README.md`, `CHANGELOG.md` and `docs/` for its id. A test (`tests/examples-model-ids.test.ts`) reads the examples, the README, and the code blocks of `CHANGELOG.md`, `docs/DESIGN.md`, `docs/DEPLOYMENT.md` and this page. If one of them names an id that no catalog holds, the test fails.

### The fields of a row

Every row:

- `id`: the provider name, a slash, and the model name of the provider. Example: `webllm/Qwen2.5-7B-Instruct-q4f16_1-MLC`.
- `quality`, `qualitySource`, `qualityRef`: see above.
- `contextWindow`, `tools`, `vision`: what the model can do. The router reads them to drop a model that cannot serve a call.
- `costTier`: `free`, `low`, `medium` or `high`, from the published prices of the provider. A local row is `free`.
- `frontier`: `true` for a model that `costCeiling: 'standard'` excludes.
- `typicalFirstTokenMs`: an approximate time to the first token.
- `step` and `family` (optional): the step of the row on the ladder and its model family. They stay in the catalog and do not reach the router.

A local row also has:

- `baseModelId`: the Hugging Face id of the base model.
- `sizeMB`, `vramMB`, `peakMemoryMB`, `kvBytesPerCtxToken`: the memory numbers. See the next section.
- `peakMemoryConfidence`: `extrapolated`, unless a person measured the number in a browser.
- `slowOnCpu`: `true` for a model that is too slow without WebGPU. The router ranks such a model below the cloud on a device with no GPU.
- `dtype` (transformers.js only): the ONNX build for each device kind, for example `{ "webgpu": "q4f16", "wasm": "q8" }`.

### Where the memory numbers come from

The memory rule is in one file, `scripts/local-memory-rule.ts`. It computes the four memory numbers from the size of the build and from the configuration of the model. No browser measured them.

Do not compute the numbers by hand. Run `bun run verify-local-catalogs`. It prints the numbers that the rule expects beside the numbers of the catalog, and flags a difference above 2%. Copy the expected numbers into the row.

If a transformers.js row has two builds, write the memory numbers of the larger build.

## How to check the catalogs

```sh
bun run verify-local-catalogs   # local rows against the prebuilt list of MLC and against Hugging Face
bun run verify-catalogs         # cloud rows against the model listing of each provider (needs provider API keys)
bun test tests/                 # the shape of every catalog, and the source of every quality number
```

Both scripts print what they find and write no file.

`verify-local-catalogs` checks that each build exists and that each `dtype` file exists. For each family in a local catalog, it also prints the prebuilt builds that the catalog lacks. When you look for a newer model, read that list.

The memory check needs the `config.json` of the base model. A gated repository answers 401 or 403 without a token, and the row then counts as not checked. The last line of the output states how many rows the memory check ran for. If the check ran for every row, the last line reads "Every check passed". With an unchecked row the script exits with code 3. `bun run verify-local-catalogs --allow-unchecked` accepts unchecked rows and exits with code 0. One row is unchecked today: the Llama 3.2 row of the WebLLM catalog, whose base repository is gated.

`verify-catalogs` needs the provider keys in the environment, so it is a manual step before a release.

## How a caller disagrees with the ladder

A caller does not edit the catalogs. The `quality` option replaces the number of a model for one router, as a map or as a function. The floor compares the replaced number. See the README.
