import type { LanguageModelV4, LanguageModelV4CallOptions } from '@ai-sdk/provider';
import { createWebLLM, type WebLLMProvider, type WebLLMSettings } from '@browser-ai/web-llm';
import { type AppConfig, prebuiltAppConfig } from '@mlc-ai/web-llm';
import * as v from 'valibot';
import type { AvailabilitySnapshot } from '../availability';
import { getGPU } from '../dom-glue';
import { failedFinishError } from '../errors';
import { fitsMemoryBudget } from '../memory-budget';
import type { RegistryEntry } from '../registry';
import type { ModelId } from '../types/branded';
import { CatalogJsonSchema, toRegistryEntry } from './catalog';
import {
  createCallQueue,
  createWorkerOwners,
  type LoadableModel,
  serialModel,
  type WorkerTenant,
  withCalls,
} from './serial-model';
import type { BuildContext, LanguageModelBuilder, LocalAdapter } from './types';
import catalogJson from './webllm-catalog.json';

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
 * Exported pure for unit testing.
 */
export function buildWebllmSettings(ctx: BuildContext, mlcSuffix?: string): WebLLMSettings | undefined {
  const worker = ctx.workers?.webllm;
  let appConfig: AppConfig | undefined;
  if (mlcSuffix !== undefined) {
    const contextWindow = CTX_BY_MLC_ID.get(mlcSuffix);
    if (contextWindow !== undefined) appConfig = buildAppConfigWithContextOverride(mlcSuffix, contextWindow);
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
function buildAppConfigWithContextOverride(mlcId: string, contextWindow: number): AppConfig {
  const model_list = prebuiltAppConfig.model_list.map((r) =>
    r.model_id === mlcId ? { ...r, overrides: { ...r.overrides, context_window_size: contextWindow } } : r,
  );
  return { ...prebuiltAppConfig, model_list };
}

/**
 * Catalog auto-curated from MLC's `prebuiltAppConfig` via
 * scripts/refresh-local-catalogs.ts. Top-1 model per VRAM tier,
 * filtered to instruction-tuned q4f16_1 variants with HF / AA
 * benchmark coverage. No hand-typed quality numbers, no hand-typed
 * entry selection.
 *
 * Refresh: `bun run scripts/refresh-local-catalogs.ts`
 */
const parsedCatalog = v.parse(CatalogJsonSchema, catalogJson);
const catalog: readonly RegistryEntry[] = parsedCatalog.map((e) => toRegistryEntry(e, 'webllm'));

/**
 * MLC model_id → catalog's declared contextWindow. Used by
 * buildWebllmSettings to override MLC's compiled default at engine
 * load time. Built once at module load.
 */
const CTX_BY_MLC_ID: ReadonlyMap<string, number> = new Map(
  parsedCatalog.map((e): [string, number] => [e.id.slice('webllm/'.length), e.contextWindow]),
);

/**
 * Catalog id → HF base model id for benchmark lookup. Derived from
 * the catalog json (same MLC slug → HF base id convention used by the
 * generator). Used by refresh-benchmarks.ts to know which base models
 * to fetch.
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
 * Mirrors the NAMING_MAP in scripts/refresh-local-catalogs.ts —
 * kept in sync so that catalog discovery and adapter lookup share
 * one mapping convention.
 */
function mlcToBaseModelId(mlcSuffix: string): string | null {
  const stripped = mlcSuffix.replace(/-q\df\d+_\d+-MLC(-\w+)?$/, '');
  if (/^Llama-3/.test(stripped)) return `meta-llama/${stripped}`;
  if (/^Mistral-/.test(stripped) || /^Ministral-/.test(stripped)) return `mistralai/${stripped}`;
  if (/^Qwen2(\.5|-)/.test(stripped) || /^Qwen3-/.test(stripped)) return `Qwen/${stripped}`;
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

let cached: WebLLMProvider | null = null;

function getProvider(): WebLLMProvider {
  if (cached) return cached;
  cached = createWebLLM();
  return cached;
}

const ENGINE = 'webllm';

/**
 * The WebLLM adapter, with its own page state: the model instances, the call
 * queue and the Worker holds. The library uses ONE, `webllmAdapter`. A test
 * passes `createModel` to get a fresh adapter around a fake provider model; that
 * is the only reason to call this more than once.
 *
 * ## A Worker runs one model
 *
 * With a Worker from the caller (`ctx.workers.webllm`), the first model whose load
 * starts on it holds it (see `createWorkerOwners`). Every other model reads as
 * not available and its calls reject at once with `LocalWorkerHeldError`, and the
 * provider is not asked. To know when a load starts and whether it failed, the
 * adapter runs the load step itself (`createSessionWithProgress`) before the
 * first call on a model, inside the call's turn. A failed load ends the hold: the
 * engine can still be used, so another model may take the Worker. With no Worker
 * none of this runs: the provider loads inside the call, as it always did.
 */
export function createWebllmAdapter(
  createModel: (suffix: string, settings: WebLLMSettings | undefined) => LoadableModel = (suffix, settings) =>
    settings === undefined ? getProvider().languageModel(suffix) : getProvider().languageModel(suffix, settings),
): LocalAdapter {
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
   * engine. That Worker runs one model (see `onWorker`), and this queue is what
   * puts two first calls in order: the model whose turn comes first takes the
   * Worker, and the other is refused in its own turn. With no Worker each instance
   * has an engine of its own and a queue per model would do. The rule is the same
   * there, so that there is one rule, as for transformers.js.
   */
  const queue = createCallQueue();

  /** Which model holds each Worker the caller gave. Nothing is held with no Worker. */
  const owners = createWorkerOwners(ENGINE);

  /**
   * `calls`, on a Worker: each call first takes the Worker for its model and
   * loads the model if it has not loaded. Runs inside the call's turn, so two
   * models never start two loads on one Worker.
   */
  const onWorker = (
    inner: LoadableModel,
    calls: LanguageModelV4,
    worker: Worker,
    tenant: WorkerTenant,
  ): LanguageModelV4 => {
    const held = async (): Promise<void> => {
      owners.claim(worker, tenant);
      if ((await inner.availability()) === 'available') return;
      try {
        await inner.createSessionWithProgress();
      } catch (err) {
        owners.release(worker, tenant);
        throw err;
      }
    };
    const queued = serialModel(
      withCalls(calls, {
        doGenerate: async (options) => {
          await held();
          return calls.doGenerate(options);
        },
        doStream: async (options) => {
          await held();
          return calls.doStream(options);
        },
      }),
      queue,
    );
    // Checked on arrival too, so a call does not wait its turn to learn that its
    // Worker is held by another model.
    return withCalls(queued, {
      doGenerate: async (options) => {
        owners.assertFree(worker, tenant);
        return queued.doGenerate(options);
      },
      doStream: async (options) => {
        owners.assertFree(worker, tenant);
        return queued.doStream(options);
      },
    });
  };

  const modelFor = (suffix: string, ctx: BuildContext): LanguageModelV4 => {
    const worker = ctx.workers?.webllm;
    const hit = models.get(suffix);
    if (hit !== undefined && hit.worker === worker) return hit.model;
    const inner = createModel(suffix, buildWebllmSettings(ctx, suffix));
    const calls = clearedAfterInterrupt(inner);
    const id = `${ENGINE}/${suffix}`;
    const model = worker === undefined ? serialModel(calls, queue) : onWorker(inner, calls, worker, { key: id, id });
    models.set(suffix, { worker, model });
    return model;
  };

  const canLoad = (entry: RegistryEntry, av: AvailabilitySnapshot): boolean => {
    if (owners.blocks(entry.id)) return false;
    if (!av.device.hasGPU) return false;
    if (entry.vramMB !== null && av.device.gpuMaxBuffer < entry.vramMB * 1024 * 1024) return false;
    return fitsMemoryBudget(entry, av);
  };

  return {
    id: ENGINE,
    kind: 'local',
    catalog,
    builtIn: false,
    isSupported: () => getGPU().isOk(),
    async isCached(modelId): Promise<boolean> {
      if (typeof indexedDB === 'undefined') return false;
      try {
        const mod = await import('@mlc-ai/web-llm');
        const suffix = modelId.includes('/') ? modelId.slice(modelId.indexOf('/') + 1) : modelId;
        return await mod.hasModelInCache(suffix);
      } catch {
        return false;
      }
    },
    canLoadEntry: canLoad,
    isEntryAvailable: (entry, av) => canLoad(entry, av) && av.cachedModels.has(entry.id),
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

export const webllmAdapter: LocalAdapter = createWebllmAdapter();
