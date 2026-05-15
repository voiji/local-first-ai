import * as v from 'valibot';
import type { QualitySource } from '.';
import benchmarks from './benchmarks.json';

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
   * Provenance of `quality`. Defaults to `'editorial'` so existing
   * benchmarks.json entries without the field still parse cleanly;
   * Phase D refresh writes it explicit when AA data lands.
   */
  qualitySource: v.optional(v.picklist(['aa', 'hf-blend', 'editorial']), 'editorial'),
  /** Artificial Analysis Intelligence Index, normalized to [0, 1]. */
  aaIntelligence: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(1))),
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

interface QualityInfo {
  readonly quality: number;
  readonly qualitySource: QualitySource;
}

const QUALITY_INFO_BY_BASE_MODEL: ReadonlyMap<string, QualityInfo> = new Map(
  Object.entries(parsed.models).map(([id, entry]) => [
    id,
    { quality: entry.quality, qualitySource: entry.qualitySource },
  ]),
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

export const benchmarksGeneratedAt: string = parsed.generatedAt;
