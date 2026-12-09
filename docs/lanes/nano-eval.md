# Lane nano-eval (bd ai-router-8gu)

A measurement lane. Base: `6acc1d4`. Branch `lane/nano-eval`. No file under `src/` and no catalog changed.

The task: measure Gemini Nano (the Chrome Prompt API, row `prompt-api/text`) on MMLU-Pro, so that the owner can decide its quality number. Today the row holds 0.4, `qualitySource: 'estimated'`, below the default floor `minLocalQuality` of 0.5. The calibration model is `webllm/Qwen3.5-2B-q4f16_1-MLC`, which holds the vendor score 0.553.

## The result in short

- Gemini Nano answered 100 of 280 questions (35.7%). A second run answered 101 (36.1%).
- Qwen3.5-2B, loaded as the WebLLM adapter loads it (thinking off), answered 83 of 280 (29.6%).
- On the same questions, Nano scored 6.1 points above Qwen3.5-2B. The 95% bootstrap interval of that gap is +0.4 to +11.8 points. So Nano is probably at or above Qwen3.5-2B as the router serves it. The data does not show that it is clearly above.
- Update after a second calibration model: Phi-4-mini, which has no thinking mode, scored 86/280 (30.7%). That supports the upper reading of the bracket below. The suggested number is now 0.67, with the range 0.56 to 0.80, all above the floor. See "The second calibration model: Phi-4-mini" at the end. The rest of this list is the first result.
- The suggested number on the vendor scale is 0.70. The rule for this number was fixed before the scores were seen. 0.70 is the top of the bracket in "How sure the number is", and it depends on one assumption that this eval cannot test. With the opposite assumption, the number is about 0.36, below the floor. Read that section before you use the number.

## The machine and the browser

| Item | Value |
|---|---|
| Machine | MacBook Pro, Apple M1 Pro (8 cores: 6 performance, 2 efficiency), 32 GB, macOS 27.2.1 |
| Browser | Google Chrome 158.0.8127.108, installed, driven by Playwright 1.59.1 (`channel: 'chrome'`), headless |
| Profile | One new persistent profile, for both models |
| Nano component | `fklghjjljmnfjoepjmlobpekiapffcja` ("Optimization Guide On Device Model"), version 2025.8.8.1141, base model `v3Nano` 2025.06.30.1229, 4.0 GB on disk |
| WebLLM | `@mlc-ai/web-llm` 0.2.83, through `@browser-ai/web-llm` 3.0.4 |
| Prompt API package | `@browser-ai/core` 3.0.4 (used only for the adapter check below) |
| Date | 2026-12-09 |

### The availability states of Nano

| Launch | `'LanguageModel' in globalThis` | `LanguageModel.availability()` |
|---|---|---|
| Headless, Playwright's default switches | true | `unavailable` |
| Headed, Playwright's default switches | true | `unavailable` |
| Headless, without `--disable-component-update`, `--disable-background-networking` and the `OptimizationHints` entry of Playwright's `--disable-features` | true | `downloadable` |
| The same, after one `LanguageModel.create()` | true | `available` |

So `unavailable` came from Playwright's switches, not from Chrome or the device. The runner removes the first two switches with `ignoreDefaultArgs`. It also passes a `--disable-features` list that is Playwright's list without `OptimizationHints`, and Chrome keeps the last value of a switch. Headed Chrome was tried only with Playwright's default switches.

The download took 400 s (1373 progress events, ending at 1). `LanguageModel.params()` does not exist in this Chrome.

## The subset, the seed and the prompt

- Dataset: `TIGER-Lab/MMLU-Pro`, test split, `data/test-00000-of-00001.parquet`, 12032 rows. Its SHA-256 is `0e24a191921c2f453518a537a8b2117bd137e7714d4ef1565e9ba06c1ecb9ad8`. This equals the LFS object id that Hugging Face lists. The dataset was kept in its own directory and is not committed.
- Subset: 20 questions from each of the 14 categories, 280 in all. For each category, in sorted order, `random.Random(20261209).sample` runs over the question ids, which are sorted first. The ids are in `scripts/measure/nano-eval-ids.json`, and `scripts/measure/nano-eval-subset.py` makes them.
- Options per question: 10 options on 221 questions, 9 on 23, and 4 to 8 on the other 36. Chance (the mean of 1 / number of options) is 0.1141 on the subset and 0.1109 on the full test split.
- The prompt is zero-shot, one user message, the same for both models:

```text
Answer the following multiple choice question. Reply with the letter of the correct option only.

Question: <question>

Options:
A. <option>
B. <option>
...

Answer:
```

- The parse: the first capital letter from A to J that stands alone (not inside a word) and names one of the question's options. An answer with no such letter counts as wrong.

### How each model was asked

- Nano: `LanguageModel` directly, a new session for each question (`create`, `prompt`, `destroy`). The options were `{ topK: 1, temperature: 0 }`. There was no output limit, because the Prompt API has none.
- Qwen3.5-2B: the router (`aiRouter`) pinned to `webllm/Qwen3.5-2B-q4f16_1-MLC`, with only the WebLLM engine, `doGenerate` with `temperature: 0` and `maxOutputTokens: 16`. The adapter turns thinking off and removes the empty think block (`src/adapters/webllm-thinking.ts`). No answer held think text.
- A call that fails goes to a separate file and is asked again. No call failed in the runs below, so each model has 280 real answers.

### Sampling of Nano

The greedy options change the output, but do not make Nano repeatable:

- An open prompt ("Name one animal at random"), five times: with the browser's sampling, Squirrel, Otter, Otter, Elephant, Otter. With `{ topK: 1, temperature: 0 }`, Squirrel four times and Elephant once.
- The two full Nano runs, both greedy, give the same letter on 211 of 280 questions. Their totals are 100 and 101.

So Nano ran twice, and both runs are reported.

## Accuracy

Strict scores, with the parse above:

| Category | Nano, run 1 | Nano, run 2 | Qwen3.5-2B |
|---|---:|---:|---:|
| biology | 15/20 | 15/20 | 12/20 |
| business | 1/20 | 2/20 | 2/20 |
| chemistry | 5/20 | 4/20 | 4/20 |
| computer science | 8/20 | 7/20 | 10/20 |
| economics | 11/20 | 9/20 | 7/20 |
| engineering | 2/20 | 2/20 | 2/20 |
| health | 5/20 | 4/20 | 5/20 |
| history | 9/20 | 10/20 | 7/20 |
| law | 4/20 | 2/20 | 2/20 |
| math | 3/20 | 8/20 | 2/20 |
| other | 9/20 | 9/20 | 8/20 |
| philosophy | 9/20 | 10/20 | 6/20 |
| physics | 5/20 | 5/20 | 5/20 |
| psychology | 14/20 | 14/20 | 11/20 |
| overall | 100/280 = 35.7% | 101/280 = 36.1% | 83/280 = 29.6% |

With 20 questions in a category, one category score moves by several questions between runs (math: 3 and 8). Read the category rows as rough.

| | Unparsed answers (no letter) | Answers that are not a bare letter | Median time per question |
|---|---:|---:|---:|
| Nano, run 1 | 3 | 8 | 587 ms |
| Nano, run 2 | 3 | 9 | 574 ms |
| Qwen3.5-2B | 0 | 0 | 739 ms |

The first Nano question of a run took about 23 s, and the longest took 54 s. That was a long worked answer. The three Nano runs took 311 s and 343 s, and the Qwen run took 238 s.

### The hand audit of the parse

I read every Nano answer that is not a bare letter: 8 in run 1 and 9 in run 2.

- Seven answers begin with a letter and then explain. The parse takes that first letter, which is the intended answer.
- Five math answers give the value of an option instead of its letter, for example `[0, 1]`, `3`, `0` and `\boxed{100}`. Strict scoring counts them as wrong. The value is correct in 4 of them in run 1 (questions 8215, 8377, 8777, 8852) and in 2 in run 2 (8215, 8852).
- In run 2, question 8777, the parse took the pronoun "I" ("I will choose"). The answer ends with "I.", which is the same letter, and it is correct.
- Two long worked answers end with "(A)" and `\boxed{A}`, and the parse took another letter. Both are wrong either way.

With the correct values counted, Nano has 104/280 (37.1%) in run 1 and 103/280 (36.8%) in run 2. The strict numbers are the result of this eval. The audited numbers show that the strict parse makes Nano look a little worse, not better. Qwen gave only bare letters, so its audit changes nothing.

### Bias of the answer letters

Qwen3.5-2B answered C on 92 of 280 questions. C is the correct letter on 36. Nano's letters are spread from A (47) to I (9). A strong preference for one letter is typical of a small model that answers without reasoning. It is part of why Qwen scores low here.

## The paired comparison

The same 280 questions, each Nano run against Qwen3.5-2B:

| | Both right | Only Nano right | Only Qwen right | Both wrong | Exact sign test, two-sided |
|---|---:|---:|---:|---:|---:|
| Nano run 1 | 57 | 43 | 26 | 154 | p = 0.053 |
| Nano run 2 | 57 | 44 | 26 | 153 | p = 0.041 |

The gap in run 1 is +6.1 points. A bootstrap (10000 resamples within each category, the same questions for both models, seed 20261209) gives a 95% interval of +0.4 to +11.8 points. With the audited Nano scores, the gap is +7.5 and +7.1 points. These numbers need no mapping to the vendor scale. On this eval, Nano is at least as good as Qwen3.5-2B as the router serves it, and probably better.

## Qwen3.5-2B: this eval against its vendor score

| | Score |
|---|---:|
| Vendor (MMLU-Pro, model card, 2026-03) | 0.553 |
| This eval, 280 questions | 0.296 (83/280), 95% margin ±0.054 |

The gap is 26 points. Three things in this eval differ from the vendor's run, and this eval cannot separate them:

1. The weights are 4-bit (`q4f16_1`). The vendor measured the full-precision model.
2. Thinking is off. The model card says that the Qwen3.5 models think by default. It does not say in which mode the vendor measured MMLU-Pro (`docs/lanes/ladder-proposal.md`, item 2).
3. The prompt is zero-shot and asks for the letter only. The usual MMLU-Pro protocol lets the model reason before it answers.

0.296 is close to the vendor score of Qwen3.5-0.8B (0.297).

## A suggested quality number for Nano

The symbols: n is the Nano score and q is the Qwen score. V is 0.553. c_s is chance on the subset (0.1141), and c_f is chance on the full split (0.1109). The three mappings were written in `scripts/measure/nano-eval-score.ts` before any score was seen. The chance-corrected mapping was chosen then as the suggested number.

| Mapping | Formula | Run 1 (n = 0.357) | Run 2 (n = 0.361) | Run 1 audited (n = 0.371) |
|---|---|---:|---:|---:|
| ratio | n × V / q | 0.666 | 0.673 | 0.693 |
| offset | n + (V − q) | 0.614 | 0.617 | 0.628 |
| chance-corrected (suggested) | c_f + (n − c_s) × (V − c_f) / (q − c_s) | 0.700 | 0.709 | 0.735 |

The arithmetic of the suggested number, run 1:

```text
0.1109 + (0.3571 − 0.1141) × (0.553 − 0.1109) / (0.2964 − 0.1141)
= 0.1109 + 0.2430 × 0.4421 / 0.1823
= 0.1109 + 0.5893
= 0.700
```

The suggested number is 0.70. 0.70 is also the value of the cloud standard tier. If the owner uses it, Nano ranks equal to a standard cloud model on quality. Phi-4-mini (0.53) and Qwen3.5-2B (0.55) then rank below it.

## How sure the number is

The three mappings make one assumption: the 26 points that Qwen3.5-2B loses in this eval, Nano loses too. They agree with each other because they share this assumption. Their agreement is no evidence for it.

The bracket:

- If the whole gap is shared, Nano is at about 0.61 to 0.70 on the vendor scale. In this case, the harsh protocol costs every small model the same.
- If none of the gap is shared, Nano on the vendor scale is about its raw score: 0.36 strict, 0.37 audited. That is below the floor. In this case, the gap comes from 4-bit weights and thinking off, which Nano does not have.

One calibration point cannot tell these cases apart. The truth can be anywhere in between. Nano has no thinking mode to turn off, and the vendor's mode for 0.553 is not known. So the lower half of the bracket is a real possibility. Nothing in this eval decides the floor question on the vendor scale.

The other sources of doubt are smaller:

- Sampling: 280 questions give a 95% margin of ±5.6 points on Nano's score and ±5.4 on Qwen's. The bootstrap of the chance-corrected number gives 0.56 to 0.91. This interval covers only the choice of questions, not the assumption above.
- Run to run: the two Nano runs differ by 1 question in total and by 69 questions in letters.
- The parse: the strict parse costs Nano 2 to 4 questions (see the audit).

What the eval does show without the vendor scale: as the router serves both models on this Mac, Nano scores at or above Qwen3.5-2B, a row that is already at the floor (0.55).

## The Prompt API adapter and history

Before the eval, I read in `@browser-ai/core` that the model keeps one session and sends each call to it. Such a session keeps the history of earlier prompts. I checked whether calls through the adapter see each other:

- One raw session, two prompts: the second prompt recalled the code word of the first ("PELICAN-42").
- Two calls through the router's Prompt API adapter, pinned to `prompt-api/text`: the second call answered "NONE".

So in practice, the adapter does not carry history from one call to the next. The eval does not depend on this, because Nano was asked through `LanguageModel` with a new session for each question.

## What was not checked

1. A second calibration point (done later: see "The second calibration model: Phi-4-mini"). A model with no thinking mode and a published score shows whether the 26-point gap is shared. `webllm/Phi-4-mini-instruct-q4f16_1-MLC` has 0.528. If it also scores near 0.30 here, the gap is shared and 0.6 to 0.7 stands. If it scores near 0.5, the gap belongs to Qwen, and Nano is near 0.36 to 0.40. The runner supports it with one constant changed (`QWEN_PIN`), and the run takes about 5 minutes after a 2 GB download. It was not run because it is outside the brief.
2. Qwen3.5-2B with thinking on, and with a few-shot reasoning prompt. Both are closer to how vendors measure. The router does not serve the model that way.
3. Other devices. Chrome chooses a Nano build from the device's performance class (the manifest lists performance hints 2 and 1). A weaker device can get another build, or none.
4. Headed Chrome without Playwright's switches. Headless worked, so headed was not tried again.
5. Other versions of Chrome or of the Nano component. Chrome updates the component without notice. This result belongs to `v3Nano` 2025.06.30.1229.
6. Other languages, longer contexts, structured output and tool calls. The eval covers English multiple-choice text only. The row states a context of 4000 tokens. The longest prompt here was 2726 characters.
7. The full test split. 280 of 12032 questions were asked.

## How to run it again

Run every step from the lane, under the lease. `<dir>` is any directory outside the checkout.

```sh
. ./.lane-env
# 1. The dataset, in a directory of its own (untrusted data).
mkdir -p <dir>/mmlu-pro-data
curl -sSL -o <dir>/mmlu-pro-data/test.parquet \
  https://huggingface.co/datasets/TIGER-Lab/MMLU-Pro/resolve/main/data/test-00000-of-00001.parquet
# 2. The subset. It rewrites the committed id list, which must not change.
python3 -I scripts/measure/nano-eval-subset.py <dir>/mmlu-pro-data/test.parquet <dir>/subset.json scripts/measure/nano-eval-ids.json
# 3. Nano: the download (once per profile), then the runs.
E2E_LEASE_WATCHDOG_S=7000 bash scripts/e2e-lease.sh with nano-eval -- env NANO_EVAL_PROFILE=<dir>/profile NANO_EVAL_DOWNLOAD=1 bun scripts/measure/nano-eval.ts probe
bash scripts/e2e-lease.sh with nano-eval -- env NANO_EVAL_PROFILE=<dir>/profile NANO_EVAL_SUBSET=<dir>/subset.json \
  NANO_EVAL_MODEL=nano NANO_EVAL_NANO_OPTIONS='{"topK":1,"temperature":0}' NANO_EVAL_OUT=<dir>/nano-1.jsonl bun scripts/measure/nano-eval.ts run
# 4. Qwen3.5-2B.
bash scripts/e2e-lease.sh with nano-eval -- env NANO_EVAL_PROFILE=<dir>/profile NANO_EVAL_SUBSET=<dir>/subset.json \
  NANO_EVAL_MODEL=qwen NANO_EVAL_OUT=<dir>/qwen.jsonl bun scripts/measure/nano-eval.ts run
# 5. The tables.
bun scripts/measure/nano-eval-score.ts scripts/measure/nano-eval-ids.json <dir>/nano-1.jsonl <dir>/qwen.jsonl [<dir>/nano-2.jsonl]
```

The modes `sampling` and `adapter` of `nano-eval.ts` repeat the sampling and adapter checks above.

## The second calibration model: Phi-4-mini

This section answers item 1 of "What was not checked". The model is `webllm/Phi-4-mini-instruct-q4f16_1-MLC`, with the vendor score 0.528 and no thinking mode. It ran on the same 280 questions, with the same prompt, the same parse and the same machine. The runner asks it as it asks Qwen3.5-2B: through the router, pinned, `temperature: 0`, `maxOutputTokens: 16` (`NANO_EVAL_MODEL=phi`).

### The mapping, fixed in advance

The formula below and its code (`scripts/measure/nano-eval-calibrate.ts`) were committed before the Phi-4-mini run started. The Nano and Qwen scores were known then. The Phi-4-mini score was not.

The symbols: n is the Nano score (run 1, strict). q and p are the scores of Qwen3.5-2B and Phi-4-mini on the subset. V_q is 0.553 and V_p is 0.528. c_s and c_f are chance on the subset and on the full split, as above.

The mapping assumes one slope k on the chance-corrected line for every small model: V − c_f = k × (e − c_s), where e is the score in this eval.

| Value | Formula |
|---|---|
| k_q, Qwen alone | (V_q − c_f) / (q − c_s) |
| k_p, Phi alone | (V_p − c_f) / (p − c_s) |
| k, both (least squares through the chance point) | [(V_q − c_f)(q − c_s) + (V_p − c_f)(p − c_s)] / [(q − c_s)² + (p − c_s)²] |
| N_q, N_p, N | c_f + k_q, k_p or k × (n − c_s) |

The share of Qwen's gap that Phi-4-mini also shows decides the reading of the earlier bracket: f = (V_p − p) / (V_q − q). With q = 83/280, the bands are these Phi-4-mini counts:

| Band | f | Phi-4-mini correct | Reading | Suggested number |
|---|---|---|---|---|
| upper | f ≥ 2/3 | 99 or fewer | the gap is shared | N |
| middle | between | 100 to 123 | partly shared | N_p |
| lower | f ≤ 1/3 | 124 or more | the gap is Qwen's own | N_p |

The reason for N_p outside the upper band: if the two models disagree, one slope does not fit both, and N averages two calibrations that cannot both hold. Phi-4-mini is the one to keep, because, like Nano, it has no thinking mode, so its vendor score comes from the mode that this eval uses.

The range of the suggested number is its stratified paired bootstrap 95% interval (10000 resamples, the same questions for the three models, seed 20261209). In the upper band, the range also includes N_q and N_p. The formula uses the strict scores. A hand audit of the parse is reported beside them and does not change the formula.

Before the run, the rule was tried on made-up Phi-4-mini counts: 84 gives 0.68, 112 gives 0.47 and 140 gives 0.37. The rule has a step at the edge of the upper band: 99 gives 0.60 and 100 gives 0.53. The range covers both sides of the step.

### The Phi-4-mini run

The run took 435 s for 280 questions on the same Mac and Chrome 158.0.8127.108, in a new profile. The router accepted the pin. It did not refuse the model for memory. A 3-question smoke run came first and downloaded the weights. Its answers are not part of the score.

| Category | Phi-4-mini | Qwen3.5-2B | Nano, run 1 |
|---|---:|---:|---:|
| biology | 14/20 | 12/20 | 15/20 |
| business | 4/20 | 2/20 | 1/20 |
| chemistry | 4/20 | 4/20 | 5/20 |
| computer science | 8/20 | 10/20 | 8/20 |
| economics | 9/20 | 7/20 | 11/20 |
| engineering | 0/20 | 2/20 | 2/20 |
| health | 6/20 | 5/20 | 5/20 |
| history | 8/20 | 7/20 | 9/20 |
| law | 0/20 | 2/20 | 4/20 |
| math | 3/20 | 2/20 | 3/20 |
| other | 6/20 | 8/20 | 9/20 |
| philosophy | 8/20 | 6/20 | 9/20 |
| physics | 2/20 | 5/20 | 5/20 |
| psychology | 14/20 | 11/20 | 14/20 |
| overall | 86/280 = 30.7% | 83/280 = 29.6% | 100/280 = 35.7% |

| | Phi-4-mini |
|---|---:|
| Unparsed answers (no letter) | 25 |
| Answers that are not a bare letter | 243 |
| Median time per question | 1440 ms |
| Longest question (the first, which loads the model) | 7934 ms |

Phi-4-mini against Qwen3.5-2B, on the same questions: only Phi right 31, only Qwen right 28 (sign test p = 0.80). Nano run 1 against Phi-4-mini: only Nano right 34, only Phi right 20 (p = 0.076).

### The hand audit of the parse

Phi-4-mini rarely gives a bare letter. The answers have four shapes:

- 206 answers give a letter and then the text of an option, for example "B. schizophrenia." The parse takes the letter. On 4 of them the letter and the text name different options. On one the letter is right and the text is wrong (2967). On one the text is right and the letter is wrong (8971). On two both are wrong (8011, 2604). Scored by the text, the total does not change.
- 37 answers are a bare letter.
- 10 answers have another shape. Seven give a letter, a line break and then an explanation. The parse takes the intended letter. One begins "A = [0, 1]" (8215): the parse took A, but the value `[0, 1]` is option B, which is correct. Two begin with the article "A" ("A standing wave ..." and "A capacitor ...", questions 10029 and 10329) and stop at the cap. The parse took the article, and both count as wrong. These two were not asked again. At most they add 2 to the audited score.
- 27 answers begin to work the problem ("First, we need to calculate ...") and stop at the limit of 16 output tokens. 25 hold no letter. In 2, the parse took a letter from the work (353, 4335), and both are wrong. 25 of the 27 are calculation questions in engineering (7), business (6), chemistry (5), math (5) and physics (2). The other two are a computer science calculation and a truth table in philosophy.

So the cap of 16 tokens costs Phi-4-mini, and it cost Qwen3.5-2B nothing, because Qwen always gave a bare letter. Nano had no cap.

To measure the cost of the cap, the 27 questions were asked again with `maxOutputTokens: 1024` (`NANO_EVAL_IDS`, `NANO_EVAL_MAX_TOKENS=1024`, 680 s). I read the end of every answer:

- 9 end with the correct letter: 348, 353, 521, 3694, 4229, 4289, 8100, 8478 and 10775.
- 8 end with a wrong letter or a wrong value.
- 10 never finish. At temperature 0 they repeat one phrase until the budget ends ("corrections and corrections and ...").

With these 9 and question 8215 counted, Phi-4-mini has 96/280 (34.3%). With 10029 and 10329 also right, it would have 98, which is still in the upper band. This audited score comes from a re-run with a different budget, so it is a sensitivity check. It does not replace the strict score in the fixed formula.

### The two-model mapping

The formula is the one fixed in advance above. The scores are the strict scores: n = 0.357, q = 0.296, p = 0.307.

| Value | Result |
|---|---:|
| k_q, Qwen alone | 2.425 |
| k_p, Phi alone | 2.161 |
| k, both | 2.285 |
| N_q, Nano with Qwen alone | 0.700 |
| N_p, Nano with Phi alone | 0.636 |
| N, Nano with both | 0.666 |
| f, the share of Qwen's gap that Phi also shows | 0.861 |

f is in the upper band (86 correct is fewer than 100), so the suggested number is N = 0.666. The bootstrap 95% interval of N is 0.559 to 0.795. N_q and N_p are inside it, so the range is 0.559 to 0.795. The share of resamples with N at or above the floor 0.5 is 100.0%, rounded. In the bootstrap, f is in the upper band in 98.2% of the resamples and in the middle band in 1.8%. With Nano run 2 (n = 0.361), N is 0.674.

Sensitivity, outside the fixed rule:

| Nano score | Phi-4-mini score | f | Band | N | Bootstrap 95% |
|---|---|---:|---|---:|---|
| strict, 100 | strict, 86 | 0.861 | upper | 0.666 | 0.559 to 0.795 |
| strict, 100 | audited, 96 | 0.722 | upper | 0.611 | 0.515 to 0.722 |
| audited, 104 | audited, 96 | 0.722 | upper | 0.640 | 0.541 to 0.756 |

In each row, N and its interval stay above the floor. But with the audited Phi-4-mini score, 29% of the bootstrap resamples fall in the middle band, where the rule uses N_p. With Nano strict, N_p is 0.554, its bootstrap 95% interval is 0.466 to 0.667, and 87.8% of its resamples are at or above 0.5. So the floor holds for the suggested number, but not with a margin in every reading.

### What the run settles, and what it does not

The run supports the upper reading of the earlier bracket. Phi-4-mini has no thinking mode, and it loses 22 points in this eval (strict) or 19 points (audited), against 26 points for Qwen3.5-2B. So most of Qwen's gap is not caused by thinking off. The lower reading (Nano near 0.36, below the floor) needed Phi-4-mini near 0.5. It scored 0.31 to 0.34.

The suggested quality number for Nano is 0.67, with the range 0.56 to 0.80. The sensitivity rows move it down to 0.61, with a range from 0.52. N stays above the default floor of 0.5 in every row. N_p, which the rule would use if Phi-4-mini had scored 100 or more, reaches down to 0.47 in the audited bootstrap. 0.67 is a little below the cloud standard tier (0.70) and above Qwen3.5-2B (0.55) and Phi-4-mini (0.53).

What the run does not settle:

1. Both calibration models are 4-bit WebLLM builds, and both ran under the same zero-shot, letter-only protocol. The run shows that the gap is shared by the two, but it cannot say how much of it comes from the 4-bit weights and how much from the protocol. The mapping gives Nano the same loss. The precision of Nano's build is not public, so that part stays an assumption.
2. The cap of 16 tokens affects Phi-4-mini and not Nano. The audited rows measure this, and they lower N by about 0.06.
3. At temperature 0, Phi-4-mini loops on 10 of the 27 long answers. A caller that gives the model room to reason gets these loops too. This eval does not measure how often that happens outside the 27 questions.
4. Two calibration points with vendor scores 0.025 apart cannot test the slope of the line. The mapping keeps the chance point as its anchor, as fixed in advance.

### How to run it again

As in "How to run it again" above, with the WebLLM step for Phi-4-mini and the scoring step below:

```sh
bash scripts/e2e-lease.sh with nano-eval -- env NANO_EVAL_PROFILE=<dir>/profile NANO_EVAL_SUBSET=<dir>/subset.json \
  NANO_EVAL_MODEL=phi NANO_EVAL_OUT=<dir>/phi.jsonl bun scripts/measure/nano-eval.ts run
# The sensitivity re-run of the questions whose answer was cut off:
bash scripts/e2e-lease.sh with nano-eval -- env NANO_EVAL_PROFILE=<dir>/profile NANO_EVAL_SUBSET=<dir>/subset.json \
  NANO_EVAL_MODEL=phi NANO_EVAL_MAX_TOKENS=1024 NANO_EVAL_IDS=<id,id,...> NANO_EVAL_OUT=<dir>/phi-1024.jsonl bun scripts/measure/nano-eval.ts run
bun scripts/measure/nano-eval-calibrate.ts scripts/measure/nano-eval-ids.json <dir>/nano-1.jsonl <dir>/qwen.jsonl <dir>/phi.jsonl [<dir>/nano-2.jsonl]
```
