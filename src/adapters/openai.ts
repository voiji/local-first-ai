import { createOpenAI } from '@ai-sdk/openai';
import * as v from 'valibot';
import type { RegistryEntry } from '../registry';
import { CatalogJsonSchema, toRegistryEntry } from './catalog';
import catalogJson from './openai-catalog.json';
import type { CloudAdapter, LanguageModelBuilder } from './types';

/**
 * Canonical OpenAI — native @ai-sdk/openai. Provides responses API,
 * reasoning effort for o-series, structured output v2 — features the
 * OpenAI-compatible adapters strip to avoid 400s on downstream
 * providers.
 *
 * The catalog (openai-catalog.json) is kept by hand. No script writes it.
 * `OPENAI_API_KEY=... bun run verify-catalogs -- --provider openai`
 * checks that the model names still exist at the provider.
 *
 * gpt-5 marked `frontier: true` (excluded from costCeiling: 'standard').
 */
const catalog: readonly RegistryEntry[] = v
  .parse(CatalogJsonSchema, catalogJson)
  .map((c) => toRegistryEntry(c, 'openai'));

export const openaiAdapter: CloudAdapter = {
  id: 'openai',
  kind: 'cloud',
  catalog,
  createProvider({ apiKey, baseURL, headers, fetch }): LanguageModelBuilder {
    const provider = createOpenAI({
      apiKey,
      ...(baseURL !== undefined && { baseURL }),
      ...(headers !== undefined && { headers }),
      ...(fetch !== undefined && { fetch }),
    });
    return { languageModel: (suffix) => provider.languageModel(suffix) };
  },
};
