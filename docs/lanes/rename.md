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

- In part 1, the factory, its options type, the option-key constants and the page globals of the fixture kept their old names. The name of the factory was the owner's decision. The owner decided it, and part 2 renamed them (see "Part 2: the factory is `createRouter()`").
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

## Part 2: the factory is `createRouter()`

Work done on 2026-12-10, on the same branch, from `1155f55`. Tracer tier.

### The owner's decision (2026-12-10)

The public factory `aiRouter()` becomes `createRouter()`, and `AiRouterOptions` becomes `RouterOptions`. No version was published, so no alias keeps an old name.

### Seam scan

- `src/router.ts` already exported an internal `createRouter(deps: RouterDeps)`. `src/index.ts` called it. 18 files under `tests/` named it: 17 call it, and `tests/index-limits.test.ts` names it in a comment only. `docs/ENGINES.md:608` named it too. It is not part of the public surface. Commit 1 renames it to `createRoutingModel`, before the public factory takes the name.
- Before the rename, no file held `RouterOptions` (other than inside `AiRouterOptions`), `RouterModule`, `ROUTER_OPTION_`, `__routerError` or `createRoutingModel`. So no new name collides with an old one.
- The old names occur as six tokens only: `aiRouter`, `AiRouterOptions`, `__aiRouterError`, `AiRouterModule`, `AI_ROUTER_OPTION_KEYS` and `AI_ROUTER_OPTION_ENTRIES`. One replace rule by word boundary covers them.
- `tests/examples-model-ids.test.ts:126` has `aiRouter(` in the input of an assertion. Its usage rule matches `pin:`, not the name of the factory. So the renamed input gives the same result.
- `window.aiRouter` of the fixture holds the module of the bundle, not the factory. The brief names `window.createRouter`, so the cases read `const mod = window.createRouter` and call `mod.createRouter(...)`. See "Unclear sites of part 2".

### What changed

1. `c664a6c` rename: the internal `createRouter` of `src/router.ts` is `createRoutingModel`. 21 files. `bun run typecheck` passed, `bun test` gave 2021 pass and 0 fail, and `bun run lint` passed before the commit.
2. `5797dc2` rename: the factory `aiRouter()` is `createRouter()`, its options type `RouterOptions`. It also renames `AiRouterModule` to `RouterModule`, `AI_ROUTER_OPTION_*` to `ROUTER_OPTION_*`, `window.aiRouter` to `window.createRouter` and `window.__aiRouterError` to `window.__routerError`. It changes `src/`, `tests/`, `playwright/`, `examples/` and `scripts/` (`clean-install-test.sh`, `handover/page.ts`, `measure/nano-eval.ts`, `measure/page-entry.ts`). 73 files.
3. `2bfa633` docs: `README.md`, `CHANGELOG.md`, `docs/DESIGN.md`, `docs/DEPLOYMENT.md`, `docs/ENGINES.md`, `docs/LADDER.md` and `docs/ANTIPATTERNS.md`. The CHANGELOG entry of part 1 said that the factory keeps its name. It now says that `aiRouter()` is now `createRouter()` and `AiRouterOptions` is now `RouterOptions`, with no alias. 7 files.
4. Later commits change only this report.

Proof that commit 2 changes only the names: for each of the 73 files, I took the text at `c664a6c` and the text at `5797dc2` from git. In the `5797dc2` text, I mapped the new names back to the old names. Then I compared the two texts:

- 63 files are equal, byte for byte.
- 3 files (`scripts/measure/nano-eval.ts`, `tests/examples.test.ts`, `tests/interactions.test.ts`) are equal after I removed all whitespace and commas. Biome wrapped lines that the longer name pushed over the width.
- 7 files are equal after I sorted the names inside each `import { ... }` and removed all whitespace and commas. Biome sorted the imports again, because `createRouter` sorts in a different place than `aiRouter`. Two of these files also have a wrapped line. The 7 files are `scripts/handover/page.ts`, `tests/contract.test.ts`, `tests/index-control.test.ts`, `tests/index-limits.test.ts`, `tests/index-options.test.ts`, `tests/local-floor.test.ts` and `tests/nano-warm.test.ts`.

The comparison ignores commas, so it does not see a comma that moved. When biome wraps a line, it adds a trailing comma. This check cannot tell that comma apart from other comma changes. No test assertion changed unless it contained a renamed name. `describe` and `it` titles that named `aiRouter` now name `createRouter`.

### Unclear sites of part 2

- `window.createRouter` holds the whole module, so the cases read `window.createRouter.createRouter`, through `mod`. The brief names this global, so I followed it. A name such as `window.localFirstAi` reads better. The choice touches only the fixture, `playwright/tests/window.d.ts` and `scripts/measure/nano-eval.ts`.
- In `playwright/serve.ts`, the local constant that holds the module also became `createRouter`.
- `docs/ENGINES.md` is a lane plan that part 1 counted as maintained. Its record lines now use the new names too, for example "Removed: ... `RouterOptions.internals.localBuilders`". Line 608 names `createRoutingModel`, the internal function that the test files of that list call.
- `docs/board.jsonl` has three rows that name `aiRouter`: `ai-router-0yv`, `ai-router-6u7` and `ai-router-amy`. The file is the snapshot of `bd`, and the `board-sync` gate compares the two. The brief says not to write `bd`, so the rows are owed below.

### Remaining hits of part 2

`grep -rIn "aiRouter\|AiRouter\|AI_ROUTER"` at `2f0f148`:

| Place | Lines | Files |
|---|---|---|
| `CHANGELOG.md:18`, the sentence that names the old names, as item 7 of the brief asks | 1 | 1 |
| `docs/board.jsonl` (bd snapshot, owed below) | 3 | 1 |
| `docs/lanes/rename.md`, this report, which names the old names | 15 | 1 |
| `docs/lanes/*.md` other than this report (frozen lane reports) | 83 | 21 |
| `docs/specs/` (`2026-12-04-curated-ladder-plan.md:93`) | 1 | 1 |
| `docs/reviews/` | 0 | 0 |
| `.archive/` | 0 | 0 |
| `scripts/handover/*.jsonl` | 0 | 0 |

No other tracked file hits. The commit that adds this table changes the count of this report.

Three frozen lane reports (`call-time-limit.md`, `load-proof-tests.md` and `router-wiring-tests.md`) name `createRouter` and mean the internal function, which is now `createRoutingModel`. They stay as they are.

### Verification of part 2

- `bun run ci` at `2bfa633`: exit 0. Lint checked 270 files with no fix. `tsgo` and `tsgo` of `examples/` passed. The tests gave 2021 pass and 0 fail across 100 files. The build passed. `check:bundlers` gave 6 `ok` rows: plain esbuild, esbuild `--splitting` and `vite build` each passed and took `local-first-ai` from `dist/` (6 files). After the build, `dist/index.d.ts` names `createRouter` 7 times. After the sweep, `grep -rIl "aiRouter\|AiRouter\|AI_ROUTER" dist playwright-dist` finds no file.
- `bash scripts/clean-install-test.sh` at `2bfa633`: exit 0. It packed `local-first-ai-1.0.0.tgz` and bundled `app.js`, `app-registry.js` and `app-svelte.js` with bun and esbuild. `app.js` imports `createRouter`. The bundle of `local-first-ai/webllm` with no WebLLM package failed as it must. It found 9 `.d.ts` files with no engine import, and printed `named failure: local-first-ai: local engine 'webllm' cannot run, ...`.
- `E2E_PORT=3247 bash scripts/e2e-full.sh` at `2bfa633`: 15 passed, 0 failed, 8 skipped. The baseline allows 0 failed. The passed cases include "createRouter() constructs in browser with every local engine passed" and "createRouter() in the browser refuses the old local: true by name". Every passed case waits on `window.createRouter` or `window.__routerError`. The 8 skipped cases are the same as in part 1: 7 need `LOCAL_MODEL=1` and 1 needs `DOGFOOD=1`.
- Not run: the renamed reads of `window.createRouter` in the 7 skipped cases, and the scripts `scripts/measure/nano-eval.ts`, `scripts/measure/page-entry.ts` and `scripts/handover/page.ts`. `tsgo` checked their types (they are in `tsconfig.json` `include`), and no run used them.
- I did not run the full mutation run, as the brief says.
- `E2E_PORT=3247 bun run gates` at `9cb1706` exited 1 after 17 s. It ran 20 of 24 rows: 15 ok, 4 skip (red-arms, breakpoints, mirrors and test-clones) and 1 FAIL. The rows that passed include e2e-freshness, board-sync, review-undone and lane-pending. The FAIL is mutation-score, as in part 1: 17 files in the mutation scope changed since its baseline at `a22aa49`, 3 more than in part 1. No stamp was written, so a push from the lane is refused until mutation-score passes.

## Left undone

- The consumer `domain-finder/domain-checker` outside the lane can still import `'ai-router'` and `aiRouter`. -> dismissed: the owner approved on 2026-12-10 that the domain-checker test right after this merge changes its three files to local-first-ai and createRouter, so the gap closes in that repository, not on this board
- Three board rows (`ai-router-0yv`, `ai-router-6u7`, `ai-router-amy`) name `aiRouter` in their text. -> fixed: 83d54b7

## Board changes owed

This lane writes no board row.

- New row: the consumer `~/my-dev/apps/domain-finder/domain-checker` depends on this package through `file:../../smart-llm` and can import `'ai-router'` and `aiRouter`. Default: the owner's test after the merge (bd memory `release-1-0-decisions`) finds it. Cost: that test fails at the import, not at the behavior it tests. Condition: `human`.
- Edit the text of rows `ai-router-0yv`, `ai-router-6u7` and `ai-router-amy`: `aiRouter` becomes `createRouter`. Then `node scripts/board-sync.mjs --write` writes `docs/board.jsonl` again. Default: the rows name a factory that no longer exists. Cost: a reader searches the code for `aiRouter` and finds nothing. Condition: `gone:docs/board.jsonl|aiRouter`.
