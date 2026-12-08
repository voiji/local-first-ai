# Lane catalog-ids (bd ai-router-yo8)

Tracer tier. Base: `08b2417`. Branch `lane/catalog-ids`. `git log 08b2417..lane/catalog-ids` lists the commits.

The task: run `bun run verify-catalogs` with provider keys, fix each catalog row that it reports as wrong, and find the cause of the `google` and `github` errors. The lane sent no generation request to any provider. It read model listings (`GET /v1/models`), one Mistral model record (`GET /v1/models/{id}`), and public documentation pages. No key value is in this file, in a commit or in a test.

## The fork that the owner decides first

`mistral/mistral-large-4-0` stays in the catalog, and `verify-catalogs` still prints a DIFF line for it and exits 1. The id is not gone. The key of this lane cannot see it.

- The Mistral documentation lists Mistral Large 4 as a current model. The page `https://docs.mistral.ai/models/mistral-large-4-0` holds `"modelIds":["mistral-large-4","mistral-large-4-0","mistral-large-latest"]` and `"releasedAt":"2026-10-05T12:00:00.000Z"`.
- The table "Deprecated & retired models" of `https://docs.mistral.ai/models` names Mistral Large 4 as the alternative for two models. They are Mistral Large 3 (`mistral-large-2512`) and Mistral Medium 3.5 (`mistral-medium-3-5`, `mistral-medium-latest`). Both have the deprecation date Oct 31, 2026 and the retirement date Apr 30, 2027.
- The `/v1/models` listing of the lane key holds no id with `large` in it.
- `GET https://api.mistral.ai/v1/models/{id}` with the lane key answered `404 {"detail":"Model mistral-large-4-0 was not found."}`, and the same for `mistral-large-latest` and `mistral-large-2512`. `mistral-large-2512` is served until 2027-04-30 by the documentation, so a 404 for it says that the account of the key cannot see the Large models. It does not say that the id is wrong. The lane did not find out why the account cannot see them.

The lane did not replace the row with `mistral-medium-latest`. Mistral deprecated that model in favor of Large 4, and the swap only works around the key. The owner can remove the best Mistral row until a key can see it. That change is one row of `src/adapters/mistral-catalog.json` and the `mistral` row of the table in `docs/LADDER.md`.

## The second fork: the replacement of the Groq 70B row

The lane removed `groq/llama-3.1-8b-instant`, because Groq names `openai/gpt-oss-20b` as its successor and that model is already a row. For `groq/llama-3.3-70b-versatile`, Groq names two successors. The first, `openai/gpt-oss-120b`, is already the standard row. The lane took the second, through its successor `qwen/qwen3.8-27b`, and Groq marks that model as Preview. The one-row alternative is to remove the row, as the lane did for the 8B row. Then `groq` keeps one standard row and one cheap row.

The owner decided on 2026-12-08: remove the row. Groq marks `qwen/qwen3.8-27b` as Preview, and the reviewer noted that it is a reasoning model whose answer text nobody checked for thinking. The merger removed the row. `groq` now keeps `openai/gpt-oss-120b` (standard) and `openai/gpt-oss-20b` (cheap). The owner also decided to keep `mistral/mistral-large-4-0` and to board the key.

## Diagnosis of the two errors

### google: the key (owed by the owner)

`HTTP 400 Bad Request`. The body, with nothing to redact (the key is not in it):

```
{"error": {"code": 400, "message": "API key not valid. Please pass a valid API key.", "status": "INVALID_ARGUMENT", "details": [{"@type": "type.googleapis.com/google.rpc.ErrorInfo", "reason": "API_KEY_INVALID", "domain": "googleapis.com", "metadata": {"service": "generativelanguage.googleapis.com"}}, {"@type": "type.googleapis.com/google.rpc.LocalizedMessage", "locale": "en-US", "message": "API key not valid. Please pass a valid API key."}]}}
```

The probe sends the key in the `x-goog-api-key` header. The lane also sent it as the `?key=` query parameter, and Google gave the same 400 `API_KEY_INVALID`. So the header is not the cause. `GOOGLE_API_KEY` is set in the lane `.env` (39 characters, with the prefix shape of a Google API key). The owner must issue a valid key for the Generative Language API. The four `google` rows stay unverified until then.

### github: the provider answers `OK` (neither the probe nor a key)

`GET https://models.github.ai/catalog/models` answered `HTTP/2 200`, `content-type: text/plain`, and the 2-byte body `OK`. The answer was the same with no auth and with the `GITHUB_TOKEN` of the lane as a Bearer token. It was the same with `Accept: application/vnd.github+json` and `X-GitHub-Api-Version: 2022-11-28`. It was the same for every other path of the host (`/catalog`, `/catalog/models/`, `/`). The TLS peer is `CN=*.github.ai`, issued by Sectigo, at `140.82.113.22`. A fetch from another network (the WebFetch tool) also got `OK`. The official `gh models` extension calls the same URL with no auth header (`internal/azuremodels/azure_client.go`, `ListModels`, from the Context7 index of `github/gh-models`). So the URL of the probe is the documented one, and GitHub answers it with a body that is not the catalog. The `github` catalog is empty, so no row depends on this listing.

One defect of the probe was real: it called `r.json()` on that body and printed `JSON Parse error: Unexpected identifier "OK"`, which names neither the URL nor the answer. It also printed only the status for an HTTP error, so the reason of the Google 400 was not visible. Commit `37291c7` fixes both. The probe reads the body as text. An HTTP error prints the start of the body. A 200 that is not JSON prints the URL, the status, the content type and the start of the body. The key of the probe is taken out of the body before it is printed. Two tests in `tests/provider-probes.test.ts` stub `fetch`. On the old code they failed with `Received: "JSON Parse error: Unexpected identifier "OK""` and `Received: "HTTP 400 Bad Request fetching https://listing.example/models"`. On the new code they pass.

## Each id change, with its evidence

| Row | Change | Evidence |
|---|---|---|
| `groq/llama-3.3-70b-versatile` | removed (the lane first replaced it with `groq/qwen/qwen3.8-27b`, and the owner chose to remove it) | `https://console.groq.com/docs/deprecations`, raw page: "August 16, 2026: llama-3.1-8b-instant and llama-3.3-70b-versatile ... We recommend migrating to openai/gpt-oss-20b (for Llama 3.1 8B Instant) and openai/gpt-oss-120b or qwen/qwen3.6-27b (for Llama 3.3 70B Versatile)". The same page: "we announced the deprecation of qwen/qwen3.6-27b in favor of qwen/qwen3.8-27b. Qwen 3.8 27B is the direct successor", shutdown 09/14/26. `openai/gpt-oss-120b` is already the standard row, so the cheap row takes the other named successor. The Groq `/openai/v1/models` listing holds `qwen/qwen3.8-27b`, `owned_by` "Alibaba Cloud", `active` true, `context_window` 131072. |
| `groq/llama-3.1-8b-instant` | removed | The same deprecation entry names `openai/gpt-oss-20b` as its replacement. That id is already a cheap row (`groq/openai/gpt-oss-20b`), and a second row of one model adds nothing. |
| `mistral/ministral-8b-latest` | `vision` false to true, `capabilitySource` `openrouter` to `provider` | The Mistral `/v1/models` listing: `"id": "ministral-8b-latest"`, `"capabilities": {"function_calling": true, "vision": true, ...}`, `"max_context_length": 262144`, `"deprecation": null`. The field is `capabilities.vision`. The context and tools of the row already matched the listing, so all three capabilities of the row now come from the provider. |

The fields that the lane wrote for `groq/qwen/qwen3.8-27b`, before the owner removed the row:

- `contextWindow` 131072: the Groq listing (`context_window`). `verify-catalogs` checks it.
- `tools` true and `vision` true: the Groq model page `https://console.groq.com/docs/model/qwen/qwen3.8-27b`, raw page: "INPUT Text, images OUTPUT Text CAPABILITIES Tool Use , JSON Object Mode , JSON Schema Mode , Reasoning , Vision". The listing does not state tools or vision, so `verify-catalogs` does not check them.
- `costTier` `low`: the same page, "PRICING Input $0.80 ... Output $4.00" per million tokens. The rule of the ladder proposal (`low` below 1 dollar per million input tokens) and `costTierFromBlendedPerMTok` (1.60 dollars blended 3:1) both give `low`.
- `typicalFirstTokenMs` 530: copied from the other Groq rows. Nobody measured it.
- `capabilitySource` `provider`: every capability comes from Groq.
- The model page marks the model "Preview". The row it replaces was a production model. See "Left undone".

Places that named an old id, and what changed in each:

- `docs/LADDER.md`: the `groq` row of the host table, and the paragraph that called every cloud id unverified.
- `CHANGELOG.md`: one line for each changed id.
- `tests/ladder.test.ts`: one vision test for each Mistral row, and a count of 25 cloud rows.
- `tests/provider-passthrough.test.ts`: the model name of a header test.
- `tests/fixtures/groq-models.json` and `tests/provider-probes.test.ts`: the fixture names live Groq ids.

`README.md` and `examples/` named no old id. `bun test tests/examples-model-ids.test.ts` passes.

## Final `verify-catalogs` output

Run in the lane on 2026-12-08 at `0ecbe76`. A script compared this output and every changed file with the 13 key values of the lane `.env`: 0 hits.

```
OK    openrouter: 3 entries verified
ERROR github: HTTP 200 fetching https://models.github.ai/catalog/models: the body is not JSON (content-type text/plain): OK
OK    groq: 3 entries verified
OK    cerebras: 2 entries verified
OK    nvidia: 2 entries verified
OK    sambanova: 0 entries verified
OK    hyperbolic: 0 entries verified
DIFF  mistral: 1 mismatch
        mistral/mistral-large-4-0: NOT FOUND at provider (renamed or deprecated?)
ERROR google: HTTP 400 Bad Request fetching https://generativelanguage.googleapis.com/v1beta/models: { "error": { "code": 400, "message": "API key not valid. Please pass a valid API key.", "status": "INVALID_ARGUMENT", "details": [ { "@type": "type.googleapis.com/google.rpc.ErrorInfo", "reason": "API_KEY_INVALID", "domain": "googleapis.com", "metadata": { "service": "generativelanguage.googleapis.c…
OK    anthropic: 4 entries verified
OK    openai: 4 entries verified

1 mismatch across catalogs — edit the catalog files by hand to match.
```

Exit code 1. The two ERROR lines and the one DIFF line are each owed by the owner or by GitHub, as the sections above say.

## Verification

- `bun run ci` exits 0: lint, type check, type check of `examples/`, 1821 tests pass and 0 fail across 92 files, and the build.
- `bun test tests/examples-model-ids.test.ts`: 8 pass, 0 fail.
- `bash scripts/e2e-full.sh` (the catalogs are under `src/`): 6 passed, 0 failed, 8 skipped, stamped at `0ecbe76`.
- `bun run gates` at `0ecbe76`: 23 rows, 19 ok, 4 skip, 0 fail. It stamped `0ecbe76`. The commits after `0ecbe76` change only `docs/`, and the gates ran again on the head with the same rows.

| Row | Result |
|---|---|
| dedupe-check | ok |
| biome-check | ok |
| slop-check | ok |
| no-cast | ok |
| ci-skips | ok |
| e2e-discovery | ok |
| e2e-freshness | ok |
| red-arms | skip: no oracle claims a red arm |
| hook-receipts | ok |
| board-sync | ok |
| parked-items | ok |
| review-undone | ok |
| lane-pending | ok |
| breakpoints | skip: no width media features, empty baseline |
| mirrors | skip: no `@mirrors` annotations |
| test-clones | skip: no duplicate test declarations |
| type-laundering | ok |
| baseline-commits | ok |
| temp-dirs | ok |
| mutation-score | ok |
| type-check | ok |
| test | ok |
| build | ok |

The brief expected `mutation-score` to fail in a lane. It passed, because no file of the mutation scope changed: the catalogs are JSON, and `scripts/provider-probes.ts` is outside the scope. The four skipped rows measured nothing.

## Deviations from the brief

- The brief asks for `verify-catalogs` to exit 0, or for each remaining line to be a key problem. The `github` line is neither: GitHub answers `OK` with every key and with none. The lane did not make the check skip `github`. A check that hides a broken listing is the failure that the check exists to catch.
- The advisor of this lane said to keep `vision` false on the new Groq row, because the listing does not state it. The lane wrote `true`, because the Groq model page states "Vision" and image input in its raw text. The ministral rule of the brief (take the value the provider states) is the reason. The row is now removed, so the question is moot.

## Left undone

- `mistral/mistral-large-4-0` is not visible to the Mistral key of the lane, and `verify-catalogs` exits 1 on it. Default on silence: the row stays, and a Mistral account that cannot see Large 4 fails over to the next Mistral row on a call. -> dismissed: owed under ## Board changes owed (docs/lanes/catalog-ids.md)
- The Google key is refused with `API_KEY_INVALID`, so the four `google` ids are not verified. -> dismissed: owed under ## Board changes owed (docs/lanes/catalog-ids.md)
- GitHub Models answers its listing URL with a bare `OK`. -> dismissed: owed under ## Board changes owed (docs/lanes/catalog-ids.md)
- (resolved) `groq/qwen/qwen3.8-27b` is a preview model at Groq. The owner removed the row on 2026-12-08. -> dismissed: the row is removed, so nothing is left to track
- The tools and function-calling questions of yo8 (NVIDIA tools and context, Google function calling) need paid generation calls. The lane sent none. -> dismissed: owed under ## Board changes owed (docs/lanes/catalog-ids.md)
- Files outside the allowlist of the lane that carry the same stale claim. `CLAUDE.md` said "The cloud model ids are unverified until `bun run verify-catalogs` runs with provider keys". The merger corrected it. `AGENTS.md` is not a tracked file, and an earlier version of this report named it by mistake. `CHANGELOG.md` says "In this release every cloud entry is `'estimated'` ... and no entry is `'tier'`", and `docs/DESIGN.md` says every cloud entry is `'estimated'`. Both were false before this lane. -> dismissed: owed under ## Board changes owed (docs/lanes/catalog-ids.md)
- The `contextWindow` of `mistral/mistral-large-4-0` is 1048576 in the catalog, and the Mistral documentation page says `"contextWindow":1000000`. No listing that the lane can see states either number. -> dismissed: the check did not report it, and a listing that holds the row is owed first (the Mistral row under ## Board changes owed)

## Board changes owed

- Row `ai-router-yo8` stays open for what is left of it. Its open part: the tools and context of the NVIDIA rows, and function calling of the Google rows, need paid generation calls, and the lane sent none. Default: the rows keep the values of the ladder proposal. Cost: a wrong `tools: true` sends a tool call to a model that cannot serve it, and the call fails over. Condition: `human`.
- New row: the Mistral key of the owner cannot see `mistral-large-4-0` (404 for it, for `mistral-large-latest` and for `mistral-large-2512`), and `verify-catalogs` exits 1 on it. Default: the row stays. Cost: low. The default `costCeiling: 'standard'` excludes the row, because it is `frontier`. With `costCeiling: 'high'`, a call to it fails and fails over. Condition: `human`.
- New row: Google refuses `GOOGLE_API_KEY` with 400 `API_KEY_INVALID`, so the four `google` ids are not verified. Default: the rows stay as written. Cost: an id that is wrong fails every call to it and fails over. Condition: `human`.
- New row: `GET https://models.github.ai/catalog/models` answers 200 `text/plain` `OK`, so `verify-catalogs` prints an error for `github`. Default: the `github` catalog stays empty. Cost: low, no row depends on the listing. Condition: `human`. When that URL answers a JSON array, run `bun run verify-catalogs -- --provider github` again.
- New row: `CHANGELOG.md` says no cloud entry is `'tier'`, and `docs/DESIGN.md` says every cloud entry is `'estimated'`. Every cloud row is `'tier'`. Default: the two sentences stay. Cost: low, a reader of those two files gets the source of the cloud numbers wrong. Condition: `human`.

## Merger review

An independent review (pr-review-toolkit:code-reviewer) found the branch fit to merge, with two fixes at merge time. The merger made both:

- `capabilitySource: "provider"` on the Groq Qwen row claimed a source that the listing did not give. The row is removed, so the field is gone with it.
- `CLAUDE.md` called every cloud id unverified. It now names what is still not verified.

The reviewer also found that a key with spaces around it in the environment was not taken out of an echoed body. The probe now trims the key. The new test in `tests/provider-probes.test.ts` failed before the fix and passes after it.
