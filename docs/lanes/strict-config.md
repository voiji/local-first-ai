# Lane strict-config (bd ai-router-j3c)

Tracer tier. Base: `f9ee1c1`. Branch `lane/strict-config`. `git log f9ee1c1..lane/strict-config` lists the commits.

The task: refuse an unknown key in every object of the user configuration. Before this lane, each `v.object` dropped a key that it did not name, with no error. A misspelled `privacy` resolved with `privacy: 'any'`, so user text went to a cloud provider. A misspelled `baseURL` sent calls past the proxy. Lane strict-providers listed the cases in its section "Out of scope" (`docs/lanes/strict-providers.md`).

## What changed

- `src/config.ts`: one helper, `unknownKey(input, accepted)`, returns the first own key of `input` that `accepted` does not hold. It reads `Object.keys` of the caller's object, so `constructor`, and `__proto__` from `JSON.parse`, are refused. It returns `undefined` for a value that is no object, so the schema gives its own error. `refuseUnknownKey(input, accepted, prefix)` throws `InvalidProviderConfigError` with the path `prefix` plus the key. `unknownKeyMessage` builds the one message of all six places: `unknown key '<key>'. The accepted keys are <list>.`
- `src/config.ts`: `refuseUnknownConfigKeys(input)` checks the top level, `providers`, each cloud provider object and the record form of `quality`, on the caller's own object. It replaces `unknownProviderKey`. `resolveConfig` calls it before the parse.
- `src/index.ts`: `snapshotConfig` calls `refuseUnknownConfigKeys` before its parse. `withOverrides` refuses an unknown key of the overrides before `childConfig`, which reads the known fields only. `aiRouter()` refuses an unknown option.
- `src/probes/browser.ts`: `enginesToProbe` refuses an unknown option before it parses `local`. `probeBrowser()` rejects its promise with the error.
- `src/schemas.ts`: the top level of `ConfigSchemaImpl` and `ProviderApiConfigSchemaImpl` are `v.strictObject`. `CONFIG_KEYS` and `PROVIDER_API_KEYS` are `Object.keys` of their `entries`, as `PROVIDER_KEYS` is. The inferred types do not change, so `_checkConfig` and `_checkProviderApiConfig` still hold.
- `AiRouterOptions` and `ProbeBrowserOpts` have no schema. Their key lists are records under a mapped type, `{ readonly [K in keyof AiRouterOptions]-?: true }`, as `OverridableFields` does. A new key of the interface is a compile error until the record lists it. A listed key that the interface lacks is a compile error too.
- `src/errors.ts` did not change. Every place throws `InvalidProviderConfigError`, which already carries the option errors of `aiRouter()` (`localWorkers`) and of `probeBrowser()` (`local`).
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

The full message of the first row: `ai-router: invalid config for provider 'privcy': unknown key 'privcy'. The accepted keys are providers, privacy, costCeiling, localPreference, costPreference, pin, quality, minLocalQuality, localStallMs, minLocalTokensPerSecond.`

### A defect at the base, fixed here

At `f9ee1c1`, `aiRouter({ providers: { anthropic: 'sk-test', constructor: 'x' } })` resolved, and so did the same with `__proto__` from `JSON.parse`. Measured with a probe script before any edit. The cause: `aiRouter()` calls `snapshotConfig` before `resolveConfig`. Valibot's strict object accepts an inherited name, and its output drops it. So `unknownProviderKey` in `resolveConfig` read a copy without the key. The test of lane strict-providers called `resolveConfig` alone, which does not take this path. The check now runs in `snapshotConfig` too, and a test covers the `aiRouter()` path.

## Seam-scan answers

1. Where the check runs. `aiRouter()` and `with()` parse a snapshot before `resolveConfig`, and the parse drops every unknown key. So every check of the configuration reads the caller's raw object, before any parse. `refuseUnknownConfigKeys` runs in `snapshotConfig` and in `resolveConfig`. On the `aiRouter()` path the second run reads the parsed copy and finds nothing.
2. A strict provider object alone does not name the key. `CloudProviderSchema` is a union of a string and the object, so its issue is `Invalid type: Expected (string | Object)` at `providers.<name>`. The raw check walks each cloud provider value. It skips `local`. The keys of that list are `0`, `1` and so on.
3. Where the `quality` check belongs. The configured registry exists only inside `resolveConfig`. The check does not need it. It reads `CATALOG_IDS`: the ids of every provider and local engine of this build. `buildRegistry` makes that list once, at module load. So the check runs in the raw check, before the parse, like the other places. Before the parse is necessary: `v.record` drops `constructor`, `prototype` and `__proto__` (`_isValidObjectKey` in Valibot 1.4.0), and the snapshot loses them. See "Needs a human" for the choice of the full catalog.
4. A value of `undefined`. A known key written as `undefined` keeps its behavior: in the configuration it throws the value error of `v.exactOptional` (`Invalid type`). In `with()` it keeps the parent's value. In the options of `aiRouter()` it is accepted. An unknown key written as `undefined` throws the unknown-key error, as in `providers`.
5. The error classes. `InvalidProviderConfigError` fits every place. Its constructor `(provider, message)` carries the path and the message. No class was added, and no message changed.
6. `with({ providers })` stays accepted. `providers` is a key of `Config`, and that a child ignores it is board row `ai-router-any` (`docs/ENGINES.md`, `README.md:400`).
7. Valibot 1.4.0 (`node_modules/valibot/dist/index.d.mts`, `index.mjs`). An object schema has `entries`. A strict object tests `key in this.entries`, so inherited names pass. An object or loose object accepts an array. It refuses a function, whose `typeof` is `'function'`. So `unknownKey` reads the function form of `quality` as no object.

## Tests

`tests/unknown-keys.test.ts` is new, with 37 tests:

- The helper: the first unknown key, and a key written as `undefined`. A value that is no object, an inherited key, and `constructor` and `__proto__` from `JSON.parse`.
- Each place with a misspelled key. Each asserts `toThrow(InvalidProviderConfigError)` and the key in the message. The places with a fixed list also assert the list.
- `constructor` or `__proto__` through the public entry points. The tests cover the top level, `providers`, a provider object, `with()`, the options and `probeBrowser()`.
- Today's behavior kept: a known key written as `undefined`, a configuration with no `providers`, and `probeBrowser(undefined)`. Also `with({ providers })`, `with({ pin: undefined })`, the function form of `quality`, and a `quality` id of a provider that is not configured.
- `CONFIG_KEYS` and `PROVIDER_API_KEYS` equal the keys of `Config` and `ProviderApiConfig`.
- A direct parse with `ConfigSchema` and with `ProviderApiConfigSchema` refuses an unknown key.

One existing test file changed: `tests/quality-override.test.ts`. The two range tests (`rejects object form with out-of-range scores`, `rejects object form with negative scores`) used the id `anthropic/x`. The unknown-key check now runs first and throws the same class. So the tests can pass without a run of the range check. Their id is now `anthropic/claude-sonnet-5-5`, a catalog model, and their assertion is unchanged. No test pinned the old silent drop: the full suite passed with no other change.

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
- The message says `invalid config for provider '<path>'` for keys that are no provider, such as `privcy` or `availabilty`. The brief said not to change an existing message. Default on silence: the message stays. Cost of a wrong default: a message that reads oddly, with the right key and list.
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

- Close row `ai-router-j3c` after the merge. An unknown key throws `InvalidProviderConfigError` that names it. The places are the top level, a provider object, `with()`, and the options of `aiRouter()` and `probeBrowser()`. A `quality` key that names no model throws too.
- New row: the nested option objects (`prep` in object form, `internals`, the `availability` snapshot) drop an unknown key with no error. Default: the keys are dropped, as today. Cost: a misspelled `budgetMs` or `respectsConnection` applies the default with no error. The wrong `respectsConnection` downloads a model on a slow connection. Condition: `human`.
