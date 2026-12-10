import { CLOUD_ADAPTERS } from './adapters';
import { isLocalEngineId } from './adapters/local-catalogs';
import type { LocalAdapter, LocalEngineId, LocalEngines } from './adapters/types';
import { fitsMemoryBudget, fitsMemoryBudgetAtCtx, type LoadedModels } from './memory-budget';
import { type DeviceCapabilities, NO_DEVICE } from './probes/device';
import type { RegistryEntry } from './registry';
import type { ModelId } from './types/branded';

export { fitsMemoryBudget, fitsMemoryBudgetAtCtx };

export interface AvailabilitySnapshot {
  readonly device: DeviceCapabilities;
  /** Canonical model IDs known to be cached locally. */
  readonly cachedModels: ReadonlySet<ModelId>;
  /**
   * The built-in model of the Prompt API serves now: Chrome reports it
   * `available` (`LanguageModel.availability()`). False while it must still
   * download (`downloadable`, `downloading`), when it is `unavailable`, and
   * when the page has no API. Default false. A router reads it once, when it
   * is built.
   */
  readonly promptApi?: boolean;
  /** Browser supports transformers.js (WebGPU OR WASM). Default false. */
  readonly transformersJs?: boolean;
  /**
   * The local models that the page holds. The memory gate subtracts their peak
   * memory from the budget of a model that is not loaded (`fitsMemoryBudget`).
   * Nothing is subtracted for a model that is already loaded, because refusing
   * it frees no memory.
   * Leave it out: `createRouter` then reads the page's own record, which the local
   * adapters keep as their loads start and fail. Absent elsewhere means
   * nothing is loaded.
   */
  readonly loadedModels?: LoadedModels;
  /**
   * The engines that `probeBrowser` asked. `probeBrowser` always sets it, and
   * `createRouter()` refuses a `providers.local` with an engine that is not here:
   * the snapshot then says nothing true about that engine. A snapshot built by
   * hand has none, and then `createRouter()` checks nothing.
   */
  readonly probedEngines?: ReadonlySet<LocalEngineId>;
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
 * Dispatches via the engine's own `canLoadEntry` method — each local
 * engine owns its runtime/VRAM/memory gates. A cloud entry is
 * unconditionally available. A local entry whose engine is not in `local`
 * cannot load, and nor can an entry of a provider this build does not know.
 */
export function canLoad(entry: RegistryEntry, av: AvailabilitySnapshot, local: LocalEngines): boolean {
  const engine = engineOf(entry, local);
  if (engine === 'cloud') return true;
  if (engine === undefined) return false;
  return engine.canLoadEntry(entry, av);
}

/**
 * "Available NOW" = the candidate could serve the next request without
 * downloading or other expensive setup. Per-adapter; webllm additionally
 * requires the model to be cached, prompt-api/transformers-js skip that
 * check (no per-model cache concept), cloud is always available.
 *
 * Distinct from eligibility (capability + privacy + costCeiling): this is
 * the "currently usable" gate that runs over already-eligible candidates.
 * A local entry whose engine is not in `local` is not available.
 */
export function isAvailable(entry: RegistryEntry, av: AvailabilitySnapshot, local: LocalEngines): boolean {
  const engine = engineOf(entry, local);
  if (engine === 'cloud') return true;
  if (engine === undefined) return false;
  return engine.isEntryAvailable(entry, av);
}

/**
 * What serves an entry: `'cloud'` for a cloud provider, the engine in `local`
 * for a local engine, and `undefined` for an engine that is not in `local` or
 * a provider that this build does not know.
 */
function engineOf(entry: RegistryEntry, local: LocalEngines): LocalAdapter | 'cloud' | undefined {
  if (isLocalEngineId(entry.provider)) return local.get(entry.provider);
  return CLOUD_ADAPTERS.some((a) => a.id === entry.provider) ? 'cloud' : undefined;
}
