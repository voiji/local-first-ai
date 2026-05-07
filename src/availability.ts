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
 * "Available NOW" = the candidate could serve the next request without
 * downloading or other expensive setup. For Slice 2:
 *   - Cloud entries are always available (eligibility happens elsewhere).
 *   - WebLLM entries require GPU presence, sufficient VRAM, and a cache
 *     hit on the canonical model id.
 *
 * Distinct from eligibility (capability + privacy + ambition): this is
 * the "currently usable" gate that runs over already-eligible candidates.
 */
export function isAvailable(entry: RegistryEntry, av: AvailabilitySnapshot): boolean {
  if (entry.provider === 'prompt-api') return av.promptApi === true;
  if (entry.provider === 'transformers-js') return av.transformersJs === true;
  if (entry.provider !== 'webllm') return true;
  if (!av.device.hasGPU) return false;
  if (entry.vramMB !== null) {
    const requiredBytes = entry.vramMB * 1024 * 1024;
    if (av.device.gpuMaxBuffer < requiredBytes) return false;
  }
  return av.cachedModels.has(entry.id);
}
