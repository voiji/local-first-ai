# Lane: cloud-flags (board row ai-router-yo8)

Branch `lane/cloud-flags`. The owner approved small paid calls for this lane. Every call ran on 2026-12-10 through `scripts/probe-cloud-flags.ts`, with the keys of the owner read from an env file at run time. No key is in this report or in the repository.

## Result in short

| Value | Catalog before | Verdict | Catalog after |
|---|---|---|---|
| `contextWindow` of `nvidia/nvidia/nemotron-3-ultra-550b-a55b` | 262144 | verified, the API states 1048576 | 1048576 |
| `contextWindow` of `nvidia/nvidia/nemotron-3.5-lightning-30b-a3b` | 262144 | verified, the API states 1000000 | 1000000 |
| `tools` of `google/gemini-4-hydrogen` | true | not verified, 503 on all five attempts | true |
| `tools` of `google/gemini-3.8-flash` | true | not verified, 503 on all five attempts | true |
| `tools` of `google/gemini-4-carbon` | true | not verified, 429 on all five attempts | true |

## What changed

- `scripts/probe-cloud-flags.ts` (new). No earlier script sent the calls of 2026-12-08. The search of `scripts/` and `docs/` for yo8, "function calling" and NVIDIA found only the listing probe `scripts/provider-probes.ts`, which sends no generation call. The new script has three modes: `nvidia-models`, `nvidia-ctx <model> <words>` and `google-fc <model> [attempts] [waitMinutes] [ANY]`. It takes the key out of every printed body.
- `src/adapters/nvidia-catalog.json`: the two `contextWindow` values. No test pins them.
- `docs/LADDER.md`: what is now verified, with the date and how.

`capabilitySource` of both NVIDIA rows stays `"openrouter"`. The field means that at least one value came from OpenRouter, and `vision` of these rows still does.

`src/adapters/openrouter-catalog.json` holds 1000000 for `nvidia/nemotron-3-ultra-550b-a55b:free`, on this branch and on main. That row is a different host. The OpenRouter listing states that number, and `verify-catalogs` checked it on 2026-12-08. This lane did not change it.

## Evidence: NVIDIA context

The NVIDIA model card was not needed. The `/models` listing states no context:

```
2026-12-10T12:55:37.153Z GET /models -> HTTP 200
{"id":"nvidia/nemotron-3-ultra-550b-a55b","object":"model","created":735790403,"owned_by":"nvidia"}
{"id":"nvidia/nemotron-3.5-lightning-30b-a3b","object":"model","created":735790403,"owned_by":"nvidia"}
```

The lane then sent a prompt of 300000 words (`max_tokens` 1) to each row. Both answered 200. The log below keeps only the status lines, so the token count of the 200 bodies is not quoted here. The 400 bodies further down state each limit, so the limit of both rows is above the catalog value of 262144:

```
2026-12-10T12:55:54.861Z nvidia/nemotron-3-ultra-550b-a55b words=300000 -> HTTP 200
2026-12-10T12:56:10.814Z nvidia/nemotron-3.5-lightning-30b-a3b words=300000 -> HTTP 200
```

A prompt of 2000000 words answered 400, and the error states the limit:

```
2026-12-10T12:56:26.755Z nvidia/nemotron-3.5-lightning-30b-a3b words=2000000 -> HTTP 400
{"message":"This model's maximum context length is 1000000 tokens. However, your messages resulted in 2000017 tokens. Please reduce the length of the messages.","type":"Bad Request","code":400,"details":{"type":"context_length","limit":1000000,"actual":2000017}}
2026-12-10T12:56:35.367Z nvidia/nemotron-3-ultra-550b-a55b words=2000000 -> HTTP 400
{"message":"This model's maximum context length is 1048576 tokens. However, your messages resulted in 2000017 tokens. Please reduce the length of the messages.","type":"Bad Request","code":400,"details":{"type":"context_length","limit":1048576,"actual":2000017}}
```

The brief says to use a number that an error message states. The catalog holds those numbers. The lane sent four NVIDIA generation calls in all, and two of them were refused.

## Evidence: Google function calling

Each call sends one function declaration (`get_weather`, one `city` parameter) and the prompt "What is the weather in Paris right now? Use the tool." The three probes ran in parallel, five attempts per model, eight minutes apart, from 12:55 to 13:27 UTC (32 minutes).

| Attempt (UTC) | `gemini-4-hydrogen` | `gemini-3.8-flash` | `gemini-4-carbon` |
|---|---|---|---|
| 1, 12:55:37 | 503 | 503 | 429 |
| 2, 13:03:37 | 503 | 503 | 429 |
| 3, 13:11:38 | 503 | 503 | 429 |
| 4, 13:19:38 | 503 | 503 | 429 |
| 5, 13:27:38 | 503 | 503 | 429 |

Every 503 body was the same:

```
{ "error": { "code": 503, "message": "This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.", "status": "UNAVAILABLE" } }
```

Every 429 body started with the text below. The script cut the printed body at 600 characters, so the second quota metric is not in the log:

```
{ "error": { "code": 429, "message": "You exceeded your current quota, please check your plan and billing details. ... \n* Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 0, model: gemini-4-carbon, description: Generate content input tokens per day limit exceeded on Free Tier. ...
```

`limit: 0` on the free tier means that the key has no quota for this model. A wait does not change that, and only a change to the Google account can. The lane still sent all five attempts, as the brief asks. A later commit of the script prints up to 3000 characters of an error body. The lane did not send a sixth call to read the rest of the body, because the brief allows five per model.

A control call checked the key and the request shape:

```
2026-12-10T13:28:04.646Z gemini-3.5-flash-lite attempt 1/1 -> HTTP 200
functionCall: "functionCall": { "name": "get_weather", "args": { "city": "Paris" }, "id": "call_11737770538656430419" }
```

So the key works and the request is valid. The three failures are about these models for this key. None of the three answered 200, so the `ANY` mode of the script was not needed.

## Verification

`bun run ci` exited 0 on `7b91904` and on `b1a12ec`, the commit before this line. Both runs printed `1973 pass`, `0 fail`, `Ran 1973 tests across 99 files`. Biome printed `Checked 262 files`. `check-review-undone` printed 0 undisposed items, and `check-lane-pending` printed no markers. This lane ran no browser.

## Deviations from the brief

- The brief says to reuse the script of 2026-12-08. None exists, so the lane wrote `scripts/probe-cloud-flags.ts`.
- The lane sent one call to `gemini-3.5-flash-lite`, a row that the brief does not name. It is the control call above.

## Left undone

- Function calling of `google/gemini-4-hydrogen` and `google/gemini-3.8-flash` is not verified. Both answered 503 (high demand) on all five attempts on 2026-12-10, as on 2026-12-08. -> board: "Function calling of gemini-4-hydrogen, gemini-3.8-flash and gemini-4-carbon is not verified"
- Function calling of `google/gemini-4-carbon` is not verified. The key has a free-tier quota of 0 for it (429 on all five attempts). -> board: "Function calling of gemini-4-hydrogen, gemini-3.8-flash and gemini-4-carbon is not verified"

## Board changes owed

- Row `ai-router-yo8` becomes narrower. The NVIDIA context is settled, so remove it from the row. New text: "Function calling of `gemini-4-hydrogen`, `gemini-3.8-flash` and `gemini-4-carbon` is not verified. The first two answered 503 (high demand) on 2026-12-08 and on five attempts on 2026-12-10. The third answered 429, because the key has a free-tier quota of 0 for it." Default: the three rows keep `tools: true`. Cost: low, a tool call to a model that cannot serve it fails and fails over. Condition: `human`. A run of `bun --env-file=<.env> scripts/probe-cloud-flags.ts google-fc <model>` that returns 200 settles a model. For `gemini-4-carbon` that needs paid quota on the Google key first.
