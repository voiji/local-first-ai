# Curated model ladder for the first release

Date: 2026-12-04. Status: reviewed by the owner on 2026-12-04. Tier: tracer (it recomposes parts that exist, and adds no new engine behavior).

## Goal

Release `ai-router` for text generation. A developer writes three lines and gets a model that streams text. The first answer comes from the cloud at once. A local model downloads in the background, and later answers come from the device. A device that cannot run a good enough local model stays on the cloud.

Vision, tool calling and other task profiles are postponed. The capability filters that exist today stay as they are.

## Why the benchmark pipeline goes

The library crawls 5008 benchmark entries from two sources to choose among 5 local base models and 25 cloud models. Both sources failed in 2026 and nobody noticed:

- The Hugging Face Open LLM Leaderboard froze on 2025-03-20. It holds no model released since.
- Artificial Analysis retired its endpoint on 2026-11-04 and rebased its index. Its free tier scores 165 models and none of the small local ones.

A survey on 2026-12-04 found no live open source that scores small models on coding, tool calling or vision. For general text, three live sources exist: the Epoch AI Benchmarking Hub, LMArena, and evaluation results on the Hugging Face Hub. Together they cover a little over half of the browser-ready models. No existing tool joins benchmark scores to browser builds.

The real choice is small: about five size steps, and one or two good models per step.

## The design

### 1. The catalogs become hand-kept

The catalog files in `src/adapters/*-catalog.json` keep their place, their shape and their loader. A person edits them. No script writes them.

Each entry keeps the fields the router reads today. Two things change:

- `qualitySource` takes three new values. `published` means the number follows a published score. `estimated` means no published score exists, and the number follows size and family. `tier` marks a cloud entry (see section 3). The values `aa`, `hf-blend`, `editorial` and `unknown` go away.
- A new optional field `qualityRef` names the evidence in a few words, for example `MMLU-Pro 0.41, Epoch AI 2026-12` or `estimated: 1.7B, Qwen3 family`.

This reverses one rule of `docs/DESIGN.md`: "every quality number traces to a benchmark, none is editorial". The new rule: the list is short and curated, and every number states where it comes from.

### 2. The local ladder

The WebLLM and transformers.js catalogs together hold 6 to 10 entries. The entries cover five size steps: about 0.4B, 1B, 2B, 4B and 8B parameters. Each step holds one or two current instruct models that have a prebuilt browser build today.

- Quality is one number in the range 0 to 1 for general text. Order comes first: a model that beats another on published general-text scores sits above it. Where two models have no common score, the larger and newer one sits higher and both are marked `estimated`.
- Memory fields (`sizeMB`, `vramMB`, `peakMemoryMB`, `kvBytesPerCtxToken`) come from the MLC prebuilt configuration and the existing extrapolation rule. `peakMemoryConfidence` stays `extrapolated` unless a person measured it.
- The router picks the strongest entry that fits the device. This is the existing memory gate and the existing preparation code. Nothing changes there.

### 3. Cloud models need no benchmark

Each cloud catalog lists the provider's current text models, at most four, in three steps: best, standard, cheap.

- The step sets the fields that the pipeline already reads: `frontier` is true for best, `costTier` follows the step, and `quality` is a fixed number per step (best 0.9, standard 0.7, cheap 0.5). `qualitySource` is `tier`.
- `costCeiling: 'standard'` still excludes the best step. `costCeiling: 'high'` still admits it.
- When two providers hold the same step, the order of the providers in the caller's configuration decides. This needs a stable sort and one test.

### 4. One floor decides between local and the cloud

Today a cached local model always ranks above every cloud model, whatever its quality. A phone that fits only a 0.4B model answers with it.

A new configuration field `minLocalQuality` (a number from 0 to 1) sets a floor. The default is the quality of the 2B step, so the two smallest steps do not serve by default.

- A local entry below the floor is dropped by the policy filter with a new drop reason, `localFloor`. The diagnosis that the router already gives for an empty candidate set names it.
- The preparation code does not download a model below the floor.
- If at least one cloud candidate is eligible, the floor applies. With no cloud provider, or with `privacy: 'local'`, the caller chose local only. The best local model that fits then serves, and `control.current` reports `belowFloor: true` so that an interface can warn.
- The built-in browser model (the Prompt API) follows the same rule.

### 5. One small script keeps the lists honest

`scripts/verify-local-catalogs.ts` exists and checks that each local build still exists. It gains one more output: for each family in the ladder, it prints newer prebuilt builds that the ladder does not hold. A person reads that and edits the ladder. The script changes no file.

`scripts/verify-catalogs.ts` stays as the check that cloud model names still exist. It needs provider keys, so it is a manual step before a release.

### 6. What is removed

- `data/benchmarks.json` and `data/benchmarks.lock`.
- `scripts/refresh-benchmarks.ts`, `scripts/refresh-catalogs.ts`, `scripts/refresh-local-catalogs.ts`, `scripts/benchmarks-schema.ts`, `scripts/verify-benchmarks.ts`, and the helper scripts that only those use.
- `src/registry/quality.ts` in its current form, which reads the benchmarks file.
- The `benchmarks-lock` gate row and the tests of the removed scripts.
- `docs/QUALITY_DATA.md` is replaced by a short page on how to edit the ladder.
- The unmerged lane `benchmarks` is discarded.

The public option `quality` (a per-model override map or a function) stays. It is how a caller disagrees with the ladder.

## Order of work

1. **Defects first.** Reproduce each of the five suspected defects on the board with a failing test. Then fix it, or close the row with the evidence. The two that matter most are ai-router-le8 and ai-router-40f. In the first, an upgrade can point at a model that does not fit. In the second, a transformers.js model can become current on a device that cannot run it. The other three are ai-router-34j, ai-router-87m and ai-router-7kl.
2. **The floor.** `minLocalQuality`, the drop reason, the preparation rule, `belowFloor`. Tests first.
3. **The catalogs.** Write the ladder and the cloud lists with current models. Remove the pipeline. The owner reviews the ladder as data: it is the one part where judgment matters most.
4. **The developer experience.** One runnable text example, a README that leads with it, `docs/DESIGN.md` and `CHANGELOG.md` updated.
5. **Release.** The owner publishes.

## Testing

- The floor: example tests at the boundary, and one property (no local entry below the floor is ever a candidate while a cloud candidate is eligible).
- The catalogs: a test asserts the shape and that each local step is present. It asserts that quality rises with the step inside a family. It asserts that every entry has a `qualitySource`, and that a `published` or `estimated` entry has a `qualityRef`.
- The browser sweep runs after each merge, as now.
- The mutation baseline is rerun after steps 1 and 2, because they change files in its scope.

## Out of scope

Task profiles, a speed class, a separate data package, a data file fetched at run time, evaluation runs of our own, native runtimes. Each can be added later without a change to what a caller writes today.

## Decided by the owner

2026-12-04: with no cloud provider configured, the responsibility is on the caller. The floor does not apply, the best local model that fits serves, and `control.current` reports `belowFloor: true`. The router does not refuse the request.

2026-12-04, second decision: the floor looks at policy only, not at health. If the cloud is down or the device is offline, a cached local model below the floor does not serve, and the call fails with a clear error. A caller who wants the weak model in that case sets `minLocalQuality: 0`.

## Added after the investigation of ai-router-3e3

These three belong to step 1 of the order of work.

- After a transformers.js session fails to start, no other transformers.js session can start in that page. This is a defect in `@huggingface/transformers` 4.2.0. The router treats every transformers.js entry as unusable until the page reloads, says so in the attempt error, and moves on to the next provider.
- Each transformers.js catalog entry names its build for each device kind (for example `q4f16` with a GPU, `q8` without one). The adapter passes it. The memory fields describe that build.
- Phi-4-mini stays out of the transformers.js ladder until a person sees it load in a browser.
