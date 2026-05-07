import { type DeviceCapabilities, NO_DEVICE } from './probes/device';
import type { RegistryEntry } from './registry';
import type { ModelId } from './types/branded';

export interface AvailabilitySnapshot {
  readonly device: DeviceCapabilities;
  /** Canonical model IDs known to be cached locally. */
  readonly cachedModels: ReadonlySet<ModelId>;
  /** Browser exposes the Chrome Built-in Prompt API. Default false. */
  readonly promptApi?: boolean;
  /** Browser supports transformers.js (WebGPU OR WASM). Default false. */
  readonly transformersJs?: boolean;
}

export const NO_AVAILABILITY: AvailabilitySnapshot = {
  device: NO_DEVICE,
  cachedModels: new Set(),
  promptApi: false,
  transformersJs: false,
};

/**
 * Conservative fallback when navigator.deviceMemory isn't exposed
 * (Safari, Firefox). Treat the device as a typical 4GB browser —
 * enough for ~700MB ONNX models, not enough for 1.5GB+ ones. Picked
 * to keep transformers-js Qwen3-0.6B available on Safari while
 * keeping the heavier Llama-3.2-1B and Qwen2.5-1.5B out.
 */
const FALLBACK_DEVICE_MEMORY_GB = 4;
/** Reserve half of system RAM for the browser, JS engine, other tabs. */
const MEMORY_HEADROOM = 0.5;

/**
 * "Available NOW" = the candidate could serve the next request without
 * downloading or other expensive setup.
 *   - Cloud entries are always available (eligibility happens elsewhere).
 *   - WebLLM entries require GPU presence, sufficient VRAM, and a cache
 *     hit on the canonical model id.
 *   - transformers-js entries require browser support and (when the
 *     entry declares peakMemoryMB) enough RAM to load it without OOMing
 *     ONNX runtime web.
 *
 * Distinct from eligibility (capability + privacy + ambition): this is
 * the "currently usable" gate that runs over already-eligible candidates.
 */
export function isAvailable(entry: RegistryEntry, av: AvailabilitySnapshot): boolean {
  if (entry.provider === 'prompt-api') return av.promptApi === true;
  if (entry.provider === 'transformers-js') {
    if (av.transformersJs !== true) return false;
    return fitsMemoryBudget(entry, av);
  }
  if (entry.provider !== 'webllm') return true;
  if (!av.device.hasGPU) return false;
  if (entry.vramMB !== null) {
    const requiredBytes = entry.vramMB * 1024 * 1024;
    if (av.device.gpuMaxBuffer < requiredBytes) return false;
  }
  return av.cachedModels.has(entry.id);
}

/**
 * Whether the entry's declared peak memory fits the device budget.
 * Returns true when the entry has no peakMemoryMB declared. Exported
 * so prep-target selection (pickPrepTarget in src/index.ts) can apply
 * the same gate uncached entries face during live serving.
 */
export function fitsMemoryBudget(entry: RegistryEntry, av: AvailabilitySnapshot): boolean {
  if (entry.peakMemoryMB === undefined) return true;
  const memoryGB = av.device.memoryGB ?? FALLBACK_DEVICE_MEMORY_GB;
  const budgetMB = memoryGB * 1024 * MEMORY_HEADROOM;
  return entry.peakMemoryMB <= budgetMB;
}
