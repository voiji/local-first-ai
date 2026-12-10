import type { LanguageModelV4 } from '@ai-sdk/provider';
import type { TransformersJSProvider } from '@browser-ai/transformers-js';
import type { AvailabilitySnapshot } from '../availability';
import { getGPU } from '../dom-glue';
import { isAbort, LocalEngineUnusableError } from '../errors';
import { createLoadedModelsRecord, fitsMemoryBudget, type LoadedModelsRecord, type LoadHandle } from '../memory-budget';
import type { BrowserEngine } from '../probes/device';
import type { RegistryEntry } from '../registry';
import type { ModelId } from '../types/branded';
import type { CatalogJsonEntry, MeasuredTokensPerSecond } from './catalog';
import { LOCAL_CATALOGS, TRANSFORMERS_JS_CATALOG_JSON } from './local-catalogs';
import {
  createCallQueue,
  createEnginePackage,
  createWorkerOwners,
  type LoadableModel,
  type LoadRules,
  lazyModel,
  loadFirst,
  reportLoadProgress,
  type WorkerTenant,
} from './serial-model';
import type { BuildContext, LanguageModelBuilder, LocalAdapter } from './types';

/** The transformers.js rows. They live in the core catalog module (`LOCAL_CATALOGS`). */
const catalog: readonly RegistryEntry[] = LOCAL_CATALOGS['transformers-js'];

/** Catalog id → catalog row, for the record of loaded models. */
const ROW_BY_ID: ReadonlyMap<string, RegistryEntry> = new Map(catalog.map((e) => [e.id, e]));

/**
 * Catalog id → HF base model id. Built directly from the catalog
 * JSON's `baseModelId` field, so there is no second map to keep.
 */
const BASE_MODEL_BY_CATALOG_ID: ReadonlyMap<string, string> = new Map(
  TRANSFORMERS_JS_CATALOG_JSON.map((e): [string, string] | null =>
    e.baseModelId !== undefined ? [e.id, e.baseModelId] : null,
  ).filter((p): p is [string, string] => p !== null),
);

/** The build each catalog model loads, per device kind, by model suffix. */
type DtypePair = NonNullable<CatalogJsonEntry['dtype']>;
const DTYPE_BY_SUFFIX: ReadonlyMap<string, DtypePair> = new Map(
  TRANSFORMERS_JS_CATALOG_JSON.map((e): [string, DtypePair] | null =>
    e.dtype !== undefined ? [e.id.slice('transformers-js/'.length), e.dtype] : null,
  ).filter((p): p is [string, DtypePair] => p !== null),
);

/** The measured speeds of each catalog model, by model suffix. Only rows that state them are here. */
const MEASURED_BY_SUFFIX: ReadonlyMap<string, MeasuredTokensPerSecond> = new Map(
  TRANSFORMERS_JS_CATALOG_JSON.map((e): [string, MeasuredTokensPerSecond] | null =>
    e.measuredTokensPerSecond !== undefined ? [e.id.slice('transformers-js/'.length), e.measuredTokensPerSecond] : null,
  ).filter((p): p is [string, MeasuredTokensPerSecond] => p !== null),
);

/**
 * Pick the ONNX runtime device. This is the ONE function that decides it.
 * `buildTransformersSettings` (the provider settings and the Worker tenant)
 * and `canLoad` (the Worker rule behind availability) both call it.
 *
 * With no GPU the answer is `wasm`. With a GPU, and with a measured speed on
 * BOTH devices for this browser engine, the answer is the faster device. In
 * every other case it is `webgpu`: an unknown engine, an engine with no
 * numbers, a speed for one device only, or a tie.
 *
 * The measured speeds exist only in the catalog JSON.
 transformers.js 3.x removed `'cpu'` as
 * a browser device — only `'wasm'` and `'webgpu'` are valid in-browser.
 * `@browser-ai/transformers-js`'s default `resolveDevice` still returns
 * `'cpu'` when `navigator.gpu` is absent (Android Kiwi, Firefox without
 * WebGPU, etc.), which throws `Unsupported device "cpu"` from session
 * init. We override per-model via the `device` setting; resolveDevice's
 * first branch honors any non-`'auto'` value, short-circuiting the bug.
 *
 * Exported pure for unit testing.
 */
export function pickTransformersDevice(
  hasGPU: boolean,
  measured?: MeasuredTokensPerSecond,
  engine?: BrowserEngine,
): 'webgpu' | 'wasm' {
  if (!hasGPU) return 'wasm';
  const speeds = engine === 'chromium' ? measured?.chromium : engine === 'gecko' ? measured?.gecko : undefined;
  if (speeds?.webgpu !== undefined && speeds.wasm !== undefined && speeds.wasm > speeds.webgpu) return 'wasm';
  return 'webgpu';
}

/** The settings the adapter gives the provider for one model. */
export interface TransformersSettings {
  device: 'webgpu' | 'wasm';
  dtype?: DtypePair['webgpu'];
  worker?: Worker;
}

/**
 * Build the per-call settings object for transformers-js: device
 * derived from `hasGPU`, the browser engine and the row's measured speeds (see
 * `pickTransformersDevice`), the entry's build for that device kind when the
 * catalog names one, optional Worker forwarded from
 * `ctx.workers['transformers-js']`. With no `dtype` none is sent, and
 * transformers.js picks its own default for the device. Exported pure so the
 * routing decision is testable without instantiating the underlying provider.
 */
export function buildTransformersSettings(
  ctx: BuildContext,
  dtype?: DtypePair,
  measured?: MeasuredTokensPerSecond,
): TransformersSettings {
  const device = pickTransformersDevice(ctx.hasGPU, measured, ctx.browserEngine);
  const worker = ctx.workers?.['transformers-js'];
  return {
    device,
    ...(dtype !== undefined && { dtype: dtype[device] }),
    ...(worker !== undefined && { worker }),
  };
}

export type { LoadableModel };

const ENGINE = 'transformers-js';

/** What the adapter reads from `@browser-ai/transformers-js`, the provider package. */
export type TransformersJsPackage = Pick<
  typeof import('@browser-ai/transformers-js'),
  'createTransformersJS' | 'doesBrowserSupportTransformersJS'
>;

/**
 * The importer of an adapter that was given a test model and no importer. The
 * test model does not need the package, but `isSupported` reads it. That read
 * gets a failed import, and from then on a call is refused with
 * `LocalEnginePackageError` before the test model is asked. A test of what the
 * test model does passes an importer that resolves. The real import is in the
 * engine entry `src/engines/transformers-js.ts`, so the core reaches no engine.
 */
const NO_PACKAGE = (): Promise<TransformersJsPackage> =>
  Promise.reject(new Error('local-first-ai: this transformers.js adapter was built with no package importer'));

/**
 * A model as a tenant of the Worker, from its catalog id and the device it loads
 * on. Two builds of one model are two loads, so the device is part of the key.
 * The key is also the key of the adapter's map of model instances.
 */
function tenantOf(id: string, device: TransformersSettings['device']): WorkerTenant {
  return { key: `${device}:${id.slice(ENGINE.length + 1)}`, id };
}

/**
 * The transformers.js adapter, with its own page state: the model instances and
 * the "engine is unusable" mark. The library uses ONE, `transformersJs` of the
 * engine entry `src/engines/transformers-js.ts`.
 * A test passes `createModel` to get a fresh adapter around a fake provider
 * model, or `importer` to get one whose package is absent. Those are the only
 * reasons to call this more than once.
 *
 * ## The package loads when the engine is first needed
 *
 * `@browser-ai/transformers-js` is an optional peer. Nothing here imports it
 * when this module loads. The model the adapter hands out is a `lazyModel`:
 * its first call imports the package, in the call's own turn. When the import
 * fails, that call rejects with `LocalEnginePackageError`, every later call
 * rejects with it at once, and from that call on no entry of this engine
 * reads as available (see `createEnginePackage`). A test that passes
 * `createModel` builds no model from the package. Its probes still read the
 * package (`isSupported`), so it passes an importer too.
 *
 * ## The engine goes unusable after a failed load
 *
 * `@huggingface/transformers` 4.2.0 chains every session creation on one promise
 * that has no catch. After one session fails to start, every
 * later session in the page rejects with the first error, whatever the model, and
 * only after it has downloaded its files. The chain is private, so nothing here
 * can reset it. The provider package reports a failed download and a failed
 * session as the same plain error, so the two cannot be told apart. So ANY load
 * failure that is not an abort marks the engine unusable, and from then on:
 *   - every call on every transformers.js model rejects at once with
 *     `LocalEngineUnusableError` (cause: the first failure) and the provider is
 *     not asked, so nothing is downloaded and failover moves on;
 *   - `isSupported`, `canLoadEntry` and `isEntryAvailable` answer false.
 * The mark is module state, not health: health lives in `sessionStorage`, which
 * survives a reload, and a reload is exactly what clears the broken chain.
 *
 * To see a load failure AS a load failure, the adapter runs the load step itself
 * (`loadFirst`) before the first call on a model. A failure there
 * is a load failure. A failure in `doGenerate`/`doStream` after that is a
 * generation failure and marks nothing. Left to the provider, a load failure
 * inside `doStream` arrives as an `error` part of the stream, not as a rejection.
 *
 * ## A Worker runs one model
 *
 * With a Worker from the caller, the first model whose load starts on it holds it
 * (see `createWorkerOwners`). Every other model reads as not available and its
 * calls reject at once with `LocalWorkerHeldError`, and the provider is not
 * asked. A failed load does not end the hold: it marks the engine unusable, which
 * refuses every model anyway. The hold is for the page: it refuses the other
 * models on every Worker and with none, because availability is asked with no
 * Worker and an attempt must agree with it.
 */
export function createTransformersJsAdapter(
  createModel: (suffix: string, settings: TransformersSettings) => LoadableModel,
  importer?: () => Promise<TransformersJsPackage>,
  loaded?: LoadedModelsRecord,
): LocalAdapter;
export function createTransformersJsAdapter(
  createModel: undefined,
  importer: () => Promise<TransformersJsPackage>,
  loaded?: LoadedModelsRecord,
): LocalAdapter;
export function createTransformersJsAdapter(
  createModel?: (suffix: string, settings: TransformersSettings) => LoadableModel,
  importer: () => Promise<TransformersJsPackage> = NO_PACKAGE,
  loaded: LoadedModelsRecord = createLoadedModelsRecord(),
): LocalAdapter {
  const enginePackage = createEnginePackage(ENGINE, '@browser-ai/transformers-js', importer);

  /** One provider for the adapter, made when the first model is built. */
  let provider: TransformersJSProvider | null = null;

  /**
   * The provider model, built from the package when it is first asked
   * something. Until then it says what the provider model says (`provider` and
   * `supportedUrls` are constants of the provider's model class).
   */
  const importedModel = (suffix: string, settings: TransformersSettings): LoadableModel =>
    lazyModel({ provider: 'transformers-js', modelId: suffix, supportedUrls: {} }, async () => {
      const { createTransformersJS } = await enginePackage.load();
      provider ??= createTransformersJS();
      return provider.languageModel(suffix, settings);
    });
  const modelOf = createModel ?? importedModel;

  /** The first load failure, once there is one. `null` while the engine is usable. */
  let broken: { readonly cause: unknown } | null = null;

  const assertUsable = (): void => {
    if (broken !== null) throw new LocalEngineUnusableError(ENGINE, broken.cause);
  };

  /**
   * One queue for the engine: the calls of ALL its models run one at a time (see
   * `serialModel`). A queue per model is not enough. `ctx.workers['transformers-js']`
   * is one Worker for every model, and the worker handler of the provider package
   * has one stopping criteria and one current model for the Worker, so an abort of
   * a call on one model cut the call that ran on another. Since then a Worker runs
   * one model (see `owners`), and this queue is what puts two first calls in
   * order: the model whose turn comes first takes the Worker, and the other is
   * refused in its own turn. The rule is the same with no Worker, so that there is
   * one rule.
   */
  const queue = createCallQueue();

  /** Which model holds each Worker the caller gave. Nothing is held with no Worker. */
  const owners = createWorkerOwners(ENGINE);

  /**
   * What this engine adds to the load step (`loadFirst`): a call is refused when
   * the package failed its import, while the engine is unusable or while the
   * Worker is held by another model, and a failed load marks the engine.
   *
   * This engine never gives a Worker back (`release`): a load that fails marks
   * the engine, and one that rejects with an abort error of its own leaves the
   * hold. So the hold stays for the page once the load is over, whatever its
   * end (`keep`).
   *
   * The mark follows the load's own failure, not the caller's signal. An abort
   * alone never marks. A load that fails after its caller has left marks all the
   * same. A load that rejects with an abort error of its own marks nothing.
   *
   * A load that starts is written to the record of loaded models, and a load
   * that fails leaves it, as for WebLLM (see `createWebllmAdapter`). The memory
   * gate subtracts a model in the record from the budget of a model that is not
   * loaded.
   */
  const rulesFor = (worker: Worker | undefined, tenant: WorkerTenant): LoadRules => {
    const row = ROW_BY_ID.get(tenant.id);
    // The load of this model instance in the record of loaded models. A failed
    // load removes this load only (see `createLoadedModelsRecord`).
    let load: LoadHandle | undefined;
    return {
      refuse: () => {
        enginePackage.assertImported();
        assertUsable();
        owners.assertFree(tenant);
      },
      claim: () => {
        owners.claim(worker, tenant);
        if (row !== undefined && load === undefined) load = loaded.started(row, worker !== undefined);
      },
      loaded: () => owners.keep(worker, tenant),
      loadFailed: (reason) => {
        owners.keep(worker, tenant);
        load?.failed();
        load = undefined;
        if (!isAbort(reason) && broken === null) broken = { cause: reason };
      },
    };
  };

  /**
   * One model instance per device and model id, for the life of the page.
   *
   * In a browser, `provider.languageModel()` returns a NEW instance on every call,
   * and each instance loads the model for itself. The router asks for a model on
   * every attempt, and the prep loader asks once more, so without this map every
   * call loaded the model again and two calls at once (or prep plus a request)
   * ran two loads of one model. With one instance there is one load.
   *
   * Calls run one at a time across every instance (see `queue`): two calls at
   * once let an abort cut the wrong one.
   *
   * A different Worker replaces the entry, because the Worker is fixed at
   * construction.
   */
  const models = new Map<string, { readonly worker: Worker | undefined; readonly model: LanguageModelV4 }>();

  const modelFor = (suffix: string, ctx: BuildContext): LanguageModelV4 => {
    const settings = buildTransformersSettings(ctx, DTYPE_BY_SUFFIX.get(suffix), MEASURED_BY_SUFFIX.get(suffix));
    const tenant = tenantOf(`${ENGINE}/${suffix}`, settings.device);
    const key = tenant.key;
    const hit = models.get(key);
    if (hit !== undefined && hit.worker === settings.worker) return hit.model;
    const inner = modelOf(suffix, settings);
    // The download fractions of the load go to whoever watches this model
    // (`watchLoadProgress`): the default loader of a preparation does.
    const model: LanguageModelV4 = loadFirst(inner, inner, queue, rulesFor(settings.worker, tenant), (fraction) =>
      reportLoadProgress(model, fraction),
    );
    models.set(key, { worker: settings.worker, model });
    return model;
  };

  /** The device an entry loads on for this snapshot: the same decision `modelFor` takes. */
  const deviceFor = (id: string, av: AvailabilitySnapshot): TransformersSettings['device'] =>
    pickTransformersDevice(
      av.device.hasGPU,
      MEASURED_BY_SUFFIX.get(id.slice(ENGINE.length + 1)),
      av.device.browserEngine,
    );

  /**
   * The one gate behind `canLoadEntry` and `isEntryAvailable`. The Worker rule
   * reads the build the entry loads on this device, as an attempt does.
   */
  const keyFor = (entry: RegistryEntry, av: AvailabilitySnapshot): string =>
    tenantOf(entry.id, deviceFor(entry.id, av)).key;
  const canLoad = (entry: RegistryEntry, av: AvailabilitySnapshot): boolean =>
    broken === null &&
    // A stall limit left the engine with a call that has not ended (`CallQueue.stalled`).
    queue.stalled() === null &&
    !enginePackage.refused() &&
    !owners.blocks(keyFor(entry, av)) &&
    av.transformersJs === true &&
    fitsMemoryBudget(entry, av);

  return {
    id: ENGINE,
    kind: 'local',
    catalog,
    builtIn: false,
    async isSupported(): Promise<boolean> {
      if (broken !== null || enginePackage.refused()) return false;
      if (typeof navigator === 'undefined') return false;
      const mod = await enginePackage.peek();
      // A failed import is not an answer about the browser. The engine needs
      // WebGPU or WebAssembly, and both can be read with no package. So the
      // engine stays a candidate, and its first call reports the package by
      // name (`createEnginePackage`).
      if (mod === null) return getGPU().isOk() || typeof WebAssembly !== 'undefined';
      try {
        return mod.doesBrowserSupportTransformersJS();
      } catch {
        return false;
      }
    },
    async isCached(modelId): Promise<boolean> {
      if (typeof caches === 'undefined') return false;
      // Probe the canonical ONNX repo's URL — what transformers.js
      // writes into the cache. The catalog id IS the repo path
      // (e.g. `transformers-js/onnx-community/Llama-3.2-1B-Instruct-ONNX`
      // → `huggingface.co/onnx-community/Llama-3.2-1B-Instruct-ONNX/…`).
      // The base-model URL (meta-llama/…) is NOT what transformers.js
      // touches; only the ONNX mirror matters for cache state.
      const repoPath = modelId.startsWith('transformers-js/') ? modelId.slice('transformers-js/'.length) : null;
      if (repoPath === null) return false;
      try {
        const cache = await caches.open('transformers-cache');
        const probeUrl = `https://huggingface.co/${repoPath}/resolve/main/config.json`;
        const hit = await cache.match(probeUrl);
        return hit !== undefined;
      } catch {
        return false;
      }
    },
    canLoadEntry: canLoad,
    /**
     * transformers-js has no per-model cache concept at the routing
     * layer (the snapshot's `cachedModels` set is only populated for
     * webllm). So `isEntryAvailable` is `canLoadEntry`.
     */
    isEntryAvailable: canLoad,
    isOff: (entry, av) => broken !== null || enginePackage.refused() || owners.blocksForGood(keyFor(entry, av)),
    baseModelIdFor(catalogId: ModelId): string | null {
      return BASE_MODEL_BY_CATALOG_ID.get(catalogId) ?? null;
    },
    /**
     * Builder closes over the device choice (WebGPU when available,
     * WASM otherwise) and forwards an optional Worker from
     * `ctx.workers['transformers-js']` into `TransformersJSModelSettings`.
     * The settings shape never crosses the adapter boundary — the router
     * just calls `languageModel(suffix, ctx)`. The same suffix and device
     * give the same instance (see `models`).
     */
    createProvider(): LanguageModelBuilder {
      return { languageModel: modelFor };
    },
  };
}
