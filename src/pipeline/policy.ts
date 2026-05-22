import type { RegistryEntry } from '../registry';
import type { RequiredCapabilities } from './capability';
import { LONG_CONTEXT_TOKENS } from './constants';

export { LONG_CONTEXT_TOKENS };

export interface PolicyConfig {
  readonly privacy: 'local' | 'any';
  readonly costCeiling: 'standard' | 'high';
}

/**
 * Reasons an entry was dropped by eligibility filtering. Emitted via
 * the `'capability-mismatch'` event when the router runs out of
 * candidates — gives the consumer a structured diagnostic ("your
 * prompt triggered longContext; none of your entries declared a big
 * enough contextWindow") instead of an opaque RouterError.
 */
export type DropReason = 'privacy' | 'frontier' | 'tools' | 'json' | 'vision' | 'longContext';

export function filterEligible(
  caps: RequiredCapabilities,
  config: PolicyConfig,
  entries: readonly RegistryEntry[],
): readonly RegistryEntry[] {
  return entries.filter((entry) => reasonToDrop(caps, config, entry) === null);
}

/**
 * Sibling diagnostic of filterEligible: same predicate but returns
 * the per-entry drop reason instead of filtering. Used by the router
 * to populate `'capability-mismatch'` when pickCandidates yields an
 * empty pool. Pure function; no events emitted here.
 */
export function diagnoseEligibility(
  caps: RequiredCapabilities,
  config: PolicyConfig,
  entries: readonly RegistryEntry[],
): ReadonlyMap<string, DropReason> {
  const out = new Map<string, DropReason>();
  for (const entry of entries) {
    const reason = reasonToDrop(caps, config, entry);
    if (reason !== null) out.set(entry.id, reason);
  }
  return out;
}

function reasonToDrop(caps: RequiredCapabilities, config: PolicyConfig, entry: RegistryEntry): DropReason | null {
  if (config.privacy === 'local' && !entry.local) return 'privacy';
  if (config.costCeiling === 'standard' && entry.frontier) return 'frontier';
  if (caps.tools && !entry.capabilities.tools) return 'tools';
  if (caps.json && !entry.capabilities.json) return 'json';
  if (caps.vision && !entry.capabilities.vision) return 'vision';
  if (caps.longContext && entry.capabilities.contextWindow < LONG_CONTEXT_TOKENS) return 'longContext';
  return null;
}
