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
| T3 engine entries, cache probe deleted | done. `bun run ci` exit 0, 1769 pass, 0 fail | see `git log` |
| T4 `providers.local` takes engines | not started | |
| T5 oracle (b) | not started | |
| T6 oracle (a) | not started | |
| T7 oracle (c) | not started | |
| T8 documents | not started | |

## T1 notes

- A lint rule of the pre-commit hook (`anti-slop(no-runtime-typeof)`) refused a `typeof` test in `isLocalEngineId`. It takes a `string` now, and `Object.hasOwn` over the keys of `LOCAL_CATALOGS` decides. The keys are every `LocalEngineId`, because the type of `LOCAL_CATALOGS` is a `Record` of the union.
- The lane's `git-guard` refuses `git commit -m`. Every commit message is a file.

## T2 notes

- The gates keep the old answer for an entry of an unknown provider (`false`). A first draft answered `true` for every entry with `local: false`. `ProviderName` is a closed union, so typed code cannot build such an entry, but a JavaScript registry can.
- The transitional default is `ALL_LOCAL_ENGINES` in `src/adapters/index.ts`: the three singletons in the fixed order webllm, transformers.js, Prompt API. `resolveConfig` builds `localEngines` from it, so the registry order of the local engines is unchanged.

## T3 notes

- The factories got two overloads instead of a required `packages` parameter. A test model with optional packages, or no test model and the packages required. A call with neither does not compile. So the eleven test calls that pass only a test model, or `undefined` for the packages, stay as they were. The default for a test model is an importer that rejects, so a test model that reached a package would fail by name. `docs/ENGINES.md` says so in T3.
- The test edits of T3 are import lines only. Six files import a singleton from an adapter file, and now import it from `src/engines/*` under the old name (`import { webllm as webllmAdapter }`): `tests/adapters-local.test.ts`, `tests/load-fallback.test.ts`, `tests/local-engine-packages.test.ts`, `tests/serial-model.test.ts`, `tests/transformers-engine.test.ts` and `tests/webllm-engine.test.ts`. No body or assertion changed.
- `tests/cache-probe.test.ts` (4 tests) is deleted with `src/probes/cache.ts` (owner decision Q3). The suite went from 1773 to 1769 tests.
- Outside the allowlist: `.drift-referents.json` gets one `allowedPaths` entry for `src/probes/cache.ts`. Two earlier lane reports (`docs/lanes/mutation-scope.md` and `docs/lanes/packaging.md`) name the file as it was then, and the drift test refuses a path that no tracked file resolves. The entry is narrower than a historical banner on those two reports, and it does not go stale while they name the file.
- The reach check on the T3 `dist/` shows each engine entry reaching its own packages, and the core still reaching all four (the core imports the engines through `ADAPTERS` until T4). It also shows that the prototype walker reads comments: `./webllm (types)` lists the bare specifier `ai-router/webllm`, from the example line of a doc comment. T5 strips comments before it matches.
