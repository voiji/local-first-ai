import * as v from 'valibot';
import type { RegistryEntry } from '../registry';
import { CatalogJsonSchema, toRegistryEntry } from './catalog';
import catalogJson from './groq-catalog.json';
import { createOpenAICompatibleAdapter } from './openai-compatible';

/**
 * Groq — ultra-fast Llama / Qwen / GPT-OSS hosting on OpenAI wire.
 * Custom silicon ~5× throughput vs GPU stacks (~280 tok/s on 70B,
 * ~750 tok/s on 8B). Free tier per-account daily quota.
 *
 * The catalog (groq-catalog.json) is kept by hand. No script writes it.
 * `GROQ_API_KEY=... bun run verify-catalogs -- --provider groq`
 * checks that the model names still exist at the provider.
 *
 * Groq's /models exposes only contextWindow + active, so the check
 * cannot see tools, vision or costTier. Those are written by hand.
 *
 * Same honest-quality-scoring caveat as openrouter.ts.
 */
const catalog: readonly RegistryEntry[] = v
  .parse(CatalogJsonSchema, catalogJson)
  .map((c) => toRegistryEntry(c, 'groq'));

export const groqAdapter = createOpenAICompatibleAdapter({
  id: 'groq',
  defaultBaseURL: 'https://api.groq.com/openai/v1',
  catalog,
});
