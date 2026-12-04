import { createMistral } from '@ai-sdk/mistral';
import * as v from 'valibot';
import type { RegistryEntry } from '../registry';
import { CatalogJsonSchema, toRegistryEntry } from './catalog';
import catalogJson from './mistral-catalog.json';
import type { CloudAdapter, LanguageModelBuilder } from './types';

/**
 * Mistral La Plateforme — native @ai-sdk/mistral. Provides safePrompt
 * (system safety enforcement), native FIM completion, Pixtral
 * multimodal handling — features OpenAI-wire strips.
 *
 * The catalog (mistral-catalog.json) is kept by hand. No script writes it.
 * `MISTRAL_API_KEY=... bun run verify-catalogs -- --provider mistral`
 * checks that the model names still exist at the provider.
 *
 * Free tier limited to mistral-small daily quota; other entries paid
 * (costTier marks them medium/high so costCeiling: 'standard' filters
 * appropriately).
 */
const catalog: readonly RegistryEntry[] = v
  .parse(CatalogJsonSchema, catalogJson)
  .map((c) => toRegistryEntry(c, 'mistral'));

export const mistralAdapter: CloudAdapter = {
  id: 'mistral',
  kind: 'cloud',
  catalog,
  createProvider({ apiKey, baseURL, headers, fetch }): LanguageModelBuilder {
    const provider = createMistral({
      apiKey,
      ...(baseURL !== undefined && { baseURL }),
      ...(headers !== undefined && { headers }),
      ...(fetch !== undefined && { fetch }),
    });
    return { languageModel: (suffix) => provider.languageModel(suffix) };
  },
};
