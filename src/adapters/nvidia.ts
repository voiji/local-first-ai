import * as v from 'valibot';
import type { RegistryEntry } from '../registry';
import { modelIdOrThrow } from '../types/branded';
import catalogJson from './nvidia-catalog.json';
import { createOpenAICompatibleAdapter } from './openai-compatible';

/**
 * NVIDIA build (build.nvidia.com) — NVIDIA-hosted catalog with free
 * evaluation tier. OpenAI-wire at https://integrate.api.nvidia.com/v1.
 * Auth: NGC API key.
 *
 * Catalog GENERATED. Pipeline:
 *   nvidia-include.json (editorial: full facts)
 *   + NVIDIA /v1/models (id existence only)
 *   = nvidia-catalog.json
 *
 * Refresh: `NVIDIA_API_KEY=... bun run refresh-catalogs --provider nvidia`
 *
 * DeepSeek-R1 tools=false conservatively (DeepSeek-R1's tool calling
 * varies by deployment; verify against integrate.api.nvidia.com
 * before flipping).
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
    provider: 'nvidia',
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

export const nvidiaAdapter = createOpenAICompatibleAdapter({
  id: 'nvidia',
  defaultBaseURL: 'https://integrate.api.nvidia.com/v1',
  catalog,
});
