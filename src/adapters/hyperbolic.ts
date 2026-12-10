import * as v from 'valibot';
import type { RegistryEntry } from '../registry';
import { CatalogJsonSchema, toRegistryEntry } from './catalog';
import catalogJson from './hyperbolic-catalog.json';
import { createOpenAICompatibleAdapter } from './openai-compatible';

/**
 * Hyperbolic — GPU-hosted open-model inference. OpenAI-wire at
 * https://api.hyperbolic.xyz/v1. Free monthly quota. Hosts the
 * largest open model in the local-first-ai catalog (Llama-3.1-405B).
 *
 * The catalog (hyperbolic-catalog.json) is kept by hand. No script writes it.
 * `HYPERBOLIC_API_KEY=... bun run verify-catalogs -- --provider hyperbolic`
 * checks that the model names still exist at the provider.
 */
const catalog: readonly RegistryEntry[] = v
  .parse(CatalogJsonSchema, catalogJson)
  .map((c) => toRegistryEntry(c, 'hyperbolic'));

export const hyperbolicAdapter = createOpenAICompatibleAdapter({
  id: 'hyperbolic',
  defaultBaseURL: 'https://api.hyperbolic.xyz/v1',
  catalog,
});
