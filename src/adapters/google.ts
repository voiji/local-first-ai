import { createGoogleGenerativeAI } from '@ai-sdk/google';
import * as v from 'valibot';
import type { RegistryEntry } from '../registry';
import { modelIdOrThrow } from '../types/branded';
import catalogJson from './google-catalog.json';
import type { CloudAdapter, LanguageModelBuilder } from './types';

/**
 * Google Gemini API — native @ai-sdk/google. Provides access to
 * features the OpenAI-wire compatibility endpoint (also exposed by
 * Google) strips: structured output via responseSchema, native
 * safety settings, thinking budget for gemini-2.5 reasoning, native
 * multimodal handling (image / audio / video inputs).
 *
 * Catalog is GENERATED. Pipeline:
 *   src/adapters/google-include.json  (editorial: ids + quality + tools/vision/cost)
 *   + Google /v1beta/models           (deterministic: inputTokenLimit, filter to chat)
 *   = src/adapters/google-catalog.json
 *
 * Google's /models endpoint exposes context limits + supported
 * generation methods (chat vs embedding) but NOT
 * tools/vision/pricing. Those facts come from include.json.
 *
 * Refresh: `GOOGLE_API_KEY=... bun run refresh-catalogs --provider google`
 *
 * Free tier: Gemini API has generous free quota on Flash variants.
 * costTier marks them medium/low so ambition: 'default' won't
 * accidentally route to gemini-2.5-pro (rate-limited paid tier).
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
    provider: 'google',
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

export const googleAdapter: CloudAdapter = {
  id: 'google',
  kind: 'cloud',
  catalog,
  createProvider({ apiKey, baseURL }): LanguageModelBuilder {
    const provider = createGoogleGenerativeAI({
      apiKey,
      ...(baseURL !== undefined && { baseURL }),
    });
    return { languageModel: (suffix) => provider.languageModel(suffix) };
  },
};
