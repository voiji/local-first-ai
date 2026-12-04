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
 * The catalog (github-catalog.json) is kept by hand. No script writes it.
 * `bun run verify-catalogs -- --provider github`
 * checks that the model names still exist at the provider.
 *
 * GitHub catalog listing is public; no token needed for the check.
 * Inference endpoint requires GitHub PAT with `models` scope.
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
