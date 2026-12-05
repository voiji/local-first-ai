# Lane: docs

Branch `lane/docs`. Task T17 of `docs/specs/2026-12-04-curated-ladder-plan.md`: the developer-facing material for the first public release, and a type check for the examples.

No file under `src/` changed. No browser ran in this lane.

## What changed

### Examples (`c86b200`)

- `examples/quickstart.ts` is new. Part 1 is the core: make the router, call `streamText`, print the stream. Part 2 shows `control.current` with `belowFloor`, the `upgrade` event, and `RouterError` in `onError`.
- `bun run typecheck:examples` runs `tsgo --noEmit -p examples/tsconfig.json`. `bun run ci` runs it after the project type check.
- `examples/tsconfig.json` maps `ai-router`, `ai-router/registry` and `ai-router/svelte` to the source. So an example imports the package as a consumer does.
- The check covers 17 files: 14 in `examples/` and 3 in `examples/antipatterns/`.
- `examples/local-first.ts` named two WebLLM ids that no catalog holds. It now reads the ids from `allWebllmSuffixes()`.
- `examples/privacy-first.ts` said that a call rejects with `EmptyCandidatePoolError`. That error is thrown at construction. The example now uses `probeBrowser()` and reads `belowFloor`.
- `examples/pinned.ts` now says that a pinned call does not fail over.
- `examples/prep-policies.ts` built its routers with no availability, so no download started in any mode. It now passes `probeBrowser()`.
- `examples/observability.ts` held a cast. It now narrows with `instanceof`.
- `examples/env.ts` named the wrong guard for an empty key.
- `examples/playground.ts` gained `minLocalQuality` and `costPreference`.

The type check found no type error in the old examples. Every defect above was a false comment, a stale id or a cast, which a type check cannot see.

Proof that the check can fail: a temporary file with an unknown option and an unknown name gave `error TS2353` and `error TS2304`, exit code 2. The file was removed.

### README, ladder page and the id test (`d5f4323`)

- `README.md` is 283 lines, down from 375. The order is: quickstart, how the router chooses, configuration, errors and events, known limits.
- `docs/LADDER.md` replaces `docs/QUALITY_DATA.md`, which is deleted.
- `tests/examples-model-ids.test.ts` scans every `.ts`, `.tsx` and `.svelte` file under `examples/`, and `README.md`. Each quoted string of the form `<provider>/<rest>` must be an id of a catalog. The provider names and the ids both come from `ADAPTERS`.
- The test ran red first. It named the two ids of `examples/local-first.ts`, and `anthropic/claude-haiku-4-5` in the old README.
- `CLAUDE.md`: the sections "Read these first", "Current state" and "Catalog checks".

### Design, deployment and changelog (`eed3601`)

- `docs/DESIGN.md`: the interface block, the floor as a second policy pass, and the provider order. Also the download target and its budget, the shape of `RouterError`, and a new section on the rules of the local engines.
- `docs/DEPLOYMENT.md`: a new section on what a page with local engines needs. It holds the jsDelivr fact. The source names the host: `cdn.jsdelivr.net`, in `node_modules/@huggingface/transformers/src/backends/onnx.js`.
- `CHANGELOG.md`: the 1.0.0 section lists the exports of `src/index.ts`. It holds no release date.

False statements that were removed:

- `docs/DESIGN.md` said that the first choice of a call is cached and used again. `pickCandidates` in `src/router.ts` runs for every call.
- `docs/DESIGN.md` said that a later call can start a download again after the budget ends, and that a caller cannot change the budget. Both are false. See friction item 3.
- `docs/DESIGN.md` said that the router does not queue calls on a local engine. The adapter queues them.
- `docs/DEPLOYMENT.md` said that the local adapters load through a dynamic import, so the server is safe. The built package imports every provider package at load. See board row 1.
- The old README said that a consumer of the cloud only does not pay for the local engines. See board row 1.
- The old README and `docs/DESIGN.md` pinned `anthropic/claude-haiku-4-5`, which no catalog holds.

## Examples outside the type check

| File | Reason |
|---|---|
| `examples/react.tsx` | It needs the types of React, which is not a dependency of this repository. |
| `examples/override-ui.tsx` | The same reason. |
| `examples/svelte.svelte` | It needs the Svelte compiler, which is not a dependency of this repository. |

The id test does read these three files. The comment in `examples/tsconfig.json` names them.

## Placeholders left for the owner

Three lines begin with `TODO(owner):`.

1. `docs/LADDER.md`, section "The ladder today": the approved ladder table. The decision is the review of the ladder, task T16.
2. `docs/LADDER.md`, section "The floor and the ladder": the final value of the default floor. The decision follows the approved ladder.
3. `README.md`, section "Known limits": the statement on transformers.js as experimental or not. The decision is not made.

Every document states the default floor as "0.5 today". No document states the tier numbers of the spec (0.9, 0.7, 0.5) as the numbers of a real row.

## API friction met in the quickstart

The goal sentence is: a developer writes three lines and gets a model that streams text. The core of the quickstart is three statements. These items stand between that core and a working application. They are in order of weight.

1. The install is not three lines. The import of `ai-router` fails unless nine provider packages are installed. See board row 1.
2. `local: true` does nothing without `availability: await probeBrowser()`. The router then uses the cloud for every call and says nothing. `examples/antipatterns/01-missing-probe.ts` records the trap. A developer who copies a shorter snippet gets a router that never goes local, with no warning.
3. The default download budget is 60 seconds, and its end is silent. Measured with a loader that takes longer than `budgetMs`: `control.status` went `preparing` and back to `ready`, `control.current` stayed on the cloud, and no `upgrade`, `prep-error` or `prep-deferred` event fired. A second call did not start the loader again. `control.warm()` did. A model of several gigabytes needs a fast connection to finish in 60 seconds. See board row 2.
4. With the catalogs of today and the default floor, a device that reports 16 GB of memory or less never starts a download. See board row 3.
5. No signal says "this device stays on the cloud". If the device fits no model above the floor, nothing fires. `control.candidates` shows the local models as not available and gives no reason.
6. `streamText` hides a failed call. The `for await` loop over `textStream` ends with no text and no throw. The `RouterError` reaches `onError` only. `await result.text` rejects with `AI_NoOutputGeneratedError`, and its `cause` is not set. This is the behavior of `ai@7`, not of the router. The quickstart and the README show `onError`.
7. `RouterError.detail` is empty for the second failed call. The first call tried three models and failed. The models were then in a cooldown, so the next call had 0 attempts and an empty `detail`. The message read `no-eligible-candidates (0 attempts)`. It does not say that candidates are in a cooldown.
8. The floor note of the message can mislead. Under Bun, with no local model possible, the message ended with `7 local models held back by minLocalQuality 0.5`. A lower floor helps nobody there. The count is a count of policy, as the comment of `FloorHold` says.
9. `control.progress` reports 0 and then 1 with the default loader. An application that wants a progress bar must write its own `loadEngine`.
10. A browser page needs a server route. The local path runs in a browser only, and a browser must not hold a provider key. So the three lines need a proxy route and a session token on a real page. The quickstart runs under Bun with a real key and says so.
11. The event that reports a floor hold is named `capability-mismatch`. The name does not suggest the floor.

Items 3 and 7 were measured with a provider `fetch` that answers 503 and a `loadEngine` of this lane's own. Item 6 was measured with the real `streamText` of `ai@7`. The quickstart ran once under Bun with a key that is not real: the provider answered "invalid x-api-key", and part 2 printed the model line and the error message.

## What this lane did not observe

- No browser ran. The four steps of "what happens in a browser" come from the code and from the browser runs of `docs/lanes/control.md` and `docs/lanes/load-fallback.md`.
- The statement that a download goes on after its budget ends comes from `docs/lanes/load-fallback.md`: the provider's load step takes no signal. This lane measured the state machine only.
- The snippets of `README.md` were type-checked once in a temporary file. No gate checks them. Their model ids are under the id test.

## Outside the allowlist

- `docs/lanes/catalogs.md`: three sentences name `docs/QUALITY_DATA.md`. With the file deleted, the `drift-referents` hook refused the commit. Each sentence gained the words "(later replaced by `docs/LADDER.md`)". Nothing else changed in that file.
- `docs/specs/2026-12-04-curated-ladder-design.md`, `docs/specs/2026-12-04-curated-ladder-plan.md` and `.archive/IMPLEMENTATION_PLAN.md` also name the deleted file. They are historical, the hook accepts them, and this lane did not edit them.
- `package.json`: the script `typecheck:examples` and the `ci` script only. The `files` list did not name the deleted file.

## Assumptions made in place of a question

- The id test also reads `README.md`. The brief named `examples/*.ts`. The README held a stale id too, and the scan is the same.
- The README lists more known limits than the five of the brief: the install, the budget, the coarse progress, the CDN, the serial calls, the device with no GPU and the pin. Each is observed or is in the code.
- `examples/local-first.ts` stays, as the example of a snapshot built by hand. `tests/examples.test.ts` names it.

## Board changes owed

New rows, one per defect that this lane found and did not fix.

1. The built package imports every provider package at load, and `package.json` marks all of them as optional peers. Observed: with `ai` and `@ai-sdk/anthropic` present and the others absent, `import('ai-router')` in Node failed with `ERR_MODULE_NOT_FOUND`, "Cannot find package '@ai-sdk/openai-compatible'". The built entry holds 9 static provider imports. `scripts/clean-install-test.sh` installs 6 of the 9 and runs a type check only, so it does not see this. Default on silence: the README tells the developer to install all nine packages. Cost: high. A developer who installs one provider gets a failed import, and every consumer bundles or resolves engines that are not in use. Condition: `gone:src/adapters/anthropic.ts|^import \{ createAnthropic \} from` (the pattern matches the first line of that file today).
2. A background download that takes longer than its budget ends with no event, and the default budget is 60 seconds. Observed: see friction item 3. Default on silence: the README, the quickstart and `docs/DESIGN.md` state the limit and name `prep: { budgetMs }`. Cost: high for this release. The local path is the point of the release, and a large model on a common connection does not arrive in the first session. Condition: human (decide the default budget, and whether the end of a budget fires an event).
3. With the catalogs of today and the default floor of 0.5, a device that reports 16 GB of memory or less downloads no local model. Two local rows pass the floor, with `peakMemoryMB` 8894 and 12579. The memory gate gives a page half of the reported memory, so 16 GB gives 8192 MB. Observed with a snapshot of 8 GB and a GPU: the loader was never called. With 32 GB it was called. Chrome reports `navigator.deviceMemory` with an upper limit, which this lane did not measure. Default on silence: such a device stays on the cloud, and the progressive path does not happen there. Cost: high for this release. Condition: human (the owner approves the ladder in T16, and that review must test the floor against the memory numbers).
4. The three framework examples are outside every check. Default on silence: they stay unchecked and can drift. Cost: low. Condition: human (decide whether React types and the Svelte compiler become development dependencies).
5. `scripts/clean-install-test.sh` type-checks a smoke import and never runs it. Row 1 passed it for that reason. Default on silence: the script stays as it is. Cost: medium, a failed import can reach a release. Condition: `gone:scripts/clean-install-test.sh|npx --no-install tsc$` (the pattern matches the last check of the script today).

Friction items 2, 5, 7, 8, 9 and 11 are design questions for the owner, not defects. No row is proposed for them.

## Verification

- `bun test tests/`: 1300 pass, 0 fail, 74 files. Before this lane: 1297 pass, 73 files. The 3 new tests are in `tests/examples-model-ids.test.ts`.
- `bun run typecheck`: no output from `tsgo --noEmit`, exit 0.
- `bun run typecheck:examples`: no output, exit 0.
- `bun run lint`: `Checked 216 files`, no fixes, and the no-cast check passed.
- `bunx oxlint` (the `slop` row of the commit hook): 0 errors.
- The `drift-referents` test: part of `bun test tests/` above, and of the commit hook. Each of the three commits passed the hook.
- `node scripts/check-review-undone.mjs`: 0 undone items.
- Not run: the full gate set (`bun run gates`), the browser sweep and the mutation run. This lane changed no file of the `mutate` list.
