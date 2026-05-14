import * as v from 'valibot';
import type { RegistryEntry } from '../registry';
import { modelIdOrThrow } from '../types/branded';
import catalogJson from './groq-catalog.json';
import { createOpenAICompatibleAdapter } from './openai-compatible';

/**
 * Groq — ultra-fast Llama / Qwen / GPT-OSS hosting on OpenAI wire.
 * Custom inference silicon delivers token throughput several × higher
 * than mainstream GPU stacks (~280 tok/s on 70B, ~750 tok/s on 8B).
 * Free tier: per-account daily request + token quota.
 *
 * Catalog is GENERATED — do not hand-edit `groq-catalog.json`.
 * Pipeline:
 *   src/adapters/groq-include.json  (editorial: ids, quality, tool/vision/cost facts)
 *   + Groq /openai/v1/models         (deterministic: contextWindow, active flag)
 *   = src/adapters/groq-catalog.json
 *
 * Note: Groq's /models endpoint only exposes contextWindow + active
 * flag. Tools/vision/costTier facts must come from include.json
 * (operator-curated). The merge resolves provider-fact-or-include-fact
 * per field; provider wins when both present.
 *
 * Refresh: `GROQ_API_KEY=... bun run refresh-catalogs --provider groq`
 * (auth required — no public listing)
 *
 * Same honest-quality-scoring caveat as other free providers (see
 * openrouter.ts header for details + escape hatches).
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
    provider: 'groq',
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

export const groqAdapter = createOpenAICompatibleAdapter({
  id: 'groq',
  defaultBaseURL: 'https://api.groq.com/openai/v1',
  catalog,
});
