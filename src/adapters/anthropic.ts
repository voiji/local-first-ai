import { createAnthropic } from '@ai-sdk/anthropic';
import * as v from 'valibot';
import type { RegistryEntry } from '../registry';
import { modelIdOrThrow } from '../types/branded';
import catalogJson from './anthropic-catalog.json';
import type { CloudAdapter, LanguageModelBuilder } from './types';

/**
 * Anthropic — native @ai-sdk/anthropic. Provides access to features
 * the OpenAI-wire compat adapters strip: prompt caching, extended
 * thinking, citations, computer-use tools, server-side cache control.
 *
 * Catalog GENERATED. Pipeline:
 *   src/adapters/anthropic-include.json  (editorial: ids + facts)
 *   + Anthropic /v1/models                (id existence only — no
 *                                          capability metadata in listing)
 *   = src/adapters/anthropic-catalog.json
 *
 * Anthropic's /v1/models returns just id + display_name + created_at;
 * no contextWindow or capabilities. include.json carries the full
 * fact set. Auth: x-api-key header (not Bearer) + required
 * anthropic-version header — both handled by the probe definition.
 *
 * Refresh: `ANTHROPIC_API_KEY=... bun run refresh-catalogs --provider anthropic`
 *
 * claude-opus-4-7 marked `frontier: true` — excluded from
 * `ambition: 'default'`. Consumer must explicitly request
 * `ambition: 'high'` to route to it. Editorial: Opus is the top-tier
 * (most expensive, slowest) entry; default-routing to it would
 * surprise cost-conscious consumers.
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
    provider: 'anthropic',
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

export const anthropicAdapter: CloudAdapter = {
  id: 'anthropic',
  kind: 'cloud',
  catalog,
  createProvider({ apiKey, baseURL }): LanguageModelBuilder {
    const provider = createAnthropic({
      apiKey,
      ...(baseURL !== undefined && { baseURL }),
    });
    return { languageModel: (suffix) => provider.languageModel(suffix) };
  },
};
