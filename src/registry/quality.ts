import * as v from 'valibot';
import benchmarks from './benchmarks.json';

const ModelEntrySchema = v.object({
  quality: v.pipe(v.number(), v.minValue(0), v.maxValue(1)),
  hfAverage: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(1))),
  arenaElo: v.optional(v.pipe(v.number(), v.minValue(0))),
  notes: v.optional(v.string()),
});

const BenchmarksSchema = v.object({
  generatedAt: v.pipe(v.string(), v.isoTimestamp()),
  source: v.optional(v.string()),
  models: v.record(v.string(), ModelEntrySchema),
});

const parsed = v.parse(BenchmarksSchema, benchmarks);

const QUALITY_BY_BASE_MODEL: ReadonlyMap<string, number> = new Map(
  Object.entries(parsed.models).map(([id, entry]) => [id, entry.quality]),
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
  return QUALITY_BY_BASE_MODEL.get(baseModelId) ?? null;
}

export const benchmarksGeneratedAt: string = parsed.generatedAt;
