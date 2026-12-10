# Lane: load-spike (board row ai-router-4em)

The owner decided on 2026-12-10 that `peakMemoryMB` of a local catalog row includes the load spike of the model. The field holds the most memory the model needs at any time, not only in the prompt phase. This lane applied that decision to the 2B row, its tests and its docs.

The work was done on 2026-12-10, on branch `lane/load-spike`, base `0c3598f`. It is a tracer: one data value, its tests and its docs.

## What changed

- `webllm/Qwen3.5-2B-q4f16_1-MLC` (`src/adapters/webllm-catalog.json`): `peakMemoryMB` 4324 to 5935. `peakMemoryConfidence` stays `measured`. The other fields are unchanged. The row has no field or comment that says what the measurement covers, so nothing else in the row changed.
- 5935 MB is the highest sample of the load phase over 23 cached loads. The source is `docs/lanes/measure-peak.md`: the section "The load spike", and the table under "The value that matches the gate's definition". The method is the same as for 4324: the highest sample minus the browser before the load. The samples came every 500 ms, so the true top of the spike can be higher. No margin was added.
- `scripts/measure/analyze.ts`: the gate comparison read a fixed 4324. It now reads `peakMemoryMB` of the 2B row from `src/adapters/webllm-catalog.json` with a small valibot schema. If the row has no number, the script throws. The script runs under node, so it imports nothing from `src/`. Run on an empty directory, it prints `row 5935`. Its output no longer reprints the two "4324 (today)" lines of `docs/lanes/measure-peak.md`. That report is a record of 2026-12-09 and is not changed.
- Tests: see "Changed test assertions".
- Docs: `docs/LADDER.md`, `README.md`, `CHANGELOG.md` and `CLAUDE.md`. In `docs/LADDER.md` the table row, the device section, the rule paragraph and the measured-row paragraph changed. A new subsection "What `peakMemoryMB` covers" holds the decision. In `CHANGELOG.md` the known limit changed, and the sum of the 4B and 2B pair went from 13858 to 15469.

The effect, checked against the code. Chrome gives a page half of the reported memory (`classifyTabBudgetMB` in `src/probes/device.ts`). The gate subtracts the peak of each other loaded model (`heldByOthersMB` in `src/memory-budget.ts`).

- A device that reports 16 GB (8192 MB) still loads the 2B model alone. 2257 MB is left beside it.
- A device that reports 32 GB (16384 MB) still holds the 2B and 4B models together: 5935 + 9534 = 15469.
- On 8192 MB, the 0.8B model no longer loads beside a loaded 2B model (2257 left, 2884 needed). The 2B model no longer loads beside a loaded 0.8B model (5308 left). SmolLM2-360M (1256) still loads beside the 2B model. With 4324, both pairs fitted.
- A device that reports 8 GB (4096 MB) stays on the cloud, as before.

## The check of the other rows

### webllm/Qwen3.5-0.8B-q4f16_1-MLC (2884, measured)

2884 already covers its load by the same method. It is the highest sample of any 0.8B run in `docs/lanes/measure-peak.md`, and that sample was the end of a load (at 3983 tokens). The load floor of the 0.8B model is 1424 to 2074 MB, under its prompt phase. The row is unchanged. The same sampling limit applies. The ceiling (the sum of the lifetime peaks of every process) was at most 3917 MB in any 0.8B run. So the true peak is between the sample and that ceiling.

### The extrapolated rows

The rule is `peakMemoryMB` in `scripts/local-memory-rule.ts`: the size of the build, plus 1.8 times that size for activations, plus the key-value cache at 4096 tokens, plus a fixed 200 MB. `tests/local-memory-rule.test.ts` checks that every extrapolated row equals the rule. The rule has no term for a load spike. Its activation term was calibrated on Llama-3.2-1B and Qwen2.5-1.5B at 4096 tokens of context, and nothing records whether that calibration saw a load.

The one measured comparison: the rule gives 5593 MB for the 2B model, and the highest load sample is 5935 MB, 6% above the rule. For the 0.8B model the rule (4126) is above every sample and above the ceiling (3917). So the rule covers the spike for one of two measured models and misses it for the other. Nothing shows that it covers the spike of a larger model.

The rows that are not `measured`, all unchanged:

- WebLLM: `SmolLM2-360M-Instruct` (1256), `Phi-4-mini-instruct` (8894), `Qwen3.5-4B` (9534), `Qwen3.5-9B` (15638).
- transformers.js: both rows (1393 and 4529), from the same rule (`transformersJsMemory`). A comment in `src/registry/index.ts` says that ONNX runtime web needs about 2 to 3 times the size on disk during init. The rule gives 2.8 times plus the cache and 200 MB. Nobody measured whether that covers the load.

The likely answer is that the extrapolated numbers do not cover a load spike for the 2B-sized and larger models. A board row is proposed under "Board changes owed".

## Changed test assertions

Each test below reads the real catalog row, so each one moved to 5935. If you remove the subtraction or the gate, every case still fails.

- `tests/local-memory-rule.test.ts`: the test "their peak is below the rule" asserted that both measured rows are below the rule. That is false now, because the fact changed: 5935 is above 5593. The test is split. One test keeps the GPU memory and cache bytes check. A new test pins the relation per row: `['Qwen3.5-0.8B', 2884, 4126, 'below']` and `['Qwen3.5-2B', 5935, 5593, 'above']`. The table test pins 5935.
- `tests/prep-targets.test.ts`: the boundary of the 2B row moved from 4323 / 4324 to 5934 / 5935. Two cases pass unchanged: "16 GB gets 2B and nothing else" and "2B passes the gate at its whole window on 16 GB". At 8192 tokens the gate gives 5935 + 48 MB, under 8192.
- `tests/memory-prep-start.test.ts`: the pair boundary moved from 13857 / 13858 to 15468 / 15469. The comments of the 6144 and 12288 cases now say 209 and 6353 MB. At 6144 MB the 2B model still loads alone (5935).
- `tests/memory-failover.test.ts`: the refusal case moved from 6144 MB to 8192 MB (`TIGHT_MB`). That is the budget where the original finding was seen. The case where 0.8B fits beside 2B moved from 8192 MB to 12288 MB (`ROOMY_MB`, 6353 MB left). The header is rewritten: without the second check, the page held 8819 MB.
- `tests/memory-loaded-models.test.ts`: `TIGHT_MB` moved from 6144 to 8192. It still meets 5935 + 1256 <= T < 5935 + 2884: SmolLM2 fits beside 2B and 0.8B does not. The case "0.8B fits beside 2B" moved to 12288 MB in a describe of its own. The hand-made snapshot with no tab budget moved from `memoryGB: 12` to 16. The 4B comments say 6353 and 10449 MB. The record entries pin 5935.
- New case in `tests/memory-loaded-models.test.ts`: the 2B model fits 8192 MB alone and not the 5308 MB that a loaded 0.8B leaves. It fails with 4324. The docs state this effect, so a test pins it.

No test is a pure fixture with no tie to the catalog. Every pin of 4324 under `tests/` read the catalog row.

## Verification

- `bun run ci` after the data and test commits: exit 0, 1974 pass, 0 fail, of 1974 tests in 99 files.
- `bun run ci` after the docs and the new case, and again on the final tree: exit 0, 1975 pass, 0 fail, of 1975 tests in 99 files.
- `bun test` with only the catalog edit, before any test edit: 1962 pass, 11 fail, of 1973. The 11 failures were the pins listed above. This shows that the tests read the catalog.
- `node scripts/measure/analyze.ts` on an empty directory: prints `row 5935` from the catalog.
- `bun run gates` at `320b0fa`: exit 1. Of 23 rows, 20 ran: 15 ok, 4 skip, 1 fail. The failed row is `mutation-score`. It has no mutation stamp, and 10 files in its scope changed since its baseline at `717cc4b`. None of those 10 files is in the diff of this lane (`git diff --stat 0c3598f..HEAD`). The row was not run at the base. The three rows after it (`type-check`, `test`, `build`) did not run. `bun run ci` covers all three, and it passed. The rows `e2e-freshness`, `review-undone`, `lane-pending` and `parked-items` passed.
- `bun run verify-local-catalogs` was not run. It needs the network. By the rule it still flags `peakMemoryMB` of the 2B row (5935 against 5593 is more than 2%), as it flagged 4324.

## The browser sweep

`E2E_PORT=3203 bash scripts/e2e-full.sh` ran once at `05e54aa` (the data, test and script commits): 14 passed, 0 failed, 8 skipped, of 22. The stamp names `05e54aa`. The 8 skipped specs download a model and run only on request. No spec that ran loads the 2B model, so the sweep does not check the new number in a browser. The commits after `05e54aa` change one unit test and docs.

## Assumptions

- The brief names the table near line 155 of `docs/lanes/measure-peak.md`. The value 5935 is in the row "Load phase, highest sample, 23 cached loads" (3126 to 5935). The load floor (3343 to 5035) is a different statistic. `docs/LADDER.md` keeps both apart.
- `CHANGELOG.md` has no unreleased section. The top section is 1.0.0, which is not released yet. The two lines of that section that state the number changed, and no new entry was added.
- `TIGHT_MB` in two test files moved to 8192 MB, the budget of a 16 GB device, instead of a new odd budget. That keeps each test on a device that exists.

## Outside the file list

These are reported, not changed:

- `docs/board.jsonl`, row `ai-router-fvt`: "Qwen3.5-2B is measured (4324 MB against 5593 from the rule)". With 5935, the 2B row is above the rule. A board write on main can update the text.
- `src/memory-budget.ts` (`fitsMemoryBudgetAtCtx`) and `src/registry/index.ts` (`kvBytesPerCtxToken`): both comments say that WebLLM rows lack `kvBytesPerCtxToken`. Every WebLLM row has it today. This is older than this lane.
- `src/registry/index.ts`: the comment on `peakMemoryMB` says "required to load + run this model". That agrees with the decision, so it needs no change.
- `docs/lanes/measure-peak.md`, `docs/lanes/ladder-nano.md` and `docs/lanes/ladder.md` name 4324 as the row of their day. They are records and stay.

## Left undone

- Whether the extrapolated rows cover a load spike. -> dismissed: owed under ## Board changes owed (docs/lanes/load-spike.md)
- The stale text of board row `ai-router-fvt` (4324 against 5593). -> dismissed: owed under ## Board changes owed (docs/lanes/load-spike.md)
- The close of board row `ai-router-4em`. -> dismissed: owed under ## Board changes owed (docs/lanes/load-spike.md)
- The stale pair sum of board row `ai-router-05f` (13858 MB). -> dismissed: owed under ## Board changes owed (docs/lanes/load-spike.md)

## Board changes owed

This lane writes no board row.

- `ai-router-4em`: close it at the merge. The owner decided that `peakMemoryMB` covers the load spike, and the 2B row holds 5935.
- `ai-router-fvt`: update its text. "Qwen3.5-2B is measured (4324 MB against 5593 from the rule)" becomes "Qwen3.5-2B is measured (5935 MB, its load spike, against 5593 from the rule)". Add one sentence: "The rule has no term for a load spike, so nothing shows that an extrapolated row covers the load of its model."
- `ai-router-05f`: update its text. "At a budget of 13858 MB or more" becomes "At a budget of 15469 MB or more". The new sum is 5935 + 9534.
- New row, proposed:
  - What: the `peakMemoryMB` of `webllm/Qwen3.5-4B-q4f16_1-MLC` (9534) comes from a rule with no term for a load spike. The one measured comparison has the 2B load spike at 5935 MB, 6% above the rule (5593). The other extrapolated rows (Phi-4-mini, Qwen3.5-9B, SmolLM2-360M and the two transformers.js rows) stay under `ai-router-fvt`, which already holds the extrapolated numbers.
  - Default on silence: the extrapolated numbers stay.
  - Cost: medium. If a larger model spikes above its row as the 2B model does, the gate lets it load where the load passes the budget. On a 32 GB device the 2B and 4B pair is 915 MB under the budget. A 4B spike of more than 915 MB above its row passes the budget. The tab can be ended during the load.
  - Condition: `gone:src/adapters/webllm-catalog.json|"peakMemoryMB": 9534,`. Each fix changes that number of the 4B row: a measurement of the 4B load, or a load term in the rule. The 4B row is the largest model that loads beside 2B on a 32 GB device. If the owner wants to decide first, use `human`.
