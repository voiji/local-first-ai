# Lane strict-config (bd ai-router-j3c)

Tracer tier. Base: `f9ee1c1`. Branch `lane/strict-config`. `git log f9ee1c1..lane/strict-config` lists the commits.

The task: refuse an unknown key in every object of the user configuration. Before this lane, each `v.object` dropped a key that it did not name, with no error. A misspelled `privacy` resolved with `privacy: 'any'`, so user text went to a cloud provider. A misspelled `baseURL` sent calls past the proxy. Lane strict-providers listed the cases in its section "Out of scope" (`docs/lanes/strict-providers.md`).

## What changed

- `src/config.ts`: one helper, `unknownKey(input, accepted)`, returns the first own key of `input` that `accepted` does not hold. It reads `Object.keys` of the caller's object, so `constructor`, and `__proto__` from `JSON.parse`, are refused. It returns `undefined` for a value that is no object, so the schema gives its own error. `refuseUnknownKey(input, accepted, prefix)` throws with the path `prefix` plus the key. Since the section "InvalidConfigError", `invalidConfig` picks the class from that path. `unknownKeyMessage` builds the one message of all six places: `unknown key '<key>'. The accepted keys are <list>.`
- `src/config.ts`: `refuseUnknownConfigKeys(input)` checks the top level, `providers`, each cloud provider object and the record form of `quality`, on the caller's own object. It replaces `unknownProviderKey`. `resolveConfig` calls it before the parse.
- `src/index.ts`: `snapshotConfig` calls `refuseUnknownConfigKeys` before its parse. `withOverrides` refuses an unknown key of the overrides before `childConfig`, which reads the known fields only. `aiRouter()` refuses an unknown option.
- `src/probes/browser.ts`: `enginesToProbe` refuses an unknown option before it parses `local`. `probeBrowser()` rejects its promise with the error.
- `src/schemas.ts`: the top level of `ConfigSchemaImpl` and `ProviderApiConfigSchemaImpl` are `v.strictObject`. `CONFIG_KEYS` and `PROVIDER_API_KEYS` are `Object.keys` of their `entries`, as `PROVIDER_KEYS` is. The inferred types do not change, so `_checkConfig` and `_checkProviderApiConfig` still hold.
- `AiRouterOptions` and `ProbeBrowserOpts` have no schema. Their key lists are records under a mapped type, `{ readonly [K in keyof AiRouterOptions]-?: true }`, as `OverridableFields` does. A new key of the interface is a compile error until the record lists it. A listed key that the interface lacks is a compile error too.
- `src/errors.ts` did not change in the first round. The section "InvalidConfigError" adds a class there.
- Docs: one breaking entry in `CHANGELOG.md`, after the `providers` entry. The error lists of `README.md` and `docs/DESIGN.md` name every object that is checked, and the `quality` map. `docs/ENGINES.md` item 5 no longer says that the top level drops unknown keys.

### The paths and messages

| Place | Example | Path in the message |
|---|---|---|
| Top level | `privcy: 'local'` | `privcy` |
| `providers` | `anthropc: 'k'` | `providers.anthropc` (as before) |
| Provider object | `{ apiKey, baseUrl }` | `providers.anthropic.baseUrl` |
| `with()` | `with({ privcy: 'local' })` | `privcy` |
| `aiRouter()` options | `{ availabilty }` | `availabilty` |
| `probeBrowser()` options | `{ webllmCandidate }` | `webllmCandidate` |
| `quality` record | `'anthropic/claude-nonexistent'` | `quality.anthropic/claude-nonexistent` |

The full message of the first row, since the section "InvalidConfigError": `ai-router: invalid config at 'privcy': unknown key 'privcy'. The accepted keys are providers, privacy, costCeiling, localPreference, costPreference, pin, quality, minLocalQuality, localStallMs, minLocalTokensPerSecond.`

### A defect at the base, fixed here

At `f9ee1c1`, `aiRouter({ providers: { anthropic: 'sk-test', constructor: 'x' } })` resolved, and so did the same with `__proto__` from `JSON.parse`. Measured with a probe script before any edit. The cause: `aiRouter()` calls `snapshotConfig` before `resolveConfig`. Valibot's strict object accepts an inherited name, and its output drops it. So `unknownProviderKey` in `resolveConfig` read a copy without the key. The test of lane strict-providers called `resolveConfig` alone, which does not take this path. The check now runs in `snapshotConfig` too, and a test covers the `aiRouter()` path.

## Seam-scan answers

1. Where the check runs. `aiRouter()` and `with()` parse a snapshot before `resolveConfig`, and the parse drops every unknown key. So every check of the configuration reads the caller's raw object, before any parse. `refuseUnknownConfigKeys` runs in `snapshotConfig` and in `resolveConfig`. On the `aiRouter()` path the second run reads the parsed copy and finds nothing.
2. A strict provider object alone does not name the key. `CloudProviderSchema` is a union of a string and the object, so its issue is `Invalid type: Expected (string | Object)` at `providers.<name>`. The raw check walks each cloud provider value. It skips `local`. The keys of that list are `0`, `1` and so on.
3. Where the `quality` check belongs. The configured registry exists only inside `resolveConfig`. The check does not need it. It reads `CATALOG_IDS`: the ids of every provider and local engine of this build. `buildRegistry` makes that list once, at module load. So the check runs in the raw check, before the parse, like the other places. Before the parse is necessary: `v.record` drops `constructor`, `prototype` and `__proto__` (`_isValidObjectKey` in Valibot 1.4.0), and the snapshot loses them. See "Needs a human" for the choice of the full catalog.
4. A value of `undefined`. A known key written as `undefined` keeps its behavior: in the configuration it throws the value error of `v.exactOptional` (`Invalid type`). In `with()` it keeps the parent's value. In the options of `aiRouter()` it is accepted. An unknown key written as `undefined` throws the unknown-key error, as in `providers`.
5. The error classes. In the first round, `InvalidProviderConfigError` carried every place, and no class was added. The owner then decided on a new class for the paths outside `providers`: see the section "InvalidConfigError".
6. `with({ providers })` stays accepted. `providers` is a key of `Config`, and that a child ignores it is board row `ai-router-any` (`docs/ENGINES.md`, `README.md:400`).
7. Valibot 1.4.0 (`node_modules/valibot/dist/index.d.mts`, `index.mjs`). An object schema has `entries`. A strict object tests `key in this.entries`, so inherited names pass. An object or loose object accepts an array. It refuses a function, whose `typeof` is `'function'`. So `unknownKey` reads the function form of `quality` as no object.

## Tests

`tests/unknown-keys.test.ts` is new, with 37 tests:

- The helper: the first unknown key, and a key written as `undefined`. A value that is no object, an inherited key, and `constructor` and `__proto__` from `JSON.parse`.
- Each place with a misspelled key. Each asserts the error class and the key in the message. In the first round every class was `InvalidProviderConfigError`. The section "InvalidConfigError" lists the assertions that now name `InvalidConfigError`. The places with a fixed list also assert the list.
- `constructor` or `__proto__` through the public entry points. The tests cover the top level, `providers`, a provider object, `with()`, the options and `probeBrowser()`.
- Today's behavior kept: a known key written as `undefined`, a configuration with no `providers`, and `probeBrowser(undefined)`. Also `with({ providers })`, `with({ pin: undefined })`, the function form of `quality`, and a `quality` id of a provider that is not configured.
- `CONFIG_KEYS` and `PROVIDER_API_KEYS` equal the keys of `Config` and `ProviderApiConfig`.
- A direct parse with `ConfigSchema` and with `ProviderApiConfigSchema` refuses an unknown key.

One existing test file changed: `tests/quality-override.test.ts`. The two range tests (`rejects object form with out-of-range scores`, `rejects object form with negative scores`) used the id `anthropic/x`. The unknown-key check now runs first and threw the same class in the first round. Since the section "InvalidConfigError", both throw `InvalidConfigError`. So the tests can pass without a run of the range check. Their id is now `anthropic/claude-sonnet-5-5`, a catalog model, and their assertion is unchanged. No test pinned the old silent drop: the full suite passed with no other change.

The property tests of `tests/arbitraries.ts` pass in the full suite. `arbitraryConfig` generates only known keys, so no arbitrary changed.

### Red arms

Each wiring call was removed once, and `tests/unknown-keys.test.ts` and `tests/config.test.ts` were run. Stryker made no mutant for these lines, so this is the check that the tests reach them.

| Removed | Tests that fail |
|---|---|
| `refuseUnknownConfigKeys` in `snapshotConfig` | 3: `constructor` and `__proto__` through `aiRouter()` at the top level, in `providers` and in `quality` |
| `refuseUnknownConfigKeys` in `resolveConfig` | 10: the top level, the provider object, `quality`, and the 5 `providers` tests of `tests/config.test.ts` |
| `refuseUnknownKey` in `withOverrides` | 2: the misspelled override and `__proto__` |
| `refuseUnknownKey` of the options in `aiRouter()` | 2: the misspelled option and `constructor` |
| `refuseUnknownKey` in `enginesToProbe` | 2: the misspelled option and `__proto__` |
| `v.strictObject` back to `v.object` in `src/schemas.ts` | 2: the direct parse tests |

## Mutation check

`bun run mutation --mutate "<the changed line ranges of src/config.ts, src/index.ts, src/probes/browser.ts, src/schemas.ts>"` is a filtered run, and it writes no stamp. The first run left 13 of 61 mutants alive:

- `src/config.ts:169`: `providers?.[name]` replaced by `providers[name]`. A real gap: with this mutant, a configuration with no `providers` crashes with a `TypeError`. Commit `6863631` adds the test `keeps the error of a configuration with no providers object`.
- `src/config.ts:171`: the guard `!v.is(QualityFnSchema, quality)` replaced by `true`. Equivalent: `unknownKey` reads a function as no object. Commit `6863631` removes the guard.
- `src/config.ts:152`: the entries of `RawConfigSchema` replaced by `{}`. Equivalent: a loose object keeps every own key, and the entries only narrow the types. A `providers` value that is no object gives no key to `unknownKey`.
- `src/index.ts:358` to `:363` and `src/probes/browser.ts:67` to `:70`: `true` replaced by `false` in the option records. Equivalent: only the keys of the records are read.

The second run, over `src/config.ts:139-172`, left 1 of 25 alive: the entries of `RawConfigSchema`, as above.

## Verification

### `bun run ci`

Exit 0 at `4bb8065`. The later commit changes this report only. Lint, `check-no-cast`, both typechecks and the build passed. `bun test tests/`: 1852 pass, 0 fail, across 92 files. The base had 1815 pass across 91 files, measured at `f9ee1c1` in a temporary worktree.

### Browser sweep

`bash scripts/e2e-full.sh` with `E2E_PORT=3204` ran on a clean tree at `f976867` and wrote the e2e stamp: 6 passed, 0 failed, 8 skipped. The 8 skipped tests download a model, and they skip as at the base. The smoke test `aiRouter() in the browser refuses the old local: true by name` passed with the strict top level. The later commits change this report and `tests/unknown-keys.test.ts`. `scripts/lib/browser-reach.mjs` names neither path, so the stamp stays fresh. `node scripts/check-e2e-freshness.mjs` at `4bb8065` printed: `e2e freshness OK: 6 passed, 0 failed, 8 skipped at f97686735948`, and nothing the browser can reach changed since.

### `bun run gates`

Not run, because the brief did not ask for it. The lane did not measure its rows.

## Needs a human

- The `quality` check reads the full catalog of this build, not the registry of the configured providers. So a model of a provider that the configuration does not enable is accepted. The reason: if its variable is set, `docs/DEPLOYMENT.md` writes a provider key, and otherwise not. `README.md:204` shows one `quality` map with an `anthropic` and an `openai` model. With the configured registry, an application without the OpenAI key throws at construction. Default on silence: the full catalog. Cost of a wrong default: a score for a model of a provider that is not configured is kept with no error, and it changes nothing.
- The message for an unknown option of `aiRouter()` lists `internals`, which is a test seam and not public surface. The list is what the code accepts. A list without it is untrue. Default on silence: listed. Cost of a wrong default: an application learns that the seam exists.
- Decided by the owner on 2026-12-09: a new class `InvalidConfigError` for every path outside `providers`. See the section "InvalidConfigError".
- `AGENTS.md` does not exist in the lane at `f9ee1c1`, as in lane strict-providers. The lane followed the rules as `CLAUDE.md` summarizes them.

## Deviations from the brief

- The helper lives in `src/config.ts`, an existing module, not a new one. `src/config.ts` already held `unknownProviderKey` and imports the error class. `src/index.ts` and `src/probes/browser.ts` import it from there.
- The key lists of `AiRouterOptions` and `ProbeBrowserOpts` come from a record under a mapped type. Neither object has a schema with entries to read. A schema of their values adds refusals that the brief did not ask for. The compiler ties each record to its interface in both directions.
- The top level and a provider object became `v.strictObject` too, beside the raw check. The raw check alone covers every case. The strict schemas make a direct parse with `ConfigSchema` refuse an unknown key as well.
- `tests/quality-override.test.ts` changed its fixture id (see "Tests").

## Left undone

- The nested option objects still drop an unknown key: the object form of `prep` (`{ mode, budgetMs, respectsConnection }`), `internals`, and the `availability` snapshot. A misspelled `budgetMS` is dropped, and the default budget applies. Read from the code. -> dismissed: owed under ## Board changes owed (docs/lanes/strict-config.md)
- Each place names the first unknown key only. A second run names the next one. -> dismissed: a design choice of lane strict-providers. This lane keeps it, so that every place behaves the same. The message lists the accepted keys, so one run shows every valid name.

## Board changes owed

- Close row `ai-router-j3c` after the merge. An unknown key throws an error that names it. In a provider object the error is `InvalidProviderConfigError`. At the top level, in `with()`, and in the options of `aiRouter()` and `probeBrowser()`, it is `InvalidConfigError`. A `quality` key that names no model throws `InvalidConfigError` too.
- New row: the nested option objects (`prep` in object form, `internals`, the `availability` snapshot) drop an unknown key with no error. Default: the keys are dropped, as today. Cost: a misspelled `budgetMs` or `respectsConnection` applies the default with no error. The wrong `respectsConnection` downloads a model on a slow connection. Condition: `human`.

## InvalidConfigError

The owner decided on 2026-12-09: a new class `InvalidConfigError`, with the message `ai-router: invalid config at '<path>': <message>`, for every configuration error whose path is not a provider entry. `InvalidProviderConfigError` keeps its message for the errors inside `providers`. Commits `ca26a5a`, `7571146`, `9b3f83c`, `4f5d320` (the first version of this section), `7d0f183`, `679b701` and the commit that updates this section.

### Seam scan: every throw of `InvalidProviderConfigError` at `9446197`

Three places take their path at run time. A probe printed the path of each input below through `resolveConfig`, before any edit.

| Place | Path | Sort |
|---|---|---|
| `enginesOf`, `src/config.ts:37` (two engines with one id) | `providers.local` | provider entry |
| `refuseUnknownKey` with prefix `''` (top level, `src/config.ts`) | `privcy` | other |
| `refuseUnknownKey` with prefix `providers.` | `providers.anthropc` | provider entry |
| `refuseUnknownKey` with prefix `providers.<name>.` | `providers.anthropic.baseUrl` | provider entry |
| `refuseUnknownKey` in `withOverrides`, `src/index.ts` | `privcy` | other |
| `refuseUnknownKey` of the options in `aiRouter()`, `src/index.ts` | `availabilty` | other |
| `refuseUnknownKey` in `enginesToProbe`, `src/probes/browser.ts` | `webllmCandidate` | other |
| `refuseUnknownQualityId`, `src/config.ts:147` | `quality.<id>` | other |
| The schema error of `resolveConfig`, `src/config.ts:259`: `null` | `<root>` | other |
| The same: `{}`, `{ providers: 5 }`, `{ providers: null }` | `providers` | other (see "Needs the owner") |
| The same: `{ providers: { anthropic: true } }`, `anthropic: undefined`, a provider object with no `apiKey` | `providers.anthropic` | provider entry |
| The same: `{ providers: { local: 'x' } }` | `providers.local` | provider entry |
| The same: `minLocalQuality: 2`, `privacy: 'nowhere'`, `pin: 5`, `costCeiling`, `localStallMs`, `minLocalTokensPerSecond` | the key | other |
| The same: `quality: 5` and a `quality` value of 2 | `quality`, `quality.<id>` | other |
| The placeholder API key, `src/config.ts:273` | `anthropic` (the bare name) | provider entry |
| `assertLocalWiring`, `src/index.ts:500` (a snapshot that did not probe an engine of `providers.local`) | `local` | provider entry |
| `assertLocalWiring`, `src/index.ts:511` and `:517` (`localWorkers`) | `localWorkers` | other |
| `enginesToProbe`, `src/probes/browser.ts:141` (`local` is no list of engines) | `local` | provider entry |

`src/schemas.ts` and `src/quality.ts` throw neither class. Only `src/index.ts` exports the error classes. The Playwright bundle re-exports `src/index.ts` with `export *`.

### What changed

- `src/errors.ts`: `InvalidConfigError extends Error`. `InvalidProviderConfigError` now extends `InvalidConfigError`. Its constructor calls `super`, then sets its own message, as `LocalEnginePackageError` does over `LocalEngineUnusableError`. Its message text does not change.
- The base class: the two classes share one, and it is `InvalidConfigError` itself. `src/errors.ts` builds a family by a subclass that overwrites `message` (`LocalEnginePackageError`, `LocalEngineHeldError`). It has no abstract base. A third, abstract class adds a public name that nothing throws. So `catch (e) { if (e instanceof InvalidConfigError) }` takes both. The cost: `toThrow(InvalidConfigError)` also passes for an `InvalidProviderConfigError`. So every test of an "other" case also asserts the path in the new prefix, or `not.toBeInstanceOf(InvalidProviderConfigError)`.
- `src/index.ts` exports `InvalidConfigError`, beside `InvalidProviderConfigError`.
- `src/config.ts`: `invalidConfig(parent, key, message)` is the one rule. `parent` is the path of the object that holds the key, with a trailing dot, as the code or the schema writes it. A `parent` that starts with `providers.` gives `InvalidProviderConfigError`, and every other `parent` gives `InvalidConfigError`. `refuseUnknownKey` passes its `prefix`. The schema error of `resolveConfig` splits the issue path into its parent and its last key. The rule does not match provider names, because a top-level unknown key `anthropic` is "other".
- Found in review and fixed in `7d0f183`: the first version took the joined path, `prefix` plus the caller's key. So a key spelled `providers.anthropic` at the top level, in `with()` or in the options of `aiRouter()` and `probeBrowser()` threw `InvalidProviderConfigError`. Measured with a probe before the fix. The class now comes from `parent`, never from the caller's key. `refuseUnknownQualityId` throws `InvalidConfigError` directly. `enginesOf` and the placeholder check keep `InvalidProviderConfigError` directly.
- `src/index.ts`: the two `localWorkers` errors throw `InvalidConfigError`. The `local` error of `assertLocalWiring` keeps `InvalidProviderConfigError`. Doc comments at the `localWorkers` option and at `withOverrides` name the new class.
- `src/probes/browser.ts`: no throw changed. An unknown option goes through `refuseUnknownKey` with the path of the option, so it is `InvalidConfigError`. The `local` error keeps `InvalidProviderConfigError`. The doc comment of `enginesToProbe` names the new class for an unknown option.
- Docs: `CHANGELOG.md` has a new breaking entry "an error outside `providers` is `InvalidConfigError`", and the unknown-key entries, the `localWorkers` sentence and the list of errors name the new class. `README.md` and `docs/DESIGN.md` split their error lists into the two classes, and `localWorkers` moved to `InvalidConfigError`. `docs/ENGINES.md` items 5 and section 5, the test intent of T4 and the owner decision about `localWorkers` name the class of each path. `docs/ANTIPATTERNS.md` lists the new class.
- Sentences that name `InvalidProviderConfigError` and stay true, because their path is inside `providers` or is `local`: `CHANGELOG.md` (`providers.local`, the `github` key, the `providers` key), `README.md:195`, `docs/DEPLOYMENT.md:55` (a provider key of `undefined`), `docs/ANTIPATTERNS.md:107` and `:118`, `examples/env.ts:8` (an empty key), `docs/ENGINES.md:90`, `:236`, `:488`, `:518` and `:557`.

### Tests

New: `tests/invalid-config-error.test.ts`, 20 tests. One per kind of "other" place, each asserting `InvalidConfigError`, not `InvalidProviderConfigError`, and the message prefix `ai-router: invalid config at '<path>': `. The kinds: a top-level unknown key, a top-level value, `<root>`, `providers` missing or no object, a `quality` key, a `quality` value, a `with()` key, a `with()` value, an `aiRouter()` option, `localWorkers` (both errors) and a `probeBrowser()` option. One more test gives a caller key spelled `providers.x` at the top level, in `with()` and in the options of `aiRouter()`, and the `probeBrowser()` test gives one too. Each is "other". These failed before `7d0f183`. Then one per provider place, each asserting `InvalidProviderConfigError` and the old prefix: a `providers` key, a provider object key, a provider value, a schema path of three parts (`providers.local.0`, added for a mutant), a placeholder, `providers.local` (both errors), the `local` option of `probeBrowser()` and the snapshot check. Run before the `src/` change: the 11 "other" tests failed and the 7 provider tests passed.

`tests/errors.test.ts`: the message of `InvalidProviderConfigError` is now asserted in full. Two new tests: the message and name of `InvalidConfigError`, and that `InvalidProviderConfigError` is an `InvalidConfigError`. `tests/contract.test.ts` checks that the package exports the new class.

Each changed assertion. The old message checks were kept, with `invalid config for provider '` changed to `invalid config at '`. Where a test had no message check, one was added with the path.

| File | Test | Was | Now |
|---|---|---|---|
| `tests/unknown-keys.test.ts` | refuses a misspelled privacy | `InvalidProviderConfigError`, `invalid config for provider 'privcy': ...` | `InvalidConfigError`, `invalid config at 'privcy': ...` |
| same | refuses it through aiRouter() | `InvalidProviderConfigError`, `unknown key 'minLocalQualty'` | `InvalidConfigError`, `invalid config at 'minLocalQualty': unknown key 'minLocalQualty'` |
| same | refuses constructor and __proto__ from JSON.parse (top level) | `InvalidProviderConfigError`, `unknown key '<key>'` | `InvalidConfigError`, `invalid config at '<key>': unknown key '<key>'` |
| same | keeps the error of a known key written as undefined | `InvalidProviderConfigError`, `... for provider 'privacy': Invalid type` | `InvalidConfigError`, `invalid config at 'privacy': Invalid type` |
| same | keeps the error of a configuration with no providers object | `InvalidProviderConfigError`, `... for provider 'providers': Invalid key` | `InvalidConfigError`, `invalid config at 'providers': Invalid key` |
| same | with(): refuses a misspelled override | `InvalidProviderConfigError`, `... for provider 'privcy': ...` | `InvalidConfigError`, `invalid config at 'privcy': ...` |
| same | with(): refuses a quality key that names no model | `InvalidProviderConfigError`, `'quality.anthropic/claude-nonexistent'` | `InvalidConfigError`, `invalid config at 'quality.anthropic/claude-nonexistent'` |
| same | AiRouterOptions: refuses a misspelled option | `InvalidProviderConfigError`, `... for provider 'availabilty': ...` | `InvalidConfigError`, `invalid config at 'availabilty': ...` |
| same | probeBrowser options: refuses a misspelled option | `InvalidProviderConfigError`, `... for provider 'webllmCandidate': ...` | `InvalidConfigError`, `invalid config at 'webllmCandidate': ...` |
| same | quality: refuses a key that names no model | `InvalidProviderConfigError`, `... for provider 'quality.anthropic/claude-nonexistent': ...` | `InvalidConfigError`, `invalid config at 'quality.anthropic/claude-nonexistent': ...` |
| `tests/local-floor.test.ts` | with(): rejects an override outside 0 to 1 | `InvalidProviderConfigError` (2) | `InvalidConfigError` and `invalid config at 'minLocalQuality'` (2 each) |
| same | rejects a floor outside 0 to 1, or not a number | `InvalidProviderConfigError` (4) | a loop over the 4 values: `InvalidConfigError` and `invalid config at 'minLocalQuality'` |
| `tests/quality-override.test.ts` | rejects object form with out-of-range scores, and with negative scores | `InvalidProviderConfigError` | `InvalidConfigError` and `invalid config at 'quality.anthropic/claude-sonnet-5-5'` |
| `tests/call-limits.test.ts` | localStallMs below 0, or not finite | `InvalidProviderConfigError` (2) | a loop over the 2 values: `InvalidConfigError` and `invalid config at 'localStallMs'` |
| same | a with() child takes the key | `InvalidProviderConfigError` | `InvalidConfigError` and `invalid config at 'localStallMs'` |
| same | the speed floor: the configuration key | `InvalidProviderConfigError` (2) | `InvalidConfigError` and `invalid config at 'minLocalTokensPerSecond'` (2 each) |
| `tests/index-control.test.ts` | a value that the schema rejects is rejected by with() too | `InvalidProviderConfigError` (2) | `InvalidConfigError` and `invalid config at 'privacy'` (2 each) |
| `tests/config.test.ts` | keeps the error of a providers value that is no object | `InvalidProviderConfigError`, `... for provider 'providers': ...` | `InvalidConfigError`, `invalid config at 'providers': ...` |
| same | names <root> when the configuration itself is no object | `InvalidProviderConfigError`, `... for provider '<root>': ...` | `InvalidConfigError`, `invalid config at '<root>': ...` |
| same | schema rejects unknown costCeiling value | `InvalidProviderConfigError` | `InvalidConfigError` and `invalid config at 'costCeiling'` |
| `tests/local-wiring.test.ts` | the four `localWorkers` tests | `InvalidProviderConfigError`, message contains `localWorkers` | `InvalidConfigError`, message contains `invalid config at 'localWorkers'` |
| `tests/properties-config.test.ts` | a value that is not an object is refused (renamed: "... as an InvalidConfigError at <root>") | `InvalidProviderConfigError` | `InvalidConfigError` and `invalid config at '<root>'` |
| `tests/properties.test.ts` | resolveConfig totality: the accepted errors | `instanceof InvalidProviderConfigError` | `instanceof InvalidConfigError`, which takes both classes |

Every provider test keeps `InvalidProviderConfigError` and still passes unchanged: the `providers` tests of `tests/config.test.ts`, the `local` tests of `tests/local-wiring.test.ts`, `tests/local-engine-pins.test.ts:104`, `tests/browser-probe.test.ts:232` and `:272`, the provider tests of `tests/unknown-keys.test.ts`, `tests/properties-config.test.ts:121`, and `playwright/tests/smoke.pwtest.ts:143`. With the subclass, `toThrow(InvalidProviderConfigError)` fails for an `InvalidConfigError`, so these passes show that each provider path kept its class.

### Verification

- `bun run ci` at `679b701`: exit 0. Lint, `check-no-cast`, both typechecks and the build passed. `bun test tests/`: 1874 pass, 0 fail, across 93 files. The lane before this section had 1852 pass across 92 files. HEAD differs from `679b701` by this report only.
- Mutation, a filtered run with no stamp: `bun run mutation --mutate "src/errors.ts:116-146,src/config.ts:124-168,src/config.ts:274-284,src/index.ts:505-524"`. The run after `7d0f183` left 4 of 72 alive. One was a real gap: the `join('')` of the parent path replaced by another string. No test gave a schema path of three parts. `679b701` adds `providers.local.0`, and the next run left 3 of 72 alive. `errors.ts` and `index.ts`: 100%. The three survivors are on the lines of `resolveConfig` that read the first Valibot issue: `issue?.path` to `issue.path`, `issue?.message` to `issue.message`, and `'unknown validation error'` to `''`. Each is equivalent: the branch runs only when the parse failed, and a failed `safeParse` always holds at least one issue, with a string `message`. The fallbacks are for the types only. The same three survived on these lines before this section.
- Browser sweep: `bash scripts/e2e-full.sh` with `E2E_PORT=3204`, on a clean tree at `679b701`: 6 passed, 0 failed, 8 skipped, and it wrote the e2e stamp. An earlier sweep at `9b3f83c` gave the same counts. The 8 skipped tests download a model, as before. `smoke.pwtest.ts` "refuses the old local: true by name" passed: `providers.local` keeps `InvalidProviderConfigError` in the page. The commit after the sweep changes this report only.

### Needs the owner

- The exact path `providers` (no `providers` object, or one that is no object) is "other", so it throws `InvalidConfigError`. The brief named a provider key, a provider object and `local` as provider entries. The `providers` object itself is none of them, and `invalid config for provider 'providers'` reads oddly. Default on silence: `InvalidConfigError`. Cost of a wrong default: code that catches `InvalidProviderConfigError` for a missing `providers` object misses it. A `catch` of `InvalidConfigError` takes it.
- The path `local` stays a provider entry in its two places outside the configuration: the snapshot check of `aiRouter()` and the `local` option of `probeBrowser()`. The brief names `local` as a provider entry, and the doc comment of `enginesToProbe` says that its `local` has the error and the message of `providers.local`. Default on silence: `InvalidProviderConfigError`. Cost of a wrong default: an error about an option of `aiRouter()` or `probeBrowser()` has the provider class.
- The path `localWorkers` is "other": it is an option of `aiRouter()`, which the brief lists as "other". Its message names `providers.local`. Default on silence: `InvalidConfigError`. Cost of a wrong default: code that caught `InvalidProviderConfigError` for a wrong Worker misses it.
- `InvalidConfigError` has no public `path` field. `InvalidProviderConfigError` had none either. The path is in the message only.

### Outside the allowlist, reported and not changed

The reports of other lanes name `InvalidProviderConfigError` for paths that are now "other": `docs/lanes/strict-providers.md`, `docs/lanes/engine-subpaths.md`, `docs/lanes/floor.md`, `docs/lanes/remove-github.md` and `docs/lanes/control.md`. They record what was true when each lane ran. The brief allows `docs/*.md`, not `docs/lanes/`, so they did not change.

`scripts/clean-install-test.sh:276` asserts `lib.InvalidProviderConfigError` for `local: true`. That path is `providers.local`, so the assertion stays true. `scripts/` is outside the allowlist, and nothing changed there.
