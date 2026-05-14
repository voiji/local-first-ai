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
    /**
     * Fact fields BELOW are fallbacks for when the provider's /models
     * listing doesn't expose them. Provider-supplied values win when
     * both are present (the listing is more authoritative than
     * hand-typed values in include.json).
     *
     * Required at MERGE time when the corresponding remote fact is
     * missing — generator skips entries with no resolved value for
     * the required facts. Optional in the schema because rich
     * extractors fill them in from /models.
     */
    contextWindow: v.optional(v.number()),
    tools: v.optional(v.boolean()),
    vision: v.optional(v.boolean()),
    costTier: v.optional(v.picklist(['free', 'low', 'medium', 'high'])),
    /**
     * Frontier flag — excludes the model from ambition: 'default' so
     * consumers explicitly opt into expensive top-tier models. No
     * provider listing publishes this; it's editorial per release
     * tier (Claude Opus, GPT-5, Gemini 2.5 Pro). Default false.
     */
    frontier: v.optional(v.boolean()),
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
/**
 * Per-fact resolution: provider listing wins when present, include.json
 * literal serves as fallback. Each return is `T | null`; `null` means
 * the generator should skip this entry because the fact is unresolvable.
 *
 * Used for contextWindow, tools, vision, costTier — facts that
 * could come from either source.
 */
export interface RemoteFactsForMerge {
  contextWindow?: number;
  tools?: boolean;
  vision?: boolean;
  costTier?: 'free' | 'low' | 'medium' | 'high';
}

export function mergeContextWindow(remote: RemoteFactsForMerge, include: IncludeEntry): number | null {
  if (remote.contextWindow !== undefined) return remote.contextWindow;
  if (include.contextWindow !== undefined) return include.contextWindow;
  return null;
}

export function mergeTools(remote: RemoteFactsForMerge, include: IncludeEntry): boolean | null {
  if (remote.tools !== undefined) return remote.tools;
  if (include.tools !== undefined) return include.tools;
  return null;
}

export function mergeVision(remote: RemoteFactsForMerge, include: IncludeEntry): boolean {
  // Vision defaults to false (most models are text-only); explicit
  // override required to claim vision support. Mirrors the
  // "conservative default = cheap mistake" pattern.
  if (remote.vision !== undefined) return remote.vision;
  if (include.vision !== undefined) return include.vision;
  return false;
}

export function mergeCostTier(remote: RemoteFactsForMerge, include: IncludeEntry): IncludeEntry['costTier'] | null {
  if (remote.costTier !== undefined) return remote.costTier;
  if (include.costTier !== undefined) return include.costTier;
  return null;
}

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
