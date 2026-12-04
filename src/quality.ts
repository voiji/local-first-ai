import * as v from 'valibot';
import type { AvailabilitySnapshot } from './availability';
import type { RequiredCapabilities } from './pipeline/capability';
import type { RegistryEntry } from './registry';
import { QualityFnSchema, QualityScoreSchema } from './schemas';

/**
 * Context passed to a consumer-supplied `quality` function. Carries the
 * inferred required capabilities for the current call and the runtime
 * availability snapshot (cache + device state). Both fields are public
 * API contracts — see DESIGN.md§Public-API-stability.
 */
export interface RankContext {
  readonly required: RequiredCapabilities;
  readonly availability: AvailabilitySnapshot;
}

/**
 * A consumer-supplied per-entry score function. Returns a number in
 * `[0, 1]` to override the library default, or `null` to fall back to
 * the bundled registry score for that entry. A result that is not a
 * number from 0 to 1 (`NaN`, an infinity, a value outside the range)
 * falls back the same way: see `resolveScore`. Errors propagate — they
 * fail the call rather than being silently swallowed.
 */
export type QualityFn = (entry: RegistryEntry, ctx: RankContext) => number | null;

/**
 * Polymorphic config field — accepts either form:
 *
 *   Object: declarative lookup. Defaults apply for ids not listed.
 *     quality: { 'anthropic/claude-sonnet-4-6': 0.95 }
 *
 *   Function: arbitrary logic. Receives the entry and `RankContext`.
 *     quality: (entry, ctx) => ctx.required.tools ? 0.95 : null
 *
 * Internally both forms normalize to `QualityFn` via {@link normalizeQuality}.
 */
export type QualityConfig = Record<string, number> | QualityFn;

/**
 * Normalize a consumer-supplied `quality` config to the single internal
 * function form used by ranking. Object form becomes a lookup that
 * returns `null` for unlisted ids (library falls back to default).
 * Function form passes through unchanged. `undefined` returns
 * `undefined` (no override; defaults apply).
 */
export function normalizeQuality(input: QualityConfig | undefined): QualityFn | undefined {
  if (input === undefined) return undefined;
  if (v.is(QualityFnSchema, input)) return input;
  return (entry) => {
    const value = input[entry.id];
    return value === undefined ? null : value;
  };
}

/**
 * Resolve the within-tier score for a single entry. Consults the
 * consumer's quality function if both the function and a ranking
 * context are provided; falls back to the entry's bundled default
 * when the function returns `null` or isn't supplied. Used by ranking
 * and by the `control.candidates` signal so the score consumers see
 * matches what the router uses.
 *
 * The object form of `quality` is parsed at construction. The result of
 * the function form is parsed here, on every call, with the same
 * `QualityScoreSchema`. A result that is not a number from 0 to 1 is no
 * opinion, the same as `null`: the bundled default is used. `NaN` compares
 * false with every number, so it has no place in a sort or under the
 * `minLocalQuality` floor.
 */
export function resolveScore(entry: RegistryEntry, ctx: RankContext | null, fn: QualityFn | undefined): number {
  if (fn && ctx) {
    const override = fn(entry, ctx);
    if (v.is(QualityScoreSchema, override)) return override;
  }
  return entry.quality;
}
