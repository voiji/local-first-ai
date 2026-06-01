import { createAnthropic } from '@ai-sdk/anthropic';
import * as v from 'valibot';
import type { RegistryEntry } from '../registry';
import catalogJson from './anthropic-catalog.json';
import { CatalogJsonSchema, toRegistryEntry } from './catalog';
import type { CloudAdapter, LanguageModelBuilder } from './types';

/**
 * Anthropic — native @ai-sdk/anthropic. Provides prompt caching,
 * extended thinking, citations, computer-use tools, server-side
 * cache control — features the OpenAI-wire compat adapters strip.
 *
 * Catalog GENERATED via:
 *   anthropic-include.json (editorial) + Anthropic /v1/models (id-only)
 *   → anthropic-catalog.json
 *
 * Anthropic uses x-api-key + anthropic-version headers (not Bearer);
 * handled by the probe definition in scripts/provider-probes.ts.
 *
 * Refresh: `ANTHROPIC_API_KEY=... bun run refresh-catalogs --provider anthropic`
 *
 * claude-opus-4-7 marked `frontier: true` (excluded from
 * costCeiling: 'standard'; consumer opts into top-tier explicitly).
 */
const catalog: readonly RegistryEntry[] = v
  .parse(CatalogJsonSchema, catalogJson)
  .map((c) => toRegistryEntry(c, 'anthropic'));

export const anthropicAdapter: CloudAdapter = {
  id: 'anthropic',
  kind: 'cloud',
  catalog,
  createProvider({ apiKey, baseURL, headers, fetch }): LanguageModelBuilder {
    const provider = createAnthropic({
      apiKey,
      ...(baseURL !== undefined && { baseURL }),
      ...(headers !== undefined && { headers }),
      ...(fetch !== undefined && { fetch }),
    });
    return { languageModel: (suffix) => provider.languageModel(suffix) };
  },
};
