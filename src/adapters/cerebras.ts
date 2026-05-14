import * as v from 'valibot';
import type { RegistryEntry } from '../registry';
import { modelIdOrThrow } from '../types/branded';
import catalogJson from './cerebras-catalog.json';
import { createOpenAICompatibleAdapter } from './openai-compatible';

/**
 * Cerebras — wafer-scale RDU inference silicon hosting Llama / Qwen
 * variants. Fastest open-model throughput in production (~2000 tok/s
 * on Llama-3.3-70B). Free tier per-account daily quota.
 *
 * Catalog is GENERATED. Pipeline:
 *   src/adapters/cerebras-include.json   (editorial: full facts)
 *   + Cerebras /v1/models                 (id existence only — listing has
 *                                          minimal metadata)
 *   = src/adapters/cerebras-catalog.json
 *
 * Refresh: `CEREBRAS_API_KEY=... bun run refresh-catalogs --provider cerebras`
 *
 * Cerebras's /models endpoint is auth-required and only exposes ids
 * (extractIdsOnly), so include.json carries the full fact set
 * (contextWindow, tools, vision, costTier). Listing fetch verifies
 * the id still exists.
 *
 * Same honest-quality-scoring caveat as other free providers (see
 * openrouter.ts header).
 */

const CatalogJsonSchema = v.array(
  v.object({
    id: v.string(),
    quality: v.pipe(v.number(), v.minValue(0), v.maxValue(1)),
    contextWindow: v.number(),
    tools: v.boolean(),
    vision: v.boolean(),
    costTier: v.picklist(['free', 'low', 'medium', 'high']),
    frontier: v.optional(v.boolean(), false),
    typicalFirstTokenMs: v.number(),
  }),
);

function toEntry(c: v.InferOutput<typeof CatalogJsonSchema>[number]): RegistryEntry {
  return {
    id: modelIdOrThrow(c.id),
    provider: 'cerebras',
    local: false,
    quality: c.quality,
    capabilities: {
      tools: c.tools,
      vision: c.vision,
      audio: false,
      json: true,
      contextWindow: c.contextWindow,
    },
    costTier: c.costTier,
    frontier: c.frontier,
    typicalFirstTokenMs: c.typicalFirstTokenMs,
    sizeMB: null,
    vramMB: null,
    builtIn: false,
  };
}

const catalog: readonly RegistryEntry[] = v.parse(CatalogJsonSchema, catalogJson).map(toEntry);

export const cerebrasAdapter = createOpenAICompatibleAdapter({
  id: 'cerebras',
  defaultBaseURL: 'https://api.cerebras.ai/v1',
  catalog,
});
