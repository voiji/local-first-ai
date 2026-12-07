import type { DeviceCapabilities } from './probes/device';
import type { RegistryEntry } from './registry';
import type { ModelId, ProviderName } from './types/branded';

/**
 * Memory-budget gates extracted out of availability.ts so adapter
 * files can use them without forming a runtime cycle (availability.ts
 * imports ADAPTERS, which loads each adapter file; adapters need
 * fitsMemoryBudget to implement per-engine canLoadEntry).
 */

/**
 * Last-resort fallback when av.device.memoryGB is missing entirely.
 * probeDevice fills memoryGB via navigator.deviceMemory when exposed,
 * else from a UA-class heuristic (4GB mobile/iPad, 8GB desktop). This
 * default only kicks in when a consumer constructs an AvailabilitySnapshot
 * by hand without setting memoryGB.
 */
const FALLBACK_DEVICE_MEMORY_GB = 4;
/** Reserve half of system RAM for the browser, JS engine, other tabs. */
const MEMORY_HEADROOM = 0.5;

/**
 * Routing-time baseline context window for peakMemoryMB derivation.
 * `scripts/local-memory-rule.ts` imports it: the peakMemoryMB of every
 * catalog entry assumes this many tokens of context.
 * Per-call gating extends from this baseline using kvBytesPerCtxToken.
 */
export const BASELINE_CTX_TOKENS = 4096;

/**
 * A local model whose load has started and has not failed. The gate subtracts
 * its peak memory from the budget of a model that is not loaded, because it
 * stays in the page while that model loads. Nothing is subtracted for a model
 * that is already loaded, from this one or from any other loaded model:
 * refusing a loaded model frees no memory.
 */
export interface LoadedModel {
  /** The local engine that holds it (`RegistryEntry.provider`). */
  readonly engine: ProviderName;
  /** Its `peakMemoryMB` from the catalog. */
  readonly peakMemoryMB: number;
  /**
   * True when it loaded on a Worker of the caller. A Worker runs one model
   * (`createWorkerOwners`): another model of the same engine is refused while
   * it holds the Worker, and would replace it on that Worker if the hold were
   * lifted (board row ai-router-16b). So it never counts against a model of its
   * own engine. It counts against a model of another engine.
   */
  readonly onWorker: boolean;
}

/**
 * The models that the page holds, by catalog id. One entry per model, however
 * many loads hold it: the gate counts a model once against the others.
 */
export type LoadedModels = ReadonlyMap<ModelId, LoadedModel>;

/** One load in the record of loaded models. `failed` removes this load and no other. */
export interface LoadHandle {
  failed(): void;
}

/**
 * The record of loaded models that one local adapter writes and the memory
 * gate reads (`view`). Page state, like the adapter that writes it.
 */
export interface LoadedModelsRecord {
  readonly view: LoadedModels;
  /**
   * A load of `entry` starts. Call it when the load step starts, not when it
   * ends: a load in progress takes its memory too. Call `failed` on the handle
   * when that load fails. An entry with no `peakMemoryMB` is not recorded,
   * because nothing known can be subtracted, and gets no handle.
   */
  started(entry: RegistryEntry, onWorker: boolean): LoadHandle | undefined;
}

/**
 * The record is kept per LOAD, not per catalog id, because one catalog id can
 * have two live loads. A WebLLM model built for one Worker is replaced by a
 * build for another Worker (`modelFor` in `webllm.ts`), and the engine of the
 * first build stays in memory. If the second load fails, only that load leaves
 * the record: the first model is still in the page and still counts.
 *
 * `view` has one entry per catalog id while any load of it lives. It is on a
 * Worker only when every live load of it is: a load with no Worker stays in the
 * page whatever a Worker does.
 */
export function createLoadedModelsRecord(): LoadedModelsRecord {
  const view = new Map<ModelId, LoadedModel>();
  const loads = new Map<ModelId, Set<LoadedModel>>();
  const update = (id: ModelId): void => {
    const live = loads.get(id);
    if (live === undefined || live.size === 0) {
      loads.delete(id);
      view.delete(id);
      return;
    }
    const [first] = live;
    if (first === undefined) return;
    view.set(id, { ...first, onWorker: [...live].every((load) => load.onWorker) });
  };
  return {
    view,
    started(entry, onWorker) {
      if (entry.peakMemoryMB === undefined) return undefined;
      // A fresh object per load: its identity is the key of this load.
      const load: LoadedModel = { engine: entry.provider, peakMemoryMB: entry.peakMemoryMB, onWorker };
      const live = loads.get(entry.id) ?? new Set<LoadedModel>();
      live.add(load);
      loads.set(entry.id, live);
      update(entry.id);
      return {
        failed() {
          loads.get(entry.id)?.delete(load);
          update(entry.id);
        },
      };
    },
  };
}

/**
 * The one record of the page. `webllmAdapter` and `transformersJsAdapter` write
 * it, and `aiRouter` hands its view to the gate (`AvailabilitySnapshot.loadedModels`).
 * An adapter that a test makes with `createWebllmAdapter` or
 * `createTransformersJsAdapter` gets a record of its own.
 */
export const PAGE_LOADED_MODELS: LoadedModelsRecord = createLoadedModelsRecord();

/** Subset of AvailabilitySnapshot relevant to the memory gate. */
interface MemoryAvailability {
  readonly device: DeviceCapabilities;
  readonly loadedModels?: LoadedModels;
}

/**
 * The peak memory, in MB, of the models that stay in the page while `entry`
 * loads.
 *
 * - A model that is in the record itself is held already: refusing it frees no
 *   memory. So nothing is subtracted for it, and it keeps passing its own gate
 *   and keeps serving. Two loaded models never shut each other out.
 * - Every engine counts against every other. The budget is one number for the
 *   tab (`tabBudgetMB`, else half of the system memory), and the weights of
 *   both engines take memory of the same device: on a machine with unified
 *   memory, GPU buffers and the WebAssembly heap are both system memory.
 * - A model that holds a Worker does not count against a model of its own
 *   engine (see `LoadedModel.onWorker`).
 */
function heldByOthersMB(entry: RegistryEntry, av: MemoryAvailability): number {
  if (av.loadedModels?.has(entry.id) === true) return 0;
  let held = 0;
  for (const [, model] of av.loadedModels ?? []) {
    if (model.onWorker && model.engine === entry.provider) continue;
    held += model.peakMemoryMB;
  }
  return held;
}

/**
 * Whether the entry's declared peak memory fits the device budget.
 * Returns true when the entry has no peakMemoryMB declared.
 *
 * Baseline gate: uses peakMemoryMB as-is (catalog derives this for a
 * routing-time effective context of 4096 tokens). For per-call gating
 * with the actual requested context, use fitsMemoryBudgetAtCtx.
 *
 * Budget priority: device.tabBudgetMB (set by probeDevice with browser-
 * specific caps like Safari's tab reaper threshold) takes precedence
 * over the system-RAM heuristic. The heuristic only kicks in when a
 * consumer constructs an AvailabilitySnapshot by hand without it.
 *
 * The peak memory of the OTHER models that the page holds
 * (`av.loadedModels`) is subtracted from the budget first (see
 * `heldByOthersMB`). With nothing loaded the gate is the same as before.
 */
export function fitsMemoryBudget(entry: RegistryEntry, av: MemoryAvailability): boolean {
  return fitsMemoryBudgetAtCtx(entry, av, BASELINE_CTX_TOKENS);
}

/**
 * Context-aware peak-memory gate. Adjusts the catalog's baseline
 * peakMemoryMB by the KV-cache delta between the requested context
 * and the baseline (4096 tokens). For requests at or below baseline
 * the result is identical to fitsMemoryBudget — the gate only
 * tightens for larger contexts. Skipped (returns baseline behavior)
 * when kvBytesPerCtxToken is absent.
 *
 * Known gap: webllm entries lack kvBytesPerCtxToken because MLC's
 * prebuiltAppConfig doesn't expose architecture fields (num_layers,
 * num_kv_heads, head_dim). webllm routes under baseline-only gating —
 * a long-context request that would OOM on webllm is undetected here.
 * Closing the gap requires each MLC model's HF config.json, which
 * the catalog check reads and the catalog does not hold.
 */
export function fitsMemoryBudgetAtCtx(entry: RegistryEntry, av: MemoryAvailability, ctxTokens: number): boolean {
  if (entry.peakMemoryMB === undefined) return true;
  // Conservative long-context demotion. Entries that declare a peak
  // memory budget but lack kvBytesPerCtxToken (notably webllm — MLC's
  // prebuilt config doesn't expose architecture fields) can't be
  // gated context-aware. For requests above 2× the routing baseline
  // the silent OOM risk outweighs keeping the entry in the pool;
  // drop it and let the router fall back to cloud. Threshold chosen
  // to preserve normal short-prompt routing while catching the
  // 32k-context bullets called out in the architecture review.
  if (entry.kvBytesPerCtxToken === undefined && ctxTokens > BASELINE_CTX_TOKENS * 2) {
    return false;
  }
  let adjustedPeak = entry.peakMemoryMB;
  if (entry.kvBytesPerCtxToken !== undefined && ctxTokens > BASELINE_CTX_TOKENS) {
    const extraBytes = entry.kvBytesPerCtxToken * (ctxTokens - BASELINE_CTX_TOKENS);
    adjustedPeak += extraBytes / 1024 / 1024;
  }
  const held = heldByOthersMB(entry, av);
  if (av.device.tabBudgetMB !== undefined) return adjustedPeak <= av.device.tabBudgetMB - held;
  const memoryGB = av.device.memoryGB ?? FALLBACK_DEVICE_MEMORY_GB;
  const budgetMB = memoryGB * 1024 * MEMORY_HEADROOM;
  return adjustedPeak <= budgetMB - held;
}
