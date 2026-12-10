# Lane webllm-bundle: esbuild, Vite and `ai-router/webllm` in the browser

Board row: `ai-router-rkj`. Branch `lane/webllm-bundle`, from `0c3598f`. Date: 2026-12-10.

## Result in short

- With `@mlc-ai/web-llm` 0.2.83, plain esbuild fails: `Could not resolve "url"`. The README workaround, `--external:url`, gives a page that runs. In Google Chrome the page built the router and answered one call from `webllm/SmolLM2-360M-Instruct-q4f16_1-MLC`, with no error in the console. The same is true with `--splitting`.
- web-llm 0.2.84 and later do not hold the call that fails. `npm install @mlc-ai/web-llm` installs 0.2.89 today, and plain esbuild bundles it with no flag. That page also answered. This repository locks 0.2.83, so its own build still shows the failure.
- Vite 8 needs no workaround with either version. `vite build` and the dev server gave pages that answered.
- The library cannot remove the problem from its own package.json. A `browser` field in ai-router does not reach the import inside web-llm (see "Step 6").
- `bun run check:bundlers` is new. It runs in `bun run ci` and as the gate row `bundlers`.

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

The check uses the esbuild (0.27.7, from tsup) and the Vite (8.4.1, from vitest) that are already in `node_modules`. They are not direct dev dependencies. A direct dev dependency changes `bun.lock`, and the brief does not list that file. If either goes away from the tree, the check fails at its import.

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

## Needs a human

- Raise the floor of `@mlc-ai/web-llm` to 0.2.84: the peer range in package.json, the dev dependency, and `bun.lock`. Then the README item and the `--external:url` branch of the check can go. Default on silence: the peer range stays `^0.2.83`, and a user who holds 0.2.83 needs the flag that README.md names. Cost of a wrong default: low. A new install gets 0.2.89 and needs no flag. A user on 0.2.83 who uses esbuild reads the README item.
- `docs/ENGINES.md` surprise 7 says "That the page then runs was not checked." It is now checked. The file is outside this lane's list. Default on silence: the sentence stays and is wrong. Cost: a reader thinks the workaround is unchecked.
- The gate `mutation-score` fails on main at `0c3598f` (see "Verification"), so no branch from main can write a gate stamp. Default on silence: it stays red until someone runs `bun run mutation` and writes the baseline. Cost: each `git push` from main or a lane is refused, or needs `--no-verify`.
- `CLAUDE.md` line 39 describes `bun run ci` as "lint + tsc + tsc of examples/ + tests + build". The ci script now also runs `check:bundlers`. The file is outside this lane's list, and no other file holds that description. Default on silence: the line stays incomplete. Cost: a reader does not know that ci bundles the example.
- The README has 17 hits of the simple-English lint in older text. This lane added none and fixed none.

## Deviations from the brief

- The brief asked for `--external:url` to be checked. It was, and it works. The lane also found that the error exists only with web-llm 0.2.83, and the README now says so.
- The CI check is also a gate row in `scripts/gates.sh` (in `scripts/**`), because the hosted CI does not run `bun run ci`.
- The Chrome runs used consumer installs from the packed tarball, not the repository tree, for the reasons in "Where the bundles came from".

## Left undone

- The peer range of `@mlc-ai/web-llm` still admits 0.2.83. -> dismissed: owed under ## Board changes owed (docs/lanes/webllm-bundle.md)
- `docs/ENGINES.md` surprise 7 says the page was not checked. -> dismissed: owed under ## Board changes owed (docs/lanes/webllm-bundle.md)
- `mutation-score` is red on main. -> dismissed: owed under ## Board changes owed (docs/lanes/webllm-bundle.md)
- `CLAUDE.md` describes `bun run ci` without the new check. -> dismissed: owed under ## Board changes owed (docs/lanes/webllm-bundle.md)
- No Playwright spec loads the example. -> dismissed: a call needs a model download, a load with no call adds little to check-bundlers, and the manual check is in this report

## Board changes owed

This lane writes no board row.

- Close `ai-router-rkj` at the merge. The page runs: the esbuild workaround gives a page that answers in Chrome with no console error, the README gives the command, and `check:bundlers` holds the build facts.
- New row: the peer range of `@mlc-ai/web-llm` admits 0.2.83, which needs `--external:url` with esbuild. Default: `^0.2.83` stays. Cost: low (see "Needs a human"). Condition: `gone:package.json|"@mlc-ai/web-llm": "\^0\.2\.83"` (lines 72 and 116 match today). When it is met, the README item and the `--external:url` runs of `check:bundlers` can go in the same commit. The check itself stays green after the move.
- New row, or a small fix at the merge: `docs/ENGINES.md` surprise 7. Condition: `gone:docs/ENGINES.md|That the page then runs was not checked`.
- New row, or a fix at the merge: the gate `mutation-score` is red on main (see "Needs a human"). `docs/board.jsonl` holds no row that names mutation. Condition: `gone:scripts/mutation-baseline.json|717cc4b`.
- A fix at the merge: `CLAUDE.md` line 39 names the parts of `bun run ci` and leaves out `check:bundlers`. Condition: `gone:CLAUDE.md|tsc of examples/ \+ tests \+ build$`.
