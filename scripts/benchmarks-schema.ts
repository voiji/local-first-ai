/**
 * Shared Valibot schema for data/benchmarks.json. Source of truth for
 * both the writer (scripts/refresh-benchmarks.ts) and read-side tools
 * (bin/llm-bench.ts). Promoting this to its own module avoids the
 * read-side reconstructing the shape and drifting from the write-side
 * contract.
 *
 * Scope deliberately small: schemas + inferred types only. No fetchers,
 * no derivation rules, no I/O.
 */
import * as v from 'valibot';

export const HFBenchmarksSchema = v.object({
  ifeval: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(1))),
  bbh: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(1))),
  math: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(1))),
  gpqa: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(1))),
  musr: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(1))),
  mmluPro: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(1))),
});

export const BenchmarkEntrySchema = v.object({
  quality: v.pipe(v.number(), v.minValue(0), v.maxValue(1)),
  qualitySource: v.optional(v.picklist(['aa', 'hf-blend', 'editorial', 'unknown']), 'editorial'),
  aaIntelligence: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(1))),
  /**
   * USD per 1M tokens, AA's blended 3:1 (input:output) composite.
   * Used by catalog assembly to derive costTier bands.
   */
  aaPricePerMTok: v.optional(v.pipe(v.number(), v.minValue(0))),
  /**
   * Median time-to-first-token in seconds, from AA. Used by catalog
   * assembly to derive typicalFirstTokenMs (× 1000).
   */
  aaTimeToFirstTokenSeconds: v.optional(v.pipe(v.number(), v.minValue(0))),
  hfAverage: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(1))),
  hfBenchmarks: v.optional(HFBenchmarksSchema),
  arenaElo: v.optional(v.pipe(v.number(), v.minValue(0))),
  notes: v.optional(v.string()),
});

export const BenchmarksFileSchema = v.object({
  generatedAt: v.string(),
  source: v.optional(v.string()),
  models: v.record(v.string(), BenchmarkEntrySchema),
});

export type BenchmarkEntry = v.InferOutput<typeof BenchmarkEntrySchema>;
export type BenchmarksFile = v.InferOutput<typeof BenchmarksFileSchema>;
