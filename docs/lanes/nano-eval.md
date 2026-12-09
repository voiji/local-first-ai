# Lane nano-eval (bd ai-router-8gu)

A measurement lane. Base: `6acc1d4`. Branch `lane/nano-eval`. No file under `src/` and no catalog changed.

The task: measure Gemini Nano (the Chrome Prompt API, row `prompt-api/text`) on MMLU-Pro, so that the owner can decide its quality number. Today the row holds 0.4, `qualitySource: 'estimated'`, below the default floor `minLocalQuality` of 0.5. The calibration model is `webllm/Qwen3.5-2B-q4f16_1-MLC`, which holds the vendor score 0.553.

## The result in short

- Gemini Nano answered 100 of 280 questions (35.7%). A second run answered 101 (36.1%).
- Qwen3.5-2B, loaded as the WebLLM adapter loads it (thinking off), answered 83 of 280 (29.6%).
- On the same questions, Nano scored 6.1 points above Qwen3.5-2B. The 95% bootstrap interval of that gap is +0.4 to +11.8 points. So Nano is probably at or above Qwen3.5-2B as the router serves it. The data does not show that it is clearly above.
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

1. A second calibration point. A model with no thinking mode and a published score shows whether the 26-point gap is shared. `webllm/Phi-4-mini-instruct-q4f16_1-MLC` has 0.528. If it also scores near 0.30 here, the gap is shared and 0.6 to 0.7 stands. If it scores near 0.5, the gap belongs to Qwen, and Nano is near 0.36 to 0.40. The runner supports it with one constant changed (`QWEN_PIN`), and the run takes about 5 minutes after a 2 GB download. It was not run because it is outside the brief.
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
