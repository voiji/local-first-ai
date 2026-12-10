# Lane rename: the package `ai-router` becomes `local-first-ai`

Branch `lane/rename`, base `6f43945`. Tracer tier. Work done on 2026-12-10.

## The owner's decision (2026-12-10)

The npm package name is `local-first-ai`, not `ai-router`. No version was published, so the rename keeps no compatibility.

## Spec

- Every place where a user or the runtime sees the package name says `local-first-ai`. That is the `name` in `package.json`, every subpath import, the runtime strings, the browser bundle of the fixture, and the maintained docs.
- These keep `ai-router`:
  - bd ids, such as `ai-router-16b` and `ai-router-any`, also in comments,
  - `.beads/`, `docs/board.jsonl` and the bd prefix,
  - the git remote and the GitHub URLs (`wporoslo/ai-router`),
  - `.archive/`, and the lane and review reports other than this one.
- The rename changes no other behavior. A test assertion changes only where it asserts one of the renamed strings.

## Seam scan

- One replace rule does the work: `ai-router` becomes `local-first-ai`, except after `wporoslo/` and except before `-` and three or four letters or digits that end the token (a bd id). The rule works by token, not by line. So a line that holds a bd id and a package name gets the package name changed and the bd id kept.
- The token `ai-router-test` has the shape of a bd id, but it is no bd id: `docs/board.jsonl` does not hold it. It is the prefix of lock and channel names in `playwright/tests/smoke.pwtest.ts` and `playwright/tests/prompt-api-states.pwtest.ts`. A separate rule renames it to `local-first-ai-test`. The temp names `ai-router-clean-install` and `ai-router-clean-install-smoke` in `scripts/clean-install-test.sh` also get a separate rule.
- `tests/examples-model-ids.test.ts` does not read an import path as a model id. `local-first-ai/registry` does not start with an adapter id. It does not stand at a usage place. So the rename does not change what the test reads.
- `scripts/check-engine-reach.mjs` reads the name from `pkg.name`. It holds no fixed name, so only its comments change.
- `bun.lock` does not hold the package name. No `bun install` is necessary.
- The fixture title in `playwright/serve.ts` and `APP_MARKERS` in `scripts/app-identity.mjs` must match, or the sweep refuses its own server. Both change in one commit.
- `.drift-referents.json` allows the path `playwright-dist/ai-router.js`. The frozen lane reports still name it, so the old key stays, and the new key `playwright-dist/local-first-ai.js` is added.
- Neither `dist/` nor `playwright-dist/` existed in the lane before verification, so no old build answered for the new name.

## What changed

Commits 1 to 3 on `lane/rename` hold the rename. Every later commit changes only this report.

1. `14877cb` rename: the package and its subpath imports are local-first-ai. This changes `package.json` `name`, `examples/**` with `examples/tsconfig.json` paths and `examples/bundlers/webllm`, `scripts/check-bundlers.mjs`, `scripts/check-engine-reach.mjs` and `scripts/clean-install-test.sh`. It also changes the source and test text that names an import path: `src/schemas.ts`, `src/config.ts`, `src/engines/*`, `src/adapters/types.ts`, `tests/check-engine-reach.test.ts`, `tests/examples-model-ids.test.ts`, `tests/local-wiring.test.ts` and `playwright/tests/smoke.pwtest.ts`. 36 files.
2. `ab995cb` rename: runtime strings and the browser bundle say local-first-ai. This commit changes these strings:
   - the error prefix `local-first-ai:` (`src/errors.ts`, `src/signal.ts`, `src/index.ts`, `src/types/branded.ts`, `src/adapters/*`),
   - `provider: 'local-first-ai'` in `src/router.ts`,
   - `local-first-ai:prep:` in `src/cross-tab.ts`,
   - `local-first-ai:health:v1` in `src/index.ts`,
   - `playwright-dist/local-first-ai.js` in `playwright.config.ts`, `playwright/serve.ts`, the `context.route` globs and `scripts/measure/nano-eval.ts`,
   - the fixture title and `APP_MARKERS`.

   It also changes the tests that assert these strings, and `.drift-referents.json`. 44 files.
3. `66e79a1` docs: the package is local-first-ai. This changes `README.md`, `CLAUDE.md`, `docs/DESIGN.md`, `docs/DEPLOYMENT.md`, `docs/LADDER.md`, `docs/ENGINES.md` and `docs/ANTIPATTERNS.md`. `CHANGELOG.md` gets the section "The package is now `local-first-ai`". 8 files.
4. `86501be` and later: this report only.

Proof that commit 2 changes only the name: map `local-first-ai` back to `ai-router` in its added lines, and they equal its removed lines. That is 104 lines with an empty `diff`. `.drift-referents.json` is left out, because it gains a line. The same check over every test file of the lane (`git diff -U0 6f43945 HEAD -- tests playwright playwright.config.ts`) finds one more kind of difference. In `tests/invalid-config-error.test.ts:48` and `tests/local-floor.test.ts:487`, the longer name pushed a line over the width limit, and the formatter wrapped it in two lines. The strings are the same. Before commits 1 and 2, I stashed the rest of the work. Then the staged half alone passed `bun run typecheck` and `bun test`, with 2021 pass and 0 fail each time.

`AGENTS.md` and `LANES.md` do not name the package, so they do not change.

## Unclear sites, left as they are

- The factory `aiRouter()`, the type `AiRouterOptions`, the constants `AI_ROUTER_OPTION_*` in `src/index.ts`, and the page globals `window.aiRouter` and `window.__aiRouterError` of the fixture. The brief names the package string. The factory name is public API, and a new name for it is the owner's decision. The CHANGELOG entry says that the factory keeps its name.
- `docs/specs/` (12 lines in four dated files). They are dated design specs and plans, so they read as records of their time. If the owner counts them as maintained docs, the same replace rule applies to them.
- `scripts/handover/runs-2026-12-10.jsonl` and `scripts/handover/runs-nano-warm-2026-12-10.jsonl` (6 lines). They are recorded console output of real runs (`AI SDK Warning (ai-router / router)`). A changed record shows output that no run gave.
- The consumer `~/my-dev/apps/domain-finder/domain-checker` is outside the lane. It depends on this package through `file:../../smart-llm`. If it imports `'ai-router'`, it breaks when this lane merges, until its imports and its dependency key say `local-first-ai`. I did not open or change it.
- The GitHub repository is still `wporoslo/ai-router`, and `package.json` `repository` and `homepage` point there, as the brief says.

## Remaining hits

`grep -rIn "ai-router" --exclude-dir=node_modules --exclude-dir=.git --exclude-dir=.archive --exclude-dir=dist --exclude-dir=playwright-dist --exclude-dir=.beads .` after commit 3 gives 284 lines. At the final commit it gives 301, because this report adds 17:

| Class | Lines |
|---|---|
| `docs/lanes/*.md` (frozen lane reports) | 164 |
| `docs/board.jsonl` (bd ids) | 74 |
| bd ids in maintained files (`src`, `tests`, `scripts`, `docs/ENGINES.md`, `docs/DESIGN.md`, `docs/LADDER.md`, `scripts/board-baseline.json`) | 24 |
| `docs/specs/` (dated specs, see above) | 12 |
| `scripts/handover/*.jsonl` (recorded output, see above) | 6 |
| GitHub URLs in `package.json` | 2 |
| `CHANGELOG.md` (the new entry names the old name) | 1 |
| `.drift-referents.json` (the old bundle path, kept for the frozen reports) | 1 |

`docs/reviews/` tracks no file in this lane. Outside the excluded classes, a token-level scan finds no package-name token. This report adds its own lines to the `docs/lanes/` count.

## Verification

- `bun run ci` at `66e79a1`: exit 0. It ran lint, `tsc`, `tsc` of `examples/`, 2021 tests pass and 0 fail across 100 files, the build, and `check:bundlers`. In `check:bundlers`, plain esbuild, esbuild `--splitting` and `vite build` each took `local-first-ai` from `dist/` (6 files).
- `bun test tests/examples-model-ids.test.ts`: 8 pass, 0 fail.
- `bash scripts/clean-install-test.sh` (not part of `ci` or the gates, run once because the rename changed 25 of its lines): exit 0. It packed `local-first-ai-1.0.0.tgz` and installed it. The browser bundles of `app.js`, `app-registry.js` and `app-svelte.js` passed with bun and esbuild. The bundle of `local-first-ai/webllm` with no WebLLM package failed as it must. The published types are 9 `.d.ts` files with no engine import. The run printed `named failure: local-first-ai: local engine 'webllm' cannot run, ...`.
- `E2E_PORT=3247 bash scripts/e2e-full.sh` at `66e79a1`: 15 passed, 0 failed, 8 skipped. The baseline allows 0 failed. Of the 8 skipped cases, 7 skip unless `LOCAL_MODEL=1` (real model downloads), and 1 (`dogfood.pwtest.ts`) skips unless `DOGFOOD=1`. The renamed `context.route('**/playwright-dist/local-first-ai.js')` globs are in `local-shared.pwtest.ts:808` and `local-instance.pwtest.ts:260`, and both of those cases were skipped. So no run exercised the two renamed globs. I did not run `LOCAL_MODEL=1`, because the brief does not ask for it. The smoke cases load `playwright-dist/local-first-ai.js`, and the refusal of `local: true` names `local-first-ai/webllm`.
- `bun run gates`: see "Gates" below.

## Gates

`E2E_PORT=3247 bun run gates` exited 1 after 17 s to 18 s, with the same rows at each report-only commit. The gate set stops at its first failing row. It ran 20 of 24 rows:

- 15 ok: dedupe-check, biome-check, slop-check, no-cast, ci-skips, e2e-discovery, e2e-freshness, hook-receipts, board-sync, parked-items, review-undone, lane-pending, type-laundering, baseline-commits and temp-dirs.
- 4 skip, because each has nothing to hold: red-arms, breakpoints, mirrors and test-clones.
- 1 FAIL: mutation-score. The baseline is from `a22aa49`, and 14 files in the mutation scope changed since then. The rename adds files to that list, but the row was stale before this lane (lane nano-warm, "Board changes owed"). The brief says not to run the full mutation run.

The gate set did not reach type-check, test, build and bundlers. `bun run ci` at `66e79a1` ran the same four checks and passed. The commits after `66e79a1` change only this report, and `e2e-freshness` stays ok at each of them. No stamp was written, so a push from the lane is refused until mutation-score passes.

## Deviations from the brief

- The brief names `ai-router/dist`. No code imports that path. `scripts/clean-install-test.sh` reads `node_modules/ai-router/dist`, and it now reads `node_modules/local-first-ai/dist`.
- `.drift-referents.json` keeps the old bundle path and adds the new one, because the frozen lane reports name the old path.
- The test lock names `ai-router-test:*` changed, although they have the shape of a bd id. No bd id is `ai-router-test`.

## Left undone

- The name of the factory `aiRouter()` and its options type `AiRouterOptions` still carry the old name. -> dismissed: owed under ## Board changes owed (docs/lanes/rename.md)
- The consumer `domain-finder/domain-checker` outside the lane can still import `'ai-router'`. -> dismissed: owed under ## Board changes owed (docs/lanes/rename.md)

## Board changes owed

This lane writes no board row.

- New row: the factory `aiRouter()`, its type `AiRouterOptions` and the constants `AI_ROUTER_OPTION_*` keep the old name after the package became `local-first-ai`. Default: as today, the package `local-first-ai` exports `aiRouter`. Cost: an import reads `import { aiRouter } from 'local-first-ai'`, and a rename after 1.0 breaks every caller. Condition: `human` (the owner decides the name of the factory before 1.0).
- New row: the consumer `~/my-dev/apps/domain-finder/domain-checker` depends on this package through `file:../../smart-llm` and can import `'ai-router'`. Default: the owner's test after the merge (bd memory `release-1-0-decisions`) finds it. Cost: that test fails at the import, not at the behavior it tests. Condition: `human`.
