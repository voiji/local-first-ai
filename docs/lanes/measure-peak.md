# Lane: measure-peak (board row ai-router-8gu)

The owner asked on 2026-12-09 for a measurement of the peak memory of the two smallest Qwen3.5 rows before any default changes. This lane measured. It changed no file under `src/` and no catalog. The owner decides the page budget from these numbers.

The work was done on 2026-12-09, on branch `lane/measure-peak`, base `6acc1d4`.

## Result in short

- `webllm/Qwen3.5-2B-q4f16_1-MLC`, window 8192, prompt of 4096 tokens: the prompt phase peaks at 4083 to 4201 MB. The median of six runs is 4084 MB, and the fit gives 4113 MB.
- The load of the 2B model has a short spike in the page process, before the prompt. In 14 of 23 cached loads a sample of that spike was above 4096 MB. The highest sample was 5935 MB. A floor for the top of the spike is above 4096 MB in 18 of 23 loads.
- So the 2B model does not fit 4096 MB. The prompt phase is 12 MB under the budget on a good run, and the load spike is over the budget in most loads.
- `webllm/Qwen3.5-0.8B-q4f16_1-MLC`, window 4096: about 2820 MB at 4096 tokens, extrapolated by 113 tokens from 3983. The highest sample was 2884 MB. The ceiling of every 0.8B run is at most 3917 MB. So the 0.8B model fits 4096 MB, with a sampled margin of 1212 MB and a proven margin of 179 MB. The catalog value of 4126 MB is an extrapolation and is about 1300 MB too high.
- The memory grows by about 102 MB per 1000 prompt tokens. `kvBytesPerCtxToken` (12288 bytes) gives 12 MB per 1000 tokens. The per-call gate therefore underestimates long prompts.
- Memory also grows from call to call in one load. Each call of 4096 tokens leaves about 375 MB, with no end in eight calls. The router shows the same growth as MLC called directly. This is a new finding, and the gate does not count it. See "Several calls in one load".

## Machine, browser and method

- Machine: Apple M1 Pro, 32 GB, macOS 27.2.1.
- Browser: Google Chrome 158.0.8127.108, headless (Playwright 1.59.1, `channel: 'chrome'`, `headless: true`), WebGPU, no Worker. WebGPU adapter: vendor `apple`, architecture `metal-3`, `isFallbackAdapter: false`, `maxBufferSize` 4294967292.
- Engine: `@mlc-ai/web-llm` 0.2.83, the version of the lockfile.
- Driver: `scripts/measure/peak.ts` (Node) and `scripts/measure/page-entry.ts` (the page). In `mlc` mode the page calls MLC directly. It sets `context_window_size` as `buildAppConfigWithContextOverride` in `src/adapters/webllm.ts` does. It sends `enable_thinking: false` as `src/adapters/webllm-thinking.ts` does. The adapter takes the window from the catalog. So only a direct call can load the 2B model at a window of 4096.
- In `router` mode the page makes one `aiRouter` with a pinned WebLLM model and sends each prompt to `doGenerate`. Two runs used it, as a cross-check. After one call of 4096 tokens the router run held 4080 MB. The direct runs at the same prompt held 4078 to 4084 MB.
- Each run starts a new Chrome process. Every run used one profile, so the weights came from the Cache API of that profile. The first load of each model (`dl-2b`, `dl-08b`) was the download. The download runs are in the table but not in the fit, because a download is a different load.
- Sampling: every 500 ms, the sum of the `footprint` of every process of that Chrome, the GPU process included. The driver finds the Chrome by its own `--user-data-dir` and walks its process tree again on every sample. The median gap between samples was 493 to 584 ms. Three runs had one gap above 1.5 s: `dl-2b` (1600 ms), `2b-8192-cat-t4096` (1545 ms, the category dump) and `2b-8192-seq-225-225` (1607 ms). In every other run the largest gap was 1184 ms or less.
- Peak: the highest sample minus the browser before the load. The browser before the load is the median of the samples in the 3 s before the load. At that time the page is open and the WebGPU adapter is taken. It was 195 to 203 MB (262 MB on 2026-12-05).
- Phases: the page writes marks at the start and end of the load and of each answer. "Load peak" is the highest sample during the load. "Prompt peak" is the highest sample from the start of the answer to 2 s after it. "After the answer" is the last sample, 2 s after the last answer.
- Prompt tokens: `usage.prompt_tokens` of the MLC answer, which is the model's own tokenizer and chat template. The router reports the same count. The prompt is a question and N sentences from a list of 20 sentences without digits (`scripts/measure/prompt.mjs`). Calibration in the download run: 227, 1843 and 5443 tokens for 10, 100 and 300 sentences, so 47 + 18 tokens per sentence. Both models gave the same counts.
- Answer budget: `max_tokens: 16` in every run. The answers were 8 to 11 tokens, for example "The notes describe a river town on the coast."
- The window is proven. MLC refused a prompt of 8323 tokens with "context window size: 8192" in `2b-8192-t2837-r1`. It refused a prompt of 4187 tokens with "context window size: 4096" in `2b-4096-t4000-r1` and `08b-4096-t4000-r1`.
- Every run went through `scripts/e2e-lease.sh with measure-peak`, one lease per run. `scripts/measure/runs.txt` lists the 31 runs in the order they ran. `scripts/measure/analyze.ts` computes every number in this report from the JSON files of the runs.

The method reproduces 2026-12-05:

- With 2830 tokens it gave 3957 MB. On 2026-12-05, 2837 tokens gave 3968 and 4011 MB.
- With 6004 tokens it gave 4321 and 4322 MB. On 2026-12-05, 6037 tokens gave 4324 MB.
- The GPU process held 2871 MB. On 2026-12-05 it held about 2880 MB.

## Other processes during the runs

Before each run the driver wrote down every process above 500 MB or 50% CPU. The JSON files keep that list.

- A `chrome-headless-shell` of another project ran during the first runs, at 2.7 to 3.7 GB and about 100% CPU. It was Playwright build 1217, from a benchmark in `pi-cc-patterns`. It is not under the lease of this repository. Other `chrome-headless-shell` processes (build 1243) and `bun` test processes came and went.
- The owner's own Google Chrome (another profile) ran the whole time.
- None of them is in the sum, because the sum holds only the processes of the measured Chrome. A control: `2b-8192-t6000-r1` ran beside the other headless browser, and `2b-8192-t6000-r2` ran without it. They gave 4321 and 4322 MB.
- The lease waited 11 to 15 minutes twice, for another holder.

## Every run

Each MB number is the memory above the browser before the load. The two numbers in brackets are the GPU process and the page process (the renderer) at that sample. "Load floor" and "Ceiling" are explained under "The load spike". A run whose name starts with `dl-` was the download of its model. A run with several prompt counts sent several calls in one load.

| Run | Model | Window | Prompt tokens | Peak MB | Load peak MB (GPU / page) | Prompt peak MB (GPU / page) | After the answer MB (GPU / page) | Load floor MB | Ceiling MB |
|---|---|---|---|---|---|---|---|---|---|
| `08b-4096-dedup-t4000-r1` | Qwen3.5-0.8B | 4096 | 3983 | 2884 | 1665 (360 / 1430) | 2884 (1212 / 1800) | 2814 (2202 / 733) | 2013 | 3908 |
| `08b-4096-t2048-r1` | Qwen3.5-0.8B | 4096 | 2044 | 2571 | 1543 (391 / 1281) | 2571 (1964 / 738) | 2568 (1962 / 738) | 1786 | 3401 |
| `08b-4096-t4000-r1` | Qwen3.5-0.8B | 4096 | 3983 | 2881 | 1735 (395 / 1468) | 2882 (1212 / 1799) | 2810 (2202 / 729) | 2045 | 3917 |
| `08b-4096-t4000-r2` | Qwen3.5-0.8B | 4096 | 3983 | 2811 | 1088 (27 / 1188) | 2811 (2207 / 724) | 2806 (2202 / 724) | 1424 | 3658 |
| `08b-4096-t500-r1` | Qwen3.5-0.8B | 4096 | 496 | 2512 | 1604 (340 / 1392) | 2511 (843 / 1796) | 2443 (1836 / 735) | 1988 | 3540 |
| `08b-4096-t500-r2` | Qwen3.5-0.8B | 4096 | 496 | 2506 | 1815 (423 / 1519) | 2506 (837 / 1797) | 2443 (1837 / 735) | 2074 | 3533 |
| `2b-4096-t4000-r1` | Qwen3.5-2B | 4096 | 3983 | 4458 | 4458 (1094 / 3492) | 4112 (2946 / 1286) | 4107 (2942 / 1286) | 4761 | 6666 |
| `2b-4096-t4000-r2` | Qwen3.5-2B | 4096 | 3983 | 4145 | 4125 (879 / 3369) | 4145 (2946 / 1318) | 4141 (2941 / 1318) | 4384 | 6501 |
| `2b-8192-cat-t4096` | Qwen3.5-2B | 8192 | 4096 | 4084 | 3340 (735 / 2732) | 4084 (2992 / 1213) | 4079 (2988 / 1213) | 3343 | 5650 |
| `2b-8192-dedup-t4096-r1` | Qwen3.5-2B | 8192 | 4096 | 4161 | 4161 (925 / 3363) | 4084 (2993 / 1214) | 4080 (2988 / 1214) | 4438 | 6556 |
| `2b-8192-dedup-t4096-r2` | Qwen3.5-2B | 8192 | 4096 | 4432 | 4432 (1083 / 3478) | 4142 (2994 / 1269) | 4139 (2992 / 1269) | 4749 | 6712 |
| `2b-8192-dedup-t500-r1` | Qwen3.5-2B | 8192 | 496 | 4152 | 4152 (928 / 3350) | 3773 (2625 / 1275) | 3770 (2623 / 1275) | 4432 | 6172 |
| `2b-8192-dedup-t6000-r1` | Qwen3.5-2B | 8192 | 6004 | 4319 | 4130 (905 / 3352) | 4319 (3235 / 1204) | 4315 (3230 / 1204) | 4457 | 6839 |
| `2b-8192-seq-111-225` | Qwen3.5-2B | 8192 | 2044 + 4096 | 4220 | 4220 (925 / 3429) | 4178 (3111 / 1201) | 4178 (3110 / 1201) | 4210 | 6444 |
| `2b-8192-seq-225-225` | Qwen3.5-2B | 8192 | 4096 + 4096 | 4427 | 3126 (591 / 2659) | 4427 (3353 / 1200) | 4426 (3353 / 1200) | 3397 | 6205 |
| `2b-8192-seq-225x4` | Qwen3.5-2B | 8192 | 4096 + 4096 + 4096 + 4096 | 5186 | 4636 (1062 / 3703) | 5187 (4096 / 1226) | 5184 (4093 / 1226) | 4972 | 8052 |
| `2b-8192-seq-225x8` | Qwen3.5-2B | 8192 | 4096 + 4096 + 4096 + 4096 + 4096 + 4096 + 4096 + 4096 | 6726 | 4809 (1216 / 3719) | 6726 (5587 / 1272) | 6723 (5584 / 1272) | 4893 | 9308 |
| `2b-8192-seq-25x8` | Qwen3.5-2B | 8192 | 496 + 496 + 496 + 496 + 496 + 496 + 496 + 496 | 4778 | 4779 (1121 / 3788) | 3851 (2667 / 1307) | 3785 (2642 / 1267) | 5035 | 6635 |
| `2b-8192-t2048-r1` | Qwen3.5-2B | 8192 | 2044 | 4074 | 4074 (992 / 3207) | 3837 (2749 / 1214) | 3837 (2749 / 1214) | 4262 | 6062 |
| `2b-8192-t2837-r1` | Qwen3.5-2B | 8192 | 2830 | 3957 | 3458 (785 / 2801) | 3957 (2871 / 1216) | 3952 (2866 / 1216) | 3687 | 5815 |
| `2b-8192-t4096-r1` | Qwen3.5-2B | 8192 | 4096 | 4201 | 3830 (904 / 3053) | 4201 (2993 / 1329) | 4198 (2990 / 1329) | 4072 | 6213 |
| `2b-8192-t4096-r2` | Qwen3.5-2B | 8192 | 4096 | 4083 | 3851 (925 / 3053) | 4083 (2991 / 1214) | 4078 (2986 / 1214) | 4039 | 6157 |
| `2b-8192-t4096-r3` | Qwen3.5-2B | 8192 | 4096 | 4083 | 4075 (971 / 3230) | 4083 (2991 / 1214) | 4078 (2986 / 1214) | 4339 | 6408 |
| `2b-8192-t500-r1` | Qwen3.5-2B | 8192 | 496 | 3933 | 3933 (924 / 3138) | 3774 (2623 / 1279) | 3774 (2623 / 1279) | 4231 | 5977 |
| `2b-8192-t500-r2` | Qwen3.5-2B | 8192 | 496 | 4386 | 4387 (1010 / 3503) | 3769 (2625 / 1270) | 3764 (2620 / 1270) | 4752 | 6413 |
| `2b-8192-t6000-r1` | Qwen3.5-2B | 8192 | 6004 | 4321 | 3988 (951 / 3162) | 4321 (3234 / 1206) | 4309 (3230 / 1206) | 4214 | 6541 |
| `2b-8192-t6000-r2` | Qwen3.5-2B | 8192 | 6004 | 4322 | 4236 (1009 / 3350) | 4322 (3235 / 1206) | 4318 (3230 / 1206) | 4545 | 6819 |
| `2b-router-8192-seq-225x4` (router) | Qwen3.5-2B | 8192 | 4096 + 4096 + 4096 + 4096 | 5935 | one step | 5935 (1999 / 4064) | 5186 (4093 / 1225) | 4925 | 8062 |
| `2b-router-8192-t4096` (router) | Qwen3.5-2B | 8192 | 4096 | 4569 | one step | 4569 (1084 / 3612) | 4080 (2988 / 1214) | 4860 | 6818 |
| `dl-08b` | Qwen3.5-0.8B | 4096 | 227 + 1843 | 2667 | 1660 (390 / 1328) | 2667 (1978 / 740) | 2665 (1976 / 740) | 1656 | 3304 |
| `dl-2b` | Qwen3.5-2B | 8192 | 227 + 1843 + 5443 | 4623 | 3315 (588 / 2674) | 4623 (3367 / 1218) | 4622 (3366 / 1218) | 3323 | 6153 |

The page process of the 0.8B model still held its load memory (about 1800 MB) at the start of the answer. For four 0.8B runs the "Prompt peak" is therefore the end of the load, not the prompt: the two runs at 496 tokens, `08b-4096-t4000-r1` and `08b-4096-dedup-t4000-r1`.

A router run has no load step of its own: the first call loads the model. Its "Prompt peak" is the whole run. In both router runs that peak is the load spike: the page process held 3612 MB and 4064 MB at that sample.

## The load spike

During the load of the 2B model, the page process (the renderer) holds 2.7 to 4.1 GB for a few seconds. At that time the GPU process holds only about 0.6 to 2.0 GB. Then the page process falls to about 1.2 GB, and the GPU process rises to about 2.6 to 3.0 GB. The spike comes before the prompt. So its size does not depend on the prompt length.

- There were 23 cached loads of the 2B model: every 2B run except `dl-2b`. The highest sample of the load phase was 3126 to 5935 MB. In 14 of the 23 loads it was above 4096 MB. For the router runs the load phase is the whole run.
- A sample every 500 ms misses the top of a spike this short. `footprint` also prints the lifetime peak of each process (`phys_footprint_peak`).
- "Load floor": find the first sample where the page process shows its final lifetime peak. Add that peak to the other processes at that sample and at the sample before it, and take the smaller sum. In no load did the GPU process fall by more than 20 MB between two samples. So at the peak of the page process, the other processes were at least that large. The floor is therefore a lower bound for the top of the spike.
- The floor is 3343 to 5035 MB over the 23 cached 2B loads. It is above 4096 MB in 18 of them.
- "Ceiling": the sum of the lifetime peaks of every process. The processes do not peak at the same instant, so the true peak is at most this number. For the 2B model it is 5650 to 9308 MB and says little. For the 0.8B model it is the proof of the fit.
- The spike is private memory of the page process, not memory that two processes share. One `footprint` run with categories started in the spike of `2b-8192-cat-t4096`, with the page process at 2732 MB. It showed the page memory as "App-Specific Tag 16" (908 MB) and "App-Specific Tag 14" (303 MB), private and dirty. When that slow call ended, the page process was at 1474 MB. So the categories describe the falling edge of the spike.
- The 0.8B spike has a floor of 1424 to 2074 MB, under the peak of the prompt phase.
- On 2026-12-05 the samples came every 1.5 s. The numbers of that day match the prompt phase of this lane. That agrees with those samples missing the spike, but it does not prove it.

## Memory that two processes share

The method of `docs/LADDER.md` adds the `footprint` of each process. Memory that the page process and the GPU process share is in both numbers. `footprint` with categories prints a "Summary Footprint" for a group of processes. That number counts shared memory once. Five runs (`*-dedup-*`) took it too, in a second loop, about once every 530 ms.

- After the answer, the sum is higher than the deduplicated number. The difference is 246 MB for the 2B model and 127 MB for the 0.8B model. The category output names a region of 256 MB that the page process shares with the GPU process.
- Deduplicated, the 2B model at 4096 tokens holds 3835 and 3892 MB after the answer. The sum gives 4080 and 4137 MB for the same runs. At 496 tokens the deduplicated number is 3525 MB, and at 6004 tokens 4070 MB. The 0.8B model at 3983 tokens holds 2689 MB.
- In the load spike the deduplicated number is not lower. It reached 4710 MB in `2b-8192-dedup-t4096-r2`. The two loops do not sample at the same instant, and the spike changes fast. So the two numbers cannot be compared there.

This report keeps the method of `docs/LADDER.md` (the sum) for every number unless it says "deduplicated". The row value of 4324 MB was taken with the sum.

## Growth with the prompt length

The fit is by least squares. It uses the 14 cached runs of the 2B model at a window of 8192 with one call, from 496 to 6004 tokens. Each point is the value 2 s after the answer.

| Fit | MB per 1000 tokens | MB at 0 tokens | MB at 4096 tokens | Largest residual |
|---|---|---|---|---|
| Sum of all processes | 102.0 | 3695 | 4113 | +87 MB (`2b-8192-t4096-r1`) |
| GPU process only | 110.3 | 2553 | 3005 | -29 MB (`2b-8192-t2048-r1`) |

The residuals of the sum, by prompt length:

- 496 tokens: +27, +28 and +15 MB.
- 2044 tokens: -67 MB.
- 2830 tokens: -29 MB.
- 4096 tokens: +87, -34, -30, -29, -33 and +27 MB.
- 6004 tokens: +12, +13 and +15 MB.

The GPU process alone is close to a line. The page process adds noise of about 100 MB. The residual at 2044 tokens is the largest negative one, so the growth below 2044 tokens is less than the line says. Five prompt lengths do not show whether the growth is a line or steps.

For the 0.8B model the GPU process holds 1836 MB at 496 tokens, 1962 MB at 2044 tokens and 2202 MB at 3983 tokens. That is 105 MB per 1000 tokens.

`kvBytesPerCtxToken` is 12288 bytes for both rows, which is 11.7 MB per 1000 tokens. The measured growth is about 9 times that. The key-value cache (the memory that holds the context) explains about one ninth of the growth. The rest grows with the prompt too, so the gate adds too little per token.

## The window

- The 2B model at a window of 4096 with 3983 tokens held 2946 MB in the GPU process after the answer, in two runs.
- At a window of 8192 with 4096 tokens it held 2986 to 2992 MB.
- The 113 more tokens explain 12 MB. So the larger window costs about 33 MB in the GPU process. The key-value cache of 4096 more tokens of window is 48 MB.
- In the sum the window does not show. The two runs at a window of 4096 gave 4107 and 4141 MB, more than the runs at 8192. Their page process held 70 to 100 MB more.
- The load spike of the two runs at 4096 was as large as at 8192: 4125 and 4458 MB sampled, floors of 4384 and 4761 MB.

The window is not where the memory goes.

## The value that matches the gate's definition

The gate reads `peakMemoryMB` as the peak at 4096 tokens of context (`BASELINE_CTX_TOKENS`), at the catalog window.

### webllm/Qwen3.5-2B-q4f16_1-MLC (window 8192)

| What | MB | Fits 4096 MB |
|---|---|---|
| Prompt phase, six runs at 4096 tokens (4083, 4083, 4084, 4084, 4142, 4201) | median 4084, highest 4201 | median yes by 12 MB, highest no by 105 MB |
| Prompt phase, the fit at 4096 tokens | 4113 | no, by 17 MB |
| Load phase, highest sample, 23 cached loads | 3126 to 5935 | 9 of 23 yes, 14 of 23 no |
| Load spike, floor, 23 cached loads | 3343 to 5035 | 5 of 23 yes, 18 of 23 no |
| Prompt phase, deduplicated, at 4096 tokens | 3835 and 3892 | yes, by about 200 MB |
| The row today | 4324 | no |

The three runs that the brief asked for (`2b-8192-t4096-r1` to `r3`) gave 4201, 4083 and 4083 MB: median 4083 MB, highest 4201 MB. Their load floors were 4072, 4039 and 4339 MB.

The answer is no. The 2B model does not fit 4096 MB. By the method of the row, the prompt phase alone is within 17 MB of the budget. The load spike passes the budget in most loads. Only the deduplicated prompt phase fits clearly, and the deduplicated load spike reached 4710 MB.

### webllm/Qwen3.5-0.8B-q4f16_1-MLC (window 4096)

| What | MB | Fits 4096 MB |
|---|---|---|
| After the answer, three runs at 3983 tokens (2806, 2810, 2814) | median 2810 | yes |
| The same, extrapolated to 4096 tokens at 105 MB per 1000 | about 2822 | yes, by about 1270 MB |
| Highest sample of any 0.8B run (end of the load at 3983 tokens) | 2884 | yes, by 1212 MB |
| Highest ceiling of any 0.8B run (`08b-4096-t4000-r1`) | 3917 | yes, by 179 MB |
| The row today (extrapolated) | 4126 | no |

A prompt of 4096 tokens does not fit a window of 4096, because the answer needs room too. So the value at 4096 tokens is extrapolated by 113 tokens. The answer is yes. The 0.8B model fits 4096 MB. The ceiling proves a margin of 179 MB, and the samples show a margin of about 1200 MB.

## Does the per-call gate underestimate long prompts

Yes, above a prompt length that depends on the row. The router calls `fitsMemoryBudgetAtCtx` with `estimateRequestedTokens` (`src/router.ts`). That estimate is the characters of the prompt divided by 4, plus `maxOutputTokens`. If the call gives no `maxOutputTokens`, the router uses 1024. For the English prompt of these runs that estimate is about 1.2 times the real prompt tokens. A prompt of 4096 tokens gives an estimate of 4897 with `maxOutputTokens: 16`, and 5905 with the default.

The gate adds 12288 bytes per estimated token above 4096 to `peakMemoryMB`. The fit says the memory grows by 102.0 MB per 1000 real tokens. So the gate adds too little per token, even with the larger estimate.

| Row | `maxOutputTokens` | The gate is lower than the fit from | Gate at 6004 tokens | Gate at 8192 tokens (fit: 4531) |
|---|---|---|---|---|
| 4324 (today) | 16 | 6601 prompt tokens | 4360 MB | 4391 MB |
| 4324 (today) | 1024 | 6737 prompt tokens | 4372 MB | 4403 MB |
| 4113 (the fit at 4096) | 16 | 4203 prompt tokens | 4149 MB | 4180 MB |
| 4113 (the fit at 4096) | 1024 | 4335 prompt tokens | 4161 MB | 4192 MB |

- At 6004 tokens the runs gave 4321 and 4322 MB. With the row of today the gate holds there, by about 40 MB. With a row of 4113 the gate is 160 to 173 MB too low there. That is measured.
- Every number above 6004 tokens is extrapolation. A prompt of 8192 tokens does not fit a window of 8192 with an answer. The column shows the trend.
- With `maxOutputTokens: 1024` the answer itself adds context. These runs wrote 16 tokens at most, so the memory of a long answer is not in the fit.
- The gate adds nothing for an estimate under 4096 tokens. That is safe for the prompt phase, because the memory there is lower. The load spike does not depend on the prompt. So no rule per token covers it.

## Several calls in one load

One answer per load does not show the memory of a session. In these runs every call sent a new message list.

| Run | Prompt tokens of each call | MB after each call (GPU process) |
|---|---|---|
| `2b-8192-seq-225x8` | 4096, eight times | 4097 (2999), 4429 (3354), 4806 (3724), 5185 (4095), 5586 (4479), 5970 (4850), 6356 (5224), 6726 (5587) |
| `2b-8192-seq-225x4` | 4096, four times | 4154 (2993), 4437 (3361), 4820 (3733), 5187 (4096) |
| `2b-router-8192-seq-225x4` (router) | 4096, four times | 4099 (2999), 4436 (3359), 4820 (3732), 5188 (4095) |
| `2b-8192-seq-225-225` | 4096, 4096 | 4101 (3000), 4425 (3353) |
| `2b-8192-seq-111-225` | 2044, 4096 | 3828 (2748), 4175 (3110) |
| `2b-8192-seq-25x8` | 496, eight times | 3747 (2626), 3773 (2631), 3776 (2639), 3795 (2646), 3819 (2654), 3844 (2662), 3786 (2641), 3785 (2642) |
| `dl-2b` (download) | 227, 1843, 5443 | 4100 (2718), 4016 (2758), 4623 (3367) |
| `dl-08b` (download) | 227, 1843 | 2527 (1856), 2662 (1976) |

- Each call of 4096 tokens leaves 355 to 384 MB more in the GPU process. The growth did not stop in eight calls. After eight calls the browser held 6726 MB, against 4097 MB after one.
- The router run grew the same way as the direct run: the GPU process matched to within 6 MB after each call. So the growth is in the path that an application uses.
- Calls of 496 tokens leave almost nothing: 3747 MB after one call, 3785 MB after eight.
- A call of 1843 tokens after a call of 227 tokens left 40 MB.
- At about 375 MB per call, the 12th call of 4096 tokens passes the budget of a device that reports 16 GB (8192 MB). Neither `peakMemoryMB` nor the per-call gate counts this.
- The eighth answer of `2b-8192-seq-225x8` was still correct text.
- The cause is not known. It can be a cache of MLC for earlier sequences, or a pool of GPU buffers that grows. These runs do not separate the two.

## What was not measured, and why

- Another machine or GPU vendor. Only this Mac was available. `docs/LADDER.md` already says that a GPU of another vendor can need a different amount.
- A device that reports 8 GB. The memory of the machine cannot be lowered, and the gate reads only the reported number. Nobody tested whether macOS or Chrome ends a tab during a short spike of about 4.5 GB on an 8 GB device.
- Headed Chrome, a Worker, Safari, Firefox and transformers.js. The brief named headless Chrome with no Worker, as on 2026-12-05.
- Prompts above 6004 tokens at a window of 8192, and answers longer than 16 tokens.
- The 0.8B model at 4096 tokens exactly (see above), and at a window other than its catalog window.
- Thinking on. Every run sent `enable_thinking: false`, as the adapter does.
- The download load. Each model has one download run (`dl-2b`, `dl-08b`). Those runs sent several prompts, so they are not in the fit. The download of the 2B model gave a load peak of 3315 MB, from one run.
- The true top of the load spike. The spike is shorter than the sample interval. The floor is a lower bound, and the ceiling of the 2B model is too loose to use. If the owner wants the spike as one number, a faster sampler or a trace of the allocations of the page is needed.
- Where the memory beyond the key-value cache goes, and the cause of the growth across calls. That needs a look into MLC, not a measurement from outside.
- More than eight calls in one load, and calls with a shared prefix (a chat that grows turn by turn). Every call here sent a new message list.

## Files

- `scripts/measure/peak.ts`: the driver. It starts its own server on `E2E_PORT` and one Chrome. It samples and writes one JSON file per run. `MEASURE_DEDUP=1` adds the deduplicated loop, and `MEASURE_CATEGORIES=1` adds the category dump.
- `scripts/measure/page-entry.ts`: the page, in `mlc` and `router` mode.
- `scripts/measure/prompt.mjs` and `prompt.d.mts`: the prompt.
- `scripts/measure/run-matrix.sh`: builds the page and runs a run list, one lease and one Chrome per line.
- `scripts/measure/runs.txt`: the 31 runs of this report.
- `scripts/measure/analyze.ts`: prints every table and number of this report from the JSON files.
- The JSON files themselves stayed in the session scratchpad and are not committed. They hold every sample, the marks and the processes before each run.

To repeat the measurement:

```sh
. ./.lane-env
MEASURE_DIR=<dir> bash scripts/measure/run-matrix.sh scripts/measure/runs.txt
node scripts/measure/analyze.ts <dir>/out
```

## Board changes owed

This lane writes no board row. Two candidates for the owner or the orchestrator:

1. `ai-router-8gu`: the measurement it waited for is done. The 2B model does not fit 4096 MB. So the 8 GB device stays on the cloud unless the owner changes the budget or the row. The 0.8B row fits 4096 MB, but its quality (0.3) is under the floor of 0.5.
2. A new row: memory that grows from call to call in one load. For the 2B model it is about 375 MB per call of 4096 tokens, with no end in eight calls, through the router too. The gate counts one call. Condition: run the line `2b-8192-seq-225x8` of `scripts/measure/runs.txt`. If the GPU process grows by less than 100 MB from the first call to the eighth, the row closes.
