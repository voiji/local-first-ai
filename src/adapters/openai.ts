import { createOpenAI } from '@ai-sdk/openai';
import * as v from 'valibot';
import type { RegistryEntry } from '../registry';
import { modelIdOrThrow } from '../types/branded';
import catalogJson from './openai-catalog.json';
import type { CloudAdapter, LanguageModelBuilder } from './types';

/**
 * Canonical OpenAI — native @ai-sdk/openai. Provides access to
 * features the OpenAI-compatible adapters strip: responses API,
 * reasoning effort param for o-series, structured output v2 with
 * responseFormat: json_schema, vision via image_url content parts.
 *
 * Catalog GENERATED. Pipeline:
 *   src/adapters/openai-include.json  (editorial: ids + facts)
 *   + OpenAI /v1/models                (id existence only — listing has
 *                                       basic OpenAI-wire shape)
 *   = src/adapters/openai-catalog.json
 *
 * OpenAI's /v1/models returns standard OpenAI-wire shape with id +
 * created + owned_by, no capabilities or context window. include.json
 * carries the full fact set.
 *
 * Refresh: `OPENAI_API_KEY=... bun run refresh-catalogs --provider openai`
 *
 * gpt-5 marked `frontier: true` — excluded from `ambition: 'default'`.
 * Same rationale as Claude Opus and Gemini 2.5 Pro: top-tier paid
 * entry that shouldn't be the default-route surprise.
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
    provider: 'openai',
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

export const openaiAdapter: CloudAdapter = {
  id: 'openai',
  kind: 'cloud',
  catalog,
  createProvider({ apiKey, baseURL }): LanguageModelBuilder {
    const provider = createOpenAI({
      apiKey,
      ...(baseURL !== undefined && { baseURL }),
    });
    return { languageModel: (suffix) => provider.languageModel(suffix) };
  },
};
