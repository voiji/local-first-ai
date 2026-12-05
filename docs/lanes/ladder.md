# Lane: ladder (task T16, the approved ladder applied)

Task T16 of `docs/specs/2026-12-04-curated-ladder-plan.md`. The data source is `docs/lanes/ladder-proposal.md`, with the six decisions of the owner. The work was done on 2026-12-05.

**VERIFY-DONE (2026-12-05, orchestrator, Chrome 158): webllm/Qwen3.5-2B-q4f16_1-MLC loaded and answered in six runs. The stream DID carry thinking text. The adapter now turns thinking off for the Qwen3.5 builds and removes the empty block (`src/adapters/webllm-thinking.ts`). After the change: "The capital of France is Paris." from `doGenerate`, and a stream with no `<think>` text.

**VERIFY-DONE (2026-12-05, orchestrator, Chrome 158, Apple M1 Pro): at a window of 8192 the model added 3968 and 4011 MB with a prompt of 2837 tokens, and 4324 MB with a prompt of 6037 tokens. The row holds `peakMemoryMB: 4324` (measured) and `contextWindow: 8192`. A first number (3650) was derived with a cache size 4 times too large, and the review caught it. The tests are in `tests/prep-targets.test.ts`. The numbers and the method are in `docs/LADDER.md`.

**VERIFY-DONE (2026-12-05, orchestrator, Chrome 158): the default flow on the final catalog, with a cloud key, the default floor and a stubbed cloud answer. Device set to 16 GB (8192 MB): the first call came from the cloud, the preparation downloaded `webllm/Qwen3.5-2B-q4f16_1-MLC` and sent `upgrade` after 19.3 s, and the second call came from the device with the text "The capital of France is Paris." One cloud request in total. Device set to 8 GB (4096 MB): no preparation started, and both calls came from the cloud.

The fit test is this: with the default budget (4096 MB), the default floor, a device with WebGPU and a cloud provider, the preparation target is not null and is at or above the floor. It is false, also with the measured number: 4324 MB is above 4096 MB. A device that reports 16 GB (8192 MB) gets the model. `ai-router-8gu` stays open for the 8 GB device.

## The decisions that were applied

1. `DEFAULT_MIN_LOCAL_QUALITY` stays 0.5.
2. Qwen2.5-1.5B on transformers.js carries the step tag 1B.
3. The Prompt API entry: quality 0.4, `estimated`, reference `estimated: Gemini Nano in Chrome, no version, no published score`.
4. No `frontier` entry on a host. The best model of a host is standard (0.7), the rest cheap (0.5). A provider with its own models has best (0.9, `frontier`), standard and cheap. Both `claude-fable-5-2` and `claude-opus-5-5` are best.
5. The WebLLM peer range becomes `>=0.2.83`. This lane did not edit `package.json`. Another lane owns it.
6. `github`, `hyperbolic` and `sambanova` have empty catalog files. The adapters stay.

## What changed

- **WebLLM catalog:** six rows, which are rows 1, 3, 5, 6, 7 and 8 of the proposal. Three rows left: Llama-3.2-1B, Qwen2.5-1.5B and Qwen2.5-7B.
- **transformers.js catalog:** two rows, SmolLM2-360M and Qwen2.5-1.5B. The Llama-3.2-1B row left. Both rows keep the `dtype` pair and the memory fields of main. Only `quality`, `qualitySource`, `qualityRef`, `family` and `step` changed.
- **Cloud catalogs:** 26 rows for 8 providers, all `tier`. Three catalogs are empty.
- **Prompt API literal** (`src/adapters/prompt-api.ts`): the reference text changed. The number was already 0.4.
- **`scripts/local-memory-rule.ts`:** `archFromHfConfig` reads a nested `text_config` when the top level states no architecture. No constant changed.
- **`src/adapters/webllm.ts`:** `mlcToBaseModelId` knows `Qwen3.5-…` ids.
- **Tests:** new `tests/ladder.test.ts` (27 tests). The test "no cloud row is `tier` today" is replaced by "every cloud row is marked tier". Tests that named a removed id name a current one.
- **Model ids:** `examples/pinned.ts`, `examples/quality-override.ts`, `examples/playground.ts`, `README.md` and one id in `docs/DESIGN.md`. The pin of `examples/playground.ts` is now `webllm/SmolLM2-360M-Instruct-q4f16_1-MLC`. It was the Llama-3.2-1B row, which stated no peak memory and so passed the memory gate on any device. SmolLM2-360M (1256 MB) is the only WebLLM row whose peak fits a default browser.
- **Documents:** `docs/LADDER.md`, the "Current state" section of `CLAUDE.md`, one ledger line of the plan.

## Memory numbers of the WebLLM rows

`vramMB` is the `vram_required_MB` of the MLC record in the installed `@mlc-ai/web-llm` 0.2.83, rounded. `kvBytesPerCtxToken` and `peakMemoryMB` are the output of `scripts/local-memory-rule.ts`. `peakMemoryMB` is the peak at 4096 tokens of context. The two columns to its right add the key-value cache for a larger window: `kvBytesPerCtxToken × (window − 4096)`. `sizeMB` is the size of the weights repository from section 1.3 of the proposal. Every number is extrapolated. No browser measured one.

| Row | Step | `contextWindow` | `sizeMB` (download) | size the rule states | `vramMB` | `kvBytesPerCtxToken` | `peakMemoryMB` | peak at 8192 | peak at 16384 | peak at the row's window | fits 4096 MB |
|---|---|---|---|---|---|---|---|---|---|---|---|
| SmolLM2-360M | 0.4B | 8192 | 198 | 320 | 376 | 40960 | 1256 | 1416 | 1736 | 1416 | yes |
| Qwen3.5-0.8B | 1B | 4096 | 427 | 1385 | 1629 | 49152 | 4270 | 4462 | 4846 | 4270 | no |
| Qwen3.5-2B | 2B | 16384 | 1032 | 1909 | 2245 | 49152 | 5737 | 5929 | 6313 | 6313 | no |
| Qwen3.5-4B | 4B | 16384 | 2280 | 3288 | 3868 | 131072 | 9918 | 10430 | 11454 | 11454 | no |
| Phi-4-mini | 4B | 16384 | 2079 | 2922 | 3438 | 131072 | 8894 | 9406 | 10430 | 10430 | no |
| Qwen3.5-9B | 8B | 16384 | 4827 | 5468 | 6433 | 131072 | 16022 | 16534 | 17558 | 17558 | no |

The gate at load time (`fitsMemoryBudget`) reads `peakMemoryMB` at 4096 tokens, whatever the `contextWindow` of the row. The gate per call adds the cache for the tokens of that call.

## The stop

The first brief asked for the largest window at which Qwen3.5-2B fits the default budget of 4096 MB. No window fits. The rule gives 5737 MB at 4096 tokens. The cache is 192 MB of that at 4096 tokens and 768 MB at 16384. The rest follows from the size that the rule states, 1909 MB, which is 85% of the GPU memory of the MLC record. The repository holds 1032 MB.

The work stopped there with no commit. The orchestrator then took the measurement and the fit test, and kept the windows of the proposal.

With the measured download size in place of the rule's size, and the same formula, Qwen3.5-2B gives 3282 MB at 4096 tokens and 3858 MB at 16384. That is arithmetic, not a result. The activation multiplier of the rule was calibrated together with the old size.

## Output of `bun run verify-local-catalogs`

The script exits with code 1. It flags `sizeMB` of all six WebLLM rows. Every other check passes. The memory check ran for 8 of 8 rows. The gated repository of Llama 3.2 is no longer in a catalog, so no row is unchecked.

```text
== WebLLM (src/adapters/webllm-catalog.json) ==
  OK    webllm/SmolLM2-360M-Instruct-q4f16_1-MLC
      FLAG sizeMB               catalog      198   rule      320  (differs)
  OK    webllm/Qwen3.5-0.8B-q4f16_1-MLC
      FLAG sizeMB               catalog      427   rule     1385  (differs)
  OK    webllm/Qwen3.5-2B-q4f16_1-MLC
      FLAG sizeMB               catalog     1032   rule     1909  (differs)
  OK    webllm/Qwen3.5-4B-q4f16_1-MLC
      FLAG sizeMB               catalog     2280   rule     3288  (differs)
  OK    webllm/Phi-4-mini-instruct-q4f16_1-MLC
      FLAG sizeMB               catalog     2079   rule     2922  (differs)
  OK    webllm/Qwen3.5-9B-q4f16_1-MLC
      FLAG sizeMB               catalog     4827   rule     5468  (differs)

6 checks failed. The memory check ran for 8 of 8 rows and did not run for 0.
```

The lines for `vramMB`, `peakMemoryMB` and `kvBytesPerCtxToken` read `ok` for every row and are left out here. Both transformers.js rows read `ok` on every dtype file and every memory field.

## What an empty catalog does

The Cerebras catalog was empty before this lane. The same behavior now holds for `github`, `hyperbolic` and `sambanova`, and `tests/ladder.test.ts` pins it:

- If the provider is the only one configured, `aiRouter()` throws `EmptyCandidatePoolError`. The message ends with `(enabled: <provider>)`.
- If the provider is configured beside a provider with rows, it adds no candidate. The router starts. I did not look for an event or a warning that reports the empty provider.

## Assumptions made in place of a question

1. **`costTier`.** Only `free` against not `free` changes ranking. A model maker's rows follow the prices of the proposal: `high` from 4 dollars per million input tokens, `medium` from 1 dollar, `low` below. All three Mistral rows are `low`. A row that stays keeps its value (`groq/openai/gpt-oss-120b` is `free`, `groq/llama-3.3-70b-versatile` is `low`). The two new Groq rows are `low`. Both Cerebras rows are `free`, because the rows state the context of the free tier. Both NVIDIA rows are `low`, as the old row was. The OpenRouter rows are `free`.
2. **`typicalFirstTokenMs`.** A row that stays keeps its value. A new row holds a round number for its step. Nobody measured one.
3. **`capabilitySource`.** It follows the column "Capability source" of the proposal: `provider` when the provider page gave every value, `openrouter` otherwise.
4. **`tools: true` on every WebLLM row.** The rows that left held `true`, and the new rows follow them. Nobody saw a Qwen3.5 build call a tool.
5. **`typicalFirstTokenMs` and `tools` of the transformers.js rows** are the values of main.
6. **A tie on the best step.** Every provider's best row holds 0.9, and Anthropic holds two. Three tests need one best model: `tests/index-wiring.test.ts` (the upgrade after a cooldown), `tests/index-options.test.ts` (the preparation that the connection ends) and `tests/provider-order.test.ts` (the score decides without a tie). Each now sets one `quality` override that breaks the tie. Without it, a router that failed over from `claude-fable-5-2` to `claude-opus-5-5` stays there and emits no `upgrade`, because the scores are equal.
7. **The failover test** (`tests/mixed-provider-failover.test.ts`) took its third real entry from Hyperbolic. It takes it from Cerebras now. The hosts hold two step values, so two of its three entries tie. The weakest entry is listed first, so the test still tells quality order from list order.

## Fixtures with a GPU buffer of 2000 MiB

No fixture changed. `tests/local-floor.test.ts`, `tests/index-control.test.ts` and `tests/prep-targets.test.ts` use a device with a 2000 MiB buffer and a 5000 MB budget. Each of them needs a device that loads the small models and not the large ones. Qwen3.5-2B (2245 MiB, peak 5737 MB) is now one of the large ones, which is what these tests want. The best model that fits is Qwen3.5-0.8B, below the default floor. The guards of the fixtures throw if that stops being true, and none threw.

The fit test, when it is written, needs a device with a buffer of at least 2245 MiB.

## Departures from the proposal

1. **`sizeMB` of the transformers.js rows.** Section 1.4 proposes the `q8` sizes and the dtype pair `q4f16` and `q8`. The rows keep the values of main, as the brief says: those pairs loaded in real Chrome.
2. **`vision: false`** for `mistral-large-4-0` and `ministral-8b-latest`. The proposal says "yes (see note)" and marks both unverified.
3. **`contextWindow` of the two Cerebras rows is 65536.** The public endpoint reports 131072 for `gpt-oss-120b`. The row states the free tier.
4. **`peakMemoryMB` and `sizeMB` of a WebLLM row disagree by design.** The proposal did not compute the peak. See the memory table.

## What looked wrong in the proposal

1. The note on row 7 says that row 5 "needs less memory (2245 MB against 3438 MB)". Those are GPU memory at 4096 tokens, not the peak that the budget gate reads.
2. Section 1.3 says that the existing rule covers a larger window. It did not check that a row fits a default browser.
3. Section 3.1 lists two best rows for Anthropic and one for every other provider. The plan's rule holds either way.
4. One sentence named the deleted refresh script without a word that marks it as deleted. The drift guard of the pre-commit hook refused every commit on the lane. The sentence now says that the script is deleted.

## Outside the allowlist

Changed, each as small as the blocked step needed:

1. `docs/lanes/ladder-proposal.md`, one sentence (item 4 above). Without it no commit passes the hook.
2. `docs/DESIGN.md`, one model id in a code block. `tests/examples-model-ids.test.ts` reads that block, and the brief requires the test to pass.
3. `README.md`, one sentence of prose beside the id strings. It said that two local models pass the floor and named Qwen2.5-7B with its memory number. It now says four, and names Qwen3.5-2B with 5737 MB. An id swap alone made the sentence false.

Not changed, and stale after this lane:

1. Header comments of adapters that describe old rows: `src/adapters/anthropic.ts` (names `claude-opus-4-7`), `src/adapters/openai.ts` (`gpt-5`), `src/adapters/google.ts` (`gemini-2.5-pro`), `src/adapters/openrouter.ts` (a pin on `deepseek/deepseek-v4-flash:free`), `src/adapters/cerebras.ts` ("The catalog holds no row today"), `src/adapters/mistral.ts` (says that `costTier` marks its paid rows medium or high, and all three rows are `low` now).
2. Comments that use a removed local id as an example: `src/probes/browser.ts`, `src/adapters/webllm.ts`, `src/adapters/transformers-js.ts`, `src/quality.ts`.
3. `package.json`: the WebLLM peer range (decision 5).
4. `CHANGELOG.md`: I did not read it for removed ids in prose. Its code blocks pass the id test.
5. Fixtures of the provider probes (`tests/fixtures/*.json`) and `tests/provider-probes.test.ts` hold old ids. They are sample answers of a provider, not catalog data, and their tests pass. `tests/local-catalog-checks.test.ts` and `tests/local-memory-rule.test.ts` name builds that no catalog holds, as inputs of pure functions.
6. `playwright/tests/local-shared.pwtest.ts` names three removed ids, at lines 131, 132 and 137: `Llama-3.2-1B-Instruct-q4f16_1-MLC` and `onnx-community/Llama-3.2-1B-Instruct-ONNX` as the second model of the scenario `worker-two`, and `webllm/Qwen2.5-1.5B-Instruct-q4f16_1-MLC` as the model of `worker-release` that cannot load. A leased run of those scenarios pins an id that no catalog holds. `playwright/` is outside the allowlist, and this lane ran no browser.

## Test counts

- Before the lane's work, on the merged base: 1355 tests in 74 files, 1354 passed and 1 failed. The failure was the drift guard on the proposal sentence.
- After: 1384 tests in 75 files, 1384 passed and 0 failed.
- `bun run typecheck`, `bun run typecheck:examples`, `bun run lint` and `bun run build` pass.
- `bun run verify-local-catalogs` exits with code 1, as shown above.
- No test was skipped.
- `bun run verify-local-catalogs` is in no gate and not in `bun run ci`, so its exit code turns no other check red.
- Not run: the browser sweep, Playwright, `bun run mutation`, `bun run gates`, `bun run verify-catalogs` (it needs provider keys).

## Board changes owed

No board write was made in this lane.

1. **`ai-router-8gu` stays open.**
   What it is: with the extrapolated numbers, no local model at or above the floor fits a default browser. The text of the row names the old rows (8894 and 12579). The rows above the floor are now Qwen3.5-2B (5737), Phi-4-mini (8894), Qwen3.5-4B (9918) and Qwen3.5-9B (16022).
   Default on silence: the cloud answers every call in a default browser.
   Cost of a wrong default: high. The headline promise of the release does not happen with the defaults.
   Condition: a human decision, after the measured peak memory of `webllm/Qwen3.5-2B-q4f16_1-MLC`.

2. **New row: the size constant of the memory rule is wrong for every WebLLM row.**
   What it is: `WEBLLM_SIZE_PER_VRAM = 0.85` in `scripts/local-memory-rule.ts` gives 1909 MB for Qwen3.5-2B. The repository holds 1032 MB. The gap shows on all six rows (320 against 198 for SmolLM2-360M). The catalog holds the real size, so the check flags six fields.
   Default on silence: `bun run verify-local-catalogs` exits with code 1 on every run.
   Cost of a wrong default: a person learns to ignore the exit code, and a real difference hides among six expected flags.
   Condition: `bun run verify-local-catalogs` exits with code 0.

3. **New row: the rule's peak for every WebLLM row at or above the floor exceeds the largest budget a browser can report.**
   What it is: the largest budget is 4096 MB (half of the 8 GB that Chrome reports at most). The rule's peaks at 4096 tokens are 5737, 8894, 9918 and 16022 MB. Qwen3.5-0.8B (4270 MB) also exceeds it, which matters for a caller with no cloud provider.
   Default on silence: the memory gate refuses these rows in every default browser.
   Cost of a wrong default: if the rule overestimates, devices that can run a 2B model never try.
   Condition: `grep -c '"peakMemoryConfidence": "measured"' src/adapters/webllm-catalog.json` prints a number above 0.

4. **New row: `CLAUDE.md` names `AGENTS.md`, and no such file exists.**
   What it is: "Read these first" lists `AGENTS.md` as the code policy. The file is not tracked. The brief asked for the "Current state" text there as well, which was skipped.
   Default on silence: the reference stays.
   Cost of a wrong default: an agent looks for a policy file that does not exist. The five rules are still enforced by the lint scripts.
   Condition: `test -f AGENTS.md` exits 0, or `grep -c "AGENTS.md" CLAUDE.md` prints 0.

5. **New row: comments in `src/` name model ids that left the catalogs.**
   What it is: the files of "Outside the allowlist", items 1 and 2.
   Default on silence: the comments stay.
   Cost of a wrong default: low. A reader sees an old id in a comment.
   Condition: `git grep -n -E "claude-(opus|sonnet)-4|gpt-5|gemini-2\.5|deepseek-v4|Llama-3\.2-1B|holds no row today" -- src ':!src/adapters/*-catalog.json'` prints nothing.

6. **New row: the cloud model ids are unverified.**
   What it is: the proposal read the pages of OpenAI, Google, Mistral, Groq and NVIDIA through a summarizing fetch. The ids in those catalogs are the ids that fetch returned.
   Default on silence: the ids ship as they are.
   Cost of a wrong default: high for a wrong id. Every call to that row fails at the provider, and the router fails over.
   Condition: a human runs `bun run verify-catalogs` with provider keys and it exits 0.

7. **New row: an empty provider beside a provider with rows is silent.**
   What it is: a caller who configures only `github`, `hyperbolic` or `sambanova` gets `EmptyCandidatePoolError`. A caller who configures one of them beside another provider gets a router that never uses the key. I found no report of that, and did not search for one.
   Default on silence: the behavior stays, as it was for Cerebras.
   Cost of a wrong default: a caller believes a host is in use.
   Condition: a human decision on whether `aiRouter()` reports a configured provider with no row.

8. **New row: the browser scenarios pin removed models.**
   What it is: `playwright/tests/local-shared.pwtest.ts` pins three ids that left the catalogs (item 6 of "Outside the allowlist").
   Default on silence: the scenarios `worker-two` and `worker-release` fail or test nothing on their next leased run.
   Cost of a wrong default: a leased browser run is spent on a missing model id.
   Condition: `git grep -n -E "Llama-3\.2-1B|Qwen2\.5-1\.5B-Instruct-q4f16_1-MLC" -- playwright` prints nothing.

9. **The mutation baseline is stale.**
   What it is: `src/adapters/prompt-api.ts` is in the `mutate` list and changed (one comment and one string). This lane did not run the mutation run.
   Default on silence: the plan's mutation rerun after the merge.
   Cost of a wrong default: `bun run gates` stays red at `mutation-score`.
   Condition: `node scripts/check-mutation.mjs` exits 0.
