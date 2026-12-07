import { ADAPTERS } from './adapters';
import { fitsMemoryBudget, fitsMemoryBudgetAtCtx, type LoadedModels } from './memory-budget';
import { type DeviceCapabilities, NO_DEVICE } from './probes/device';
import type { RegistryEntry } from './registry';
import type { ModelId } from './types/branded';

export { fitsMemoryBudget, fitsMemoryBudgetAtCtx };

export interface AvailabilitySnapshot {
  readonly device: DeviceCapabilities;
  /** Canonical model IDs known to be cached locally. */
  readonly cachedModels: ReadonlySet<ModelId>;
  /** Browser exposes the Chrome Built-in Prompt API. Default false. */
  readonly promptApi?: boolean;
  /** Browser supports transformers.js (WebGPU OR WASM). Default false. */
  readonly transformersJs?: boolean;
  /**
   * The local models that the page holds. The memory gate subtracts their peak
   * memory from the budget of a model that is not loaded (`fitsMemoryBudget`).
   * Nothing is subtracted for a model that is already loaded, because refusing
   * it frees no memory.
   * Leave it out: `aiRouter` then reads the page's own record, which the local
   * adapters keep as their loads start and fail. Absent elsewhere means
   * nothing is loaded.
   */
  readonly loadedModels?: LoadedModels;
}

export const NO_AVAILABILITY: AvailabilitySnapshot = {
  device: NO_DEVICE,
  cachedModels: new Set(),
  promptApi: false,
  transformersJs: false,
};

/**
 * Whether the entry would survive a load attempt on this device:
 * provider supported, VRAM fits, RAM fits. Cache state is ignored —
 * an uncached webllm entry that fits VRAM canLoad() = true even
 * though it'd need a download first.
 *
 * Used by the live-model fallback in buildControl: when nothing is
 * immediately available (cached/built-in/cloud), pick the highest
 * quality entry that *could* be loaded rather than silently picking
 * one that would OOM or fail VRAM.
 *
 * Dispatches via the adapter's own `canLoadEntry` method — each local
 * adapter owns its runtime/VRAM/memory gates. Cloud adapters are
 * unconditionally available (handled by the dispatch fallback).
 */
export function canLoad(entry: RegistryEntry, av: AvailabilitySnapshot): boolean {
  const adapter = ADAPTERS.find((a) => a.id === entry.provider);
  if (adapter === undefined) return false;
  if (adapter.kind === 'cloud') return true;
  return adapter.canLoadEntry(entry, av);
}

/**
 * "Available NOW" = the candidate could serve the next request without
 * downloading or other expensive setup. Per-adapter; webllm additionally
 * requires the model to be cached, prompt-api/transformers-js skip that
 * check (no per-model cache concept), cloud is always available.
 *
 * Distinct from eligibility (capability + privacy + costCeiling): this is
 * the "currently usable" gate that runs over already-eligible candidates.
 */
export function isAvailable(entry: RegistryEntry, av: AvailabilitySnapshot): boolean {
  const adapter = ADAPTERS.find((a) => a.id === entry.provider);
  if (adapter === undefined) return false;
  if (adapter.kind === 'cloud') return true;
  return adapter.isEntryAvailable(entry, av);
}
