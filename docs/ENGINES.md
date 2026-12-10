# Engine subpaths (board row ai-router-9r8)

Status: implemented on the lane `engine-subpaths`, from main `06a384b`, in tasks T1 to T8. The three oracles of section 9 pass, and the ledger holds their red and green arms. Its progress ledger and its measurements are in `docs/lanes/engine-subpaths.md`. The design was written and prototyped at main `a4c45a6` on 2026-12-07. The owner decided its open questions on the same day, and this text holds those decisions.
Tier: arc (a public API change before 1.0. It touches the routing gates, the probe, the configuration schema, the build and the browser sweep).

The decision: each local engine moves behind its own export (`local-first-ai/webllm`, `local-first-ai/transformers-js`, `local-first-ai/prompt-api`). The application passes the engines it uses. The entries `.`, `./registry` and `./svelte` reach no engine package specifier.

When the implementation and this text disagree, this text is edited first, and then the code.

---

## 1. Seam-scan surprises

At `a4c45a6`:

1. `local-first-ai/registry` reaches every engine specifier, not only `.`. `dist/registry/index.js` is one line, `export { buildRegistry } from '../chunk-<hash>.js'`, and that shared chunk holds all four `import()` calls. Only `./svelte` is clean (it imports nothing).
2. The routing gates do not go through the router's builders. `canLoad` and `isAvailable` (`src/availability.ts`) find the adapter in the global `ADAPTERS` list by `entry.provider`. Their callers are in `src/router.ts`, `src/prep-targets.ts` and `src/index.ts`. The local gates read page state that lives in the adapter: a refused package (`createEnginePackage`), a stalled queue (`queue.stalled()`), and Worker holds (`owners.blocks`). So the engine object must reach the gates, not only `createBuilders`.
3. `probeBrowser()` runs before `createRouter()` and takes its adapters from `ADAPTERS`. After the move, a probe that is not given the engines asks no engine. The snapshot then says `transformersJs: false` and has an empty `cachedModels`, and a router with transformers.js serves no local model and says nothing. The probe and the router must get the same list, and a mismatch must be refused.
4. `createCacheProbe()` (public, core) defaults to `webllmAdapter.isCached`. It is a WebLLM probe. The owner decided to delete it before 1.0 (section 10): `probeBrowser({ local, webllmCandidates })` covers its use.
5. `ConfigSchema` used `v.object` at the top level, which removes unknown keys without an error. Since lane strict-providers, `providers` is a `v.strictObject`. Since lane strict-config, the top level and a provider object are strict too, and an unknown key in an object of the configuration with fixed keys throws. The error is `InvalidProviderConfigError` in `providers` and in a provider object, and `InvalidConfigError` elsewhere. The keys of `headers` stay free, and `with()` does not read `providers`. A schema with no `providers.local` key turns an old `local: true` into a silent no-op: the 9bz pattern. The key must stay, with a type that refuses the old values.
6. The core and the engines must share one module instance. `src/adapters/serial-model.ts` keeps module-level `WeakMap`s (`loadWatchers`, `engineQueues`, `engineCalls` and others), which the core reads through `engineCallsOf` and `watchLoadProgress`. The core also tests `instanceof LocalEngineUnusableError` and `isLocalRefusal` (`src/errors.ts`). If the core and an engine entry carry two copies of these modules, progress, stall detection and refusal classification fail with no error. tsup splitting puts them in shared chunks (measured on the prototype). The Playwright build bundles `src/index.ts` alone into one file. It must bundle ONE entry that re-exports the core and the three engines.
7. `@mlc-ai/web-llm` 0.2.83 alone fails an esbuild browser bundle: `Could not resolve "url"` ("built into node"). Measured on a file that only does `import('@mlc-ai/web-llm')`. It was upstream. `--external:url` makes the build pass. Bun bundles the same import with no error (6.68 MB). Resolved on 2026-12-10 by the lane `webllm-bundle` (`docs/lanes/webllm-bundle.md`): web-llm 0.2.84 and later do not call `url`, and local-first-ai now asks for `^0.2.89`. Plain esbuild bundles it with no flag. If the call comes back, `bun run check:bundlers` fails. Two pages answered a call in headless Google Chrome 158 with no console error: the `--external:url` build with 0.2.83, and the plain build with 0.2.89.
8. The published-types check of `scripts/clean-install-test.sh` (the `LEAKS` grep over every `dist/**/*.d.ts`) stays green with the subpaths. Measured on the prototype: `dist/webllm/index.d.ts` declares `const webllm: LocalAdapter` and imports only type chunks, `@ai-sdk/provider` and `better-result`. No engine type reaches a `.d.ts`, because no entry exports the helper types (`WebllmPackages`, `MlcPackage`, `TransformersJsPackage`, `PromptApiPackage`). That stays true only while no entry exports them.
9. The Prompt API catalog row is written inline in `src/adapters/prompt-api.ts`, not in a JSON file. The core must keep it without the adapter, so it moves to the core catalog module.
10. `internals.localBuilders` replaces only `createProvider`. The gates and the catalog still come from the real adapter. The replaced builder skips the adapter's own wrapping (`loadFirst`, the queue, `clearedAfterInterrupt`). It has two users: `tests/index-limits.test.ts` and `tests/memory-prep-start.test.ts` (the second one arrived with lane p2-gates).
11. The change touches many files. `local:` occurs more than 200 times in about 30 files of `tests/`. `local: true` or `local: {` occurs in 12 files of `examples/`, `README.md` and `docs/`. Every `*.pwtest.ts` calls `mod.createRouter` and `mod.probeBrowser` on the page bundle.
12. Bun has no escape for an unresolved dynamic import. esbuild prints "You can also add `.catch()` here to handle this failure at run-time instead of bundle-time". Bun reports `error: Could not resolve` and exits 1 for the same code. A `.catch()` change in `dist/` therefore fixes esbuild only. It is not a fix.
13. The local catalogs are small: `webllm-catalog.json` is about 3 KB, `transformers-js-catalog.json` about 2 KB. The core keeps every catalog row, and the engine entries keep only engine code.
14. Without `--splitting`, `bun build` inlines a dynamic import into the entry file. The fixture with the WebLLM subpath and its packages present gave one 6.68 MB file. An application bundle behaves the same way. The README must say that an application keeps an engine lazy only with code splitting turned on.
15. The framework examples do not change. `examples/react.tsx`, `examples/override-ui.tsx` and `examples/svelte.svelte` import only the type `Control` (and `svelteStore` from `local-first-ai/svelte`). They are outside every check (board row `ai-router-139`), and this change does not reach them.

At `06a384b` (lane p2-gates landed after the design): see the plan header of `docs/lanes/engine-subpaths.md`. The two that change this design:

16. The adapter factories take a third argument, the record of loaded models. The singletons pass `PAGE_LOADED_MODELS` (`src/memory-budget.ts`), which `createRouter()` reads through `AvailabilitySnapshot.loadedModels`. Each engine entry must pass that same record, or the memory gate subtracts nothing and says nothing. The record is one more module-level state that needs one module instance (surprise 6).
17. Five more test files use the adapter singletons: `tests/loaded-models-wiring.test.ts`, `tests/memory-failover.test.ts`, `tests/memory-loaded-models.test.ts`, `tests/memory-prep-start.test.ts` and `tests/webllm-shader-f16.test.ts`. They are in list C of the appendix.

## 2. The failure before this change (measured)

The fixture is an application with `ai@7` and the packed tarball, and no engine package installed. `app.js` imports `createRouter` from `local-first-ai` and builds a router with one cloud key. `app-registry.js` imports `buildRegistry` from `local-first-ai/registry`, and `app-svelte.js` imports `svelteStore` from `local-first-ai/svelte`.

| Build | `local-first-ai` | `local-first-ai/registry` | `local-first-ai/svelte` |
|---|---|---|---|
| `bun build --target=browser` (bun 1.4.4) | exit 1 | exit 1 | exit 0 |
| `esbuild --bundle --platform=browser --format=esm` (0.28.2) | exit 1 | exit 1 | exit 0 |
| `node app.js` | runs | runs | runs |

Bun's first error, verbatim (at `06a384b`):

```
1278 | var importPackage = () => import('@browser-ai/core');
                                        ^
error: Could not resolve: "@browser-ai/core". Maybe you need to "bun install"?
```

Bun reports four such errors, one for each of `@browser-ai/core`, `@browser-ai/transformers-js`, `@browser-ai/web-llm` and `@mlc-ai/web-llm`. esbuild reports the same four as `✘ [ERROR] Could not resolve "<package>"` and ends with `4 errors`. `@huggingface/transformers` does not appear in `dist/`. Only `@browser-ai/transformers-js` imports it.

The chunk graph shows all four engine specifiers in one shared chunk, which `dist/index.js` and `dist/registry/index.js` both import. The ledger holds the output of the reach check at `06a384b`.

## 3. The prototype (measured at `a4c45a6`)

The prototype applied the split with no other change:

- The three local adapters leave `ADAPTERS`.
- Each adapter factory loses its default `import()`.
- Three entry files build the one instance with the real `import()`.
- tsup gets three more entries.

The reach check on the prototype's `dist/` exited 0:

```
.: 6 files; bare: @ai-sdk/*, @ai-sdk/provider, better-result, valibot
./registry: 4 files; bare: @ai-sdk/*, better-result, valibot
./svelte: 1 files; bare: (none)
./webllm: 5 files; bare: @browser-ai/web-llm, @mlc-ai/web-llm, better-result, valibot
./transformers-js: 5 files; bare: @browser-ai/transformers-js, better-result, valibot
./prompt-api: 3 files; bare: @browser-ai/core, better-result, valibot
```

With the prototype tarball and no engine package, `bun build --target=browser` and esbuild exited 0 for all three entries, and `node app.js` printed `v4`. An app that imports `local-first-ai/webllm` with no engine package fails to bundle, and the error names `@browser-ai/web-llm` and `@mlc-ai/web-llm`. That is the intended contract: the import of a subpath is the opt-in. With `@browser-ai/web-llm` and `@mlc-ai/web-llm` present, Bun bundles that app (exit 0). With web-llm 0.2.83, esbuild stopped on `url` (surprise 7). With the floor of `^0.2.89`, plain esbuild bundles that app too, and `bun run check:bundlers` holds that.

The prototype did not wire the core to the engines: routing and the probe were stubbed. It proved the build graph only.

## 4. Public API

### 4.1 Where the engine list lives

The list replaces the value of `providers.local`. Reasons, each from a seam:

- One fact, one place. `providers.local` says which engines to use. With the code of the engines in a second option, `local` and that option can disagree in two directions: an engine enabled and not passed, and an engine passed and not enabled.
- The old values are refused, not ignored. `local` stays a key of the schema, so `local: true`, `local: { webllm: true }` and `local: ['webllm']` fail the parse with `InvalidProviderConfigError` (surprise 5).
- `resolveConfig(input)` keeps its signature. It checks `privacy: 'local'` and `pin` against the registry, and both checks need the engine list, which is now inside the input. `withOverrides` in `src/index.ts` calls `resolveConfig(raw)` unchanged.
- `snapshotConfig` copies the configuration with the schema's parse. The parse keeps a function by reference (`fetch`, `quality`), and it keeps an engine by reference the same way.
- `control.with(overrides)` keeps the parent's `providers` (`childConfig` in `src/index.ts`). The engines are page state (one call queue, one package import, the Worker holds), so a child that cannot change them is correct. That `with({ providers })` is ignored with no word stays board row `ai-router-any`. This change does not make it worse.

### 4.2 Interface blocks

```ts
// ── local-first-ai (core) ──────────────────────────────────────────────

/** The ids of the local engines. */
export type LocalEngineId = 'webllm' | 'transformers-js' | 'prompt-api';

/**
 * One local engine of this page. Get it from its subpath:
 *   import { webllm } from 'local-first-ai/webllm';
 *   import { transformersJs } from 'local-first-ai/transformers-js';
 *   import { promptApi } from 'local-first-ai/prompt-api';
 * Each subpath exports ONE instance for the page. The members of this type
 * are internal and can change in a minor release.
 */
export type LocalEngine = LocalAdapter; // LocalAdapter.id narrows from string to LocalEngineId

export interface Config {
  providers: {
    anthropic?: string | ProviderApiConfig;
    // ... the other cloud keys, unchanged ...
    /**
     * The local engines the router can use. Absent or empty: no local model.
     * An engine given twice counts once.
     */
    local?: readonly LocalEngine[];
  };
  // ... every other field unchanged ...
}

export interface AvailabilitySnapshot {
  readonly device: DeviceCapabilities;
  readonly cachedModels: ReadonlySet<ModelId>;
  readonly promptApi?: boolean;
  readonly transformersJs?: boolean;
  readonly loadedModels?: LoadedModels;                    // unchanged
  /**
   * The engines that `probeBrowser` asked. `probeBrowser` always sets it.
   * A snapshot built by hand has none, and then `createRouter()` checks nothing.
   */
  readonly probedEngines?: ReadonlySet<LocalEngineId>;
}

export interface ProbeBrowserOpts {
  /** The engines to probe. Pass the same list as `providers.local`. */
  readonly local: readonly LocalEngine[];
  readonly webllmCandidates?: readonly string[];          // unchanged
  readonly detectPromptApi?: () => boolean | Promise<boolean>;      // unchanged; default asks the engine if it is in `local`, else false
  readonly detectTransformersJs?: () => boolean | Promise<boolean>; // unchanged; same rule
}
export function probeBrowser(opts: ProbeBrowserOpts): Promise<AvailabilitySnapshot>;

export function allWebllmSuffixes(): readonly string[];   // unchanged, stays in core: it reads catalog rows only

// Removed from core and not moved: createCacheProbe, CacheProbe, CacheProbeOpts.
// Removed: LocalProviderConfig (the object form of `local`), RouterOptions.internals.localBuilders.

// ── local-first-ai/registry ────────────────────────────────────────────
export function buildRegistry(enabledProviders: readonly string[]): Registry; // unchanged: buildRegistry(['webllm']) still returns the WebLLM rows

// ── local-first-ai/svelte ──────────────────────────────────────────────
export function svelteStore<T>(signal: Signal<T>): { subscribe(run: (v: T) => void): () => void }; // unchanged

// ── local-first-ai/webllm ──────────────────────────────────────────────
export const webllm: LocalEngine;

// ── local-first-ai/transformers-js ─────────────────────────────────────
export const transformersJs: LocalEngine;

// ── local-first-ai/prompt-api ──────────────────────────────────────────
export const promptApi: LocalEngine;
```

Each subpath exports a constant, not a factory. A factory call reads as "a new engine", but the engine is page state. It holds the one call queue that keeps MLC's single interrupt flag safe and the one import of the package. It also holds the Worker holds "for the page" and writes the page's record of loaded models. Two routers in one page share the instance through the module singleton, and they share the constant the same way.

The subpaths keep the dynamic `import()` of the engine package. The package then loads at the first use of the engine, and an application with code splitting downloads it only then.

### 4.3 `examples/quickstart.ts` afterwards

The part that changes (the rest of the file stays as it is):

```ts
import { streamText } from 'ai';
import { createRouter, type ControlCurrent, probeBrowser, RouterError } from 'local-first-ai';
import { promptApi } from 'local-first-ai/prompt-api';
import { transformersJs } from 'local-first-ai/transformers-js';
import { webllm } from 'local-first-ai/webllm';
import { env } from './env';

// The local engines. Each import is one engine. The router uses only the
// engines in this list, and a bundle holds only the engines it imports.
const local = [webllm, transformersJs, promptApi];

// `probeBrowser()` reads the device and asks each engine in `local` which of
// its models are in the browser cache. Pass it the same list as the router.
const { model, control } = createRouter(
  { providers: { anthropic: env.ANTHROPIC_API_KEY, local }, minLocalQuality: 0 },
  { availability: await probeBrowser({ local }) },
);
```

A cloud-only application imports no subpath and writes no `local`.

## 5. When the application does not pass an engine

An application that passes no engine gets no local candidate. The registry holds the rows of the configured providers only, so a local row whose engine is absent is not in the registry. It is not a candidate, has no gate, and is not a preparation target, the same as a cloud model whose provider has no key.

The router tells the application in one way only: `createRouter()` throws at construction. It emits no event. The error is `InvalidProviderConfigError` for the paths `providers.local` and `local`. Since lane strict-config, it is `InvalidConfigError` for the path `localWorkers`, which is an option of `createRouter()` and not a provider. It throws in each case where the application stated a local intent that the engines it passed cannot meet:

| Case | Where it is caught | Path in the error | What the message tells |
|---|---|---|---|
| `providers.local` is not a list of engines: `true`, `false`, an object, strings, or an `undefined` entry (a misspelled import) | the schema, in `resolveConfig` | `providers.local` | that `local` takes the engines from the subpaths, with the `import { webllm } from 'local-first-ai/webllm'` line |
| The snapshot came from `probeBrowser` and did not probe an engine that `providers.local` names | `createRouter()` | `local` | the engine id, and "pass the same list to `probeBrowser({ local })`" |
| `localWorkers` names an engine that `providers.local` does not hold | `createRouter()` | `localWorkers` | the engine id |
| `localWorkers` names an engine that takes no Worker (`prompt-api`: Chrome runs Gemini Nano in its own process) | `createRouter()` | `localWorkers` | the engine id, and that the engine takes no Worker |

Two cases already throw and keep their errors and messages:

- `privacy: 'local'` with no engine throws `EmptyCandidatePoolError`.
- A `pin` of a local model whose engine is absent throws `MissingPinnedModelError`. Its message, "not served by any configured provider", is true for that case.

No message in `src/errors.ts` changes. `InvalidProviderConfigError` takes its message as a parameter.

An application that names nothing local (no `local`, no local `pin`, no `privacy: 'local'`, no `localWorkers`) is not told anything. It is a cloud-only application. A signal for this case fires for every cloud-only user, and users switch off noise of that kind.

Why a throw and not another signal:

- An event. Events are not replayed, and the application holds `control` only after `createRouter()` returns. For that reason `prep-deferred` with `reason: 'network'` needs a `queueMicrotask` in `createRouter()`. Even so, it reaches only a listener that was attached in the same tick. An application that forgot its engine is also the one that does not listen.
- A control field. A field is read only by code that knows to read it, so for everyone else it is silent.
- A one-time console warning. `src/` has no `console` call. A user can filter a library warning out, and production logs can lose it. A test can assert it only through a spy on `console`.
- A throw at construction is deterministic, it happens on every device in development, and it points at the line that is wrong. The configuration already does this for a placeholder key (`PLACEHOLDER_KEYS` in `src/config.ts`): "Reject up front with a pointer at the right fix". These cases are programming errors of that same kind, not states of the device.

## 6. Cache probe and availability, per engine, after the move

The algorithms do not change. What changes is where the engine object comes from: the application's list, carried in `ResolvedConfig`, instead of the global `ADAPTERS`.

- Routing gates. `resolveConfig` builds `localEngines: ReadonlyMap<LocalEngineId, LocalEngine>` from `providers.local`. `canLoad(entry, av, local)` and `isAvailable(entry, av, local)` find a local entry's engine in that map. A cloud entry stays always available. An entry with no engine in the map answers `false`, and the registry never holds one. The router (`RouterDeps`), `pickPrepTargets` and `buildControl` pass the map on.
- WebLLM. `isCached` asks `hasModelInCache` of `@mlc-ai/web-llm` through the engine's one `createEnginePackage` (one import for the page, and a failed import answers `false` with no second try). `isSupported` needs WebGPU and an unrefused package. `canLoadEntry` reads the GPU gates, the memory budget, the queue stall and the Worker hold. `isEntryAvailable` adds `cachedModels.has(id)`.
- transformers.js. `isCached` opens the `transformers-cache` Cache API store and needs no package. If the package imports, `isSupported` asks `doesBrowserSupportTransformersJS`. If it does not, `isSupported` reads WebGPU or WebAssembly. If the engine is in `local`, `probeBrowser` sets `transformersJs` from `isSupported`. If it is not, `probeBrowser` sets `false`.
- Prompt API. `isSupported` reads the `LanguageModel` global with no package. `isCached` answers `true`. A built-in engine is not cache-probed (`idsToProbe` returns no id). If the engine is in `local`, `probeBrowser` sets `promptApi` from `isSupported`. If it is not, `probeBrowser` sets `false`.
- `probeBrowser({ local })` asks only the engines in `local`, and sets `probedEngines` to their ids on every return. That includes the early return with no `navigator`, which becomes `{ ...NO_AVAILABILITY, probedEngines }`. `ProbeBrowserDeps.localAdapters` (the test seam) goes away, because `local` is now that seam. If `local` is not a list of engines, `probeBrowser` throws `InvalidProviderConfigError('local', …)` through the same `isLocalEngine` test as the schema.
- The catalog rows stay in the core. The module `src/adapters/local-catalogs.ts` (T1) parses `webllm-catalog.json` and `transformers-js-catalog.json` and holds the Prompt API row. `buildRegistry` reads it. Each engine reads its `catalog` and its derived maps (`CTX_BY_MLC_ID`, `BASE_MODEL_BY_CATALOG_ID`, `DTYPE_BY_SUFFIX`) from it, so the rows are written once. `scripts/verify-local-catalogs.ts` reads the JSON files by path and does not change.

## 7. Build and packaging

`tsup.config.ts`:

```ts
entry: {
  index: 'src/index.ts',
  'registry/index': 'src/registry/index.ts',
  'svelte/index': 'src/svelte/index.ts',
  // The three engine entries below come in T3.
  'webllm/index': 'src/engines/webllm.ts',
  'transformers-js/index': 'src/engines/transformers-js.ts',
  'prompt-api/index': 'src/engines/prompt-api.ts',
},
// external, format, dts, splitting, treeshake: unchanged. Splitting stays on:
// it is what puts serial-model.ts, memory-budget.ts and errors.ts in shared
// chunks that the core and the engine entries import (surprises 6 and 16).
```

`package.json` `exports` gets three keys:

```json
"./webllm":          { "types": "./dist/webllm/index.d.ts",          "import": "./dist/webllm/index.js" },
"./transformers-js": { "types": "./dist/transformers-js/index.d.ts", "import": "./dist/transformers-js/index.js" },
"./prompt-api":      { "types": "./dist/prompt-api/index.d.ts",      "import": "./dist/prompt-api/index.js" }
```

`peerDependencies` and `peerDependenciesMeta` stay as they are: the engine packages stay optional peers. `sideEffects: false` stays. An engine entry builds its instance at module scope. A bundler that drops an unused import then drops an engine that nobody passes, which is correct.

`package.json` `build` becomes `tsup && node scripts/check-engine-reach.mjs` (the script comes in T5). Every build then checks oracle (b): `bun run ci`, `prepublishOnly`, and the `build` row of `bun run gates`. The check lives in one place and is not a new gate row.

## 8. Tasks

Each task leaves `bun run ci` green. Its commits follow the three-commits rule. Tasks run in order, because each one builds on the previous one.

T1 and T2 are behavior-preserving: every test that existed before them passes with no edit. A new parameter of T2 therefore has a transitional default, and T4 removes the default.

### T1. The core catalog module (behavior-preserving)

Files:

- `src/adapters/local-catalogs.ts` (new)
- `src/adapters/types.ts` (the `LocalEngineId` alias, which `LOCAL_CATALOGS` needs)
- `src/adapters/webllm.ts`
- `src/adapters/transformers-js.ts`
- `src/adapters/prompt-api.ts`
- `src/registry/index.ts`

```ts
// src/adapters/local-catalogs.ts (T1)
export const WEBLLM_CATALOG_JSON: readonly CatalogJsonEntry[];          // parsed once
export const TRANSFORMERS_JS_CATALOG_JSON: readonly CatalogJsonEntry[]; // parsed once
export const LOCAL_CATALOGS: Readonly<Record<LocalEngineId, readonly RegistryEntry[]>>;
```

`buildRegistry` reads cloud rows from the cloud adapters and local rows from `LOCAL_CATALOGS`. `ADAPTERS` is not changed yet.
Test intent: an unchanged oracle. `tests/ladder.test.ts`, `tests/quality-source.test.ts`, `tests/browser-probe.test.ts` (`allWebllmSuffixes`) and the registry tests pass with no edit. A new test asserts that each local engine's `catalog` is the same array as `LOCAL_CATALOGS[id]` (one fact, one place).

### T2. The engine map reaches the gates (behavior-preserving)

Files:

- `src/adapters/types.ts`
- `src/config.ts`
- `src/availability.ts`
- `src/router.ts`
- `src/prep-targets.ts`
- `src/index.ts`
- a new test file for the absent-engine rule

```ts
// src/adapters/types.ts
export type LocalEngineId = 'webllm' | 'transformers-js' | 'prompt-api';
export interface LocalAdapter extends AdapterBase { readonly id: LocalEngineId; /* rest unchanged */ }
export type LocalEngines = ReadonlyMap<LocalEngineId, LocalAdapter>;

// src/config.ts: ResolvedConfig gets `localEngines: LocalEngines`.
// For this task only, resolveConfig still builds the map from the boolean `local`
// and the singletons in ADAPTERS, and `providers.local` keeps its boolean record,
// because existing tests read it. T4 deletes `providers.local` from ResolvedConfig.

// src/availability.ts
export function canLoad(entry: RegistryEntry, av: AvailabilitySnapshot, local?: LocalEngines): boolean;
export function isAvailable(entry: RegistryEntry, av: AvailabilitySnapshot, local?: LocalEngines): boolean;

// src/router.ts
export interface RouterDeps { /* ... */ readonly local?: LocalEngines }

// src/prep-targets.ts
export function pickPrepTargets(byId, availability, config, score, local?: LocalEngines): readonly RegistryEntry[];
```

For T2 only, an absent `local` means the map of every local singleton (`ALL_LOCAL_ENGINES` in `src/adapters/index.ts`), so a test that calls these functions directly needs no edit. That transitional default is the one place outside the configuration that still reads the singletons. T4 makes the parameter required and deletes the default, and the type check then names every caller.
`createBuilders` iterates the cloud adapters and `resolved.localEngines`. `LOCAL_ADAPTER_TO_KEY` and `normalizeLocal` stay in `src/config.ts` for this task (a test reads `LOCAL_ADAPTER_TO_KEY`) and are deleted in T4.
Test intent: unchanged oracles. The whole unit suite passes with no edit to an existing test. A new test asserts that `canLoad` and `isAvailable` answer `false` for a local entry whose engine is absent from the map.

### T3. The engine entries, and the cache probe deleted

Files:

- `src/engines/webllm.ts`, `src/engines/transformers-js.ts`, `src/engines/prompt-api.ts` (new)
- `src/adapters/webllm.ts`, `src/adapters/transformers-js.ts`, `src/adapters/prompt-api.ts`
- `src/adapters/index.ts`
- `src/probes/cache.ts` (deleted, with its test file `tests/cache-probe.test.ts`, deleted)
- `src/index.ts` (the `createCacheProbe` re-export removed)
- `tsup.config.ts`, `package.json`
- the tests of list C that import an adapter singleton or a factory default
- `examples/local-first.ts`, `examples/tsconfig.json`
- `scripts/clean-install-test.sh` (the type smoke only)

```ts
// src/adapters/webllm.ts: the factory has no default import of its packages. Two overloads:
// a test model with optional packages, or no test model and the packages required.
// A call with neither does not compile.
export function createWebllmAdapter(
  createModel: (suffix: string, ctx: BuildContext) => LoadableModel,
  packages?: WebllmPackages,   // absent: an importer that rejects. The probes still read it (isCached;
                               // isSupported for transformers.js), so a test of a test model passes packages that resolve.
  loaded?: LoadedModelsRecord, // unchanged: absent gives a test a record of its own
): LocalAdapter;
export function createWebllmAdapter(
  createModel: undefined,
  packages: WebllmPackages,
  loaded?: LoadedModelsRecord,
): LocalAdapter;
// The same for createTransformersJsAdapter(createModel, importer?, loaded?).
// createPromptApiAdapter(importer) has no test model, and its importer is required.
// The `webllmAdapter`, `transformersJsAdapter` and `promptApiAdapter` singletons leave src/adapters/.

// src/engines/webllm.ts (T3): the only file with the two webllm specifiers.
export const webllm: LocalEngine = createWebllmAdapter(
  undefined,
  { provider: () => import('@browser-ai/web-llm'), mlc: () => import('@mlc-ai/web-llm') },
  PAGE_LOADED_MODELS,
);
// src/engines/transformers-js.ts: the same shape with PAGE_LOADED_MODELS.
// src/engines/prompt-api.ts: one constant, with its import.
```

For this task only, `src/adapters/index.ts` imports the three constants from `src/engines/*` to keep `ADAPTERS` whole. The core still reaches the engines until T4. `examples/tsconfig.json` gets the three `paths`.
`createCacheProbe`, `CacheProbe` and `CacheProbeOpts` are deleted, not moved. `examples/local-first.ts` uses `probeBrowser({ webllmCandidates })`, and T4 adds `local` to that call.
Test intent: the tests that imported a singleton from an adapter file import it from `src/engines/*` under its old name (`import { webllm as webllmAdapter }`), with their bodies and assertions unchanged. A test that imported a singleton from `src/adapters/index.ts` keeps that import until T4, because the index re-exports the engine constants under their old names. In `tests/local-engine-packages.test.ts` these are "the real import of an installed engine package resolves" and "building the adapter and a model imports nothing". `bun run build` writes `dist/{webllm,transformers-js,prompt-api}/index.{js,d.ts}`.

### T4. The public switch: `providers.local` takes engines

Files:

- `src/schemas.ts`, `src/config.ts`, `src/index.ts`
- `src/adapters/index.ts` (`ADAPTERS` becomes `CLOUD_ADAPTERS`, with no local import)
- `src/probes/browser.ts`
- `src/availability.ts` (`probedEngines`, and the `local` parameters required)
- `src/router.ts`, `src/prep-targets.ts` (the `local` parameters required)
- `tests/helpers/local-engines.ts` (new)
- `tests/local-wiring.test.ts` (new)
- the test files that write `local:` (list A), call a gate (list B) or use a singleton (list C)
- the examples that write `local` or call `probeBrowser()` (list D)
- `scripts/verify-catalogs.ts` and `tests/arbitraries.ts`: the first reads `CLOUD_ADAPTERS`, the second makes lists of engines
- the Playwright files of T7 (`playwright/bundle-entry.ts`, `playwright.config.ts`, `playwright/tests/window.d.ts`, list E, and `scripts/lib/browser-reach.mjs`). `bun run typecheck` reads `playwright/tests`, so CI stays green only if they change with the switch. T7 then runs the sweeps and adds nothing to these files.

```ts
// src/schemas.ts
/** A structural test: an object with kind 'local', a known id, and the adapter's methods. */
export function isLocalEngine(input: unknown): input is LocalEngine;
const LocalEngineSchema = v.custom<LocalEngine>(isLocalEngine, LOCAL_ENGINE_MESSAGE);
// LOCAL_ENGINE_MESSAGE names the subpaths and the import line. Config['providers']['local']
// becomes `readonly LocalEngine[]`. `v.array` outputs a mutable `T[]` (valibot 1.4.0),
// so the schema is `v.pipe(v.array(LocalEngineSchema, …), v.readonly())`
// and the IsEqual check of Config is kept. A type predicate is not a cast, and
// scripts/check-type-laundering.mjs counts `as` casts only.

// src/index.ts
export type { LocalEngine, LocalEngineId } from './adapters/types';
// RouterOptions.internals keeps only `clock`. `localBuilders` is deleted.
// createRouter() runs one check before anything else is built:
function assertLocalWiring(local: LocalEngines, opts: RouterOptions): void; // the two createRouter() rows of the table in section 5

// src/probes/browser.ts
export interface ProbeBrowserOpts { readonly local: readonly LocalEngine[]; /* rest unchanged */ }
export function probeBrowser(opts: ProbeBrowserOpts): Promise<AvailabilitySnapshot>; // no `deps` parameter

// tests/helpers/local-engines.ts (T4)
export const ALL_LOCAL: readonly LocalEngine[]; // [webllm, transformersJs, promptApi] from src/engines
/** `base` with its builder replaced: what internals.localBuilders did, said as an engine. */
export function withBuilder(base: LocalEngine, builder: LanguageModelBuilder): LocalEngine;
export const ALL_ENGINES: LocalEngines; // the map of ALL_LOCAL, for the gates and RouterDeps
export const ADAPTERS: readonly Adapter[]; // CLOUD_ADAPTERS then ALL_LOCAL: the old order, for the catalog tests
// It also exports the three engines under their old names (webllmAdapter, …), so test bodies stay as they were.
```

The rewrite of the tests is a codemod script in the lane's scratch directory, and it is not committed. It makes three rewrites:

- `local: true` becomes `local: ALL_LOCAL`.
- `local: { webllm: true, ... }` becomes `local: [webllm, ...]`, and a key with `false` is dropped.
- `local: false` is removed.

Two findings from the run. The object form names engine keys only, so the script rewrites it wherever it is, also outside a `providers` object (for example in a `const` with `as const`). And removing `local: false` makes a test that compared `local: false` with an omitted key compare a configuration with itself. Such a test is rewritten by hand to compare `local: []` with an omitted key. The text inputs of the scanner in `tests/examples-model-ids.test.ts` stay as they were: they are strings, not configurations.

The implementer reads every hunk that the script did not match exactly. Warning: `local` is also a field of `RegistryEntry` (`local: true` on a local catalog row), for example in `tests/helpers/registry-entry.ts`. The codemod rewrites `local` only inside a `providers` object.
A test that used `internals.localBuilders` keeps the real engine's gates through `withBuilder(webllm, builder)`. It does not pass the test adapter as the engine, because that changes the gates under test.
Test intent:

- Unchanged oracles: every test that only had its `local:` or a call signature rewritten keeps its assertions. The `localBuilders` tests pass through `withBuilder` with no assertion edit.
- New (`tests/local-wiring.test.ts`). Each case asserts `toThrow(InvalidProviderConfigError)` and checks that the message names the subpath. Since lane strict-config, the `localWorkers` case asserts `InvalidConfigError`:
  - `local: true`, `local: { webllm: true }`, `local: ['webllm']` and `local: [undefined]` throw.
  - A snapshot with `probedEngines: {'webllm'}` and `local: [webllm, transformersJs]` throws.
  - A snapshot with no `probedEngines` and the same `local` does not throw.
  - `localWorkers: { webllm }` with `local: [transformersJs]` throws.
  - `local: []` and an absent `local` both give a cloud-only router.
  - `local: [webllm, webllm]` gives the WebLLM rows once.
- New (`tests/browser-probe.test.ts`): `probeBrowser({ local: [transformersJs] })` asks no WebLLM model, sets `promptApi: false`, and sets `probedEngines` to `{'transformers-js'}`, also on the no-`navigator` return.

### T5. Oracle (b): the engine-reach check

Files:

- `scripts/check-engine-reach.mjs` (new)
- `package.json` (`build` script)
- a new unit test in `tests/` of the script's walker, on a fixture `dist` in a temp directory that follows the temp-dir rules of `scripts/check-temp-dirs.mjs`

```
node scripts/check-engine-reach.mjs [packageRoot]   (T5)
  For each key of package.json `exports` (the object form and the short string form), walks
  the JS closure (from `import`, or the string) and the .d.ts closure (from `types`). It parses
  each file with the TypeScript compiler API and reads every import, export-from, `import()`,
  `require()` (also as `__require()`, as esbuild writes it), `import x = require()` and import type, with a string or a template with no
  substitution. It follows relative specifiers, and a self-reference (`local-first-ai/*`) through
  the exports. Exit 1 when an entry of `.`, `./registry` or `./svelte` reaches a bare specifier matching
  ^(@browser-ai/(core|transformers-js|web-llm)|@huggingface/transformers|@mlc-ai/web-llm)(/|$).
  Exit 1 when one of the six keys is absent or has no JS target, when no export was read, when a
  walked file is missing or does not parse, when an import has a specifier that is not a literal,
  and when a self-reference names a subpath the exports do not name. Prints every entry and what it reaches.
  Positive control: exit 1 when the JS of an engine entry does not reach its own packages
  (./webllm: @browser-ai/web-llm and @mlc-ai/web-llm, ./transformers-js: @browser-ai/transformers-js,
  ./prompt-api: @browser-ai/core). Without it, a change in how the build writes an import passes with nothing matched.
  One module instance: exit 1 when the record of loaded models or a module-level map of
  serial-model.ts is defined in more than one JS file of dist/.
```

The run of T5 adds three things. The positive control reads the JS entry only: the types of an engine entry name no engine package, and that is right. The one-instance list also holds `LocalEnginePackageError`, because an application tests a load error with `instanceof`. The fix round after the review replaced the pattern match with a parse. A pattern could not tell an import from a string: the refusal message of `providers.local` holds the text `from 'local-first-ai/webllm'`, so a pattern that followed self-references failed the real build, and the pattern missed `import"x"`, a template literal and `require()`. The parse reads no comment and no string. Two rules keep it from passing what the pattern failed. The verdict "a core entry reaches an engine" is the parse result together with the old pattern over the raw text, so a string that names an engine package in a core file still fails. The positive control and the edges the walk follows come from the parse only, so a message that names a package cannot stand in for an import of it.

Test intent: the red arm is recorded. The script exits 1 on the `dist/` of the base commit, with four engines for `.` and four for `./registry`. It exits 0 on the T4 `dist/`. The unit test feeds a two-file fixture where `index.js` imports a chunk file, which holds `import('@mlc-ai/web-llm')`, and expects exit 1. Then it moves the import into an engine entry and expects exit 0.

### T6. Oracle (a): the clean install builds a browser bundle

Files: `scripts/clean-install-test.sh`.

- Install `esbuild@0.28.2` beside `ai@^7` and `typescript@^5` (pinned, so that a new esbuild does not change the oracle).
- Write `app.js`, `app-registry.js` and `app-svelte.js` (the three fixture files of section 2). For each one, run `bun build <file> --target=browser --outdir=…` and `npx esbuild <file> --bundle --platform=browser --format=esm --outdir=…`, and fail on any exit other than 0.
- Rewrite run step 4: `const { webllm } = await import('local-first-ai/webllm')`, a router with `local: [webllm]`, and the same assertions as before. `failure.attempts[0].error instanceof lib.LocalEnginePackageError` is also the oracle for one module instance between `local-first-ai` and `local-first-ai/webllm`.
- Add a run step: `lib.createRouter({ providers: { anthropic: 'sk-test', local: true } })` throws `lib.InvalidProviderConfigError`.
- The type smoke drops `createCacheProbe` from the `local-first-ai` import and adds `import { webllm } from 'local-first-ai/webllm'`.

The run of T6 adds two checks. Before the builds, the script fails if any of the five engine packages is in `node_modules`, because an installer can add an optional peer and then a green build proves nothing. And a negative arm: `bun build` of an app that imports `local-first-ai/webllm` must fail with `Could not resolve: "@browser-ai/web-llm"`, so a bundler that stopped resolving imports cannot pass the three builds with nothing checked.

Test intent: the red arm. The script, run against the base commit, fails at the bun build of `app.js` with `Could not resolve: "@browser-ai/core"`. It passes after T4.

### T7. Oracle (c): the browser sweep with engines passed

Files:

- `playwright/bundle-entry.ts` (new)
- `playwright.config.ts` (`webServer.command` builds `playwright/bundle-entry.ts` instead of `src/index.ts`)
- `playwright/tests/window.d.ts`
- the specs that write `local` or call `probeBrowser()`: list E of the appendix
- `scripts/lib/browser-reach.mjs` (add `playwright/bundle-entry.ts` to `WATCHED`, with its reason)

T4 makes these edits, the smoke assertion included, because the type check reads `playwright/tests` (see T4). T7 runs the two arms.

```ts
// playwright/bundle-entry.ts (T7): ONE build graph for the page, so the core and the engines
// share serial-model.ts, memory-budget.ts and errors.ts (surprises 6 and 16).
export * from '../src/index';
export { webllm } from '../src/engines/webllm';
export { transformersJs } from '../src/engines/transformers-js';
export { promptApi } from '../src/engines/prompt-api';
```

Test intent, in two arms:

- The normal sweep. `bash scripts/e2e-full.sh` records a sweep with no more failures than `scripts/e2e-baseline.json` allows. `smoke.pwtest.ts` gets one assertion that `mod.createRouter({ providers: { local: true } })` throws `mod.InvalidProviderConfigError` in the page. This arm loads no local model: every spec that loads one skips itself unless `LOCAL_MODEL=1`.
- The local-model arm, run by hand under the lease, because it downloads a model. `local-instance.pwtest.ts` with `LOCAL_MODEL=1`, pinned to the transformers.js SmolLM2-360M row on wasm, in headless Chromium (it needs no GPU). `local-shared.pwtest.ts` with `LOCAL_MODEL=1`, pinned to `webllm/SmolLM2-360M-Instruct-q4f16_1-MLC`, in Chrome with WebGPU (`channel: 'chrome'`). Both have a recorded pass before this change (the two `VERIFY-DONE` lines of `docs/lanes/load-fallback.md`), and both read text from the local model. Each must return text again, through `local: [mod.transformersJs]` and `local: [mod.webllm]`.
- `local-load.pwtest.ts`, `cache-probe.pwtest.ts` and `prep-slow.pwtest.ts` also skip without `LOCAL_MODEL=1`. T7 updates their `local` and `probeBrowser` calls. This design claims no pass for them. Board rows `ai-router-3e3`, `ai-router-q7n` and `ai-router-byp` name failing local loads.

### T8. Documents

Files:

- `README.md`: the install section, both quickstart blocks, and the `config` and `options` tables.
- `README.md`: Errors at construction, the Known limits line on the engine packages, and one line on code splitting (surprise 14).
- `docs/DESIGN.md` (the Architecture bullet on `local: true`, the `Config` and `RouterOptions` blocks, the field and option counts)
- `docs/DEPLOYMENT.md` (the server bundle no longer reaches an engine unless it imports a subpath, so `serverExternalPackages` is needed only then)
- `docs/ANTIPATTERNS.md`
- `CHANGELOG.md` (a breaking-change entry under 1.0.0 that names the removal of `createCacheProbe`, `CacheProbe` and `CacheProbeOpts`)
- `CLAUDE.md`: the Current state paragraph, where it names `local: true`
- this file: the status line, and the "planned" marks of the files that exist by then

Test intent: `bun test tests/examples-model-ids.test.ts` passes. No document claims that `local: true` or `probeBrowser()` without `local` still works.

## 9. The oracles

- (a) A fixture application with no engine package builds for the browser. That is `bun build --target=browser` and `esbuild --bundle --platform=browser`, for `local-first-ai`, `local-first-ai/registry` and `local-first-ai/svelte`: T6, inside `scripts/clean-install-test.sh`, which `prepublishOnly` runs. Red before this change (section 2).
- (b) The built `dist/` chunk graph of `.`, `./registry` and `./svelte` reaches no engine specifier, in JS and in `.d.ts`. Each engine entry reaches its own packages. This is T5, and every `bun run build` runs it. Red before this change (section 2).
- (c) With an engine installed and passed, the browser still loads a local model and reads text from it: T7. The normal sweep skips every local-model spec, so it proves only that the page bundle loads and refuses the old `local: true`. The local-model arm is `local-instance.pwtest.ts` (transformers.js, wasm) and `local-shared.pwtest.ts` (WebLLM, WebGPU), each with `LOCAL_MODEL=1` under the lease. Until that arm has run, the lane report carries an owed-verification marker that names it.
- (d) One module instance between the core and an engine entry: the `instanceof lib.LocalEnginePackageError` assertion of T6 step 4, in Node, on the packed tarball, and the single-definition check of T5 on `dist/`.

## 10. Owner decisions (2026-12-07)

- Where the engine list lives: in `providers.local: readonly LocalEngine[]` (section 4.1). Rejected: an `engines` option beside a deleted `local`, because the schema must still refuse every value of `local` and `resolveConfig` needs a second parameter. Also rejected: a boolean `local` beside an `engines` option, which gives two facts that can disagree.
- `localWorkers` for an engine that is not passed throws in `assertLocalWiring`. The error was `InvalidProviderConfigError`, and since lane strict-config it is `InvalidConfigError`. It is the same fact (which engines exist) checked in the same place. A Worker for `prompt-api` throws there too (fix round after the review): the type `LocalAdapterId` already left it out, and from JavaScript it was accepted and never used. The guard `takesWorker` reads a record keyed by `LocalAdapterId`, so the type and the check cannot disagree.
- `createCacheProbe`, `CacheProbe` and `CacheProbeOpts` are deleted before 1.0, not moved. `probeBrowser({ local, webllmCandidates })` covers their use, and the public surface gets smaller. The CHANGELOG names the removal.
- `LocalEngine` is a public alias of `LocalAdapter`, with the "members are internal" comment and a structural test. Rejected: a branded type with a `WeakSet` of minted engines, which adds one more module-level state that depends on one module instance.
- The router signals a wrong engine setup only with a throw at construction (section 5). It emits no event.

## 11. Risks

- T4 is large: about 30 test files, 12 examples and documents, and every `*.pwtest.ts` in T7. The codemod reduces the typing. It does not reduce the review.
- The `mutation-score` gate. `src/index.ts`, `src/config.ts`, `src/schemas.ts`, `src/availability.ts` and `src/adapters/index.ts` are in the `mutate` scope of `stryker.config.json`, and T2 and T4 change all five. `assertLocalWiring` and `isLocalEngine` need tests that kill their mutants, or the score drops below its baseline. `src/engines/*.ts` are browser-only and outside the scope, like the adapters (board row `ai-router-5gk`).
- The `LEAKS` grep of `scripts/clean-install-test.sh` stays green only while no entry exports a type built from an engine package (surprise 8). If a later change exports `WebllmPackages` from `local-first-ai/webllm`, oracle (b) still passes for the core, but the grep fails for the subpath. That failure is the correct signal at that point: it means the grep must become a check per entry.
- `ProbeBrowserOpts.local` is required, so a call `probeBrowser()` with no argument stops compiling in TypeScript. In JavaScript it throws `InvalidProviderConfigError`.
- esbuild users of `local-first-ai/webllm` met surprise 7 with web-llm 0.2.83. The peer floor of `^0.2.89` removes it: web-llm 0.2.84 and later do not call `url`. The check of board row `ai-router-rkj` ("when `@mlc-ai/web-llm` bundles with esbuild `--platform=browser` and no `--external`") is met. The lane report `docs/lanes/webllm-bundle.md` asks to close the row at the merge. If the call comes back, `bun run check:bundlers` fails. A user who forces 0.2.83 still needs `--external:url` (README.md).
- The `LocalEngine` type shows the members of the internal `LocalAdapter` in the published `.d.ts`. The doc comment says that they are internal. A TypeScript user can still build one by hand, and the structural test then accepts it.

## Appendix: exact files

These are the allowlists for the lane, from a grep at `a4c45a6`, with the additions found at `06a384b`. A file not in a list, and not named in its task, is reported and not committed.

A. Test files that write `local:` (T4 codemod). Some of these hits are the `RegistryEntry.local` field, which does not change:

```
tests/adapters-catalog.test.ts
tests/adapters-local.test.ts
tests/availability.test.ts
tests/call-limits.test.ts
tests/config.test.ts
tests/control.test.ts
tests/examples-model-ids.test.ts
tests/examples.test.ts
tests/helpers/limits-harness.ts
tests/helpers/registry-entry.ts
tests/index-control.test.ts
tests/index-limits.test.ts
tests/index-options.test.ts
tests/index-wiring.test.ts
tests/index.test.ts
tests/integration.test.ts
tests/interactions.test.ts
tests/limits-mutants.test.ts
tests/load-fallback.test.ts
tests/local-floor.test.ts
tests/local.test.ts
tests/memory-loaded-models.test.ts
tests/memory-prep-start.test.ts
tests/mixed-provider-failover.test.ts
tests/openrouter-failover.test.ts
tests/policy.test.ts
tests/prep-targets.test.ts
tests/prep-trigger.test.ts
tests/progressive.test.ts
tests/properties-config.test.ts
tests/properties-pipeline.test.ts
tests/properties-routing.test.ts
tests/provider-order.test.ts
tests/quality-override.test.ts
tests/ranking.test.ts
tests/registry.test.ts
tests/router.test.ts
tests/schemas.test.ts
```

B. Test files that call `canLoad`, `isAvailable`, `pickPrepTargets`, `createRoutingModel`, `resolveConfig` or `probeBrowser` (T4 signatures):

```
tests/ai-sdk-runtime.test.ts
tests/availability.test.ts
tests/browser-probe.test.ts
tests/call-limits.test.ts
tests/config.test.ts
tests/index-control.test.ts
tests/integration.test.ts
tests/limits-mutants-engine.test.ts
tests/limits-mutants.test.ts
tests/load-fallback.test.ts
tests/local-engine-packages.test.ts
tests/local-engine-pins.test.ts
tests/local-floor.test.ts
tests/local-refusal.test.ts
tests/memory-failover.test.ts
tests/memory-loaded-models.test.ts
tests/mixed-provider-failover.test.ts
tests/openrouter-failover.test.ts
tests/prep-targets.test.ts
tests/progressive.test.ts
tests/properties-config.test.ts
tests/properties-routing.test.ts
tests/properties.test.ts
tests/provider-order.test.ts
tests/quality-override.test.ts
tests/router.test.ts
tests/transformers-engine.test.ts
tests/webllm-gpu-limits.test.ts
tests/webllm-shader-f16.test.ts
```

C. Files that import an adapter singleton, `ADAPTERS` or an adapter factory (T3 imports, T4 `ADAPTERS` to `CLOUD_ADAPTERS`):

```
scripts/verify-catalogs.ts
tests/adapters-cloud.test.ts
tests/adapters-local.test.ts
tests/browser-probe.test.ts
tests/call-limits.test.ts
tests/examples-model-ids.test.ts
tests/index-control.test.ts
tests/ladder.test.ts
tests/load-fallback.test.ts
tests/loaded-models-wiring.test.ts
tests/local-engine-packages.test.ts
tests/local-floor.test.ts
tests/memory-failover.test.ts
tests/memory-loaded-models.test.ts
tests/memory-prep-start.test.ts
tests/prep-targets.test.ts
tests/quality-source.test.ts
tests/serial-model.test.ts
tests/transformers-engine.test.ts
tests/transformers-measured-speed.test.ts
tests/webllm-engine.test.ts
tests/webllm-gpu-limits.test.ts
tests/webllm-shader-f16.test.ts
```

D. Examples and documents that write `local`, call `probeBrowser()` or use the deleted cache probe (T4 for `examples/`, T8 for the documents):

```
examples/antipatterns/01-missing-probe.ts
examples/antipatterns/02-signal-leak.ts
examples/capability-driven.ts
examples/local-first.ts
examples/observability.ts
examples/playground.ts
examples/prep-policies.ts
examples/privacy-first.ts
examples/quickstart.ts
README.md
CHANGELOG.md
docs/ANTIPATTERNS.md
docs/DEPLOYMENT.md
docs/DESIGN.md
```

E. Playwright specs that write `local` or call `probeBrowser(` (T7):

```
playwright/tests/cache-probe.pwtest.ts
playwright/tests/local-instance.pwtest.ts
playwright/tests/local-load.pwtest.ts
playwright/tests/local-shared.pwtest.ts
playwright/tests/prep-slow.pwtest.ts
playwright/tests/smoke.pwtest.ts
```

F. Files found during the T4 run. No grep of the design reached them:

```
tests/arbitraries.ts
tests/local-catalogs.test.ts
tests/local-engine-map.test.ts
tests/properties-streaming.test.ts
tests/streaming.test.ts
```

- `tests/streaming.test.ts` and `tests/properties-streaming.test.ts` build a `RouterDeps` by hand, and `RouterDeps.local` is required after T4.
- `tests/arbitraries.ts` makes the `providers.local` of the configuration property tests.
- `tests/local-catalogs.test.ts` (T1) and `tests/local-engine-map.test.ts` (T2) are new files of this lane. They imported the singletons from `src/adapters`, which no longer exports them after T4.
