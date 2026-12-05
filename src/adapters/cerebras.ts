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
 * The catalog (cerebras-catalog.json) is kept by hand. No script writes it.
 * `CEREBRAS_API_KEY=... bun run verify-catalogs -- --provider cerebras`
 * checks that the model names still exist at the provider.
 *
 * Cerebras's /models is auth-required and exposes only ids, so the
 * check cannot see contextWindow, tools, vision or costTier. Those are
 * written by hand. The catalog holds no row today.
 */
const catalog: readonly RegistryEntry[] = v
  .parse(CatalogJsonSchema, catalogJson)
  .map((c) => toRegistryEntry(c, 'cerebras'));

export const cerebrasAdapter = createOpenAICompatibleAdapter({
  id: 'cerebras',
  defaultBaseURL: 'https://api.cerebras.ai/v1',
  catalog,
});
