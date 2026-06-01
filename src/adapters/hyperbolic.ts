import * as v from 'valibot';
import type { RegistryEntry } from '../registry';
import { CatalogJsonSchema, toRegistryEntry } from './catalog';
import catalogJson from './hyperbolic-catalog.json';
import { createOpenAICompatibleAdapter } from './openai-compatible';

/**
 * Hyperbolic — GPU-hosted open-model inference. OpenAI-wire at
 * https://api.hyperbolic.xyz/v1. Free monthly quota. Hosts the
 * largest open model in the ai-router catalog (Llama-3.1-405B).
 *
 * Catalog GENERATED via:
 *   hyperbolic-include.json (editorial: full facts) + Hyperbolic
 *   /v1/models (id existence only) → hyperbolic-catalog.json
 *
 * Refresh: `HYPERBOLIC_API_KEY=... bun run refresh-catalogs --provider hyperbolic`
 */
const catalog: readonly RegistryEntry[] = v
  .parse(CatalogJsonSchema, catalogJson)
  .map((c) => toRegistryEntry(c, 'hyperbolic'));

export const hyperbolicAdapter = createOpenAICompatibleAdapter({
  id: 'hyperbolic',
  defaultBaseURL: 'https://api.hyperbolic.xyz/v1',
  catalog,
});
