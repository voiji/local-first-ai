import * as v from 'valibot';
import type { RegistryEntry } from '../registry';
import { modelIdOrThrow } from '../types/branded';
import { createOpenAICompatibleAdapter } from './openai-compatible';
import catalogJson from './sambanova-catalog.json';

/**
 * SambaNova Cloud — Reconfigurable Dataflow Unit silicon hosting
 * Llama / DeepSeek / Qwen variants. OpenAI-wire at
 * https://api.sambanova.ai/v1. Free per-account daily quota.
 *
 * Catalog GENERATED. Pipeline:
 *   sambanova-include.json (editorial: full facts)
 *   + SambaNova /v1/models (id existence only)
 *   = sambanova-catalog.json
 *
 * Refresh: `SAMBANOVA_API_KEY=... bun run refresh-catalogs --provider sambanova`
 *
 * Model id namespace differs — SambaNova uses PascalCase model names
 * without upstream-org prefix (`DeepSeek-R1`, not `deepseek-ai/...`).
 * ModelId regex permits mixed case in suffix; round-trips cleanly.
 *
 * DeepSeek-R1 tools=false conservative (same rationale as NVIDIA
 * adapter; verify before flipping).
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
    provider: 'sambanova',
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

export const sambanovaAdapter = createOpenAICompatibleAdapter({
  id: 'sambanova',
  defaultBaseURL: 'https://api.sambanova.ai/v1',
  catalog,
});
