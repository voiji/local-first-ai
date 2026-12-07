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
8. `src/probes/cache.ts` is not in the `mutate` scope of `stryker.config.json`, so its deletion needs no edit there. `src/adapters/prompt-api.ts` and `src/adapters/serial-model.ts` are in it.
9. The memory-budget module comment says that `availability.ts` imports `ADAPTERS`. After T2 that is no longer true. The comment is fixed with T2.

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
| Design copied to `docs/ENGINES.md` | done | (this commit) |
| T1 core catalog module | not started | |
| T2 engine map reaches the gates | not started | |
| T3 engine entries, cache probe deleted | not started | |
| T4 `providers.local` takes engines | not started | |
| T5 oracle (b) | not started | |
| T6 oracle (a) | not started | |
| T7 oracle (c) | not started | |
| T8 documents | not started | |
