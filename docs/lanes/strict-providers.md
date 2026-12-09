# Lane strict-providers (bd ai-router-1f3)

Tracer tier. Base: `6acc1d4`. Branch `lane/strict-providers`. `git log 6acc1d4..lane/strict-providers` lists the commits.

The task: refuse an unknown key in `providers`. Before this lane, `ConfigSchemaImpl.providers` was a Valibot `v.object`, which drops a key it does not name. A misspelled key such as `anthropc`, or the removed `github`, disappeared with no error. The router then answered from the other providers, or threw `NoProvidersError`, which did not name the key. Lane remove-github found the defect (`docs/lanes/remove-github.md`, "The behavior of a configuration that still passes `github`").

## What changed

- `src/schemas.ts`: `providers` is a `v.strictObject`. A key that the schema does not name fails the parse. The inferred type does not change, so `_checkConfig` still holds.
- `src/config.ts`: `PROVIDER_KEYS` is the list of accepted keys: the ids of `CLOUD_ADAPTERS`, then `local`. `resolveConfig` turns the issue of an unknown key into `InvalidProviderConfigError`. The message is, for example: `ai-router: invalid config for provider 'providers.anthropc': unknown key 'anthropc'. The accepted keys are anthropic, openai, google, openrouter, groq, cerebras, nvidia, sambanova, hyperbolic, mistral, local.`
- `src/errors.ts` did not change. The constructor `(provider, message)` carries the path and the message. The class and its prefix are as before.
- `github` has no special case. It gets the error of any unknown key.
- Docs: the `github` line of `CHANGELOG.md` says the key now throws `InvalidProviderConfigError`. A new breaking entry in `CHANGELOG.md` describes the unknown-key error. The error list of `README.md` and the construction errors of `docs/DESIGN.md` name the case. `README.md` said "Three cases are about the local engines" and listed four. The edited sentence now says four. `docs/ENGINES.md` item 5 says that `providers` is strict and that the top level still drops unknown keys.

### Tests

The two cases that lane remove-github added to `tests/config.test.ts` pinned the old drop. They changed:

- `drops an unknown provider key: alone it leaves no provider` asserted `toThrow(NoProvidersError)` for `{ github: 'k' }`. It is now `refuses an unknown provider key alone, and names it and the accepted keys`, with the key `anthropc`. It asserts `toThrow(InvalidProviderConfigError)`, the path `providers.anthropc`, and the full list of accepted keys.
- `drops an unknown provider key: beside a known one it adds nothing` asserted that `{ github: 'k', anthropic: 'sk-test' }` resolves with `anthropic` alone. It is now `refuses an unknown provider key beside a known one, which used to resolve without it`. It asserts `InvalidProviderConfigError` and the key in the message.
- The `github` key moved to its own test, `refuses github like any unknown key`. It runs the alone case and the beside case, and both assert the same error as `anthropc`.

The reason: both old assertions described the defect that this lane removes. No other assertion changed.

New tests, all in `tests/config.test.ts`:

- An unknown key whose value is `undefined` throws the unknown-key error.
- `PROVIDER_KEYS` equals the ids of `CLOUD_ADAPTERS` plus `local`, and the schema accepts each of them. So the list in the message names no key that the schema refuses.
- A known key written as `undefined` keeps its error (`Invalid type`), not the unknown-key error.
- `providers: 5` keeps its error. The strict object gives a `strict_object` issue for a value that is no object too, with `expected: 'Object'`.
- `resolveConfig(null)` names `<root>`.
- An unknown key through `aiRouter()` throws. This is the path where `snapshotConfig` parses first, and the parse used to return the configuration with the key already removed.

With `src/schemas.ts` back on `v.object`, the five tests of the refusal fail (measured: 26 pass, 5 fail). The tests that guard old behavior pass with and without the change. The property tests of `tests/arbitraries.ts` pass in the full suite.

## After the review

The parent applied the findings of the review (`pr-review-toolkit:code-reviewer`) in one commit:

- `PROVIDER_KEYS` moved to `src/schemas.ts`. It is `Object.keys` of the entries that the strict object takes, so the error cannot list a key that the schema refuses, and it cannot leave out a key that the schema takes. The test compares it, as a set, with the ids of `CLOUD_ADAPTERS` and `local`.
- Valibot 1.4.0 treats a key as known when `key in entries` is true. Inherited names such as `constructor`, `toString` and `__proto__` (from `JSON.parse`) passed the strict object and were dropped. `resolveConfig` now reads the caller's own keys of `providers` before the parse (`unknownProviderKey`) and throws the unknown-key error for any key outside `PROVIDER_KEYS`. A test covers those names.
- The branch that read the `strict_object` issue is removed. The check before the parse covers every unknown key, so the branch no longer depends on `providers` being the one strict object. An unknown key now wins over a bad value of a known key. Both inputs throw `InvalidProviderConfigError`.
- The sections below describe the branch as the lane first wrote it. Lines 28, 30, 39 and 47 refer to the removed `strict_object` check.

## Seam-scan answers

1. A parse failure becomes a thrown error in `resolveConfig` (`src/config.ts`). `parseConfig` calls `v.safeParse(ConfigSchema, input)`. On failure, `resolveConfig` takes `issues[0]`, joins its path keys with dots (or `<root>`), and throws `InvalidProviderConfigError(path, issue.message)`. `aiRouter()` calls `snapshotConfig` before it. `snapshotConfig` returns the parsed copy on success, and the raw input on failure. So under `v.object`, the snapshot removed the unknown key before `resolveConfig` saw it. A check of the raw keys in `resolveConfig` alone misses the `aiRouter()` path. The strict object fails inside `parseConfig`, which both paths share.
2. Yes. `node_modules/valibot/dist/index.d.mts` (Valibot 1.4.0) declares `StrictObjectIssue` with `type: 'strict_object'` and `expected: 'Object' | '"${string}"' | 'never'`. A probe gave, for `{ a: 'x', zz: 1 }`: `type: 'strict_object'`, `expected: 'never'`, path `[{ key: 'zz' }]`, message `Invalid key: Expected never but received "zz"`. The last path key is the unknown key. `expected: 'Object'` is the issue of a value that is no object, so the check needs both fields. Valibot reports only the first unknown key, also with `abortEarly: false` (`{ zz: 1, yy: 2 }` gave one issue, for `zz`). The message names that one key. When the caller fixes it, the next run names the next one. A message function on `strictObject` was the other option. It also replaces the message for `providers: 5`, and it needs the adapter list in `src/schemas.ts`. The check in `resolveConfig` is simpler.
3. The value `undefined` behaves as before, but "before" is a throw, not a success. `{ providers: { anthropic: undefined, openai: 'sk-test' } }` threw `InvalidProviderConfigError` before this lane, with the message `invalid config for provider 'providers.anthropic': Invalid type: Expected (string | Object) but received undefined`. The cause is `v.exactOptional`, which refuses a present key with the value `undefined`. `tests/local-engine-pins.test.ts:101` pins this on purpose: "rejects a provider written as undefined, so later code never meets one". This lane keeps that behavior and adds a test that the error stays the value error, not the unknown-key error. The brief says this case must not throw. That conflicts with the existing test. See "Needs a human".

## Mutation check

`bun run mutation --mutate "src/config.ts:94-98,src/config.ts:180-194,src/schemas.ts:259-264"` is a filtered run, and it writes no stamp. The first run left 11 of 31 mutants alive. Two of them were real gaps: `issue.expected === 'never'` replaced by `true`, and `&&` replaced by `||`. Both turn the error of `providers: 5` into an unknown-key error. Commit `3b0e67c` adds the test for `providers: 5`, and one for `<root>`. The second run left 8 of 31 alive, and each one is equivalent:

- `issue?.` replaced by `issue.` (lines 182, 186 and 193). A failed parse always has a first issue.
- `issue?.type === 'strict_object'` replaced by `true` (line 186). In this schema, only the strict object gives `expected: 'never'`.
- `issue.path?.at(-1)?.key` with an optional chain removed, and `at(-1)` replaced by `at(+1)` (line 187). The path of an unknown key always has two items: `providers` and the key.
- `issue?.message ?? 'unknown validation error'` with the fallback emptied (line 193). Every Valibot issue has a message.

## Verification

### `bun run ci`

Exit 0 at `3b0e67c`. `check-no-cast`, both typechecks and the build passed. `bun test tests/`: 1814 pass, 0 fail, across 91 files. The base had 1807.

### Browser sweep

`bash scripts/e2e-full.sh` with `E2E_PORT=3211` ran on a clean tree at `8a17514` and wrote the e2e stamp: 6 passed, 0 failed, 8 skipped. The later commits change `tests/config.test.ts` and this report. Neither path is in `scripts/lib/browser-reach.mjs`, so the stamp stays fresh, and the `e2e-freshness` row says so.

### `bun run gates`

Exit 1 at `mutation-score`, and no stamp. The rows:

```
dedupe-check      ok
biome-check       ok
slop-check        ok
no-cast           ok
ci-skips          ok
e2e-discovery     ok
e2e-freshness     ok
red-arms          skip  (no oracle claims a red arm)
hook-receipts     ok
board-sync        ok
parked-items      ok
review-undone     ok
lane-pending      ok
breakpoints       skip  (0 width media features)
mirrors           skip  (0 @mirrors annotations)
test-clones       skip  (0 duplicate test declarations)
type-laundering   ok
baseline-commits  ok
temp-dirs         ok
mutation-score    FAIL  (exit 1)
```

That is 15 ok, 4 skip and 1 FAIL of the 23 names in `NAMES` of `scripts/gates.sh`. The set stops at the first failure, so `type-check`, `test` and `build` did not run in it. `bun run ci` ran the same three checks at `3b0e67c` and passed.

`mutation-score` fails for two reasons. `reports/mutation/stamp.json` does not exist in the lane, and `src/config.ts` and `src/schemas.ts` changed since the baseline commit `81a69b0`. A full `bun run mutation` covers 3661 mutants, and each one runs the whole suite. The lane did not run it, and `scripts/mutation-baseline.json` is outside the file allowlist. The scoped run above covers the changed lines.

## Out of scope: other places that drop a misspelled key

Each case below was run with `resolveConfig` at `3b0e67c`, except where the line says it was read from the code. None of them is changed.

- `src/schemas.ts:259`, the top level of `ConfigSchemaImpl` is a `v.object`. `{ providers: { anthropic: 'sk-test' }, privcy: 'local' }` resolves with `privacy: 'any'`, so the router sends calls to the cloud although the caller asked for local only.
- `src/schemas.ts:259`, the same object. `minLocalQualty: 0.3` resolves with the default floor of 0.5, with no error.
- `src/schemas.ts:50`, `ProviderApiConfigSchemaImpl` is a `v.object`. `{ anthropic: { apiKey: 'sk-test', baseUrl: '/api/proxy' } }` resolves to `{ apiKey: 'sk-test' }`. The calls go to the default endpoint of the provider, past the proxy of `docs/DEPLOYMENT.md` Pattern C.
- `src/schemas.ts:50`, the same object. `header: { ... }` in place of `headers` is dropped, and the calls carry no extra header.
- `src/index.ts:364`, `childConfig` reads named fields of the `with()` overrides. A misspelled override such as `with({ privcy: 'local' })` is dropped. Read from the code. TypeScript refuses it in an object literal, and JavaScript does not.
- `src/index.ts:247`, `AiRouterOptions` has no schema. `aiRouter(cfg, { availabilty: snap })` runs with `NO_AVAILABILITY`. Read from the code. TypeScript refuses it in an object literal.
- `src/probes/browser.ts:123`, `probeBrowser` parses its options with `v.object({ local })`, and reads the other options from `opts`. A misspelled `webllmCandidates` is ignored, and the probe asks about every WebLLM model. Read from the code.
- `src/schemas.ts:128`, the record form of `quality` takes any non-empty key. `quality: { 'anthropic/claude-nonexistent': 0.9 }` resolves with no error, and the score changes nothing. This is a key that names no model, not a dropped key.

`with()` cannot bring in an unknown provider key. `childConfig` (`src/index.ts:364`) takes `providers` from the parent, which the root already parsed.

Two `v.object` schemas are not user configuration, and dropping a key there is correct or harmless. `src/schemas.ts:299` reads fields off a thrown provider error, so an unknown field is expected. `src/adapters/catalog.ts:117` parses the hand-kept catalog files: a misspelled field in a catalog row is dropped, and a person edits those files.

## Needs a human

- The brief says that `anthropic: process.env.ANTHROPIC_API_KEY` with the variable unset must not throw. It throws today, before this lane, and this lane kept that. The cause is `v.exactOptional`. `tests/local-engine-pins.test.ts:101` pins the throw on purpose, and that file is outside the allowlist. A change to let the case pass has three parts. The providers take `v.optional`. The `Config` type accepts `undefined`. That test changes. `docs/DEPLOYMENT.md:44` and `:45` show the pattern `anthropic: process.env.ANTHROPIC_API_KEY, openai: process.env.OPENAI_API_KEY`. If either variable is unset, that code throws. Default on silence: the throw stays. Cost of a wrong default: an application that sets only some keys fails at construction. It must build its `providers` object without the unset keys.
- Valibot reports only the first unknown key. A configuration with two unknown keys names one, and the second run names the other. The lane did not collect every unknown key, because that needs a second copy of the accepted set. Default on silence: one key per error.
- `AGENTS.md` does not exist in the lane at `6acc1d4`. `CLAUDE.md` and the brief name it as the five code rules. The lane followed the rules as `CLAUDE.md` summarizes them.

## Deviations from the brief

- `tests/config.test.ts` also gained two tests that the brief did not list (`providers: 5` and `<root>`). The scoped mutation run showed that the new branch needed the first. The second covers an existing fallback.

## Left undone

- The out-of-scope list above. A misspelled key is dropped with no error in five places: the top level of the configuration, a provider object, `with()` overrides, `AiRouterOptions` and the options of `probeBrowser`. A `quality` key that names no model is kept with no error. -> dismissed: owed under ## Board changes owed (docs/lanes/strict-providers.md)
- A provider key written as `undefined` throws, and the brief expected it not to. -> dismissed: owed under ## Board changes owed (docs/lanes/strict-providers.md)

## Board changes owed

- Close row `ai-router-1f3` after the merge. An unknown key in `providers` throws `InvalidProviderConfigError`, and the message names the key.
- New row: misspelled keys outside `providers` are dropped with no error (see "Out of scope" above). The worst cases are `privacy`, which sends calls to the cloud, and `baseURL`, which sends calls past the proxy. Default: the keys are dropped, as today. Cost: a misspelled `privacy` sends user text to a cloud provider, and a misspelled `baseURL` sends the key to the provider endpoint from the browser. Condition: `human`.
- New row: a provider key written as `undefined` throws `InvalidProviderConfigError`, and `docs/DEPLOYMENT.md:44` shows that pattern with no warning. Default: the throw stays. Cost: an application with only some keys set fails at construction. Condition: `human`.
