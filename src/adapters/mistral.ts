import { createMistral } from '@ai-sdk/mistral';
import * as v from 'valibot';
import type { RegistryEntry } from '../registry';
import { modelIdOrThrow } from '../types/branded';
import catalogJson from './mistral-catalog.json';
import type { CloudAdapter, LanguageModelBuilder } from './types';

/**
 * Mistral La Plateforme — native @ai-sdk/mistral. Provides features
 * the OpenAI-wire compatibility endpoint doesn't expose cleanly:
 * safePrompt (system safety enforcement), native FIM completion,
 * Pixtral multimodal handling. Worth a dedicated adapter rather
 * than routing through createOpenAICompatibleAdapter.
 *
 * Catalog is GENERATED. Pipeline:
 *   src/adapters/mistral-include.json  (editorial: ids + quality)
 *   + Mistral /v1/models                (deterministic: capabilities)
 *   = src/adapters/mistral-catalog.json
 *
 * Mistral's listing exposes rich capabilities (function_calling,
 * vision, max_context_length, deprecation flag). The probe filters
 * deprecated entries and maps the capability fields directly.
 *
 * Refresh: `MISTRAL_API_KEY=... bun run refresh-catalogs --provider mistral`
 *
 * Free tier: limited daily quota on mistral-small-latest only. Other
 * entries are paid; costTier marks them medium/high so consumers
 * targeting `ambition: 'default'` get them gated appropriately.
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
    provider: 'mistral',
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

export const mistralAdapter: CloudAdapter = {
  id: 'mistral',
  kind: 'cloud',
  catalog,
  createProvider({ apiKey, baseURL }): LanguageModelBuilder {
    const provider = createMistral({
      apiKey,
      ...(baseURL !== undefined && { baseURL }),
    });
    return { languageModel: (suffix) => provider.languageModel(suffix) };
  },
};
