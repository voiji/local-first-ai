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
 * Catalog GENERATED via:
 *   groq-include.json (editorial: ids + facts) + Groq /openai/v1/models
 *   (context_window + active flag) → groq-catalog.json
 *
 * Groq's /models exposes only contextWindow + active; tools/vision/
 * costTier come from include.json overrides.
 *
 * Refresh: `GROQ_API_KEY=... bun run refresh-catalogs --provider groq`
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
