/**
 * Quality resolution for catalog generation: looks up a benchmark
 * score via `baseModelId` (deterministic, refreshed by
 * refresh-benchmarks.ts) and falls back to a literal `quality` value
 * carried in include.json (editorial, hand-typed by the operator).
 *
 * Why both: HF Open LLM Leaderboard tracks upstream base model
 * weights, not provider-hosted variants. So
 *   openrouter/deepseek/deepseek-v4-flash:free  ← cloud catalog id
 * maps to
 *   deepseek-ai/DeepSeek-V4-Flash              ← HF base model id
 * via `baseModelId` in include.json. When the leaderboard hasn't
 * indexed the model yet (new release, niche variant), the include
 * literal serves as fallback so the catalog still resolves.
 *
 * The shape is co-located with refresh-catalogs.ts because both
 * scripts share it; tests import from here without dragging the
 * larger script's filesystem dependencies.
 */
import * as v from 'valibot';

export const IncludeEntrySchema = v.pipe(
  v.object({
    /** Suffix the provider's /models listing uses (e.g. 'deepseek/deepseek-v4-flash:free'). */
    id: v.string(),
    /**
     * HuggingFace base model id. Used to look up quality in
     * benchmarks.json. Optional — when omitted, falls back to the
     * `quality` literal below.
     */
    baseModelId: v.optional(v.string()),
    /**
     * Editorial quality literal in [0, 1]. Optional when baseModelId
     * resolves via benchmarks.json. Required when baseModelId is
     * absent or its lookup misses — otherwise resolveQuality throws.
     */
    quality: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(1))),
    /**
     * Typical first-token latency in ms. Editorial — providers don't
     * publish this. Optional; generator defaults to 1000 when absent.
     */
    typicalFirstTokenMs: v.optional(v.number()),
  }),
  v.check(
    (e) => e.baseModelId !== undefined || e.quality !== undefined,
    'include entry must have at least one of `baseModelId` or `quality`',
  ),
);

export type IncludeEntry = v.InferOutput<typeof IncludeEntrySchema>;

export const IncludeListSchema = v.array(IncludeEntrySchema);

/**
 * Resolve a quality score for one include entry. Lookup precedence:
 *   1. lookup(entry.baseModelId)  ← deterministic, leaderboard-derived
 *   2. entry.quality              ← editorial literal fallback
 *   3. throw                      ← shouldn't reach (schema enforces)
 *
 * Benchmark lookup wins over literal when both are present — that's
 * the whole point of the lookup: replace hand-typed numbers with
 * leaderboard-derived ones as soon as the benchmark covers the model.
 *
 * The `lookup` parameter is `(id) => number | null` so callers can
 * pass `qualityFor` directly from src/registry/quality.ts, or pass
 * a plain function backed by a Map for unit testing.
 */
export function resolveQuality(entry: IncludeEntry, lookup: (baseModelId: string) => number | null): number {
  if (entry.baseModelId !== undefined) {
    const looked = lookup(entry.baseModelId);
    if (looked !== null) return looked;
  }
  if (entry.quality !== undefined) return entry.quality;
  throw new Error(
    `cannot resolve quality for '${entry.id}': baseModelId '${entry.baseModelId ?? '(unset)'}' not in benchmarks and no literal quality provided`,
  );
}
