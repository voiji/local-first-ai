import type { LocalEngines } from './adapters/types';
import { type AvailabilitySnapshot, canLoad, isAvailable } from './availability';
import { NO_CAPS } from './pipeline/constants';
import { filterEligible, type ScoreFn } from './pipeline/policy';
import { rankByTier } from './pipeline/ranking';
import type { RegistryEntry } from './registry';
import type { RouterConfig } from './router';
import type { ModelId } from './types/branded';

/** What the target rule reads of the root configuration: its policy and its ranking knobs. */
export type PrepConfig = Pick<
  RouterConfig,
  'privacy' | 'costCeiling' | 'minLocalQuality' | 'quality' | 'localPreference' | 'costPreference'
>;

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
 * A target must WIN: ranked against the model that answers now, as if the
 * target were already cached, it must come first (`outranksNow`). The
 * ranking is `rankByTier` under the root configuration's `localPreference`,
 * `quality` and `costPreference`, the one the router uses. So a model that
 * would download and then never serve is not a target. On a device where the
 * built-in model answers, the default `'latency'` keeps it at tier 0, above
 * every cached model, and nothing downloads. With `'quality'` a target
 * downloads only if it scores above the built-in model. On a device where the
 * cloud answers (tier 2), every cached local model (tier 1) ranks above it, so
 * the progressive path is unchanged: the cloud answers first and the local
 * model downloads in the background.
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
  config: PrepConfig,
  score: ScoreFn,
  local: LocalEngines,
): readonly RegistryEntry[] {
  if (!availability.device.hasGPU) return [];
  const all = [...byId.values()];
  const eligible = filterEligible(NO_CAPS, config, all, score);
  const eligibleSet = new Set(eligible);
  const answersNow = rankWith(eligible, availability, config).find((e) => isAvailable(e, availability, local));
  const candidates = all
    .filter((e) => e.local && !e.builtIn)
    .filter((e) => eligibleSet.has(e))
    .filter((e) => !availability.cachedModels.has(e.id))
    .filter((e) => e.vramMB === null || availability.device.gpuMaxBuffer >= e.vramMB * 1024 * 1024)
    .filter((e) => canLoad(e, availability, local))
    .filter((e) => answersNow === undefined || outranksNow(e, answersNow, availability, config));
  candidates.sort((a, b) => b.quality - a.quality);
  return candidates;
}

/** `entries` in the order of the router, outside any one call. */
function rankWith(
  entries: readonly RegistryEntry[],
  availability: AvailabilitySnapshot,
  config: PrepConfig,
): readonly RegistryEntry[] {
  return rankByTier(entries, availability, NO_CAPS, config.quality, config.localPreference, config.costPreference);
}

/**
 * Whether `target`, once cached, ranks above `current`, the model that
 * answers now. The pair is ranked as the router ranks it, with the target
 * added to the cached models. On a tie the order of the registry decides, as
 * in the router: a target that only ties does not rank above.
 */
function outranksNow(
  target: RegistryEntry,
  current: RegistryEntry,
  availability: AvailabilitySnapshot,
  config: PrepConfig,
): boolean {
  const cachedModels = new Set([...availability.cachedModels, target.id]);
  return rankWith([current, target], { ...availability, cachedModels }, config)[0] === target;
}
