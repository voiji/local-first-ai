import * as v from 'valibot';
// Benchmarks live OUTSIDE src/ so they never enter the tsup entry tree —
// the published package excludes data/ via package.json `files`, and
// runtime code never imports this module (the catalogs already bake
// quality + qualitySource per row at refresh time). Importing JSON from
// a sibling directory keeps the resolver simple while making the
// physical separation explicit.
import benchmarks from '../../data/benchmarks.json';
import type { QualitySource } from '.';

/**
 * Per-benchmark raw scores from HuggingFace Open LLM Leaderboard v2.
 * All optional — sparse models may have a subset. Normalized to [0, 1]
 * by the refresh script. Stored alongside the composite `quality` so
 * future per-capability work has the data without a re-fetch.
 */
const HFBenchmarksSchema = v.object({
  ifeval: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(1))),
  bbh: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(1))),
  math: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(1))),
  gpqa: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(1))),
  musr: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(1))),
  mmluPro: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(1))),
});

const ModelEntrySchema = v.object({
  /** Composite score the library actually ranks by. In [0, 1]. */
  quality: v.pipe(v.number(), v.minValue(0), v.maxValue(1)),
  /**
   * Provenance of `quality`. Defaults to `'editorial'` so older
   * benchmarks.json files parse cleanly; the AA-aware refresher writes
   * it explicitly whenever benchmark data covers the entry.
   */
  qualitySource: v.optional(v.picklist(['aa', 'hf-blend', 'editorial', 'unknown']), 'editorial'),
  /** Artificial Analysis Intelligence Index, normalized to [0, 1]. */
  aaIntelligence: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(1))),
  /**
   * USD per 1M tokens — AA's blended 3:1 (input:output) composite.
   * Read by catalog assembly to derive costTier bands.
   */
  aaPricePerMTok: v.optional(v.pipe(v.number(), v.minValue(0))),
  /**
   * Median time-to-first-token in seconds, from AA. Read by catalog
   * assembly to derive typicalFirstTokenMs (× 1000).
   */
  aaTimeToFirstTokenSeconds: v.optional(v.pipe(v.number(), v.minValue(0))),
  /** HF Open LLM Leaderboard v2 Average ⬆️, normalized to [0, 1]. */
  hfAverage: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(1))),
  /** Per-benchmark HF v2 scores — kept for future per-capability work. */
  hfBenchmarks: v.optional(HFBenchmarksSchema),
  /** Arena ELO raw (typical range 800–1500). Currently unwired; see DESIGN.md§Deferred. */
  arenaElo: v.optional(v.pipe(v.number(), v.minValue(0))),
  /** Free-form maintainer note (e.g. why an editorial value was chosen). */
  notes: v.optional(v.string()),
});

const BenchmarksSchema = v.object({
  generatedAt: v.pipe(v.string(), v.isoTimestamp()),
  source: v.optional(v.string()),
  models: v.record(v.string(), ModelEntrySchema),
});

const parsed = v.parse(BenchmarksSchema, benchmarks);

/** One parsed row of `data/benchmarks.json`, with the schema defaults applied. */
export type BenchmarkModel = v.InferOutput<typeof ModelEntrySchema>;

/**
 * The parsed table itself, keyed as the file keys it. The lookups below are
 * views of this table. It is exported so a test can state what a lookup must
 * return without a second copy of the schema.
 */
export const benchmarkModels: Readonly<Record<string, BenchmarkModel>> = parsed.models;

interface QualityInfo {
  readonly quality: number;
  readonly qualitySource: QualitySource;
}

/**
 * Programmatic facts AA publishes per model: blended price per 1M
 * tokens (USD) and median time-to-first-token (seconds). Catalog
 * assembly derives costTier + frontier + typicalFirstTokenMs from
 * these when present, falling back to include.json editorial values
 * otherwise.
 */
export interface AaFacts {
  readonly pricePerMTok?: number;
  readonly timeToFirstTokenSeconds?: number;
}

const QUALITY_INFO_BY_BASE_MODEL: ReadonlyMap<string, QualityInfo> = new Map(
  Object.entries(parsed.models).map(([id, entry]) => [
    id,
    { quality: entry.quality, qualitySource: entry.qualitySource },
  ]),
);

const AA_FACTS_BY_BASE_MODEL: ReadonlyMap<string, AaFacts> = new Map(
  Object.entries(parsed.models)
    .filter(([, entry]) => entry.aaPricePerMTok !== undefined || entry.aaTimeToFirstTokenSeconds !== undefined)
    .map(([id, entry]) => {
      const facts: { pricePerMTok?: number; timeToFirstTokenSeconds?: number } = {};
      if (entry.aaPricePerMTok !== undefined) facts.pricePerMTok = entry.aaPricePerMTok;
      if (entry.aaTimeToFirstTokenSeconds !== undefined)
        facts.timeToFirstTokenSeconds = entry.aaTimeToFirstTokenSeconds;
      return [id, facts];
    }),
);

/**
 * Quality score for a HuggingFace base model id (e.g.
 * `meta-llama/Llama-3.2-1B-Instruct`). Returns null when the model
 * isn't in the benchmark table — refresh via
 * `bun run scripts/refresh-benchmarks.ts` to populate new entries.
 *
 * Scores are normalized to [0, 1] and reflect the un-quantized base
 * model. Adapters that ship a quantized variant apply their own
 * penalty when constructing RegistryEntry.quality.
 */
export function qualityFor(baseModelId: string): number | null {
  return QUALITY_INFO_BY_BASE_MODEL.get(baseModelId)?.quality ?? null;
}

/**
 * Quality + provenance for a HuggingFace base model id. Use this when
 * constructing a catalog entry that needs both fields (local adapters).
 * Returns null when the model isn't in the benchmark table.
 */
export function qualityInfoFor(baseModelId: string): QualityInfo | null {
  return QUALITY_INFO_BY_BASE_MODEL.get(baseModelId) ?? null;
}

/**
 * Every HF base model id with benchmark coverage. The refresh-local-
 * catalogs script uses this as the discovery universe: each adapter
 * iterates these ids and emits an entry for each it can serve.
 * Ordering is `benchmarks.json` insertion order (mostly quality-desc).
 */
export const benchmarkedBaseModelIds: readonly string[] = [...QUALITY_INFO_BY_BASE_MODEL.keys()];

/**
 * AA facts (price, time-to-first-token) for a benchmarks-keyed id —
 * AA slug for cloud entries, HF base id for local entries. Returns
 * null when the id isn't AA-covered. Used by catalog assembly to
 * derive costTier + frontier + typicalFirstTokenMs deterministically
 * from AA's measured data rather than maintainer editorial.
 */
export function aaFactsFor(id: string): AaFacts | null {
  return AA_FACTS_BY_BASE_MODEL.get(id) ?? null;
}

export const benchmarksGeneratedAt: string = parsed.generatedAt;
