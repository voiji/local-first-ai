import { createGoogleGenerativeAI } from '@ai-sdk/google';
import * as v from 'valibot';
import type { RegistryEntry } from '../registry';
import { CatalogJsonSchema, toRegistryEntry } from './catalog';
import catalogJson from './google-catalog.json';
import type { CloudAdapter, LanguageModelBuilder } from './types';

/**
 * Google Gemini API — native @ai-sdk/google. Provides responseSchema
 * structured output, native safety settings, thinking budget for
 * Gemini 2.5, native multimodal (image/audio/video) — features
 * stripped by the OpenAI-compatible endpoint Google also exposes.
 *
 * Catalog GENERATED via:
 *   google-include.json (editorial) + Google /v1beta/models
 *   (inputTokenLimit + chat-method filter) → google-catalog.json
 *
 * Refresh: `GOOGLE_API_KEY=... bun run refresh-catalogs --provider google`
 *
 * gemini-2.5-pro marked `frontier: true` (paid, rate-limited tier).
 */
const catalog: readonly RegistryEntry[] = v
  .parse(CatalogJsonSchema, catalogJson)
  .map((c) => toRegistryEntry(c, 'google'));

export const googleAdapter: CloudAdapter = {
  id: 'google',
  kind: 'cloud',
  catalog,
  createProvider({ apiKey, baseURL, headers, fetch }): LanguageModelBuilder {
    const provider = createGoogleGenerativeAI({
      apiKey,
      ...(baseURL !== undefined && { baseURL }),
      ...(headers !== undefined && { headers }),
      ...(fetch !== undefined && { fetch }),
    });
    return { languageModel: (suffix) => provider.languageModel(suffix) };
  },
};
