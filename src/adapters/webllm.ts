import type { LanguageModelV4, LanguageModelV4CallOptions } from '@ai-sdk/provider';
import type { WebLLMProvider, WebLLMSettings } from '@browser-ai/web-llm';
import type { AppConfig } from '@mlc-ai/web-llm';
import type { AvailabilitySnapshot } from '../availability';
import { getGPU } from '../dom-glue';
import { failedFinishError, LocalEngineRuntimeError } from '../errors';
import { createLoadedModelsRecord, fitsMemoryBudget, type LoadedModelsRecord, type LoadHandle } from '../memory-budget';
import type { RegistryEntry } from '../registry';
import type { ModelId } from '../types/branded';
import { LOCAL_CATALOGS, WEBLLM_CATALOG_JSON } from './local-catalogs';
import {
  createCallQueue,
  createEnginePackage,
  createWorkerOwners,
  type LoadableModel,
  lazyModel,
  loadFirst,
  reportLoadProgress,
  type WorkerTenant,
  withCalls,
} from './serial-model';
import type { BuildContext, LanguageModelBuilder, LocalAdapter } from './types';
import { thinksByDefault, withoutThinking } from './webllm-thinking';

/**
 * Per-call settings for webllm. Three potential fields:
 *   - `worker` from `ctx.workers['webllm']` (off-main-thread WebLLM).
 *   - `engineConfig.appConfig` — clone of MLC's prebuiltAppConfig with
 *     the target model's `overrides.context_window_size` set from the
 *     catalog entry's `contextWindow`. MLC reads this at `engine.reload`
 *     to size the KV-cache buffer; without this override every model
 *     uses MLC's compiled default (typically 4096), so a catalog that
 *     advertises 16384 silently truncates at runtime.
 * Returns `undefined` when nothing needs configuring — the wrapper
 * uses its built-in defaults.
 *
 * `model` names the MLC model and carries MLC's prebuilt list. The list is
 * a value of `@mlc-ai/web-llm`, which the adapter imports when the engine is
 * first needed, so the caller hands it in.
 *
 * Exported pure for unit testing.
 */
export function buildWebllmSettings(
  ctx: BuildContext,
  model?: { readonly mlcSuffix: string; readonly prebuilt: AppConfig },
): WebLLMSettings | undefined {
  const worker = ctx.workers?.webllm;
  let appConfig: AppConfig | undefined;
  if (model !== undefined) {
    const contextWindow = CTX_BY_MLC_ID.get(model.mlcSuffix);
    if (contextWindow !== undefined) {
      appConfig = buildAppConfigWithContextOverride(model.prebuilt, model.mlcSuffix, contextWindow);
    }
  }
  if (worker === undefined && appConfig === undefined) return undefined;
  return {
    ...(worker !== undefined && { worker }),
    ...(appConfig !== undefined && { engineConfig: { appConfig } }),
  };
}

/**
 * Clone `prebuiltAppConfig` and override the target MLC model record's
 * `overrides.context_window_size`. Other models in the list pass
 * through unchanged. MLC consumes this AppConfig at engine.reload to
 * size the KV-cache buffer; raising the value past 4096 lets the
 * library route long-context prompts to webllm without silent
 * truncation, paired with the matching `contextWindow` in
 * `webllm-catalog.json`.
 */
function buildAppConfigWithContextOverride(prebuilt: AppConfig, mlcId: string, contextWindow: number): AppConfig {
  const model_list = prebuilt.model_list.map((r) =>
    r.model_id === mlcId ? { ...r, overrides: { ...r.overrides, context_window_size: contextWindow } } : r,
  );
  return { ...prebuilt, model_list };
}

/** The WebLLM rows. They live in the core catalog module (`LOCAL_CATALOGS`). */
const catalog: readonly RegistryEntry[] = LOCAL_CATALOGS.webllm;

/** Catalog id → catalog row, for the record of loaded models. */
const ROW_BY_ID: ReadonlyMap<string, RegistryEntry> = new Map(catalog.map((e) => [e.id, e]));

/**
 * MLC model_id → catalog's declared contextWindow. Used by
 * buildWebllmSettings to override MLC's compiled default at engine
 * load time. Built once at module load.
 */
const CTX_BY_MLC_ID: ReadonlyMap<string, number> = new Map(
  WEBLLM_CATALOG_JSON.map((e): [string, number] => [e.id.slice('webllm/'.length), e.contextWindow]),
);

/**
 * Catalog id → HF base model id, derived from the MLC slug of each
 * catalog row. `baseModelIdFor` reads it. The benchmark pipeline that
 * called `baseModelIdFor` is gone, and only tests call it now.
 */
const BASE_MODEL_BY_CATALOG_ID: ReadonlyMap<string, string> = new Map(
  catalog
    .map((entry): [string, string] | null => {
      const mlcSuffix = entry.id.slice('webllm/'.length);
      const baseId = mlcToBaseModelId(mlcSuffix);
      return baseId === null ? null : [entry.id, baseId];
    })
    .filter((p): p is [string, string] => p !== null),
);

/**
 * Recover the HF base model id from an MLC slug (e.g.
 * `Llama-3.2-1B-Instruct-q4f16_1-MLC` → `meta-llama/Llama-3.2-1B-Instruct`).
 * MLC strips the creator from its model ids. The creator is restored
 * here by the prefix of the model family.
 */
function mlcToBaseModelId(mlcSuffix: string): string | null {
  const stripped = mlcSuffix.replace(/-q\df\d+_\d+-MLC(-\w+)?$/, '');
  if (/^Llama-3/.test(stripped)) return `meta-llama/${stripped}`;
  if (/^Mistral-/.test(stripped) || /^Ministral-/.test(stripped)) return `mistralai/${stripped}`;
  if (/^Qwen2(\.5|-)/.test(stripped) || /^Qwen3(\.5)?-/.test(stripped)) return `Qwen/${stripped}`;
  if (/^Phi-/.test(stripped)) return `microsoft/${stripped}`;
  if (/^gemma-2/.test(stripped) || /^gemma3-/.test(stripped)) return `google/${stripped}`;
  if (/^SmolLM2/.test(stripped)) return `HuggingFaceTB/${stripped}`;
  if (/^OLMo-/.test(stripped)) return `allenai/${stripped}`;
  if (/^Hermes-/.test(stripped)) return `NousResearch/${stripped}`;
  if (/^DeepSeek-R1-Distill/.test(stripped)) return `deepseek-ai/${stripped}`;
  return null;
}

/** The smallest stream there is: one user turn, one token, no signal. */
const CLEARING_CALL: LanguageModelV4CallOptions = {
  prompt: [{ role: 'user', content: [{ type: 'text', text: '.' }] }],
  maxOutputTokens: 1,
};

/**
 * `inner`, with the interrupt flag of its MLC engine cleared after every call
 * that was interrupted.
 *
 * The MLC engine has one interrupt flag. The provider package sets it when the
 * caller's signal aborts. MLC clears it in two places only:
 * at the start of a generation with no stream, and at the start of a stream. But
 * the path with no stream READS the flag before it gets to the place that clears
 * it. It finds the flag set, generates nothing, and returns an empty message with
 * finish reason `abort`, which the provider package reports as finish `other`. So
 * after one aborted or cancelled call, every `doGenerate` returned empty text as
 * a success, until a stream ran (seen in Chrome, see `docs/lanes/load-fallback.md`).
 *
 * MLC has no public call that clears the flag, and every interrupt goes through
 * the one that sets it. The start of a stream is the only thing a caller can
 * reach that clears it. So:
 *
 *   1. After a call whose signal is aborted when the call is over, this runs one
 *      stream of one token with no signal and reads it to its end. That is "the
 *      signal is aborted", not "the answer was cut": with a Worker the interrupt
 *      is a message, and it can land after a generation that ended in full.
 *   2. The clearing stream runs BEFORE the call settles (`doGenerate`) or before
 *      its stream closes (`doStream`). Inside `serialModel` that is before the
 *      turn goes to the next call, so no call can meet the set flag.
 *   3. If a `doGenerate` still comes back interrupted while its own signal is not
 *      aborted, the flag was set (the clearing stream failed, or something else
 *      set it). That result is the engine's refusal and not an answer, so it is
 *      thrown as a `FailedFinishError` after one more try to clear the flag. The
 *      router then fails over. It is never returned, and never retried here.
 *
 * A model that has not loaded has no engine and so no flag. Nothing is cleared
 * then: the clearing stream would start a load that no caller asked for (a load
 * that failed for a caller that has left, for example).
 *
 * Exported for unit testing. It must sit INSIDE `serialModel`, never around it.
 */
export function clearedAfterInterrupt(inner: LoadableModel): LanguageModelV4 {
  const clear = async (): Promise<void> => {
    try {
      if ((await inner.availability()) !== 'available') return;
      // This stream has no timeout, and that adds no new kind of hang. MLC ignores
      // the request signal, so a timeout here could not stop the engine: it could
      // only give the turn to a call that then meets the same engine. And the call
      // this follows already waited on that engine for its own generation, with
      // no timeout either. An engine that has stopped answering hangs that call
      // before this stream begins.
      const { stream } = await inner.doStream(CLEARING_CALL);
      const reader = stream.getReader();
      for (;;) {
        if ((await reader.read()).done) break;
      }
    } catch {
      // Nobody waits for this stream, so its failure has no caller. If the flag
      // is still set, the next `doGenerate` meets rule 3 and throws.
    }
  };
  const clearIfInterrupted = async (signal: AbortSignal | undefined): Promise<void> => {
    if (signal?.aborted === true) await clear();
  };

  return withCalls(inner, {
    doGenerate: async (options) => {
      const signal = options.abortSignal;
      let result: Awaited<ReturnType<LanguageModelV4['doGenerate']>>;
      try {
        result = await inner.doGenerate(options);
      } finally {
        await clearIfInterrupted(signal);
      }
      if (result.finishReason.raw === 'abort' && signal?.aborted !== true) {
        await clear();
        throw failedFinishError('generation', result.finishReason, result);
      }
      return result;
    },
    doStream: async (options) => {
      const signal = options.abortSignal;
      let result: Awaited<ReturnType<LanguageModelV4['doStream']>>;
      try {
        result = await inner.doStream(options);
      } catch (reason) {
        await clearIfInterrupted(signal);
        throw reason;
      }
      return { ...result, stream: thenBeforeEnd(result.stream, () => clearIfInterrupted(signal)) };
    },
  });
}

/**
 * `source`, with `beforeEnd` run after the source has ended or failed and before
 * this stream closes or errors. A reader sees every part at once and the end
 * only when `beforeEnd` has settled. `beforeEnd` must not reject.
 */
function thenBeforeEnd<T>(source: ReadableStream<T>, beforeEnd: () => Promise<void>): ReadableStream<T> {
  const reader = source.getReader();
  return new ReadableStream<T>({
    async pull(controller) {
      try {
        const next = await reader.read();
        if (!next.done) {
          controller.enqueue(next.value);
          return;
        }
      } catch (reason) {
        await beforeEnd();
        controller.error(reason);
        return;
      }
      await beforeEnd();
      controller.close();
    },
    cancel: (reason) => reader.cancel(reason),
  });
}

const ENGINE = 'webllm';

/** What the adapter reads from `@browser-ai/web-llm`, the provider package. */
export type WebllmProviderPackage = Pick<typeof import('@browser-ai/web-llm'), 'createWebLLM'>;

/** What the adapter reads from `@mlc-ai/web-llm`, the engine package. */
export type MlcPackage = Pick<typeof import('@mlc-ai/web-llm'), 'prebuiltAppConfig' | 'hasModelInCache'>;

/**
 * How the adapter gets its two packages. Both are optional peers of this
 * library. The engine entry `src/engines/webllm.ts` passes the real `import()`
 * of each: this file names neither package, so the core reaches no engine. A
 * test passes its own, for a package that is absent.
 */
export interface WebllmPackages {
  readonly provider: () => Promise<WebllmProviderPackage>;
  readonly mlc: () => Promise<MlcPackage>;
}

/**
 * The packages of an adapter that was given a test model and no packages. The
 * test model does not need them, but `isCached` reads the MLC package. That
 * read gets a failed import, and from then on a call is refused with
 * `LocalEnginePackageError` before the test model is asked. A test of what the
 * test model does passes packages that resolve.
 */
const NO_PACKAGES: WebllmPackages = {
  provider: () => Promise.reject(new Error('local-first-ai: this WebLLM adapter was built with no package importer')),
  mlc: () => Promise.reject(new Error('local-first-ai: this WebLLM adapter was built with no package importer')),
};

/**
 * The runtime function that a failed WebLLM load names as missing
 * (`Cannot find global function runtime.<name>`), read from the error and its
 * causes. `null` for any other failure.
 */
export function missingRuntimeFunction(reason: unknown): string | null {
  let at: unknown = reason;
  for (let depth = 0; depth < 5 && at instanceof Error; depth++) {
    const found = /Cannot find global function (runtime\.\w+)/.exec(at.message);
    if (found?.[1] !== undefined) return found[1];
    at = at.cause;
  }
  return null;
}

/**
 * The WebLLM adapter, with its own page state: the model instances, the call
 * queue and the Worker holds. The library uses ONE, `webllm` of the engine entry
 * `src/engines/webllm.ts`. A test passes `createModel` to get a fresh adapter
 * around a fake provider model, or `packages` to get one whose packages are
 * absent. Those are the only reasons to call this more than once.
 *
 * ## The packages load when the engine is first needed
 *
 * `@browser-ai/web-llm` and `@mlc-ai/web-llm` are optional peers. Nothing here
 * imports them when this module loads. The model the adapter hands out is a
 * `lazyModel`: its first call imports both, in the call's own turn. When an
 * import fails, that call rejects with `LocalEnginePackageError`, every later
 * call rejects with it at once, and from that call on no entry of this engine
 * reads as available (see `createEnginePackage`). A test that passes
 * `createModel` builds no model from the packages. Its probes still read the
 * MLC package (`isCached`), so it passes packages too.
 *
 * ## A runtime older than the model library
 *
 * A load that fails with `Cannot find global function runtime.<name>` ran a
 * model library on a WebLLM runtime that lacks a function the library needs.
 * That call rejects with `LocalEngineRuntimeError`, and from then on the
 * engine refuses every call and no entry of it reads as available, as after a
 * failed import. Every model of the engine would fail the same way.
 *
 * ## The load step
 *
 * The adapter runs the load step itself (`loadFirst`) before the first call on a
 * model, inside the call's turn, with a Worker and with none. The provider runs
 * the same load inside its own first call, but there a caller that aborted during
 * the load still got a full generation: MLC ignores a signal that aborted before
 * the generation began.
 *
 * ## A Worker runs one model
 *
 * With a Worker from the caller (`ctx.workers.webllm`), the first model whose load
 * starts on it holds it (see `createWorkerOwners`). Every other model reads as
 * not available and its calls reject at once with `LocalWorkerHeldError`, and the
 * provider is not asked. A failed load ends the hold: the engine can still be
 * used, so another model may take the Worker. The hold is for the page: it
 * refuses the other models on every Worker and with none, because availability
 * is asked with no Worker and an attempt must agree with it.
 *
 * ## The record of loaded models
 *
 * A load is written to `loaded` when its load step starts, and removed when
 * that load fails. With no Worker each model has an engine of its own, and
 * nothing unloads it, so it stays in the page beside the next one. The memory
 * gate subtracts it from the budget of a model that is not loaded
 * (`fitsMemoryBudget`).
 * The engine entry passes the page's record (`PAGE_LOADED_MODELS`). An adapter
 * made here for a test gets a record of its own unless it passes one.
 */
export function createWebllmAdapter(
  createModel: (suffix: string, ctx: BuildContext) => LoadableModel,
  packages?: WebllmPackages,
  loaded?: LoadedModelsRecord,
): LocalAdapter;
export function createWebllmAdapter(
  createModel: undefined,
  packages: WebllmPackages,
  loaded?: LoadedModelsRecord,
): LocalAdapter;
export function createWebllmAdapter(
  createModel?: (suffix: string, ctx: BuildContext) => LoadableModel,
  packages: WebllmPackages = NO_PACKAGES,
  loaded: LoadedModelsRecord = createLoadedModelsRecord(),
): LocalAdapter {
  const providerPackage = createEnginePackage(ENGINE, '@browser-ai/web-llm', packages.provider);
  const mlcPackage = createEnginePackage(ENGINE, '@mlc-ai/web-llm', packages.mlc);

  /** MLC model id → the model library that MLC's list of the installed package names for it. */
  const modelLibraries = new Map<string, string>();

  /**
   * Set when a load failed because the WebLLM runtime lacks a function that
   * the model library needs. Every model of the engine would fail the same
   * way, so from then on the engine refuses every call and loads nothing.
   */
  let runtimeBroken: LocalEngineRuntimeError | null = null;

  /** One provider for the adapter, made when the first model is built. */
  let provider: WebLLMProvider | null = null;

  /**
   * The provider model, built from the two packages when it is first asked
   * something. Until then it says what the provider model says (`provider` and
   * `supportedUrls` are constants of the provider's model class).
   */
  const importedModel = (suffix: string, ctx: BuildContext): LoadableModel =>
    lazyModel({ provider: 'web-llm', modelId: suffix, supportedUrls: {} }, async () => {
      // The engine package first. The provider package imports it too, so in
      // an install that lacks only the engine package both imports fail, and
      // the error must name the one that is absent.
      const { prebuiltAppConfig } = await mlcPackage.load();
      const lib = prebuiltAppConfig.model_list.find((r) => r.model_id === suffix)?.model_lib;
      if (lib !== undefined) modelLibraries.set(suffix, lib);
      const { createWebLLM } = await providerPackage.load();
      provider ??= createWebLLM();
      const settings = buildWebllmSettings(ctx, { mlcSuffix: suffix, prebuilt: prebuiltAppConfig });
      return settings === undefined ? provider.languageModel(suffix) : provider.languageModel(suffix, settings);
    });
  const modelOf = createModel ?? importedModel;

  /** Throws when a package of the engine is known to have failed its import. */
  const assertPackages = (): void => {
    providerPackage.assertImported();
    mlcPackage.assertImported();
  };
  const engineRefused = (): boolean => providerPackage.refused() || mlcPackage.refused() || runtimeBroken !== null;
  /**
   * One model instance per MLC model id, for the life of the page.
   * `provider.languageModel()` returns a new instance on every call, and each
   * instance creates and loads its own MLC engine. The router asks for a model on
   * every attempt and the prep loader asks once more, so one shared instance is
   * what lets a request use the engine that prep loaded. A different Worker
   * replaces the entry, because the Worker is fixed at construction.
   *
   * Calls run one at a time across every instance (see `queue`).
   */
  const models = new Map<string, { readonly worker: Worker | undefined; readonly model: LanguageModelV4 }>();

  /**
   * One queue for the engine: the calls of ALL its models run one at a time (see
   * `serialModel`). MLC has one interrupt flag per engine, so with two calls at once
   * an abort of one call cut the other. With a Worker, `ctx.workers.webllm` is one
   * Worker for every model and the worker handler of `@mlc-ai/web-llm` owns ONE
   * engine. That Worker runs one model (see `owners`), and this queue is what
   * puts two first calls in order: the model whose turn comes first takes the
   * Worker, and the other is refused in its own turn. With no Worker each instance
   * has an engine of its own and a queue per model would do. The rule is the same
   * there, so that there is one rule, as for transformers.js.
   */
  const queue = createCallQueue();

  /** Which model holds each Worker the caller gave. Nothing is held with no Worker. */
  const owners = createWorkerOwners(ENGINE);

  const modelFor = (suffix: string, ctx: BuildContext): LanguageModelV4 => {
    const worker = ctx.workers?.webllm;
    const hit = models.get(suffix);
    if (hit !== undefined && hit.worker === worker) return hit.model;
    const inner = modelOf(suffix, ctx);
    const cleared = clearedAfterInterrupt(inner);
    // A model that thinks by default answers with no thoughts in its text.
    const calls = thinksByDefault(suffix) ? withoutThinking(cleared) : cleared;
    const id = `${ENGINE}/${suffix}`;
    // One build per model, so the catalog id is the key. `canLoad` reads the same key.
    const tenant: WorkerTenant = { key: id, id };
    const row = ROW_BY_ID.get(id);
    // The load of THIS build in the record of loaded models. A failed load
    // removes this load only: another build of the same id, for another Worker,
    // can still hold its engine in the page.
    let load: LoadHandle | undefined;
    // What this engine adds to the load step: a call is refused when a package
    // of the engine failed its import or while the Worker is held by another
    // model, and a failed load gives the Worker back. A load that succeeds keeps
    // the Worker for the page. A load that starts is
    // written to the record of loaded models, and a load that fails leaves it.
    // The download fractions of the load go to whoever watches this model
    // (`watchLoadProgress`): the default loader of a preparation does.
    const model: LanguageModelV4 = loadFirst(
      inner,
      calls,
      queue,
      {
        refuse: () => {
          assertPackages();
          if (runtimeBroken !== null) throw runtimeBroken;
          owners.assertFree(tenant);
        },
        claim: () => {
          owners.claim(worker, tenant);
          if (row !== undefined && load === undefined) load = loaded.started(row, worker !== undefined);
        },
        loaded: () => owners.keep(worker, tenant),
        loadFailed: () => {
          owners.release(worker, tenant);
          load?.failed();
          load = undefined;
        },
        explain: (reason) => {
          const missing = missingRuntimeFunction(reason);
          if (missing === null) return null;
          runtimeBroken ??= new LocalEngineRuntimeError(ENGINE, missing, modelLibraries.get(suffix), reason);
          return runtimeBroken;
        },
      },
      (fraction) => reportLoadProgress(model, fraction),
      // The stream of the provider drops the usage and the finish reason of
      // the engine. Its `doGenerate` keeps both, so `doGenerate` stays on it.
      { generateOn: 'provider' },
    );
    models.set(suffix, { worker, model });
    return model;
  };

  const canLoad = (entry: RegistryEntry, av: AvailabilitySnapshot): boolean => {
    if (engineRefused() || owners.blocks(entry.id)) return false;
    // A stall limit left the engine with a call that has not ended (`CallQueue.stalled`).
    if (queue.stalled() !== null) return false;
    if (!av.device.hasGPU) return false;
    // An adapter below the limits of the WebLLM runtime cannot start it for any model.
    if (av.device.webllmGpuBlocked !== undefined) return false;
    if (entry.vramMB !== null && av.device.gpuMaxBuffer < entry.vramMB * 1024 * 1024) return false;
    return fitsMemoryBudget(entry, av);
  };

  return {
    id: ENGINE,
    kind: 'local',
    catalog,
    builtIn: false,
    isSupported: () => !engineRefused() && getGPU().isOk(),
    async isCached(modelId): Promise<boolean> {
      if (typeof indexedDB === 'undefined') return false;
      // With no engine package nothing of this engine is in the cache. The
      // import is not tried again for the next model (`createEnginePackage`).
      const mod = await mlcPackage.peek();
      if (mod === null) return false;
      try {
        const suffix = modelId.includes('/') ? modelId.slice(modelId.indexOf('/') + 1) : modelId;
        return await mod.hasModelInCache(suffix);
      } catch {
        return false;
      }
    },
    canLoadEntry: canLoad,
    isEntryAvailable: (entry, av) => canLoad(entry, av) && av.cachedModels.has(entry.id),
    isOff: (entry) => engineRefused() || owners.blocksForGood(entry.id),
    baseModelIdFor(catalogId: ModelId): string | null {
      return BASE_MODEL_BY_CATALOG_ID.get(catalogId) ?? null;
    },
    /**
     * Builder forwards `WebLLMSettings.worker` from `ctx.workers['webllm']`
     * when supplied. MLC's WebLLM engine runs in the Worker, keeping the
     * main thread free during heavy WebGPU shader compilation stalls.
     * No device override needed — webllm is WebGPU-only and fails fast
     * on unsupported hardware via `canLoad`'s `hasGPU` gate. Each adapter
     * requires its own Worker built from its own handler; the
     * transformers-js worker won't satisfy webllm. The same suffix and
     * Worker give the same instance (see `models`).
     */
    createProvider(): LanguageModelBuilder {
      return { languageModel: modelFor };
    },
  };
}
