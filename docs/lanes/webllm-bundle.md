# Lane webllm-bundle: esbuild, Vite and `ai-router/webllm` in the browser

Board row: `ai-router-rkj`. Branch `lane/webllm-bundle`, from `0c3598f`. Date: 2026-12-10.

## Result in short

- With `@mlc-ai/web-llm` 0.2.83, plain esbuild fails: `Could not resolve "url"`. The README workaround, `--external:url`, gives a page that runs. In Google Chrome the page built the router and answered one call from `webllm/SmolLM2-360M-Instruct-q4f16_1-MLC`, with no error in the console. The same is true with `--splitting`.
- web-llm 0.2.84 and later do not hold the call that fails. `npm install @mlc-ai/web-llm` installs 0.2.89 today, and plain esbuild bundles it with no flag. That page also answered. This repository locks 0.2.83, so its own build still shows the failure.
- Vite 8 needs no workaround with either version. `vite build` and the dev server gave pages that answered.
- The library cannot remove the problem from its own package.json. A `browser` field in ai-router does not reach the import inside web-llm (see "Step 6").
- `bun run check:bundlers` is new. It runs in `bun run ci` and as the gate row `bundlers`.
- Round 2 raised the floor to `^0.2.89`. The repository now locks 0.2.89, and plain esbuild bundles it with no flag. The sections from "What fails, and why" to "Verification" are round 1, and they describe the tree at `8fa3402`. See "Round 2" for what changed after it.

## What fails, and why

`node_modules/@mlc-ai/web-llm/lib/index.js` 0.2.83, line 8038, holds an Emscripten line that finds its own script folder:

```js
var _scriptDir = typeof document === 'undefined' && typeof location === 'undefined'
  ? require('u' + 'rl').pathToFileURL(__filename).href : ...
```

esbuild folds `'u' + 'rl'` to `"url"`, sees a `require` of a Node module, and stops:

```
✘ [ERROR] Could not resolve "url"

    node_modules/@mlc-ai/web-llm/lib/index.js:8038:101:
      8038 │ ...on === 'undefined' ? require('u' + 'rl').pathToFileURL(__file...
           ╵                                 ~~~

  The package "url" wasn't found on the file system but is built into node. Are you trying to bundle for node? You can use "--platform=node" to do that, which will remove this error.
```

With `--external:url`, esbuild keeps the call as `__require("url")`, three times (lines 7705, 7727 and 7733 of the bundle). Each one is behind `typeof document === 'undefined' && typeof location === 'undefined'`. A page has both, and a Worker has `location`, so the browser never runs the call. The Worker case is read from the code and was not run. The other `require$1("url")` calls in web-llm go through `createRequire`, and esbuild does not follow them.

## Upstream versions

I downloaded each version with `npm pack` and searched its `index.js` file for `require('u' + 'rl')`:

| Version | Published | `require('u' + 'rl')` | Plain esbuild of `import * as w from '@mlc-ai/web-llm'` |
|---|---|---|---|
| 0.2.83 | (locked here) | 2 lines | fails on `url` |
| 0.2.84 | 2026-05-27 | absent | passes |
| 0.2.85 to 0.2.88 | 2026-09-08 to 2026-11-10 | absent | not bundled |
| 0.2.89 | 2026-11-17, `latest` | absent | passes |

`@browser-ai/web-llm` 3.0.4 asks for `@mlc-ai/web-llm` `^0.2.79`, and ai-router asks for `^0.2.83`. Neither one holds a new install at 0.2.83. The dependency version was not changed (the brief forbids it). See "Needs a human".

## The application

`examples/bundlers/webllm/main.ts` and `index.html`. It imports `ai-router` and `ai-router/webllm` as README.md shows. It passes `probeBrowser({ local: [webllm] })` to `aiRouter` and has no cloud key. It pins `webllm/SmolLM2-360M-Instruct-q4f16_1-MLC`, the smallest WebLLM row (198 MB). It writes each step to the console and to `document.body.dataset.state`. The model that answered comes from the `attempt` event, because `response.modelId` of the router model is `router`.

## Where the bundles came from

A first round bundled the example inside the repository. A metafile showed that esbuild took `ai-router` from `src/` there: `examples/tsconfig.json` maps `ai-router` to `../src/index.ts`, and esbuild reads that map. Vite took `dist/`. Also, the repository root is a parent folder of `node_modules/@mlc-ai/web-llm`, which is not true in a real install (it matters in "Step 6").

So the pages below come from two consumer installs in a scratch folder. Each one is `npm install` of the packed tarball (`npm pack`, built from this branch) with the example files copied in:

| Install | ai-router | `@mlc-ai/web-llm` | `@browser-ai/web-llm` | ai | esbuild | Vite |
|---|---|---|---|---|---|---|
| A | tarball | 0.2.83 (pinned) | 3.0.4 | 7.1.4 | 0.27.7 | 8.4.1 |
| B, the README command as written | tarball | 0.2.89 (resolved) | 3.0.4 | 7.1.4 | 0.28.2 | 8.4.2 |

Each esbuild metafile of install A shows 6 inputs from `node_modules/ai-router/dist`.

## Builds

| Install | Build | Result |
|---|---|---|
| A | `esbuild main.ts --bundle --platform=browser --format=esm` | exit 1, `Could not resolve "url"` |
| A | the same with `--external:url` | exit 0, 1 file, 9.0 MB |
| A | the same with `--splitting --external:url --outdir` | exit 0, 5 files |
| A | `vite build` | exit 0. Warning: `Module "url" has been externalized for browser compatibility, imported by "<app>/node_modules/@mlc-ai/web-llm/lib/index.js"` |
| B | `esbuild main.ts --bundle --platform=browser --format=esm` | exit 0 |
| B | `vite build` | exit 0, no `url` warning |

## The pages in Chrome

Machine: Apple Silicon Mac, macOS. Browser: Google Chrome 158 (`channel: 'chrome'`, headless, user agent `HeadlessChrome/158.0.0.0`). Each run had a new, empty profile, so each one downloaded the model. Each ran under the e2e lease, with `scripts/measure/bundle-page.mjs`, on port 3210.

| Run | State | Console errors | Seconds | Model that answered |
|---|---|---|---|---|
| A, esbuild `--external:url` | answered | 0 | 10.0 | `webllm/SmolLM2-360M-Instruct-q4f16_1-MLC` |
| A, esbuild `--splitting --external:url` | answered | 0 | 9.6 | the same |
| A, `vite build` | answered | 0 | 9.3 | the same |
| A, Vite dev server (`vite --port 3210`) | answered | 0 | 12.6 | the same |
| B, plain esbuild | answered | 0 | 13.4 | the same |
| B, `vite build` | answered | 0 | 9.6 | the same |

The console, as printed by the runner. Every line of every run is here. The answers are the text of a 360M model.

```
== A, esbuild --external:url
[1.3s console.log] [webllm-bundle] router: router built, pinned to webllm/SmolLM2-360M-Instruct-q4f16_1-MLC
[9.4s console.log] [webllm-bundle] attempt webllm/SmolLM2-360M-Instruct-q4f16_1-MLC ok=true
[9.4s console.log] [webllm-bundle] answered: webllm/SmolLM2-360M-Instruct-q4f16_1-MLC: I should apologize real quick. This is a pun. I will miss the pun if I respond as I actually think. You have to leave real long pauses because of the real pun.  Say wordy awkward word. Sorry I am more of a fleshhead that means more.
== A, esbuild --splitting --external:url
[2.6s console.log] [webllm-bundle] router: router built, pinned to webllm/SmolLM2-360M-Instruct-q4f16_1-MLC
[9.2s console.log] [webllm-bundle] attempt webllm/SmolLM2-360M-Instruct-q4f16_1-MLC ok=true
[9.2s console.log] [webllm-bundle] answered: webllm/SmolLM2-360M-Instruct-q4f16_1-MLC: Welcome, Tulip! Stay polite, try xylobeating.
== A, vite build
[1.8s console.log] [webllm-bundle] router: router built, pinned to webllm/SmolLM2-360M-Instruct-q4f16_1-MLC
[8.8s console.log] [webllm-bundle] attempt webllm/SmolLM2-360M-Instruct-q4f16_1-MLC ok=true
[8.8s console.log] [webllm-bundle] answered: webllm/SmolLM2-360M-Instruct-q4f16_1-MLC: Well hello and hover highsighted in one easy one, hello!
== A, Vite dev server
[2.3s console.debug] [vite] connecting...
[2.3s console.debug] [vite] connected.
[5.1s console.log] [webllm-bundle] router: router built, pinned to webllm/SmolLM2-360M-Instruct-q4f16_1-MLC
[11.9s console.log] [webllm-bundle] attempt webllm/SmolLM2-360M-Instruct-q4f16_1-MLC ok=true
[11.9s console.log] [webllm-bundle] answered: webllm/SmolLM2-360M-Instruct-q4f16_1-MLC: In all seriousness, should alarms sound epistemic shock I inhale Polytechnia
== B, plain esbuild (web-llm 0.2.89)
[2.0s console.log] [webllm-bundle] router: router built, pinned to webllm/SmolLM2-360M-Instruct-q4f16_1-MLC
[12.8s console.log] [webllm-bundle] attempt webllm/SmolLM2-360M-Instruct-q4f16_1-MLC ok=true
[12.8s console.log] [webllm-bundle] answered: webllm/SmolLM2-360M-Instruct-q4f16_1-MLC: Sea Vacation and Toy Store
== B, vite build (web-llm 0.2.89)
[2.1s console.log] [webllm-bundle] router: router built, pinned to webllm/SmolLM2-360M-Instruct-q4f16_1-MLC
[9.1s console.log] [webllm-bundle] attempt webllm/SmolLM2-360M-Instruct-q4f16_1-MLC ok=true
[9.1s console.log] [webllm-bundle] answered: webllm/SmolLM2-360M-Instruct-q4f16_1-MLC: Bonjour, bøn! Focus, focus, now onto your job!
```

Two earlier rounds are not in the table. The first round had a `GET /favicon.ico` 404 in the console. It came from the scratch server, and the example now declares an empty icon. The first Vite dev run had the esbuild output folders in the same project root. Vite's dependency scan read them and logged `Failed to run dependency scan` for `livekit-client`. That page answered too. The run in the table had the output folders moved out, and the Vite log held only the start lines.

## Step 6: can the library remove the problem

No, not from its own package.json. I packed a tarball with `"browser": { "url": false }` in ai-router's package.json and installed it in install A. Plain esbuild still failed with `Could not resolve "url"` at the same line. A `browser` field maps only the imports of the files of its own package, and the import is in web-llm.

In the repository itself the same field made plain esbuild pass. That is a false result: the root package.json is a parent folder of `node_modules/@mlc-ai/web-llm` only here. The package.json was restored, and the field is not committed.

The one change that removes the problem for every user is a dependency change: a peer range of `^0.2.84` for `@mlc-ai/web-llm`, and a lockfile at 0.2.84 or later. The brief forbids it, so it is in "Needs a human".

## What changed

| Commit | Files |
|---|---|
| `94936a4` | `examples/bundlers/webllm/main.ts`, `examples/bundlers/webllm/index.html` (new) |
| `a82ee24` | `scripts/measure/bundle-page.mjs` (new): the manual page runner |
| `d680cfc` | `scripts/check-bundlers.mjs` (new), `package.json` (script `check:bundlers`, appended to `ci`), the comment of `main.ts` |
| `56681c5` | `scripts/gates.sh`: row `bundlers`, after `build` |
| `3522fb7` | `README.md`: the item of "Known limits" |

No `src/` file changed. `bun.lock` did not change.

## The check

`scripts/check-bundlers.mjs` bundles the example in memory, after `bun run build`. It takes about 2.5 s. It holds these facts:

1. Plain esbuild fails on `url` while the installed web-llm holds `require('u' + 'rl')`, and passes while it does not. Both branches print `ok`, because the README item is scoped to 0.2.83. So a move of the lockfile to 0.2.84 or later keeps the check green. The check does not say that the README item can go.
2. esbuild with `--external:url`, with and without `--splitting`, passes, and no output file has a static `import` of `url`.
3. `vite build` passes with no configuration file.
4. Each build takes `ai-router` from `dist/` and no file from `src/`. The esbuild runs pass an empty tsconfig, so the paths map of `examples/tsconfig.json` does not apply.

Red arms, each run once and then deleted:

- Without the empty tsconfig: `FAIL esbuild --external:url: bundled 56 file(s) from src/`, and the same for `--splitting`. Exit 1.
- With the web-llm fact reversed: `FAIL plain esbuild failed with web-llm 0.2.83: Could not resolve "url"`. Exit 1.
- The import pattern matched `import "url"`, `import { fileURLToPath } from "url"`, `import * as u from "url"` and `import("url")`, and did not match `__require("url")` or `keyPath: "url"`.

The gate set runs `bun run build`, not `bun run ci`, and the hosted CI runs the gate set. So the check is also the gate row `bundlers`. `check-ci-skips` requires a gate row for each `scripts/check-*` file: "every scripts/check-* reached by a gate row".

The check uses esbuild 0.27.7 and Vite 8.4.1. In round 1 they came only through tsup and vitest. Since the review fixes, both are direct dev dependencies with a fixed version (see "Review fixes").

## The manual check

The check above does not run the page. A page needs Google Chrome, WebGPU and a model download of 198 MB, so it is not in the Playwright sweep. To repeat it:

```sh
bun run build && npm pack --pack-destination <dir>
# in an empty folder <app>: package.json {"type":"module"}, plus the two files of examples/bundlers/webllm
npm install <dir>/ai-router-1.0.0.tgz ai@^7 @browser-ai/web-llm @mlc-ai/web-llm@0.2.83 esbuild vite
npx esbuild main.ts --bundle --platform=browser --format=esm --splitting --outdir=out --external:url
sed 's/main\.ts/main.js/' index.html > out/index.html
# back in the lane:
E2E_PORT=<port> bash scripts/e2e-lease.sh with <holder> -- \
  node scripts/measure/bundle-page.mjs --dir <app>/out --profile <empty dir> --out <file>.json
```

If the page answered with no console error, the runner exits 0. Otherwise it exits 1. For Vite, run `npx vite build --outDir out-vite` and pass `--dir <app>/out-vite`, or start `npx vite --port <port>` and pass `--url http://localhost:<port>/`.

A Playwright spec that only loads the bundle and builds the router can run in the sweep with no download. Such a spec goes in `playwright/tests/`, and the brief does not list that folder. The build facts are in the check already, and a load with no call shows little more.

## Verification

- `bun run ci` at `3522fb7`: exit 0. `biome` checked 263 files. Unit tests: 1973 pass, 0 fail, of 1973, in 99 files. `check-bundlers`: 7 of 7 lines `ok`.
- `bun run ci` again at `946c60c`, after the last change to a script and to README.md: exit 0. `biome` checked 263 files. Unit tests: 1973 pass, 0 fail, of 1973, in 99 files. `check-bundlers`: 7 of 7 lines `ok`.
- `bash scripts/e2e-full.sh` at `3522fb7`, port 3210: 14 passed, 0 failed, 8 skipped, of 22. The stamp names `3522fb7`. The 8 skipped specs download a model and run only on request. None of the 14 loads the new example: the browser runs in "The pages in Chrome" are the evidence for the page.
- `bun run gates` at `859d26a`: exit 1, at the row `mutation-score`. Of 24 rows, 15 ok, 4 skip, 1 fail, and 4 not reached (`type-check`, `test`, `build`, `bundlers`). The fail is `STALE 10 file(s) in the mutation scope changed since 717cc4b`. `node scripts/check-mutation.mjs` on main at `0c3598f` fails with the same 10 files, and this lane changed no `src/` file. `bun run ci` above ran the commands of the 4 rows that were not reached. No gate stamp was written.
- `node scripts/check-e2e-freshness.mjs` after `c7e2dd4`: `e2e freshness OK: 14 passed, 0 failed, 8 skipped at 3522fb77f569`, "nothing the browser can reach changed since". The commits after the stamp change docs, README.md and a comment of `scripts/check-bundlers.mjs`.

## Round 2: the web-llm floor is ^0.2.89

Brief: raise the floor of `@mlc-ai/web-llm` so that a user needs no workaround. Branch head at the start: `8fa3402`. Date: 2026-12-10.

### What changed

| Commit | Files |
|---|---|
| `c4487af` | `package.json`: the peer range and the dev dependency go from `^0.2.83` to `^0.2.89`. `bun.lock`: web-llm 0.2.89. |
| `5be68eb` | `scripts/check-bundlers.mjs`: plain esbuild must pass, with and without `--splitting`. The branch for 0.2.83 and the two `--external:url` runs are gone. |
| `e97ddef` | `README.md`: the esbuild item is one line for a user who forces 0.2.83. |
| `7b733ad` | `docs/ENGINES.md`: surprise 7 says that the floor resolved it. |

No `src/` file changed. No test changed: 0.2.89 needed no change of the adapter.

0.2.89 brings five new transitive packages into `bun.lock`: `@mlc-ai/web-runtime` 0.28.0-dev2, `@mlc-ai/web-tokenizers` 0.1.6, `@mlc-ai/web-xgrammar` 0.1.27, `@types/chrome` 0.0.266 and `@webgpu/types` 0.1.74. `bun run typecheck` and `bun run typecheck:examples` exit 0 with them.

### The check

`check-bundlers` now holds two facts: plain esbuild passes (with and without `--splitting`), and `vite build` passes. Each build takes `ai-router` from `dist/`. The `--external:url` runs could not fail with 0.2.89, because no `url` call is left for the flag to keep out, so they went. The `--splitting` run stays: README.md tells a user to split code to keep the engine out of the first download, and that build can fail by itself.

Green arm, web-llm 0.2.89: exit 0, 6 of 6 lines `ok`.

Red arm: I moved 0.2.89 out of `node_modules/@mlc-ai/web-llm`, put the 0.2.83 package from `npm pack` in its place for one run, and then restored 0.2.89. Exit 1:

```
@mlc-ai/web-llm 0.2.83
FAIL plain esbuild failed with web-llm 0.2.83: Could not resolve "url" (web-llm 0.2.83 calls the Node module url; 0.2.84 and later do not, and package.json asks for ^0.2.89)
FAIL plain esbuild --splitting failed with web-llm 0.2.83: Could not resolve "url" (web-llm 0.2.83 calls the Node module url; 0.2.84 and later do not, and package.json asks for ^0.2.89)
ok   vite build passes; 4 chunks
ok   vite build: ai-router came from dist/ (12 files)
check-bundlers: 2 failure(s)
```

### The thinking option in 0.2.89

`src/adapters/webllm-thinking.ts` sends `extra_body: { enable_thinking: false }` and removes the empty block `<think>\n\n</think>\n\n` from the start of the answer. In 0.2.89:

- `extra_body.enable_thinking` is still in `ChatCompletionRequest` (`node_modules/@mlc-ai/web-llm/lib/openai_api_protocols/chat_completion.d.ts`) and in `GenerationConfig` (`node_modules/@mlc-ai/web-llm/lib/config.d.ts`). The engine copies it from `request.extra_body` into the generation configuration, as 0.2.83 does.
- With `enable_thinking === false`, the engine still writes the same string `"<think>\n\n</think>\n\n"` into the reply header and into `outputIds`. So the answer still begins with the empty block, and the strip of the adapter is still needed. The new list `assistantPrefixTokenIds` holds the same tokens. It feeds only the journal of the new resumable generation.

### The WebGPU limits in 0.2.89

`src/probes/device.ts` says that its limits come from web-llm 0.2.83. When that package changes, it asks for a new check. The WebGPU detection block of 0.2.89 (`node_modules/@mlc-ai/web-llm/lib/index.js` lines 4892 to 4972) has no difference from the block of 0.2.83 (lines 4050 to 4130). The minimums of `maxStorageBuffersPerShaderStage` and `maxComputeWorkgroupStorageSize`, the fallback of `maxStorageBufferBindingSize` to `1 << 27`, and the `shader-f16` rule are the same. 0.2.89 adds a check of `max_storage_buffer_binding_size` for a model record with `model_manifest`. Only the four new Gemma 4 records have that field, and no catalog row is one of them. The comment of `device.ts` stays true. The file is outside this lane's list, so it did not change.

### The local catalog check

`bun run verify-local-catalogs` reads the prebuilt list from the installed web-llm. Its output at `8fa3402` (0.2.83) and after the bump (0.2.89) has no difference (`diff` of the two outputs, 73 lines each). Both exit 1, with the same 8 flags of `sizeMB` and `peakMemoryMB` that existed before. All 6 WebLLM ids of the catalog are in the prebuilt list of 0.2.89.

The check does not compare the full records, so I compared them by script. The prebuilt list grows from 163 records to 173. No record went away. The 10 new records are SmolLM3 3B, Gemma 4 E2B, MiniCPM5 2B, LFM2.5 1.2B and LFM2.5 350M, each in q4f16 and q4f32. The records of the 6 catalog ids differ in two fields:

| Catalog id | `model_lib` | `overrides` |
|---|---|---|
| SmolLM2-360M-Instruct | `v0_2_83/…wasm` to `v0_2_87/…wasm` | same |
| Qwen3.5-0.8B, Qwen3.5-2B, Qwen3.5-4B, Qwen3.5-9B | `v0_2_83/…wasm` to `v0_2_87/…wasm` | adds `conv_config.stop_token_ids` `[248046, 248044]` |
| Phi-4-mini-instruct | `v0_2_83/…wasm` to `v0_2_87/…wasm` | same |

So every row now runs a model library compiled for 0.2.87. The measured peaks of Qwen3.5 0.8B (2884 MB) and 2B (4324 MB) came from the libraries of 0.2.83 (`docs/lanes/measure-peak.md`: "Engine: `@mlc-ai/web-llm` 0.2.83"). They were not measured again. See "Board changes owed".

### The pages in Chrome

Consumer install C, in a scratch folder: the tarball of this branch at `c4487af` (`bun run build`, `npm pack`), with `ai` 7.1.4, `@browser-ai/web-llm` 3.0.4, `@mlc-ai/web-llm` 0.2.89 and esbuild 0.28.2. Both pages were built with plain esbuild, no flag: `npx esbuild main.ts --bundle --platform=browser --format=esm --outdir=…`. Exit 0 for each (9.5 MB and 9.7 MB). Each ran with `scripts/measure/bundle-page.mjs` under the e2e lease, on port 3210, in headless Google Chrome 158, with a new empty profile.

| Page | State | Console errors | Seconds |
|---|---|---|---|
| The example, unchanged (SmolLM2-360M) | answered | 0 | 8.8 |
| A scratch copy pinned to `webllm/Qwen3.5-0.8B-q4f16_1-MLC` | answered | 0 | 109.9 |

The Qwen3.5 page makes one `generateText` call and one `streamText` call, so both paths of the strip run. It logs each raw answer with `JSON.stringify`. If an answer holds `<think>` or `</think>`, or is empty, the page throws. A pin passes the quality floor, so the row (quality 0.3) can answer. The scratch copy is not committed. The console, every line:

```
== the example, plain esbuild, web-llm 0.2.89
[1.1s console.log] [webllm-bundle] router: router built, pinned to webllm/SmolLM2-360M-Instruct-q4f16_1-MLC
[8.6s console.log] [webllm-bundle] attempt webllm/SmolLM2-360M-Instruct-q4f16_1-MLC ok=true
[8.6s console.log] [webllm-bundle] answered: webllm/SmolLM2-360M-Instruct-q4f16_1-MLC: The Big Waffly Wordzeer Bottles is to smile to people of earth like annotate if they behave.
== Qwen3.5 0.8B, plain esbuild, web-llm 0.2.89
[2.5s console.log] [webllm-bundle] router: router built, pinned to webllm/Qwen3.5-0.8B-q4f16_1-MLC
[20.9s console.log] [webllm-bundle] attempt webllm/Qwen3.5-0.8B-q4f16_1-MLC ok=true
[20.9s console.log] [webllm-bundle] generateText raw: "Hello, hello, hello"
[79.4s console.log] [webllm-bundle] attempt webllm/Qwen3.5-0.8B-q4f16_1-MLC ok=true
[79.7s console.log] [webllm-bundle] streamText raw: "A dark red is one color to name."
[79.7s console.log] [webllm-bundle] answered: webllm/Qwen3.5-0.8B-q4f16_1-MLC,webllm/Qwen3.5-0.8B-q4f16_1-MLC: Hello, hello, hello | A dark red is one color to name.
```

Neither answer holds thinking text. The streamed call ended 58.5 s after the first answer, for an answer of eight words. A test of the final text cannot show whether the model thought during that time. So I added logs to the scratch page: the output tokens, the finish reason, the reasoning text, and the type and time of each part of the stream. Then I ran it twice more on the same profile, which held the model, so nothing downloaded:

```
== Qwen3.5 0.8B, warm profile, run 1
[4.5s console.log] [webllm-bundle] generateText raw: "Hello!"
[4.5s console.log] [webllm-bundle] generateText at 2702ms finish=stop usage={"inputTokens":29,"inputTokenDetails":{},"outputTokens":3,"outputTokenDetails":{},"totalTokens":32,"raw":{"total":32}} reasoning=null content=["text"]
[4.9s console.log] [webllm-bundle] streamText raw: "Please wait for me to suggest a better word!"
[4.9s console.log] [webllm-bundle] streamText first text-delta after 146ms, done after 437ms finish=stop usage={"inputTokenDetails":{},"outputTokenDetails":{},"raw":{}} parts={"start":1,"start-step":1,"text-start":1,"text-delta":10,"text-end":1,"finish-step":1,"finish":1} reasoning=null
== Qwen3.5 0.8B, warm profile, run 2
[3.6s console.log] [webllm-bundle] generateText raw: "Hello there!"
[3.6s console.log] [webllm-bundle] generateText at 2245ms finish=stop usage={"inputTokens":29,"inputTokenDetails":{},"outputTokens":4,"outputTokenDetails":{},"totalTokens":33,"raw":{"total":33}} reasoning=null content=["text"]
[3.8s console.log] [webllm-bundle] streamText raw: "Apple."
[3.8s console.log] [webllm-bundle] streamText first text-delta after 105ms, done after 160ms finish=stop usage={"inputTokenDetails":{},"outputTokenDetails":{},"raw":{}} parts={"start":1,"start-step":1,"text-start":1,"text-delta":2,"text-end":1,"finish-step":1,"finish":1} reasoning=null
```

Both runs exited 0 with no console error, and each also logged its `router`, two `attempt ... ok=true` lines and its `answered` line. They show that thinking is off on both paths with 0.2.89. `generateText` produced 3 and 4 output tokens, and each finish reason is `stop`. The stream has only text parts, with no reasoning part. The streamed call ended after 437 ms and 160 ms, so the gap of 58.5 s did not repeat. It came only in the first run, with an empty profile, after the download. This report does not explain it. A second fact: `streamText` reports no token counts (`usage` is empty), and `generateText` does.

### Verification of round 2

- `bun run ci` at `7b733ad`: exit 0. `biome` checked 263 files. Unit tests: 1973 pass, 0 fail, of 1973, in 99 files. `check-bundlers`: 6 of 6 lines `ok`.
- `bun run ci` again at `cb922aa`, after the report commits: exit 0. `biome` checked 263 files. Unit tests: 1973 pass, 0 fail, of 1973, in 99 files. `check-bundlers`: 6 of 6 lines `ok`.
- `bash scripts/e2e-full.sh` at `7b733ad`, port 3210, first run: 14 passed, 0 failed, 8 skipped, of 22. It wrote no stamp, because this report was being edited during the run and the tree was dirty.
- `bash scripts/e2e-full.sh` at `6ca0b5f`, port 3210, on a clean tree: exit 0, 14 passed, 0 failed, 8 skipped, of 22. The stamp names `6ca0b5f`. The 8 skipped specs download a model and run only on request. None of the 14 loads the example or a Qwen3.5 model: "The pages in Chrome" of round 2 is the evidence for those.

## Review fixes

A review of the branch at `94b2e10` found five items. Each one has its own commit.

1. The Vite half of `scripts/check-bundlers.mjs` was not able to fail (`9549398`). It read the `sources` of the sourcemaps, which are relative to the map in `dist/assets/`, not to the app. So the paths were wrong and never matched `src/`. The check now reads `moduleIds` from each chunk and makes them relative to the repository root, and the Vite build makes no sourcemap. The red run: an alias of `ai-router` and `ai-router/webllm` to `src/` in the Vite configuration, for one run, gave exit 1 and `FAIL vite build: bundled 56 file(s) from src/, for example src/adapters/anthropic-catalog.json`. The old check with the same alias printed `ok   vite build: ai-router came from dist/ (12 files)` and `check-bundlers: all checks pass`. The alias is removed again.
2. `esbuild` 0.27.7 and `vite` 8.4.1 are direct dev dependencies, pinned to the versions that `bun.lock` resolved before (`50f41ee`). The lock moved only where `fsevents` is hoisted. Playwright keeps 2.3.2, and Vite and Rollup keep 2.3.3.
3. Where `docs/LADDER.md` and `CLAUDE.md` state a measured peak, they now name its engine (`c2aba61`). The engine of 4324 MB and 2884 MB is web-llm 0.2.83 with its `v0_2_83` model libraries. Each place names the owed row from "Board changes owed": measure the peaks again with web-llm 0.2.89. `docs/lanes/measure-peak.md` line 20 names 0.2.83 as the engine of the second measurement. The lockfile held 0.2.83 at the first measurement too.
4. Three older lines are now true for the floor of `^0.2.89` (`606eee5`): `docs/ENGINES.md` section 3, the esbuild risk of its section 11, and the 0.2.83 line of `docs/LADDER.md`. `src/probes/device.ts` names 0.2.83 for its WebGPU limits only and tells no user to pass a flag, so it is unchanged.
5. `CLAUDE.md` describes `bun run ci` with `check:bundlers` (`a60444a`).

Outside the list of files: `README.md` line 66 states the 4324 MB peak with no web-llm version. This round did not change it.

### Verification of the review fixes

- `bun run ci` at `a60444a`: exit 0. `biome` checked 263 files. Unit tests: 1973 pass, 0 fail, of 1973, in 99 files. `check-bundlers`: 6 of 6 lines `ok`.
- `node scripts/check-bundlers.mjs` at `a60444a`: exit 0, 6 of 6 lines `ok`, with web-llm 0.2.89.
- `bash scripts/e2e-full.sh` at `7d32e99`, port 3210, on a clean tree: exit 0, 14 passed, 0 failed, 8 skipped, of 22. The stamp names `7d32e99`. The sweep ran because `package.json` and `bun.lock` are in `scripts/lib/browser-reach.mjs`.
- `bun run ci` again at `bc7ad00`, after the commits that change only text: exit 0. `biome` checked 263 files. Unit tests: 1973 pass, 0 fail, of 1973, in 99 files. `check-bundlers`: 6 of 6 lines `ok`.
- `bun run gates` at `bc7ad00`: 20 of 24 rows ran before the run stopped. 15 were `ok`, 4 were `skip` (nothing to hold), and `mutation-score` failed. It fails for the reason in "Needs a human": ten files that main changed are in the mutation scope. This lane changes no file in `src/`. `e2e-freshness`, `parked-items` and `review-undone` were `ok`. The rows after `mutation-score` did not run, and `bun run ci` covers them.

## Needs a human

- The gate `mutation-score` fails on main at `0c3598f` (see "Verification"), so no branch from main can write a gate stamp. Default on silence: it stays red until someone runs `bun run mutation` and writes the baseline. Cost: each `git push` from main or a lane is refused, or needs `--no-verify`.
- The measured peaks of Qwen3.5 0.8B and 2B are from the model libraries of web-llm 0.2.83. Version 0.2.89 loads the libraries of 0.2.87 (see "The local catalog check"). Default on silence: the catalog keeps 2884 MB and 4324 MB. Cost of a wrong default: medium-low. The 2B peak decides which device loads the row. If the peak grew by a lot, a 16 GB device can run out of memory. If the peak fell, a device stays on the cloud for no reason.
- The README has 17 hits of the simple-English lint in older text, and `docs/ENGINES.md` has 13. The review fixes split one long sentence of `docs/ENGINES.md`, which had 14 before. This lane added none.

## Deviations from the brief

- Round 1: the brief asked for `--external:url` to be checked. It was, and it works. The lane also found that the error exists only with web-llm 0.2.83, and the README now says so.
- The CI check is also a gate row in `scripts/gates.sh` (in `scripts/**`), because the hosted CI does not run `bun run ci`.
- The Chrome runs used consumer installs from the packed tarball, not the repository tree, for the reasons in "Where the bundles came from".
- Round 2: the brief asked for one call from a Qwen3.5 model. The page made two (`generateText` and `streamText`), so the strip of both the whole answer and the stream ran.
- Round 2: I also compared the full prebuilt records and the WebGPU detection code of the two versions. The brief asked only for the ids.

## Left undone

- `mutation-score` is red on main. -> dismissed: owed under ## Board changes owed (docs/lanes/webllm-bundle.md)
- `CLAUDE.md` describes `bun run ci` without the new check. -> fixed: CLAUDE.md "build + check:bundlers"
- The Qwen3.5 peaks were measured with the model libraries of 0.2.83. -> dismissed: owed under ## Board changes owed (docs/lanes/webllm-bundle.md)
- No Playwright spec loads the example. -> dismissed: a call needs a model download, a load with no call adds little to check-bundlers, and the manual check is in this report
- The gap of 58.5 s in the streamed Qwen3.5 call of the cold run is not explained. -> dismissed: owed under ## Board changes owed (docs/lanes/webllm-bundle.md)

## Board changes owed

This lane writes no board row.

- Close `ai-router-rkj` at the merge. With the floor of `^0.2.89`, the page needs no workaround. Plain esbuild gives a page that answers in Chrome with no console error. If the url call comes back, `check:bundlers` fails.
- The row for the web-llm floor that round 1 owed is no longer owed. Round 2 made the change.
- The `docs/ENGINES.md` surprise 7 row that round 1 owed is no longer owed. Round 2 made the change.
- `ai-router-wf4` says "The required adapter limits come from reading web-llm 0.2.83". The row stays open for its Firefox part. A note for its text: the detection code of 0.2.89 has the same limits (see "The WebGPU limits in 0.2.89").
- New row, or a fix at the merge: the gate `mutation-score` is red on main (see "Needs a human"). `docs/board.jsonl` holds no row that names mutation. Condition: `gone:scripts/mutation-baseline.json|717cc4b`.
- New row: measure the peaks of Qwen3.5 0.8B and 2B again with web-llm 0.2.89 and its `v0_2_87` model libraries. Default: 2884 MB and 4324 MB stay. Cost: medium-low (see "Needs a human"). Condition: `gone:docs/lanes/measure-peak.md|Engine: .@mlc-ai/web-llm. 0\.2\.83`.
- New row: in the first run of the Qwen3.5 0.8B page, with an empty profile, the streamed second call ended 58.5 s after the first answer. Two runs with the model cached ended it in under 0.5 s, with thinking off. So the gap belongs to the first use of a profile, after the download, and it was seen once. Default: nobody looks, and a first user can wait about a minute for the second answer. Cost: medium-low. The answer is correct, only late, and only once per profile. Condition: `gone:docs/lanes/webllm-bundle.md|ended 58\.5 s after the first answer`.
