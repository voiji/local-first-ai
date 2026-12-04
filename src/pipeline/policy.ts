import type { RegistryEntry } from '../registry';
import type { RequiredCapabilities } from './capability';
import { DEFAULT_MIN_LOCAL_QUALITY, LONG_CONTEXT_TOKENS } from './constants';

export { LONG_CONTEXT_TOKENS };

export interface PolicyConfig {
  readonly privacy: 'local' | 'any';
  readonly costCeiling: 'standard' | 'high';
  /**
   * The floor between local models and the cloud, 0 to 1. Omitted means
   * `DEFAULT_MIN_LOCAL_QUALITY`. Zero turns the floor off.
   */
  readonly minLocalQuality?: number;
}

/**
 * The score of one entry, as the caller of the filter resolved it: the
 * catalog quality, or the caller's `quality` override where one applies.
 */
export type ScoreFn = (entry: RegistryEntry) => number;

const catalogQuality: ScoreFn = (entry) => entry.quality;

/**
 * Reasons an entry was dropped by eligibility filtering. Emitted via
 * the `'capability-mismatch'` event when a call fails (see
 * `routerFailure` in `src/router.ts`). It gives the consumer a structured
 * diagnostic ("your prompt triggered longContext, and none of your entries
 * declared a big enough contextWindow") instead of an opaque RouterError.
 *
 * `localFloor` is the one reason that depends on the whole set: see
 * `dropReasons`.
 */
export type DropReason = 'privacy' | 'frontier' | 'tools' | 'json' | 'vision' | 'longContext' | 'localFloor';

export function filterEligible(
  caps: RequiredCapabilities,
  config: PolicyConfig,
  entries: readonly RegistryEntry[],
  score: ScoreFn = catalogQuality,
): readonly RegistryEntry[] {
  const dropped = dropReasons(caps, config, entries, score);
  return entries.filter((entry) => !dropped.has(entry));
}

/**
 * Sibling diagnostic of filterEligible: same rule, but returns
 * the per-entry drop reason instead of filtering. Used by the router
 * to populate `'capability-mismatch'` when a call fails (`routerFailure`
 * in `src/router.ts`). Pure function; no events emitted here.
 */
export function diagnoseEligibility(
  caps: RequiredCapabilities,
  config: PolicyConfig,
  entries: readonly RegistryEntry[],
  score: ScoreFn = catalogQuality,
): ReadonlyMap<string, DropReason> {
  const out = new Map<string, DropReason>();
  for (const [entry, reason] of dropReasons(caps, config, entries, score)) out.set(entry.id, reason);
  return out;
}

/**
 * `true` for a local entry whose score is below the floor of `config`. It
 * says nothing about the cloud: whether the floor drops the entry is
 * decided by `dropReasons`. `control.current` reads this for `belowFloor`.
 * The boundary is inclusive: a score equal to the floor is not below it.
 * The test fails closed. A score that is not a number (`NaN`) is not at or
 * above any floor, so the entry is below it.
 */
export function isBelowLocalFloor(entry: RegistryEntry, config: PolicyConfig, score: ScoreFn): boolean {
  const floor = localFloorOf(config);
  return entry.local && floor > 0 && !(score(entry) >= floor);
}

export function localFloorOf(config: PolicyConfig): number {
  return config.minLocalQuality ?? DEFAULT_MIN_LOCAL_QUALITY;
}

/**
 * The policy rule, for a whole set: each dropped entry with its reason, in
 * the order of `entries`. `filterEligible` and `diagnoseEligibility` both
 * read it, so they cannot disagree.
 *
 * Two passes. The first judges each entry alone (`reasonToDrop`). The second
 * is the floor between local models and the cloud. It applies only if the
 * first pass left at least one cloud entry: a local entry that the first
 * pass kept and whose score is below the floor is then dropped as
 * `localFloor`. With no cloud entry left (no cloud provider,
 * `privacy: 'local'`, or no cloud entry with the needed capability) the
 * caller has local models only, and the floor drops nothing.
 *
 * The rule reads policy only, never health. A cloud entry in a cooldown
 * still counts as eligible here, so a local entry below the floor does not
 * serve while the cloud is down.
 *
 * `score` is called only for the entries the floor judges. A caller's
 * `quality` function can throw, and that reaches the caller.
 */
function dropReasons(
  caps: RequiredCapabilities,
  config: PolicyConfig,
  entries: readonly RegistryEntry[],
  score: ScoreFn,
): ReadonlyMap<RegistryEntry, DropReason> {
  const alone = entries.map((entry) => ({ entry, reason: reasonToDrop(caps, config, entry) }));
  const cloudEligible = alone.some(({ entry, reason }) => reason === null && !entry.local);
  const out = new Map<RegistryEntry, DropReason>();
  for (const { entry, reason } of alone) {
    if (reason !== null) out.set(entry, reason);
    else if (cloudEligible && isBelowLocalFloor(entry, config, score)) out.set(entry, 'localFloor');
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
