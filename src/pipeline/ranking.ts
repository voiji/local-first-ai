import type { AvailabilitySnapshot } from '../availability';
import type { RegistryEntry } from '../registry';

export function rank(entries: readonly RegistryEntry[]): readonly RegistryEntry[] {
  return [...entries].sort((a, b) => b.quality - a.quality);
}

/**
 * Tier-aware ranking. Within each tier, quality desc (stable on ties).
 *
 *   tier 0 — built-in (browser-shipped engine, zero startup cost):
 *            prompt-api when the browser supports it. Chrome owns the
 *            engine; no per-page WebGPU process, no VRAM overhead, no
 *            download. Strictly faster than spinning up webllm even when
 *            a webllm model is already cached.
 *   tier 1 — cached local: a model already downloaded into IndexedDB.
 *            Will run; no network, but needs to load the engine + weights
 *            into a WebGPU context.
 *   tier 2 — cloud: an HTTP call to a hosted provider.
 *   tier 3 — uncached local: a webllm/transformers-js entry whose model
 *            isn't yet downloaded. Won't be reached unless every higher
 *            tier is exhausted; mostly used by the prep state machine to
 *            pick the upgrade target.
 *
 * Updates to DESIGN.md§122 (which originally documented three tiers)
 * folded the prompt-api distinction in once Slice 6 wired the engine.
 */
export function rankByTier(
  entries: readonly RegistryEntry[],
  availability: AvailabilitySnapshot,
): readonly RegistryEntry[] {
  return [...entries].sort((a, b) => {
    const ta = tierOf(a, availability);
    const tb = tierOf(b, availability);
    if (ta !== tb) return ta - tb;
    return b.quality - a.quality;
  });
}

function tierOf(entry: RegistryEntry, availability: AvailabilitySnapshot): 0 | 1 | 2 | 3 {
  if (entry.provider === 'prompt-api') return availability.promptApi === true ? 0 : 3;
  if (!entry.local) return 2;
  return availability.cachedModels.has(entry.id) ? 1 : 3;
}
