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
import type { QualitySource } from '../src/registry';
import type { RemoteFacts } from './provider-probes';

export const IncludeEntrySchema = v.pipe(
  v.object({
    /** Suffix the provider's /models listing uses (e.g. 'deepseek/deepseek-v4-flash:free'). */
    id: v.string(),
    /**
     * Artificial Analysis slug for this model (e.g. 'claude-opus-4-7-non-reasoning').
     * Highest-priority quality source — AA's Intelligence Index is a
     * calibrated cross-provider composite. Optional; when omitted or
     * the lookup misses, resolveQuality falls through to baseModelId
     * then to the literal `quality` below.
     */
    aaSlug: v.optional(v.string()),
    /**
     * HuggingFace base model id. Used to look up quality in
     * benchmarks.json. Optional — when omitted or its lookup misses,
     * falls back to the `quality` literal below.
     */
    baseModelId: v.optional(v.string()),
    /**
     * Editorial quality literal in [0, 1]. Optional when aaSlug or
     * baseModelId resolves via benchmarks.json. Required when neither
     * upstream lookup hits — otherwise resolveQuality throws.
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
    (e) => e.aaSlug !== undefined || e.baseModelId !== undefined || e.quality !== undefined,
    'include entry must have at least one of `aaSlug`, `baseModelId`, or `quality`',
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

export function mergeCostTier(
  remote: RemoteFactsForMerge,
  include: IncludeEntry,
): 'free' | 'low' | 'medium' | 'high' | null {
  if (remote.costTier !== undefined) return remote.costTier;
  if (include.costTier !== undefined) return include.costTier;
  return null;
}

/**
 * Catalog entry written to `<provider>-catalog.json`. Strict output
 * shape — all fields required so the JSON has consistent structure
 * for adapters to consume. (Adapters' input schemas in
 * src/adapters/catalog.ts are lenient — `frontier` is optional there
 * to tolerate old catalog files written before that field existed.)
 */
export const CatalogEntrySchema = v.object({
  id: v.string(),
  quality: v.pipe(v.number(), v.minValue(0), v.maxValue(1)),
  /**
   * Provenance of the `quality` field. Written by assembleCatalog
   * based on which lookup path resolved the score:
   *   'aa'         — aaSlug hit benchmarks.json
   *   'hf-blend'   — baseModelId hit benchmarks.json
   *   'editorial'  — fell through to the literal `quality` in include.json
   * Mirrors RegistryEntry.qualitySource for tag-stable provenance
   * surfaced through `control.candidates` and consumer `quality` fns.
   */
  qualitySource: v.picklist(['aa', 'hf-blend', 'editorial']),
  contextWindow: v.number(),
  tools: v.boolean(),
  vision: v.boolean(),
  costTier: v.picklist(['free', 'low', 'medium', 'high']),
  frontier: v.boolean(),
  typicalFirstTokenMs: v.number(),
});
export type CatalogEntry = v.InferOutput<typeof CatalogEntrySchema>;

const DEFAULT_TYPICAL_FIRST_TOKEN_MS = 1000;

export interface AssembleResult {
  readonly entries: readonly CatalogEntry[];
  /** Include ids that the provider listing did not carry. */
  readonly missing: readonly string[];
  /** Include ids dropped because no resolution covered a required fact. */
  readonly skipped: readonly { readonly id: string; readonly reason: string }[];
}

/**
 * Pure assembly: take parsed includes + extracted remote facts +
 * quality lookup, produce the catalog entries plus a report of
 * missing/skipped ids. No I/O; testable with fixture data.
 *
 * Caller (refresh-catalogs.ts) provides the I/O around it: file read
 * for includes, HTTP for facts, file write for the result. Pulling
 * the merge logic out into a pure function makes the end-to-end
 * generator behaviour testable against committed fixtures.
 */
export function assembleCatalog(
  providerId: string,
  includes: readonly IncludeEntry[],
  facts: ReadonlyMap<string, RemoteFacts>,
  qualityLookup: (baseModelId: string) => number | null,
): AssembleResult {
  const entries: CatalogEntry[] = [];
  const missing: string[] = [];
  const skipped: { id: string; reason: string }[] = [];

  for (const inc of includes) {
    const remote = facts.get(inc.id);
    if (remote === undefined) {
      missing.push(inc.id);
      continue;
    }
    const contextWindow = mergeContextWindow(remote, inc);
    if (contextWindow === null) {
      skipped.push({ id: inc.id, reason: 'no contextWindow (listing + include both unset)' });
      continue;
    }
    const tools = mergeTools(remote, inc);
    if (tools === null) {
      skipped.push({ id: inc.id, reason: 'no tools (listing + include both unset)' });
      continue;
    }
    const costTier = mergeCostTier(remote, inc);
    if (costTier === null) {
      skipped.push({ id: inc.id, reason: 'no costTier (listing + include both unset)' });
      continue;
    }
    const { quality: resolvedQuality, qualitySource } = resolveQuality(inc, qualityLookup);
    entries.push({
      id: `${providerId}/${inc.id}`,
      quality: resolvedQuality,
      qualitySource,
      contextWindow,
      tools,
      vision: mergeVision(remote, inc),
      costTier,
      frontier: inc.frontier ?? false,
      typicalFirstTokenMs: inc.typicalFirstTokenMs ?? DEFAULT_TYPICAL_FIRST_TOKEN_MS,
    });
  }
  return { entries, missing, skipped };
}

export interface ResolvedQuality {
  readonly quality: number;
  readonly qualitySource: QualitySource;
}

/**
 * Resolve `{quality, qualitySource}` for one include entry. Precedence:
 *   1. aaSlug      → benchmarks.json hit, source = 'aa'
 *   2. baseModelId → benchmarks.json hit, source = 'hf-blend'
 *   3. literal     → editorial number from include.json, source = 'editorial'
 *
 * AA wins outright because it's the calibrated cross-provider composite.
 * HF base-model lookup is the open-weight fallback. The literal is the
 * last-resort editorial value. Throws when none of the three resolves —
 * the schema's `v.check` should make that unreachable, but the throw
 * surfaces logic errors during refresh-script changes.
 */
export function resolveQuality(entry: IncludeEntry, lookup: (key: string) => number | null): ResolvedQuality {
  if (entry.aaSlug !== undefined) {
    const aa = lookup(entry.aaSlug);
    if (aa !== null) return { quality: aa, qualitySource: 'aa' };
  }
  if (entry.baseModelId !== undefined) {
    const hf = lookup(entry.baseModelId);
    if (hf !== null) return { quality: hf, qualitySource: 'hf-blend' };
  }
  if (entry.quality !== undefined) return { quality: entry.quality, qualitySource: 'editorial' };
  throw new Error(
    `cannot resolve quality for '${entry.id}': aaSlug '${entry.aaSlug ?? '(unset)'}' / baseModelId '${entry.baseModelId ?? '(unset)'}' not in benchmarks and no literal quality provided`,
  );
}
