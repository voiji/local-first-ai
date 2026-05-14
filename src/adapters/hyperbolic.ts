import * as v from 'valibot';
import type { RegistryEntry } from '../registry';
import { modelIdOrThrow } from '../types/branded';
import catalogJson from './hyperbolic-catalog.json';
import { createOpenAICompatibleAdapter } from './openai-compatible';

/**
 * Hyperbolic — GPU-hosted open-model inference. OpenAI-wire at
 * https://api.hyperbolic.xyz/v1. Free monthly quota. Hosts the
 * largest open model in the smart-llm catalog (Llama-3.1-405B).
 *
 * Catalog GENERATED. Pipeline:
 *   hyperbolic-include.json (editorial: full facts)
 *   + Hyperbolic /v1/models (id existence only)
 *   = hyperbolic-catalog.json
 *
 * Refresh: `HYPERBOLIC_API_KEY=... bun run refresh-catalogs --provider hyperbolic`
 *
 * Same honest-quality-scoring caveat as other free providers.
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
    provider: 'hyperbolic',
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

export const hyperbolicAdapter = createOpenAICompatibleAdapter({
  id: 'hyperbolic',
  defaultBaseURL: 'https://api.hyperbolic.xyz/v1',
  catalog,
});
