# Lane: packaging

Board row: `ai-router-4vi`. Tier: tracer. Base: c736bc7. Branch: `lane/packaging`.

The defect: `import('ai-router')` failed in an install that had `ai` and one provider package. The built entry imported every provider package at the top level, and `package.json` marked all of them as optional peers.

## Seam-scan surprises

1. `AGENTS.md` is not in the repository. `CLAUDE.md` names it as the first file to read. The five rules were taken from `CLAUDE.md` and from `scripts/check-no-cast.ts`.
2. The "ten packages" are five cloud packages and five local engine packages. `src/` imports five `@ai-sdk/*` packages: `anthropic`, `google`, `mistral`, `openai` and `openai-compatible`. The other cloud adapters use `openai-compatible`.
3. `tsup.config.ts` named two of the five cloud packages as external. The other three were external only because tsup reads `package.json`.
4. Three adapter files imported an engine package at the top level: `src/adapters/webllm.ts` (two packages), `src/adapters/transformers-js.ts` and `src/adapters/prompt-api.ts`. Each of them also had a dynamic `import()` of the same package in a probe. So the dynamic imports gave nothing.
5. `@browser-ai/core` is small (412 KB) and it depends on `@mediapipe/tasks-text` (20 MB). So the Prompt API package is heavy too.
6. `LanguageModelBuilder.languageModel` is synchronous, and `withCalls` reads `provider`, `modelId` and `supportedUrls` at once. So a lazy model must answer those three from constants, with no package loaded.
7. `buildWebllmSettings` read `prebuiltAppConfig`, a value of `@mlc-ai/web-llm`, synchronously. The settings can be built only after the import.
8. `adapter.isSupported()` has no caller in `src/`. The availability snapshot comes from the caller, usually from `probeBrowser()` in `src/probes/browser.ts`. That file imports the engine packages itself and turns a failed import into `false`. The second pass corrected this.
9. The Playwright bundle is not built by a script. `playwright.config.ts` runs `bun build src/index.ts --target=browser --format=esm --outfile=playwright-dist/ai-router.js`. With one output file, bun puts a dynamic import inside the bundle.
10. `scripts/clean-install-test.sh` installed all the packages by hand, so it tested an install that no reader of the README was promised.
11. The lefthook `pre-commit` runs biome, oxlint and the drift test. It runs no `tsgo` and no unit test. So the red commit holds the script only.

## The design

**`package.json`.** The five `@ai-sdk/*` cloud packages are `dependencies`, with the ranges they had as peers. `ai` stays a required peer. The five engine packages stay optional peers: `@browser-ai/core`, `@browser-ai/web-llm`, `@browser-ai/transformers-js`, `@huggingface/transformers` and `@mlc-ai/web-llm`. The peer range of `@mlc-ai/web-llm` is `^0.2.83`, and its devDependency is the same. This is a deviation from the owner's wording, which was `>=0.2.83`. The reason: `@browser-ai/web-llm` has the peer `^0.2.79`, and an unbounded range allows a version that this peer refuses. `^0.2.83` keeps the floor and stays inside the peer of the provider package. `@huggingface/transformers` is a devDependency by name, at `^4.2.0`. The lockfile has no change of a resolved version.

**The Prompt API.** `@browser-ai/core` stays an optional peer and loads lazily. The reasoning is the same as for the other two engines: a server never needs it, and it brings 20 MB with it. The model ships with the browser, and the package that speaks to it does not.

**One loader, `createEnginePackage` in `src/adapters/serial-model.ts`.** Each adapter imports its package through it.

- The import runs at most once for the page. Who asks first and how it ends make no difference. A failed import is not tried again.
- What is kept is a promise that never rejects. So a failed import with nobody waiting is not an unhandled rejection.
- `load()` is for a call. It rejects with the named error.
- `peek()` is for a probe (`isSupported`, `isCached`). It answers `null` and refuses nothing.
- `assertImported()` is the synchronous test that runs on arrival of a call. Once the failure is known, it throws the same error object.
- `refused()` is true from the first refused call on. The adapters read it in `canLoadEntry`.

**The lazy model, `lazyModel` in the same file.** It answers `provider`, `modelId` and `supportedUrls` from constants. Its four methods wait for one provider model, built once. `tests/local-engine-packages.test.ts` holds each constant equal to what the model of the provider package says.

**The named error, `LocalEnginePackageError` in `src/errors.ts`.** It has `engine`, `packageName` and the `cause` of the failed import. `src/index.ts` exports it. Its message:

`ai-router: local engine 'webllm' cannot run, because the import of its package '@browser-ai/web-llm' failed. Install '@browser-ai/web-llm' to use this engine`

It says "the import failed" and not "the package is absent". An installed package that throws during its load also fails the import. The `cause` tells the two apart.

**Why a subclass of `LocalEngineUnusableError`.** The allowlist for `src/errors.ts` is a new class only. A subclass makes `isLocalRefusal` hold with no change to that function. So the router records the attempt, marks no health and moves to the next candidate. `tests/local-refusal.test.ts` has a new row for it, and the existing tests of that file run on it: the cloud serves, nothing is written to the health storage. One difference from the parent is written in the class comment: a reload does not clear it.

**Loud once, quiet after.** This is the answer to "never a silent skip" and "no retry forever" together.

1. A probe meets the failure first, in most pages. It refuses nothing, and it does not answer "not supported". The engine stays a candidate.
2. The first call that needs the engine rejects with `LocalEnginePackageError`. The router records it as an attempt and emits `attempt` with the error. A preparation reports it as `prep-error`.
3. From that call on `canLoadEntry` and `isEntryAvailable` answer `false` for every entry of the engine, and `isSupported` answers `false`. The engine is out of the candidates. No import runs again.

A mark set by the probe takes the engine out of the candidates before any call, and nobody sees an error. So the probe sets none.

**The probes import nothing.** This is the second pass, after the review. `src/probes/browser.ts` and `src/probes/cache.ts` had their own imports of the engine packages, and a failed import read as "not supported". Now the default detectors of `probeBrowser()` ask `isSupported` of the adapter, and the cache probe asks `isCached` of the WebLLM adapter. So each package has one import for the page, in its adapter. `dist/` has one dynamic import per engine package.

A failed import is not an answer about the browser. So each adapter answers `isSupported` from the browser alone in that case:

- transformers.js: WebGPU or WebAssembly. With the package there, the package answers.
- Prompt API: the `LanguageModel` global. That is the whole test of `@browser-ai/core` too, so the adapter never imports the package for this question.
- WebLLM: WebGPU, as before.

The result with the default probe and an absent package: the snapshot says the engine is there, the first call rejects with the named error, and the engine drops out. This holds for all three engines. A test runs that whole path per package.

**Which package WebLLM names.** The adapter imports `@mlc-ai/web-llm` first. `@browser-ai/web-llm` imports it too. So in an install that lacks only the engine package, both imports fail, and the error names the engine package.

**The preparation rotation.** `src/index.ts` follows the rule of the router: for a refusal it marks no health. After a `LocalEngineUnusableError` it does not start the other targets of that engine. So one absent package gives one `prep-error`, and the rotation goes on with the next engine.

**Where each engine fails.** The import runs inside the call's own turn of the engine queue. `loadFirst` asks the model `availability()` there, and that question starts the import. This is before `rules.claim`, so no Worker is held. It is also outside the catch of the load. So the transformers.js "engine is unusable" mark is not set. The Prompt API adapter has no load step. Its model imports the package at the start of `doGenerate` and `doStream`.

**Changed signatures, inside the library.**

- `createWebllmAdapter(createModel?, packages?)`. `createModel` now gets `(suffix, ctx)` and not `(suffix, settings)`. The tests that pass it read the suffix only, and they are unchanged.
- `createTransformersJsAdapter(createModel?, importer?)`.
- `createPromptApiAdapter(importer?)` is new. `promptApiAdapter` is its one instance.
- `CacheProbedAdapter` in `src/probes/browser.ts` has an optional `isSupported`. An adapter in the list without it reads as not supported.
- `buildWebllmSettings(ctx, { mlcSuffix, prebuilt })`. Four call sites in `tests/adapters-local.test.ts` pass the prebuilt list now. No assertion changed.

## Assumptions made in place of a question

1. For transformers.js the error always names `@browser-ai/transformers-js`. The review asked for the true name for WebLLM only, and that is done. That is true also for an absent `@huggingface/transformers`. The provider package imports the other one itself, so one import fails for both. The `cause` names the package that was not found.
2. `supportedUrls` of the lazy Prompt API model is a copy of the constant in `@browser-ai/core` (`image/*` and `audio/*` over http). If the package changes it, the pin test fails.
3. The red commit holds the script only. The unit tests landed with the fix, because the class they name did not exist before it. Their red is the two seeded defects under "Verification".

## Verification

All commands ran in this worktree. The numbers of the second pass are from commit 3b2514f.

- `bun run typecheck`: no error.
- `bun run typecheck:examples`: no error.
- `bun run lint`: 218 files, no error. The no-cast script passed.
- `bun test tests/`: 1402 pass, 0 fail, 75 files. After the first pass: 1395. The lane added 47 tests. `tests/local-engine-packages.test.ts` is new and has 41. `tests/local-refusal.test.ts` went from 9 to 13. `tests/browser-probe.test.ts` and `tests/index-options.test.ts` have one new test each. The full suite was not run at c736bc7.
- The second pass wrote its tests first. Six of them failed on the code of the first pass. One is the package that WebLLM names. Two are the `isSupported` answers. One is the transformers.js row of the default probe path. One is the detectors of `probeBrowser()`. One is the refused preparation. Then the code changed.
- A third seeded defect, in `src/index.ts`: a health mark for every failed preparation. The test of the refused preparation fails on the storage assertion.
- Two seeded defects, each run against `tests/local-engine-packages.test.ts` and then removed. An import that runs again on every ask: 5 tests fail. A refusal that does not set the mark: 6 tests fail.
- `bun run build`: success.

**`bash scripts/clean-install-test.sh`, before** (commit 80c9337, the new script on the old code):

```
[clean-install] installing ai-router + ai...
[clean-install] type-checking smoke import...
[clean-install] running the import with no local engine package...
Error [ERR_MODULE_NOT_FOUND]: Cannot find package '@ai-sdk/anthropic' imported from a chunk of the installed dist
```

**After** (commit 3b2514f):

```
[clean-install] installing ai-router + ai...
[clean-install] type-checking smoke import...
[clean-install] reading the published types for engine imports...
[clean-install] 5 .d.ts files, no engine import
[clean-install] running the import with no local engine package...
[clean-install] named failure: ai-router: local engine 'webllm' cannot run, because the import of its package '@mlc-ai/web-llm' failed. Install '@mlc-ai/web-llm' to use this engine
[clean-install] run OK
[clean-install] OK
```

After the first pass the error named `@browser-ai/web-llm`. Both packages are absent in this install, and the engine package is the one named now.

**The published types.** The smoke project keeps `skipLibCheck: true`, and the script reads the import specifiers of the installed `.d.ts` files. Both options were tried on an installed copy with a seeded `import type` of `@mlc-ai/web-llm`.

- `skipLibCheck: true` alone: tsc says nothing. This is the hole.
- `skipLibCheck: false`: tsc reports the seeded import. It is also red on a clean tree, on `@ai-sdk/provider`, whose types need `@types/json-schema`. So it cannot be the gate.
- The scan of the script: it reports the seeded `from '...'` import and a seeded `import("...")` type. It leaves out a comment line that names a package. On the clean tree it finds nothing.

What the run does, with node, in an install of `ai-router`, `ai` and `typescript` only:

1. It asserts that none of the five engine packages can be imported.
2. It imports the three entry points.
3. It builds a router with one cloud provider and reads its candidates.
4. It builds a router with WebLLM only and a snapshot that says the device can run it. The call rejects with a `RouterError` whose first attempt is a `LocalEnginePackageError`. This is the real `import()` failing in a real install.
5. It calls again. The second failure is a `RouterError`, and no attempt of it carries the named error. So WebLLM was not tried again.

**What `dist/` holds.** Static imports of packages: the five `@ai-sdk/*` cloud packages, `@ai-sdk/provider`, `better-result` and `valibot`. All are dependencies. The engine packages appear only as dynamic imports, one per package: `@browser-ai/core`, `@browser-ai/transformers-js`, `@browser-ai/web-llm` and `@mlc-ai/web-llm`. The `.d.ts` files import `@ai-sdk/provider` and `better-result` only.

**What the Playwright bundle holds.** Built with the command of `playwright.config.ts`: 178 modules, 9.76 MB. Built from c736bc7: 9.71 MB. The bundle has no bare import of a package. Each engine is inside it, behind `Promise.resolve().then(() => (init_...(), exports_...))`. `createWebLLM`, `createTransformersJS`, `createBrowserAI`, `prebuiltAppConfig` and `hasModelInCache` are all there. So the fixtures get every engine from the one file, as before. The script that builds the bundle is not changed.

**Install size.** The clean install of `ai-router` and `ai` is 37 MB in `node_modules`, in 11 top-level directories. `ai` is 10 MB. The five cloud packages are 11.7 MB: `openai` 4.3, `google` 3.2, `anthropic` 2.8, `mistral` 0.77 and `openai-compatible` 0.57. `ai-router` is 236 KB. The clean install no longer has the engine packages. Their sizes in the development tree: `@mlc-ai/web-llm` 13 MB, `@huggingface/transformers` 13 MB, `@mediapipe/tasks-text` 20 MB, `onnxruntime-web` 130 MB, `onnxruntime-node` 210 MB.

**The console text.** In node 24 the stack and the inspected error begin with `LocalEnginePackageError:` and the new message. The message of the parent class is not in them. The clean-install run asserts both.

**`isSupported` of WebLLM.** After a refused call it answers `false`. No unit test tells this apart: bun has no WebGPU, so the answer is `false` before the refusal too. The tests hold `canLoadEntry` and `isEntryAvailable` for WebLLM, and `isSupported` for the other two engines.

**The cache probe.** `createCacheProbe()` with no option asks the WebLLM adapter now. No unit test tells the new path from the old one: bun has no `indexedDB`, so both answer `false` before any import. The path was read, and `dist/` shows that the second import of `@mlc-ai/web-llm` is gone.

**The fixtures and the bundle.** `playwright/tests/local-instance.pwtest.ts` and `playwright/tests/local-shared.pwtest.ts` intercept the request for the bundle. Each handler serves a whole other file. Neither rewrites text of the bundle, so no fixture depends on a name that this lane removed.

**The gate set.** `bun run gates` stopped at its seventh row, `e2e-freshness`: this worktree has no stamp of a browser sweep. The rows before it passed: `dedupe-check`, `biome-check`, `slop-check`, `no-cast`, `ci-skips`, `e2e-discovery`. The other rows were then run one at a time, at commit 8289991. After the second pass, six rows were run again and passed: `review-undone`, `lane-pending`, `mirrors`, `test-clones`, `type-laundering`, `red-arms`. `mutation-score` fails on the same four files.

- Passed: `red-arms`, `hook-receipts`, `board-sync`, `parked-items`, `review-undone`, `lane-pending`, `breakpoints`, `mirrors`, `test-clones`, `type-laundering`, `baseline-commits`, `temp-dirs`.
- Failed: `mutation-score`. The baseline is stale for four files. See row 4 under "Board changes owed".
- `type-check`, `test` and `build` passed as `bun run ci`.

Not run in this lane, by instruction: Playwright, the sweep, `bun run mutation`.

**VERIFY-DONE (2026-12-05, orchestrator, at 2180a16): the sweep gave 5 passed, 0 failed, 8 skipped. In Chrome 158 the spec `prep-slow.pwtest.ts` passed 2 of 2 (WebLLM, SmolLM2-360M) and `local-load.pwtest.ts` passed its `dtype` scenario (transformers.js, SmolLM2-360M, webgpu). Was owed: the browser sweep (`bash scripts/e2e-full.sh`) on this branch. No browser ran. The first call imports the engine now. Owed: WebLLM and transformers.js still load and answer in Chrome through `playwright-dist/ai-router.js`. The bundle was built and read, and not executed.

**VERIFY-DONE (2026-12-05, orchestrator, at 2180a16): a page in Chrome 158 with WebGPU, built with `bun build --external` for both WebLLM packages, gave a `RouterError` whose `attempts[0].error` is a `LocalEnginePackageError` that names `@mlc-ai/web-llm`. The second call gave `no-eligible-candidates`. One thing seen: the first call attempted all four WebLLM entries, and each failed with the same error. Was owed: the named failure in a browser page. It was seen in node, in the clean install. No page was run with an engine package absent, and no fixture has one: the Playwright bundle holds every engine. The run that discharges it has four steps. Bundle the clean-install application with esbuild and `--external:@browser-ai/web-llm --external:@mlc-ai/web-llm`. Serve it and open it in Chrome with WebGPU. Make one call on a router with WebLLM only. Read `attempts[0].error` of the `RouterError`.

## What the documents need to say

The orchestrator writes these. Each line below is false or incomplete on this branch.

- `README.md` line 16 to 23 and line 281: the install is `npm install ai-router ai`. The cloud provider packages come with `ai-router`. The sentence "you must install `ai` and all ten packages" is false now.
- `README.md`, the local engines: each engine needs its packages, and the application installs them. WebLLM: `@browser-ai/web-llm` and `@mlc-ai/web-llm` in the range `^0.2.83`. transformers.js: `@browser-ai/transformers-js` and `@huggingface/transformers`. Prompt API: `@browser-ai/core`.
- `README.md`, the errors: when the import of an engine package fails, the first call that needs the engine records a `LocalEnginePackageError` (fields `engine`, `packageName`, `cause`). The router moves to the next candidate and marks no health. The engine is out of the candidates for the page after that. It is an instance of `LocalEngineUnusableError`.
- `README.md` or `docs/DEPLOYMENT.md`, bundlers: an application that bundles for the browser and does not install an engine package must mark that package as external, or install it. See row 2 under "Board changes owed".
- `docs/DEPLOYMENT.md` line 238: the same false sentence about ten packages.
- `CHANGELOG.md` line 149: the known limit is gone. New entries: the cloud packages are dependencies, the engines load lazily, the new error, the peer range `^0.2.83` of `@mlc-ai/web-llm`.
- `README.md` and `CHANGELOG.md`, the probe: with an absent engine package, `probeBrowser()` no longer answers `transformersJs: false` or `promptApi: false`. It answers what the browser can do. The first call on the engine then reports the package.
- `CHANGELOG.md`, preparations: a refused preparation marks no health, and an unusable engine gives one `prep-error`.
- `docs/DESIGN.md` line 30 names `@ai-sdk/*` as peer dependencies. They are dependencies now. This file is not in the list the orchestrator gave, so it is named here.

## Outside the allowlist

Nothing outside the allowlist was changed. These files need a change, and it was not made:

- `README.md`, `docs/DEPLOYMENT.md`, `CHANGELOG.md`, `docs/DESIGN.md`: the section above.
- `scripts/mutation-baseline.json`: row 4 below.

The review widened the allowlist by `src/probes/browser.ts`, `src/probes/cache.ts` and the health mark of the rotation in `src/index.ts`. The second pass changed those three and nothing else outside the first list.

## Board changes owed

1. Close `ai-router-4vi`. The run of the import passes in a clean install with no engine package. The script that runs it is green.
2. New, measured. With an engine package absent, a browser bundle of an application fails. In the clean install, `bun build app.js --target=browser` (bun 1.4.4) stops with `Could not resolve: "@mlc-ai/web-llm"`. esbuild stops with 5 errors of the same kind, for the dynamic imports in `dist/`. Node at run time is fine, and that is what the row `ai-router-4vi` asked for. Before this lane the same build failed too, so it is not a regression. Default on silence: the README tells the reader to mark the packages as external or to install them. Cost of a wrong default: a cloud-only application for the browser does not build, and its author must find the reason. Condition: human (the options are a product decision: document the externals, or publish entry points per engine).
3. New, smaller than the row it replaces. The first pass listed three defects here: the quiet skip in the default probe, the second import in the probes, and the health mark of a refused preparation. The second pass corrected all three. One part is left. After a `LocalWorkerHeldError` the rotation still starts each other target of the engine, and each gives a `prep-error`. The holder of the Worker can still load, so "skip the engine" is not true there. The true rule needs the adapter's answer per entry. Default on silence: the behavior stays. Cost of a wrong default: several `prep-error` events for one held Worker, and no health mark. Condition: human.
4. The mutation baseline is stale for `src/adapters/prompt-api.ts`, `src/adapters/serial-model.ts`, `src/errors.ts` and `src/index.ts`, and `node scripts/check-mutation.mjs` fails on it (measured). Owed on the main branch after the merge: `bun run mutation` on the clean tree, then `node scripts/check-mutation.mjs --write`. Cost: the gate set fails on the stale rows until then. Condition: human.
5. `CLAUDE.md` names `AGENTS.md` as the first file to read, and the file is not in the repository. Default on silence: the pointer stays. Cost of a wrong default: an agent takes the rules from another file. Condition: `gone:CLAUDE.md|AGENTS\.md`.
