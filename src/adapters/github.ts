import * as v from 'valibot';
import type { RegistryEntry } from '../registry';
import { CatalogJsonSchema, toRegistryEntry } from './catalog';
import catalogJson from './github-catalog.json';
import { createOpenAICompatibleAdapter } from './openai-compatible';

/**
 * GitHub Models — every GitHub user gets free, rate-limited access to
 * a curated catalog (OpenAI / Meta / Mistral / Phi / xAI / Cohere)
 * via OpenAI-wire at https://models.github.ai/inference.
 *
 * Catalog GENERATED via:
 *   github-include.json (editorial: ids + quality) + GitHub
 *   /catalog/models (capabilities[], supported_input_modalities[],
 *   limits.max_input_tokens) → github-catalog.json
 *
 * GitHub catalog listing is public; no token needed for refresh.
 * Inference endpoint requires GitHub PAT with `models` scope.
 *
 * Refresh: `bun run refresh-catalogs --provider github`
 *
 * Two-segment id namespace — upstream-org prefix preserved
 * (`openai/`, `meta/`, `microsoft/`). ModelId regex permits '/' in
 * the suffix.
 */
const catalog: readonly RegistryEntry[] = v
  .parse(CatalogJsonSchema, catalogJson)
  .map((c) => toRegistryEntry(c, 'github'));

export const githubAdapter = createOpenAICompatibleAdapter({
  id: 'github',
  defaultBaseURL: 'https://models.github.ai/inference',
  catalog,
});
