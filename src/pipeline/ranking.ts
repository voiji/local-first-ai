import type { AvailabilitySnapshot } from '../availability';
import type { RegistryEntry } from '../registry';

export function rank(entries: readonly RegistryEntry[]): readonly RegistryEntry[] {
  return [...entries].sort((a, b) => b.quality - a.quality);
}

/**
 * Tier-aware ranking per DESIGN.md§122:
 *   tier 1 — cached local
 *   tier 2 — cloud
 *   tier 3 — uncached local
 * Within each tier, quality desc (stable on ties).
 *
 * "Cached local" means entry.local AND availability.cachedModels.has(id).
 * The local-vs-cloud split is the entry.local field; cache lookup needs
 * the availability snapshot.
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

function tierOf(entry: RegistryEntry, availability: AvailabilitySnapshot): 1 | 2 | 3 {
  if (entry.local) return availability.cachedModels.has(entry.id) ? 1 : 3;
  return 2;
}
