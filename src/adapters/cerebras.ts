import * as v from 'valibot';
import type { RegistryEntry } from '../registry';
import { CatalogJsonSchema, toRegistryEntry } from './catalog';
import catalogJson from './cerebras-catalog.json';
import { createOpenAICompatibleAdapter } from './openai-compatible';

/**
 * Cerebras — wafer-scale RDU inference silicon hosting Llama / Qwen
 * variants. ~2000 tok/s on Llama-3.3-70B (fastest open-model
 * throughput in production). Free per-account daily quota.
 *
 * Catalog GENERATED via:
 *   cerebras-include.json (editorial: full facts) + Cerebras
 *   /v1/models (id existence only) → cerebras-catalog.json
 *
 * Cerebras's /models is auth-required and exposes only ids; include
 * carries contextWindow / tools / vision / costTier.
 *
 * Refresh: `CEREBRAS_API_KEY=... bun run refresh-catalogs --provider cerebras`
 */
const catalog: readonly RegistryEntry[] = v
  .parse(CatalogJsonSchema, catalogJson)
  .map((c) => toRegistryEntry(c, 'cerebras'));

export const cerebrasAdapter = createOpenAICompatibleAdapter({
  id: 'cerebras',
  defaultBaseURL: 'https://api.cerebras.ai/v1',
  catalog,
});
