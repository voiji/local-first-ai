import { type AvailabilitySnapshot, fitsMemoryBudget } from './availability';
import type { RegistryEntry } from './registry';
import type { ModelId } from './types/branded';

/**
 * Quality-desc ordered list of prep candidates — uncached, non-built-in
 * local entries that fit the GPU buffer + memory budget. The router
 * consumes the head first; the prep rotation driver pops the next one
 * when a target downgrades with `reason: 'error'`. Transport-agnostic —
 * both webllm and transformers-js entries are eligible. Built-in
 * engines (prompt-api / Gemini Nano) need no prep so they're excluded.
 *
 * Health filtering is NOT applied here — health is dynamic and
 * checked at each rotation step against the live `health.isHealthy()`
 * gate. Static gates (cached / fits-GPU / fits-memory) live here.
 *
 * GPU gate stays: when the device has no WebGPU, no entry preps even
 * if the adapter could run WASM-only. That decision is deliberate;
 * revisit when we need transformers-js prep on no-GPU devices.
 *
 * Exported as a standalone module so tests can derive fixtures from
 * the same selection rule production uses. Not part of the public
 * package API — src/index.ts imports without re-exporting.
 */
export function pickPrepTargets(
  byId: ReadonlyMap<ModelId, RegistryEntry>,
  availability: AvailabilitySnapshot,
): readonly RegistryEntry[] {
  if (!availability.device.hasGPU) return [];
  const candidates = [...byId.values()]
    .filter((e) => e.local && !e.builtIn)
    .filter((e) => !availability.cachedModels.has(e.id))
    .filter((e) => e.vramMB === null || availability.device.gpuMaxBuffer >= e.vramMB * 1024 * 1024)
    .filter((e) => fitsMemoryBudget(e, availability));
  candidates.sort((a, b) => b.quality - a.quality);
  return candidates;
}
