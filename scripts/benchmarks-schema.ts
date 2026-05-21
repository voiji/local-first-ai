/**
 * Shared Valibot schema for data/benchmarks.json. Source of truth for
 * both the writer (scripts/refresh-benchmarks.ts) and read-side tools
 * (bin/llm-bench.ts). Promoting this to its own module avoids the
 * read-side reconstructing the shape and drifting from the write-side
 * contract.
 *
 * Type pattern: hand-written interface + `v.GenericSchema<T>`-annotated
 * schema + bidirectional IsEqual drift check. Possible here because all
 * optional fields use `v.exactOptional` without defaults — Valibot's
 * structural-output view and `v.InferOutput` agree.
 */
import * as v from 'valibot';

type IsEqual<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

export interface HFBenchmarks {
  ifeval?: number;
  bbh?: number;
  math?: number;
  gpqa?: number;
  musr?: number;
  mmluPro?: number;
}

export interface BenchmarkEntry {
  quality: number;
  qualitySource: 'aa' | 'hf-blend' | 'editorial' | 'unknown';
  aaIntelligence?: number;
  /** USD per 1M tokens, AA's blended 3:1 (input:output) composite. */
  aaPricePerMTok?: number;
  /** Median time-to-first-token in seconds, from AA. */
  aaTimeToFirstTokenSeconds?: number;
  hfAverage?: number;
  hfBenchmarks?: HFBenchmarks;
  arenaElo?: number;
  notes?: string;
}

export interface BenchmarksFile {
  generatedAt: string;
  source?: string;
  models: Record<string, BenchmarkEntry>;
}

const HFBenchmarksSchemaImpl = v.object({
  ifeval: v.exactOptional(v.pipe(v.number(), v.minValue(0), v.maxValue(1))),
  bbh: v.exactOptional(v.pipe(v.number(), v.minValue(0), v.maxValue(1))),
  math: v.exactOptional(v.pipe(v.number(), v.minValue(0), v.maxValue(1))),
  gpqa: v.exactOptional(v.pipe(v.number(), v.minValue(0), v.maxValue(1))),
  musr: v.exactOptional(v.pipe(v.number(), v.minValue(0), v.maxValue(1))),
  mmluPro: v.exactOptional(v.pipe(v.number(), v.minValue(0), v.maxValue(1))),
});
export const HFBenchmarksSchema: v.GenericSchema<HFBenchmarks> = HFBenchmarksSchemaImpl;
const _checkHFBenchmarks: IsEqual<v.InferOutput<typeof HFBenchmarksSchemaImpl>, HFBenchmarks> = true;

const BenchmarkEntrySchemaImpl = v.object({
  quality: v.pipe(v.number(), v.minValue(0), v.maxValue(1)),
  qualitySource: v.picklist(['aa', 'hf-blend', 'editorial', 'unknown']),
  aaIntelligence: v.exactOptional(v.pipe(v.number(), v.minValue(0), v.maxValue(1))),
  aaPricePerMTok: v.exactOptional(v.pipe(v.number(), v.minValue(0))),
  aaTimeToFirstTokenSeconds: v.exactOptional(v.pipe(v.number(), v.minValue(0))),
  hfAverage: v.exactOptional(v.pipe(v.number(), v.minValue(0), v.maxValue(1))),
  hfBenchmarks: v.exactOptional(HFBenchmarksSchemaImpl),
  arenaElo: v.exactOptional(v.pipe(v.number(), v.minValue(0))),
  notes: v.exactOptional(v.string()),
});
export const BenchmarkEntrySchema: v.GenericSchema<BenchmarkEntry> = BenchmarkEntrySchemaImpl;
const _checkBenchmarkEntry: IsEqual<v.InferOutput<typeof BenchmarkEntrySchemaImpl>, BenchmarkEntry> = true;

const BenchmarksFileSchemaImpl = v.object({
  generatedAt: v.string(),
  source: v.exactOptional(v.string()),
  models: v.record(v.string(), BenchmarkEntrySchemaImpl),
});
export const BenchmarksFileSchema: v.GenericSchema<BenchmarksFile> = BenchmarksFileSchemaImpl;
const _checkBenchmarksFile: IsEqual<v.InferOutput<typeof BenchmarksFileSchemaImpl>, BenchmarksFile> = true;
