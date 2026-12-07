import type { LocalEngines } from './adapters/types';
import { type AvailabilitySnapshot, canLoad } from './availability';
import { NO_CAPS } from './pipeline/constants';
import { filterEligible, type PolicyConfig, type ScoreFn } from './pipeline/policy';
import type { RegistryEntry } from './registry';
import type { ModelId } from './types/branded';

/**
 * Quality-desc ordered list of prep candidates — uncached, non-built-in
 * local entries that the device can load. The router consumes the head
 * first; the prep rotation driver pops the next one when a target
 * downgrades with `reason: 'error'`. Transport-agnostic — both webllm
 * and transformers-js entries are eligible. Built-in engines
 * (prompt-api / Gemini Nano) need no prep so they're excluded.
 *
 * "Can load" is `canLoad` from src/availability.ts, the rule that
 * `control.candidates` and `control.current` also follow: each adapter
 * answers for its own entries (webllm: GPU, GPU buffer, memory;
 * transformers-js: `availability.transformersJs`, memory). A target
 * that fails it would be downloaded and then never offered.
 *
 * Policy applies, through `filterEligible` with no capability required:
 * a target that the root configuration drops is never served by the root
 * router, so it is not downloaded. In practice this is the
 * `minLocalQuality` floor, because no other policy filter drops a local
 * entry outside a call. While a cloud entry is eligible, no entry whose
 * `score` is below the floor is a target. `score` is the resolved score
 * (the caller's `quality` override applied), the same one the router
 * compares. The order of the list still follows the catalog quality.
 *
 * Health filtering is NOT applied here — health is dynamic and
 * checked at each rotation step against the live `health.isHealthy()`
 * gate. Static gates (cached / can-load / fits-GPU-buffer) live here.
 *
 * GPU gate stays: when the device has no WebGPU, no entry preps even
 * if the adapter could run WASM-only. That decision is deliberate;
 * revisit when we need transformers-js prep on no-GPU devices.
 *
 * GPU-buffer gate stays for every entry that declares `vramMB`. For
 * webllm it repeats what `canLoad` already decided. For transformers-js
 * it is the only such check, because that adapter's `canLoadEntry`
 * does not read `vramMB`. The line is redundant once the
 * `canLoadEntry` of the transformers.js engine (`createTransformersJsAdapter`
 * in src/adapters/transformers-js.ts) rejects an entry whose `vramMB`
 * exceeds `gpuMaxBuffer`.
 *
 * `local` is the router's engines.
 *
 * Exported as a standalone module so tests can derive fixtures from
 * the same selection rule production uses. Not part of the public
 * package API — src/index.ts imports without re-exporting.
 */
export function pickPrepTargets(
  byId: ReadonlyMap<ModelId, RegistryEntry>,
  availability: AvailabilitySnapshot,
  config: PolicyConfig,
  score: ScoreFn,
  local: LocalEngines,
): readonly RegistryEntry[] {
  if (!availability.device.hasGPU) return [];
  const all = [...byId.values()];
  const eligible = new Set(filterEligible(NO_CAPS, config, all, score));
  const candidates = all
    .filter((e) => e.local && !e.builtIn)
    .filter((e) => eligible.has(e))
    .filter((e) => !availability.cachedModels.has(e.id))
    .filter((e) => e.vramMB === null || availability.device.gpuMaxBuffer >= e.vramMB * 1024 * 1024)
    .filter((e) => canLoad(e, availability, local));
  candidates.sort((a, b) => b.quality - a.quality);
  return candidates;
}
