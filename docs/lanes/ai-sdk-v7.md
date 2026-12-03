# Lane report: AI SDK 7 upgrade (branch chore/ai-sdk-v7)

Tracking issue: `ai-router-6bm`.

## What changed

- Peers and dev dependencies: `ai@^7`, `@ai-sdk/anthropic|google|mistral|openai@^4`,
  `@ai-sdk/openai-compatible@^3`, `@browser-ai/core|web-llm|transformers-js@^3`.
  One `@ai-sdk/provider` resolves, at 4.0.40.
- `engines.node` is `>=22`, because `ai@7` and `@ai-sdk/openai-compatible@3` declare it.
- The router accepts and emits `LanguageModelV4` (`specificationVersion: 'v4'`).
  The package is unpublished, so there is no V3 compatibility layer.
- The stream commit set stays `text-delta` and `tool-call`. A new test in `tests/streaming.test.ts`
  asserts that the V4 `ping` keepalive does not commit. A second test records the current default
  for the V4 content parts `custom` and `reasoning-file`, which also do not commit.
  That default is open for a decision (see the first `needs-human` row about `firstChunkMs`).
- New file `tests/ai-sdk-runtime.test.ts` runs the router through the real `generateText` and
  `streamText` from `ai@7`, with and without failover.
- Test file fixtures use the V4 tagged file data (`{ type: 'data', data }`).
- `inferCapabilities` treats the V4 top-level media type `image` as an image.
  V4 allows `image` in place of a full type, and `ai@7` sends it when it cannot detect a subtype.
  Before this fix, such a request got `vision=false` and could route to a text-only model.
  The review found this, and two new tests in `tests/capability.test.ts` cover it.
- Docs: README, CHANGELOG, `docs/DESIGN.md`, CLAUDE.md, `scripts/clean-install-test.sh`.
  `generateObject` is deprecated in `ai@7`, so the docs name `generateText` / `streamText`
  with an object `output` instead.

## Verification

- `bun run typecheck`: 0 errors. `examples/` typecheck against `ai@7`: 0 errors.
- `bun test tests/` with outbound HTTP blocked: 642 pass, 0 fail, twice.
  Clean `main` under the same conditions: 634 pass, 0 fail, twice.
  The 8 added tests: 2 commit-rule tests, 2 media type tests, 4 `ai@7` runtime tests.
  Blocking needs the lowercase `https_proxy`. This shell sets it, and bun gives it priority
  over `HTTPS_PROXY`. Earlier runs set only the uppercase name and did reach the network.
- The `ai@7` runtime tests can fail. With stream failover cut to the first candidate,
  the `streamText` failover test failed (1 of 4). A spec label of `'v3'` did not fail them,
  because `ai@7` also accepts V3 models.
- `bash scripts/gates.sh --no-stamp` with `E2E_FRESHNESS_BYPASS=1` and HTTP blocked: 24 rows,
  17 ok, 6 skip, 1 bypass (`e2e-freshness`), 0 fail. `review-undone` and `lane-pending` skip
  because this report is not committed yet.
- `bun run test:install` (packed tarball, new peer ranges): OK.
- Playwright under the e2e lease: 5 passed, 1 skipped, 0 failed. This run was in the main
  checkout, before the media type fix. The specs only construct the router.
  No spec runs a `@browser-ai@3` model, so the browser adapters are checked by types only.
  The e2e stamp is not written yet, because `scripts/e2e-full.sh` refuses a dirty tree.

**VERIFY-DONE: `scripts/e2e-full.sh` with `E2E_DEV_CMD="bun playwright/serve.ts"` stamped c3ccb62: 5 passed, 0 failed, 1 skipped.

## Consumer check: domain-checker

The test used a separate worktree of `domain-finder/domain-checker` with the owner's uncommitted work applied.
It moved to `ai@^7`, `@ai-sdk/anthropic@^4`, `@browser-ai/*@^3`, and this lane's build of `ai-router`.

- The only code change a consumer needs: rename the `LanguageModelV3` type annotations to `LanguageModelV4` (4 places).
- `svelte-check`: 0 errors. `tsgo`: 0 errors. `bun test`: 79 pass, 0 fail. `vite build`: OK.
- Biome lint fails on `console` calls and string concatenation in the owner's uncommitted lines, not in the renamed lines.
- A real headless Chromium run of `/dogfood` with a fake Anthropic key called the router through ai@7 `generateText`.
  - The router tried 3 Anthropic models, then failed over to local `transformers-js` models.
  - The first local model failed with "Array buffer allocation failed", and the router moved to the next one.
  - The run stopped at 600 seconds while the next model still downloaded, so no text came back.
- The Anthropic calls failed on CORS. Neither `@ai-sdk/anthropic@3` nor `@4` sends the
  `anthropic-dangerous-direct-browser-access` header, so this behavior is not new.

## Board changes owed

- New row, `needs-human`.
  - What: V4 file parts can carry inline text (`data: { type: 'text', text }`). Two functions count
    only text parts: `inferCapabilities` (`src/pipeline/capability.ts`) and `estimateRequestedTokens`
    (`src/router.ts`). A large inline text document does not set `longContext` or raise the token estimate.
  - Default on silence: inline text files do not count, which is the V3 behavior for all file parts.
  - Cost of a wrong default: medium. A long document sent as a text file can route to a short-context model and fail upstream.
  - Condition: `human`.
- New row.
  - What: `tests/progressive.test.ts` and `tests/index.test.ts` call the real Anthropic API with fake keys.
    With network access, the 5-second test timeout fails 1 to 18 of them, on `main` and on this branch alike.
    With outbound HTTP blocked, the full suite passes in about 4 seconds, even at a load average near 100.
  - Default on silence: the suite stays network-dependent and flaky.
  - Cost of a wrong default: low to medium. Random red runs, and trust in a red run erodes.
  - Condition: `gone:tests/progressive.test.ts|anthropic: 'sk-test'`
- New row, `needs-human`.
  - What: `streamWithFailover` (`src/streaming.ts`) holds every stream part until the first `text-delta` or `tool-call`.
    `ai@7` adds `timeout.firstChunkMs`, and `ai@7` counts `reasoning-delta`, `file` and `reasoning-file` as output.
    If a reasoning model thinks for longer than that timeout, `ai@7` aborts the call while the provider still streams.
    The abort fails the whole call without failover.
    Also, a stream that sends only `file`, `reasoning-file` or `custom` before `finish` counts as a failure, and its output is lost.
  - Default on silence: the commit set stays `text-delta` and `tool-call`, which keeps failover open through reasoning.
  - Cost of a wrong default: medium. A caller that sets `firstChunkMs` with a reasoning model gets aborted calls. File-only output is dropped.
  - Condition: `human`.
- New row, `needs-human` (declare it as a peer or as a dependency).
  - What: `src/**` imports types from `@ai-sdk/provider`, and the emitted `.d.ts` does too.
    `package.json` does not declare it, so it resolves only through the `ai` package.
    Under strict installs such as pnpm, consumers may fail to resolve the published types.
  - Default on silence: consumers get it through `ai`, which works under npm and bun.
  - Cost of a wrong default: low. A type resolution error under strict package managers.
  - Condition: `human`.
