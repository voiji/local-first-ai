# Lane engine-subpaths (bd ai-router-9r8)

Arc tier. Base: `06a384b`. Branch `lane/engine-subpaths`. The design is `docs/ENGINES.md`, and this file is its progress ledger and, at the end, the lane report. `git log 06a384b..lane/engine-subpaths` lists the commits. On a resume, trust this file and `git log` over memory.

## Plan header: seam-scan at `06a384b`

The design was written at `a4c45a6`. Lane p2-gates landed after it. These are the surprises of a second seam-scan, at `06a384b`:

1. The adapter factories take a third argument, `loaded: LoadedModelsRecord`. The singletons pass `PAGE_LOADED_MODELS` from `src/memory-budget.ts`. If the snapshot has no `loadedModels`, `aiRouter()` reads `PAGE_LOADED_MODELS.view`. So the engine entries must pass `PAGE_LOADED_MODELS`, and the record must be one module instance in `dist/`. The design's T3 block did not name the argument. `docs/ENGINES.md` now does (surprise 16).
2. Five more test files use the adapter singletons. They are in no list of the design: `tests/loaded-models-wiring.test.ts`, `tests/memory-failover.test.ts`, `tests/memory-loaded-models.test.ts`, `tests/memory-prep-start.test.ts` and `tests/webllm-shader-f16.test.ts`. They are added to lists A, B and C of the appendix of `docs/ENGINES.md`.
3. `internals.localBuilders` has two users, not one: `tests/index-limits.test.ts` and `tests/memory-prep-start.test.ts`. The second one pairs a builder of a test adapter with the gates of the real WebLLM engine. T4 converts it with `withBuilder(webllm, …)`, so the gates under test stay the same.
4. The brief says that every test passes UNCHANGED through T1 and T2. The design's T2 edited the call signatures of list B. So T2 gives each new `local` parameter a transitional default (the map of the singletons), and T4 makes the parameters required. The type check then names every caller in T4. `docs/ENGINES.md` says so in T2.
5. `RouterDeps` has an optional `canServe` test seam, and `laterServes` (used by `src/streaming.ts`) asks `isAvailable` or `canLoad` by default. The engine map reaches it through `deps`.
6. `LocalEngineId` is needed by T1 (`LOCAL_CATALOGS`), and the design defined it in T2. T1 adds the alias.
7. `tests/drift-referents.test.ts` checks every path in a tracked present-tense `.md`. `docs/ENGINES.md` is not under `docs/specs/`, so a path to a file that does not exist yet fails. Each such path in `docs/ENGINES.md` carries the word "planned", which the test treats as an absence marker. T8 removes the marks. The scratch paths of the prototype are not named.
8. `src/probes/cache.ts` (deleted in T3) is not in the `mutate` scope of `stryker.config.json`, so its deletion needs no edit there. `src/adapters/prompt-api.ts` and `src/adapters/serial-model.ts` are in it.
9. The memory-budget module comment says that `availability.ts` imports `ADAPTERS`. It stays true through T2, because the transitional default and the cloud test read it. T4 fixes the comment.
10. Three test files read `resolveConfig(...).providers.local` as the boolean record: `tests/config.test.ts`, `tests/properties.test.ts` and `tests/properties-config.test.ts` (which also reads `LOCAL_ADAPTER_TO_KEY`). So T2 cannot turn `providers.local` into the map and stay behavior-preserving. T2 adds `ResolvedConfig.localEngines`, and T4 deletes `providers.local` from `ResolvedConfig`. `docs/ENGINES.md` says so in T2.

## Red arms at the base commit

Recorded on `06a384b` before any change.

Oracle (b), the prototype reach check on `bun run build` output, exit 1:

```
.: 2 files; bare: @ai-sdk/anthropic, @ai-sdk/google, @ai-sdk/mistral, @ai-sdk/openai, @ai-sdk/openai-compatible, @ai-sdk/provider, @browser-ai/core, @browser-ai/transformers-js, @browser-ai/web-llm, @mlc-ai/web-llm, better-result, valibot
  FAIL . reaches @browser-ai/core in dist/chunk-7PZNDXIB.js
  FAIL . reaches @browser-ai/transformers-js in dist/chunk-7PZNDXIB.js
  FAIL . reaches @browser-ai/web-llm in dist/chunk-7PZNDXIB.js
  FAIL . reaches @mlc-ai/web-llm in dist/chunk-7PZNDXIB.js
. (types): 3 files; bare: @ai-sdk/provider, better-result
./registry: 2 files; bare: (the same list as .)
  FAIL ./registry reaches the same four engine packages in dist/chunk-7PZNDXIB.js
./registry (types): 2 files; bare: better-result
./svelte: 1 files; bare: (none)
./svelte (types): 2 files; bare: (none)
exit=1
```

Oracle (a), a fixture app with `ai@^7`, `esbuild@0.28.2` and the tarball packed from `06a384b` (`npm pack`), no engine package:

| Build | `app.js` (`ai-router`) | `app-registry.js` | `app-svelte.js` |
|---|---|---|---|
| `bun build --target=browser` | exit 1, `Could not resolve: "@browser-ai/core"` | exit 1, the same | exit 0 |
| `esbuild --bundle --platform=browser --format=esm` | exit 1, 4 errors | exit 1, 4 errors | exit 0 |
| `node` | prints `v4` | prints `4` | runs |

The four esbuild errors are `Could not resolve` for `@browser-ai/core`, `@browser-ai/transformers-js`, `@browser-ai/web-llm` and `@mlc-ai/web-llm`.

Unit suite at base: `bun test tests/` 1765 pass, 0 fail, 89 files.

## Tasks

| Task | State | Commits |
|---|---|---|
| Design copied to `docs/ENGINES.md` | done | `23d97c8` |
| T1 core catalog module | done. `bun run ci` exit 0, 1768 pass, 0 fail. `git diff --stat 06a384b..de92a7f -- tests/` shows one added file only | `8b1475e`, `f997091`, `de92a7f` |
| T2 engine map reaches the gates | done. `bun run ci` exit 0, 1773 pass, 0 fail. `git diff --stat 06a384b..b1f0a6f -- tests/` shows two added files only | `49ec66d`, `d78866a`, `b1f0a6f` |
| T3 engine entries, cache probe deleted | done. `bun run ci` exit 0, 1769 pass, 0 fail | `36354cf`, `cdedaf2`, `72e8e18` |
| T4 `providers.local` takes engines | done. `bun run ci` exit 0, 1792 pass, 0 fail (1769 old tests and 23 new ones); see T4 notes | `3a89682`, `62b4552`, `0cce143` |
| T5 oracle (b) | done. Red on the base package (exit 1), green on the T5 `dist/` (exit 0). `bun run build` runs it | `517ee38`, `aed790d`, `d723499` |
| T6 oracle (a) | done. Red on the base tarball (exit 1 at the bun build of `app.js`), green on HEAD (exit 0) | `2977e4c`, `a4aab8d`, `b2051df` |
| T7 oracle (c) | done. The full sweep passed at `b2051df` (6 passed, 0 failed, 8 skipped), and both `LOCAL_MODEL=1` arms passed under the lease. No source change: the Playwright edits landed in T4 and `b3d9b35` | none |
| T8 documents | done. The drift test and `tests/examples-model-ids.test.ts` pass | `9155fe5`, `438cf77`, `3856b27`, `a38c815`, `043782b`, `ff6e61f` |

## T1 notes

- A lint rule of the pre-commit hook (`anti-slop(no-runtime-typeof)`) refused a `typeof` test in `isLocalEngineId`. It takes a `string` now, and `Object.hasOwn` over the keys of `LOCAL_CATALOGS` decides. The keys are every `LocalEngineId`, because the type of `LOCAL_CATALOGS` is a `Record` of the union.
- The lane's `git-guard` refuses `git commit -m` and `git stash`. Every commit message is a file.
- The pre-commit hook runs the drift test on the working tree, not on the index. A commit that leaves a tracked file deleted on disk, or a comment that names an untracked file, fails there. `git add -N <new files>` before such a commit makes the new files tracked without committing them.

## T2 notes

- The gates keep the old answer for an entry of an unknown provider (`false`). A first draft answered `true` for every entry with `local: false`. `ProviderName` is a closed union, so typed code cannot build such an entry, but a JavaScript registry can.
- The transitional default is `ALL_LOCAL_ENGINES` in `src/adapters/index.ts`: the three singletons in the fixed order webllm, transformers.js, Prompt API. `resolveConfig` builds `localEngines` from it, so the registry order of the local engines is unchanged.

## T3 notes

- The factories got two overloads instead of a required `packages` parameter. A test model with optional packages, or no test model and the packages required. A call with neither does not compile. So the eleven test calls that pass only a test model, or `undefined` for the packages, stay as they were. The default for a test model is an importer that rejects. `docs/ENGINES.md` says so in T3. That default was not inert: `isSupported` (transformers.js) and `isCached` (WebLLM) read the package, and after a failed read a call is refused with `LocalEnginePackageError` before the test model is asked. The review found one test that passed for that reason (R1 in "Fix round after the review").
- The test edits of T3 are import lines only. Six files import a singleton from an adapter file, and now import it from `src/engines/*` under the old name (`import { webllm as webllmAdapter }`): `tests/adapters-local.test.ts`, `tests/load-fallback.test.ts`, `tests/local-engine-packages.test.ts`, `tests/serial-model.test.ts`, `tests/transformers-engine.test.ts` and `tests/webllm-engine.test.ts`. No line of a body or an assertion changed in T3. What one test exercised did change: on main, an adapter built around a test model imported the real `@browser-ai/transformers-js`, and from T3 on it got the importer that rejects. In `tests/transformers-engine.test.ts`, "isSupported, canLoadEntry and isEntryAvailable all turn false" then passed because `isSupported` settled a failed import and the call was refused with `LocalEnginePackageError`, not because the session failure marked the engine unusable. The fix round gave every adapter around a test model a package that resolves, and the test now asserts one load and the session failure as the reason (R1).
- `tests/cache-probe.test.ts` (4 tests) is deleted with `src/probes/cache.ts` (owner decision Q3). The suite went from 1773 to 1769 tests.
- Outside the allowlist: `.drift-referents.json` gets one `allowedPaths` entry for `src/probes/cache.ts`. Two earlier lane reports (`docs/lanes/mutation-scope.md` and `docs/lanes/packaging.md`) name the file as it was then, and the drift test refuses a path that no tracked file resolves. The entry is narrower than a historical banner on those two reports, and it does not go stale while they name the file.
- The reach check on the T3 `dist/` shows each engine entry reaching its own packages, and the core still reaching all four (the core imports the engines through `ADAPTERS` until T4). It also shows that the prototype walker reads comments: `./webllm (types)` lists the bare specifier `ai-router/webllm`, from the example line of a doc comment. T5 strips comments before it matches.

## T4 notes

- Deviation, written in `docs/ENGINES.md` first: the Playwright edits of T7 (`playwright/bundle-entry.ts`, `playwright.config.ts`, `playwright/tests/window.d.ts`, the six specs of list E, `scripts/lib/browser-reach.mjs`) land in T4. `bun run typecheck` reads `playwright/tests`, so CI is green only if they change with the switch. The smoke assertion of T7 (the page refuses `local: true` by name) is in T4 too. T7 runs the arms.
- Deviation: five files outside the appendix lists change, because the switch reaches them. `docs/ENGINES.md` adds them as list F, with the reason of each: `tests/arbitraries.ts`, `tests/local-catalogs.test.ts`, `tests/local-engine-map.test.ts`, `tests/properties-streaming.test.ts`, `tests/streaming.test.ts`.
- The codemod (a script in the session scratch directory, not committed) edited only the positions that the type check reported, plus the `local` of every `providers` object and every object form of `local` with engine keys. It ran on the tests that failed the type check. Two tests read `providers.local` from an untyped input (`tests/schemas.test.ts`, `tests/provider-order.test.ts`) and failed at run time. They were fixed by hand.
- Two findings of the codemod. Removing `local: false` turned one test (`tests/interactions.test.ts`, "local: false is equivalent to omitting the field") into a comparison of a configuration with itself. It now compares `local: []` with an omitted key. The codemod also rewrote two text inputs of the scanner in `tests/examples-model-ids.test.ts`. They are strings, not configurations, and are restored to their base text.
- Two biome warnings came from the T2 gates (`engine !== undefined && engine.x()`). Base has none. The gates now return `false` for an absent engine on a line of their own.
- A red arm for the wiring check: with the `assertLocalWiring` call removed from `aiRouter()`, `tests/local-wiring.test.ts` gave 13 pass and 5 fail (the five throwing cases of the snapshot and of `localWorkers`). The call is restored.
- `LocalEngine` is the type of the three engine constants in `src/engines/*`.

### Test files changed in T4

Mechanical: the shape of `local`, the engine argument of a gate, `local: ALL_ENGINES` in a `RouterDeps`, or the import of a singleton or of `ADAPTERS` from `tests/helpers/local-engines.ts`. No assertion changed:

`tests/adapters-cloud.test.ts`, `tests/ai-sdk-runtime.test.ts`, `tests/availability.test.ts`, `tests/call-limits.test.ts`, `tests/control.test.ts`, `tests/examples-model-ids.test.ts` (import only), `tests/examples.test.ts`, `tests/helpers/limits-harness.ts`, `tests/index-options.test.ts`, `tests/index-wiring.test.ts`, `tests/index.test.ts`, `tests/integration.test.ts`, `tests/ladder.test.ts`, `tests/load-fallback.test.ts`, `tests/loaded-models-wiring.test.ts`, `tests/local-catalogs.test.ts`, `tests/local-engine-map.test.ts`, `tests/local-engine-packages.test.ts`, `tests/local-floor.test.ts`, `tests/local-refusal.test.ts`, `tests/memory-failover.test.ts`, `tests/memory-loaded-models.test.ts`, `tests/mixed-provider-failover.test.ts`, `tests/openrouter-failover.test.ts`, `tests/prep-targets.test.ts`, `tests/progressive.test.ts`, `tests/properties-routing.test.ts`, `tests/properties-streaming.test.ts`, `tests/quality-source.test.ts`, `tests/router.test.ts`, `tests/streaming.test.ts`, `tests/transformers-engine.test.ts`, `tests/webllm-gpu-limits.test.ts`, `tests/webllm-shader-f16.test.ts`.

Mechanical with a test title renamed (the title named the old shape): `tests/local.test.ts` (two `describe` titles), `tests/browser-probe.test.ts` (one title, and the fakes become full engines: `{ ...real, isCached }` in place of the deleted `CacheProbedAdapter`; `probeBrowser(opts, { localAdapters })` becomes `probeBrowser({ ...opts, local })`).

`internals.localBuilders` to `withBuilder(webllm, builder)`, with no assertion edit: `tests/index-limits.test.ts`, `tests/memory-prep-start.test.ts`.

`tests/index-control.test.ts`: the mechanical edits, and in "a field changed inside a provider object afterwards is not read by a child" the later change is `local.pop()` on the passed list, in place of `local.webllm = false`. The assertion is unchanged.

Assertions rewritten, because the thing they read is deleted or is now refused (owner decision Q1):

- `tests/config.test.ts`: the five tests that read `resolved.providers.local` (the boolean record) read the keys of `resolved.localEngines`. Their titles name the list.
- `tests/properties.test.ts`: the totality property checks that each key of `localEngines` is the id of its engine, in place of three `typeof … === 'boolean'` checks. The determinism property compares the keys of `localEngines`.
- `tests/properties-config.test.ts`: the normalization property draws a list of engines (any subset, any order, with repeats) and checks the map: each passed engine once, under its id, in the fixed order. The "omitted equals `local: false`" test compares omitted with `local: []`. The `LOCAL_ADAPTER_TO_KEY` test is deleted with the constant.
- `tests/arbitraries.ts`: `providers.local` is a subarray of the three engines.
- `tests/schemas.test.ts`: "accepts local: true" becomes "accepts local: a list of engines", and a new test "rejects the old local: true".
- `tests/interactions.test.ts`: "local: true and the object form are equivalent" becomes "the order of the engines in the list does not change the candidates". "local: {} is rejected" passes `local: []`. "local: false is equivalent to omitting" compares `local: []` with omitted.
- `tests/provider-order.test.ts`: `local: true` becomes `local: ALL_LOCAL`, read through an untyped `resolveConfig`. Assertion unchanged.

New: `tests/helpers/local-engines.ts`, `tests/local-wiring.test.ts` (18 cases of section 5 of the design), and a `describe` of `probedEngines` in `tests/browser-probe.test.ts` (each engine once, the empty list, transformers.js alone with the default detectors, the no-`navigator` return, and the refusal of `local: true`).

## T5 notes

`scripts/check-engine-reach.mjs` is the prototype of the design, with four changes: it removes comments from a .d.ts before the match, the positive control reads the JS entry only, it checks that each value that must be one per page is defined in exactly one JS file, and a missing walked file is a failure in the output, not a thrown error. `bun run build` is `tsup && node scripts/check-engine-reach.mjs`. `tests/check-engine-reach.test.ts` (8 cases) runs it on fixture packages in temp directories from `tests/helpers/temp-dir.ts`.

Red arm: the package of `06a384b` (the tarball of the red arms above, unpacked), `node scripts/check-engine-reach.mjs <unpacked>/package`, exit 1:

```
.: 2 files; bare: @ai-sdk/anthropic, @ai-sdk/google, @ai-sdk/mistral, @ai-sdk/openai, @ai-sdk/openai-compatible, @ai-sdk/provider, @browser-ai/core, @browser-ai/transformers-js, @browser-ai/web-llm, @mlc-ai/web-llm, better-result, valibot
./registry: 2 files; bare: (the same engine packages)
one instance: PAGE_LOADED_MODELS in dist/chunk-7PZNDXIB.js (and each other value in the same file)
FAIL . reaches @browser-ai/core in dist/chunk-7PZNDXIB.js
FAIL . reaches @browser-ai/transformers-js in dist/chunk-7PZNDXIB.js
FAIL . reaches @browser-ai/web-llm in dist/chunk-7PZNDXIB.js
FAIL . reaches @mlc-ai/web-llm in dist/chunk-7PZNDXIB.js
FAIL ./registry reaches the same four packages in dist/chunk-7PZNDXIB.js
```

Green arm: `bun run build` on the T5 tree, exit 0:

```
.: 5 files; bare: @ai-sdk/anthropic, @ai-sdk/google, @ai-sdk/mistral, @ai-sdk/openai, @ai-sdk/openai-compatible, @ai-sdk/provider, ai-router/webllm, better-result, valibot
./registry: 3 files; bare: @ai-sdk/anthropic, @ai-sdk/google, @ai-sdk/mistral, @ai-sdk/openai, @ai-sdk/openai-compatible, better-result, valibot
./svelte: 1 files; bare: (none)
./webllm: 4 files; bare: @browser-ai/web-llm, @mlc-ai/web-llm, ai-router/webllm, better-result, valibot
./transformers-js: 4 files; bare: @browser-ai/transformers-js, ai-router/webllm, better-result, valibot
./prompt-api: 3 files; bare: @browser-ai/core, ai-router/webllm, better-result, valibot
one instance: PAGE_LOADED_MODELS in dist/chunk-ZLP57CL3.js
one instance: loadWatchers, engineQueues, opaqueRuns, callPhases, holdWaiters, engineCalls, LocalEnginePackageError in dist/chunk-R7IUACTN.js
```

The type entries reach `@ai-sdk/provider` and `better-result` only. `ai-router/webllm` in the JS is the text of the refusal message in a shared chunk, not an import.

The core and the engine entries share one module instance. The WebLLM and transformers.js entries import `PAGE_LOADED_MODELS` from the chunk file that defines it, and the core entry imports the same chunk file. The check above fails if that ever stops being so.

## Between T5 and T6

- `bun run gates` with `E2E_FRESHNESS_BYPASS=1`, to see every row before the sweep: every row from `dedupe-check` to `temp-dirs` is ok or skip (skip: `red-arms`, `breakpoints`, `mirrors`, `test-clones`, each with nothing to hold). `mutation-score` fails, as expected in a lane: STALE, the files of the mutation scope changed since `4051821`. Without the bypass the run stops at `e2e-freshness`: no stamp for this worktree yet.
- `stryker.config.json`: `src/adapters/local-catalogs.ts` enters the mutation scope. The Prompt API catalog row moved there from `src/adapters/prompt-api.ts` (T1), which is in the scope, so without the edit that code would leave it.
- The two local-model specs pass one engine, as the design says for oracle (c): `local-instance.pwtest.ts` passes `[mod.transformersJs]`, and `local-shared.pwtest.ts` passes the engine of its arm (`mod.webllm` or `mod.transformersJs`). T4 had passed all three.

## T6 notes

`scripts/clean-install-test.sh` installs `esbuild@0.28.2`, fails if any engine package is in `node_modules`, bundles `app.js`, `app-registry.js` and `app-svelte.js` with `bun build --target=browser` and with `esbuild --bundle --platform=browser --format=esm`, and checks a negative arm: the bun build of an app that imports `ai-router/webllm` must fail with `Could not resolve: "@browser-ai/web-llm"`. Run step 4 imports `webllm` from `ai-router/webllm` and passes `local: [webllm]`. A new run step checks that `local: true` throws `InvalidProviderConfigError` with the subpath in its message.

Green arm: `bash scripts/clean-install-test.sh` on the T6 tree, exit 0. The output, without the lines of the reach check:

```
[clean-install] bun build --target=browser app.js
[clean-install] esbuild --bundle --platform=browser app.js
[clean-install] bun build --target=browser app-registry.js
[clean-install] esbuild --bundle --platform=browser app-registry.js
[clean-install] bun build --target=browser app-svelte.js
[clean-install] esbuild --bundle --platform=browser app-svelte.js
[clean-install] bun build of ai-router/webllm must fail with no WebLLM package...
[clean-install] the bundle of ai-router/webllm fails as it must: Could not resolve "@browser-ai/web-llm"
[clean-install] type-checking smoke import...
[clean-install] reading the published types for engine imports...
[clean-install] 9 .d.ts files, no engine import
[clean-install] running the import with no local engine package...
[clean-install] named failure: ai-router: local engine 'webllm' cannot run, because the import of its package '@mlc-ai/web-llm' failed. Install '@mlc-ai/web-llm' to use this engine
[clean-install] run OK
[clean-install] OK
```

The named failure is an `instanceof lib.LocalEnginePackageError` of `ai-router`, thrown by the engine of `ai-router/webllm`: the two entries share one module instance in a real install.

Red arm: the same script with its build and pack lines replaced by the tarball packed from `06a384b` (a scratch copy of the script, not committed), exit 1 at the first bundle:

```
[clean-install] bun build --target=browser app.js
1278 | var importPackage = () => import('@browser-ai/core');
error: Could not resolve: "@browser-ai/core". Maybe you need to "bun install"?
(and the same error for @browser-ai/transformers-js, @browser-ai/web-llm and @mlc-ai/web-llm)
```

## T7 notes

T7 needed no commit of its own. The Playwright edits that the design put in T7 landed in T4 (the type check of `playwright/` needed them there) and in `b3d9b35` (one engine per local-model spec). The runs below are at `b2051df`, and each one sourced `.lane-env` first (`E2E_PORT=3253`).

The full sweep, `bash scripts/e2e-full.sh`: exit 0, `6 passed, 0 failed, 8 skipped`, stamp at `b2051df`. Both smoke tests passed: "aiRouter() constructs in browser with every local engine passed" and "refuses the old local: true by name". The 8 skipped tests are the `LOCAL_MODEL=1` and live-key arms, as on main.

Arm 1, transformers.js in `playwright/tests/local-instance.pwtest.ts`, through `scripts/e2e-lease.sh` with `LOCAL_MODEL=1 LOCAL_MODEL_SCENARIOS=sequence-then-pair`: 1 passed (33.5 s). Headless Chromium, no GPU in the probe, so the WebAssembly build. The model is `onnx-community/SmolLM2-360M-Instruct-ONNX` (`model_uint8.onnx`, fetched from huggingface.co).

| Call | Time | Model requests | Text (start) |
|---|---|---|---|
| sequential-1 | 16647 ms | 2 (1 probe, 1 full) | "You are a helpful AI assistant named SmolLM, trained by Hugging Face" |
| sequential-2 | 5786 ms | 0 | "I'm a chatbot, I don't have personal opinions, but I can" |
| pair-a | 5811 ms | 0 | "I am a helpful AI assistant named SmolLM, trained by Hugging Face" |
| pair-b | 10099 ms | 0 | "There is one colour in the world: Red." |

Arm 2, WebLLM in `playwright/tests/local-shared.pwtest.ts`, through the lease with `LOCAL_MODEL=1 LOCAL_SHARED_ENGINE=webllm LOCAL_SHARED_SCENARIO=load LOCAL_SHARED_BROWSER=chrome-headless` and a fresh profile directory: 1 passed (19.6 s). The first try stopped before the browser started, because the spec requires `LOCAL_SHARED_PROFILE`. The adapter was apple metal-3, `shader-f16` true, maximum buffer 4294967292 bytes. The fresh profile made 11 requests and cached 8 model files. Every call returned "One colour is Red." with finish reason `stop`: sequential-1 9289 ms, sequential-2 116 ms, pair-a 102 ms, pair-b 202 ms.

So oracle (c) ran on this machine: an engine from `ai-router/transformers-js` and an engine from `ai-router/webllm` each loaded a model in the browser and answered. The page imports the engines from the subpaths through `playwright/bundle-entry.ts`, and nothing else gives the router an engine.

## T8 notes

Files changed: `README.md`, `docs/DESIGN.md`, `docs/DEPLOYMENT.md`, `docs/ANTIPATTERNS.md`, `CHANGELOG.md` and `docs/ENGINES.md`.

- `README.md`: the install section names the three subpaths. The quickstart, the local-path block and the privacy example import the engines and pass the list. The options table, the `providers.local` paragraph and the construction errors describe the list, the `probeBrowser({ local })` rule and the `localWorkers` rule. Known limits: the bundle line now holds only for an engine subpath, and a new line says that the engine package stays out of the first download only with code splitting (6.68 MB for WebLLM in one Bun build).
- `docs/DESIGN.md`: the engine bullet, the `Config` block, the options comment and three examples.
- `docs/DEPLOYMENT.md`: the hook, the opt-out of transformers.js, the probe bullet, the fallback client, the proxy variant, the server-safe section (with `probedEngines`) and the paragraph on external packages.
- `docs/ANTIPATTERNS.md`: patterns 1, 2, 4 and 19. Pattern 4 names the throw when the snapshot did not ask an engine.
- `CHANGELOG.md`: a section "Breaking: the local engines are subpath imports" under 1.0.0. It names the removal of `createCacheProbe`, `CacheProbe`, `CacheProbeOpts` and `LocalProviderConfig`, and the new types `LocalEngine` and `LocalEngineId`. The export lists and the `Config` block are updated.
- `docs/ENGINES.md`: the status line says that the lane implemented it, and the absence marks on the new paths are removed, because the paths exist now.
- `src/router.ts` (`043782b`): a comment of the loadable fallback named a user "with only `local: true` configured" and "prompt-api flags". It now names `local: [webllm]` and an engine. The comment change voids the e2e stamp, so the sweep ran again (see "Close-out").
- `docs/ENGINES.md` (`ff6e61f`): the risk line on esbuild said the row "is boarded". The lane cannot write the board, so it now says that the lane report owes the row.
- `CLAUDE.md` needed no edit: it names no `local: true`, no `createCacheProbe` and no `probeBrowser()` call. `git grep` over the tracked docs finds none of the three outside `CHANGELOG.md` (which names the removal) and `docs/ENGINES.md`.

## Close-out

At `ff6e61f`, the last commit that changes a path the browser can reach (every later commit changes only this report):

- `bun run ci`: exit 0. `bun test` ran 1800 tests across 92 files: 1800 pass, 0 fail (1765 at the base). The build ran `scripts/check-engine-reach.mjs` after tsup, exit 0.
- `bash scripts/e2e-full.sh`: exit 0, `6 passed, 0 failed, 8 skipped`, stamp at `ff6e61f`. The comment change of `043782b` voided the stamp of `b2051df`. The `LOCAL_MODEL=1` arms of T7 ran at `b2051df`, and no commit after it changes code.
- `bun run gates`: exit 1 at `mutation-score`, as the brief expects in a lane. Every row before it: 15 ok (`dedupe-check`, `biome-check`, `slop-check`, `no-cast`, `ci-skips`, `e2e-discovery`, `e2e-freshness`, `hook-receipts`, `board-sync`, `parked-items`, `review-undone`, `lane-pending`, `type-laundering`, `baseline-commits`, `temp-dirs`), 4 skip with nothing to hold (`red-arms`, `breakpoints`, `mirrors`, `test-clones`), 1 FAIL (`mutation-score`, STALE). The gate script did not report `type-check`, `test` and `build`, because an earlier row failed. `bun run ci` covers all three.
- `e2e-freshness` passed on the stamp, with no bypass.

## Fix round after the review

An independent review of the whole branch at `b63cc2a` found four problems (R1 to R4) and asked for this record (R5). The fix round starts at `b63cc2a`.

### R1 (blocking): a transformers.js test passed for the wrong reason

Commits: `e2b1e04`, `d698995`, `883cc0a`.

- The cause is in "T3 notes": the default importer of an adapter around a test model rejects, and `isSupported` reads it.
- How many tests reach that importer: an instrumented run (a `console.error` in both no-package importers, reverted after) of the whole suite at `b63cc2a` hit it once, in `tests/transformers-engine.test.ts`. No WebLLM test and no Prompt API test reached it. The Prompt API adapter has no test-model form: a test always passes its importer.
- `tests/helpers/local-engines.ts` holds `RESOLVED_TRANSFORMERS_PACKAGE` and `RESOLVED_WEBLLM_PACKAGES`: packages that resolve, with no cast. Their provider factories throw, because a test model never needs them.
- `adapterWith` in `tests/transformers-engine.test.ts` passes the stub. The test asserts `a.counts.loads === 1`, that the reason of the call is the session failure object itself, and that it is not a `LocalEnginePackageError`. The last assertion is needed because `LocalEnginePackageError` extends `LocalEngineUnusableError`.
- Every other call site that builds an adapter around a test model (16 sites in 7 files) passes a stub too, so a later probe call cannot turn a test into a package refusal. Each edit adds the stub as an argument and an import line. Four of the files are in the lists of the spec (`tests/call-limits.test.ts`, `tests/serial-model.test.ts`, `tests/transformers-measured-speed.test.ts`, `tests/webllm-engine.test.ts`). The other three are among the files that List F added, which `docs/ENGINES.md` names (`tests/memory-failover.test.ts`, `tests/memory-loaded-models.test.ts`, `tests/memory-prep-start.test.ts`).
- Inversion: with the stub removed from `adapterWith` only, the test fails (`Expected: 1, Received: 0` for the loads). With the stub, it passes.

### R2: the engine-reach check could pass when it should fail

Commits: `59b81d1` (`docs/ENGINES.md` first), `6fc0301` (the script), `f6f2dee` (the tests).

- The script now parses each walked file with the TypeScript compiler API (`typescript` is a dev dependency) instead of matching a pattern. A pattern could not follow `ai-router/*`: the refusal message of `providers.local` (`src/schemas.ts`, `src/config.ts`) holds the text `from 'ai-router/webllm'`, so the real build failed with a pattern that followed self-references.
- It reads import and export declarations, `import()`, `require()`, `import x = require()` and import types, with a string literal or a template with no substitution. It follows a relative specifier, and a self-reference through `exports` (the types target from a .d.ts, the JS target from a JS file).
- Rules: it fails when one of the six keys is absent or has no JS target, when a walked file does not parse, when an import has a specifier that is not a literal (a template with `${…}` included: the walk cannot follow it), and when a self-reference names a subpath that the exports do not name. It reads the short string form of an export.
- The verdict on a core entry is the parse result together with the old pattern over the raw text, so the new script fails on everything the old one failed on. The positive control and the followed edges come from the parse only.
- The script reads `parseDiagnostics`, which is not in the public types of the compiler API. If a TypeScript release removes it, the check fails with a message and does not pass.
- The fixture of `tests/check-engine-reach.test.ts` now has all six keys. The eight old tests keep their assertions.
- Inversion: the 21 tests against the script of `b63cc2a` give 10 pass, 11 fail. The 11 are the gap tests: the followed `ai-router/webllm` import, the unknown subpath, `import"x"`, a template literal, `require()`, a specifier with `${…}`, a parse error, the short string form, an absent key, a key with no JS target, and a message string that names an engine package in an engine entry. Two new tests pass on the old script, and they are guards, not gap tests: a message string that holds `from 'ai-router/webllm'` (the parse must not follow it), and `export*from"x"` (the old pattern already matched it).
- The real `dist/`, before and after: exit 0 both times. One difference: `ai-router/webllm` leaves the bare lists of `.`, `./webllm`, `./transformers-js` and `./prompt-api`, because it was the message text. Every file count and every other line is the same.

### R3: a Worker for the Prompt API was accepted and never used

Commits: `9567c43` (`docs/ENGINES.md` first), `46f88cd`, `aed7cf6`, `50e55f6` (CHANGELOG and README), then `82f3f5b` and `0b96ab5` (the order of the checks, after a last review of the fix round).

- `takesWorker` in `src/adapters/local-catalogs.ts` reads a record typed `Record<LocalAdapterId, true>`. `LocalAdapterId` is the key type of `localWorkers`, so the type and the check cannot disagree. `assertLocalWiring` throws `InvalidProviderConfigError` (path `localWorkers`) with "a Worker is given for the engine 'prompt-api', which takes no Worker. Drop the Worker." The doc comment of `localWorkers` said a Prompt API Worker was a no-op, and now says that it throws.
- The check of an engine that takes no Worker runs before the check of `providers.local`. The first version (`46f88cd`) ran it after, so with the Prompt API not in `providers.local` the message said to pass the engine, and that step only led to the second throw.
- The test in `tests/local-wiring.test.ts` covers both cases: the Prompt API passed, and not passed. Both get the "takes no Worker" message.
- Inversion: with the change of `46f88cd` stashed, the test fails (`the call did not throw`). With the order of `46f88cd` (the change of `82f3f5b` stashed), it fails too (`expect(received).toContain(expected)`, the message names `providers.local`).

### R4: untrue comments

Commits: `c547281`, `930ebe0`, `a3ba7d0`, `ed5de77`.

- `src/prep-targets.ts` named `transformersJsAdapter.canLoadEntry`. It now names the `canLoadEntry` of the transformers.js engine (`createTransformersJsAdapter`).
- `src/index.ts` (`snapshotConfig`) named "the object form of `local`". It now names the list of `local`, with the engines kept by reference.
- `src/probes/browser.ts` (`enginesToProbe`) said that a probe and a router refuse the same values. They differ on two different objects with one id: the probe keeps both, asks each about the cache of its catalog, and asks the first about support. The router refuses that list at construction. The comment now says so, and the code is unchanged, because the application hears of the list from the router and nothing is lost in silence. A new test in `tests/browser-probe.test.ts` pins this behavior. Inversion: with `find` changed to `findLast` in `supportedBy`, the test fails.
- `tests/local-engine-packages.test.ts` said "`probeBrowser()` with its default detectors". It now says `probeBrowser({ local: [engine] })`.
- Found while fixing R1: `src/adapters/transformers-js.ts`, `src/adapters/webllm.ts` and the T3 block of `docs/ENGINES.md` said a test model never reaches the package. The probes read it, so all three now say that.
- A comment has no test that fails when it is reverted. The probe test above is the one claim that a test can hold.

### R5 and close-out of the fix round

- `control.with({ providers })` drops `providers` with no word. The board row `ai-router-any` ("control.with({ providers }) ignores the providers override and reports nothing", condition `human`) already holds this fact, so the lane owes no new row.
- The close-out numbers are in "Close-out of the fix round", next.

### Close-out of the fix round

At `ed5de77` (`82f3f5b` is the last commit of the fix round that changes a path the browser can reach and every later commit changes a test, `docs/ENGINES.md` or this report):

- `bun run ci`: exit 0. `bun test` ran 1815 tests across 92 files: 1815 pass, 0 fail (1800 at `b63cc2a`). The build ran the new `scripts/check-engine-reach.mjs` after tsup, exit 0, with the output described in R2.
- `bash scripts/e2e-full.sh`: exit 0, `6 passed, 0 failed, 8 skipped`, stamp at `ed5de77`. A run with this report edited and not committed wrote no stamp (the tree was dirty), and the run on the clean tree wrote it. A first sweep at `a3ba7d0` gave exit 0, `6 passed, 0 failed, 8 skipped`. The comment edits of R4 and the refusal of R3 change `src/`, so the stamp of `ff6e61f` was void, and `82f3f5b` voided the stamp of `a3ba7d0`.
- `bun run gates` at the head of the lane: exit 1 at `mutation-score`, as the brief expects in a lane. Every row before it: 15 ok (`dedupe-check`, `biome-check`, `slop-check`, `no-cast`, `ci-skips`, `e2e-discovery`, `e2e-freshness`, `hook-receipts`, `board-sync`, `parked-items`, `review-undone`, `lane-pending`, `type-laundering`, `baseline-commits`, `temp-dirs`), 4 skip with nothing to hold (`red-arms`, `breakpoints`, `mirrors`, `test-clones`), 1 FAIL (`mutation-score`). The gate printed "no report to compare", because the stamp file `reports/mutation/stamp.json` does not exist in this worktree (`reports/` is ignored by git). The gate script did not report `type-check`, `test` and `build`, because an earlier row failed. `bun run ci` covers all three.
- `lane-pending` refused a placeholder word in a first draft of this section. The word is gone, and the row is ok.

## Deviations from the brief

- `.drift-referents.json` changed in T3, and it is outside the allowlist. The deleted cache probe was a path the drift test held, and the test failed without the edit. It is committed, and named here.
- T4 rewrote assertions in test files, and the brief allowed mechanical changes only. A test that read `providers.local` as a record, or that passed `local: true` or `local: false`, has no mechanical form under the new type. Each such file is in "Test files changed in T4" with what changed.
- The Playwright edits moved from T7 to T4, because the type check of `playwright/` fails at T4 without them. `docs/ENGINES.md` says so in T7.
- List F of the appendix adds five test files that no list held. `docs/ENGINES.md` names them.
- `tests/check-engine-reach.test.ts` is a new file that no list of the spec names. It tests the T5 check script on fixture packages (8 cases at T5, 21 after the fix round), and the brief allows a new check script, so it is committed and named here.
- `stryker.config.json` changed in `05e6d42` for the moved Prompt API catalog row. That is the moved-file case the brief allows.

## Left undone

- esbuild cannot bundle an application that imports `ai-router/webllm`, because `@mlc-ai/web-llm` 0.2.83 imports `url` (surprise 7 of `docs/ENGINES.md`). It exists on main today, and the subpath only moves it to one place. Default on silence: esbuild users of WebLLM add `--external:url`, and whether the page then runs was not checked. The cost of a wrong default is low: Bun, and esbuild for the other two engines, bundle with no error. -> dismissed: owed under ## Board changes owed (docs/lanes/engine-subpaths.md)
- The `mutation-score` gate fails as STALE: 11 files of the mutation scope changed since `4051821`. They are `src/adapters/index.ts`, `src/adapters/local-catalogs.ts`, `src/adapters/prompt-api.ts`, `src/availability.ts`, `src/config.ts`, `src/index.ts`, `src/memory-budget.ts`, `src/prep-targets.ts`, `src/router.ts`, `src/schemas.ts` and `stryker.config.json`. No mutation run measured this tree, so nothing says whether `assertLocalWiring`, `isLocalEngine` and `takesWorker` (fix round, R3) leave survivors. The fix round changed three files of the scope, all already in this list (`src/index.ts`, `src/adapters/local-catalogs.ts`, `src/prep-targets.ts`). In the fix round the gate printed "no report to compare": this worktree holds no `reports/mutation/`. -> dismissed: the `mutation-score` gate needs a mutation run on main after the merge, and the baseline is written there (`docs/MUTATION.md`)
- The published `LocalEngine` type shows the members of the internal `LocalAdapter`, so a TypeScript user can build an engine by hand and the structural test accepts it. -> dismissed: the owner decided that `LocalEngine` is a public alias with a doc comment that says the members are internal (`docs/ENGINES.md` section 12)

## Board changes owed

- None for `control.with({ providers })`: the open row `ai-router-any` already covers it (fix round, R5).

- New row: esbuild cannot bundle an application that imports `ai-router/webllm`, because `@mlc-ai/web-llm` imports the Node module `url` (surprise 7 of `docs/ENGINES.md`). Default: esbuild users of WebLLM pass `--external:url`. Cost: low, Bun bundles the same import, and the other two engines bundle with esbuild. Condition: `human`, to be checked when `@mlc-ai/web-llm` bundles with esbuild `--platform=browser` and no `--external`.

## Second review, and the merger's fix

A second independent review read the fix round (`b63cc2a..a757fd7`) and found the branch fit to merge. R1 to R4 are fixed, and it ran the inversions again in a throwaway copy. It found one gap: the reach check read `require()` and not `__require()`, which is the name esbuild gives `require` in ESM output. The merger added a fixture test, saw it fail on the old script (21 pass, 1 fail), and then taught the check the second name (22 pass, 0 fail). `bun run build` runs the check and passes. The review also noted that the check needs no `types` target for a key. That gap is left as it is, because tsup writes a `types` target for every entry.
