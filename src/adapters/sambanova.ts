import * as v from 'valibot';
import type { RegistryEntry } from '../registry';
import { CatalogJsonSchema, toRegistryEntry } from './catalog';
import { createOpenAICompatibleAdapter } from './openai-compatible';
import catalogJson from './sambanova-catalog.json';

/**
 * SambaNova Cloud — RDU silicon hosting Llama / DeepSeek / Qwen
 * variants. OpenAI-wire at https://api.sambanova.ai/v1. Free
 * per-account daily quota.
 *
 * Catalog GENERATED via:
 *   sambanova-include.json (editorial: full facts) + SambaNova
 *   /v1/models (id existence only) → sambanova-catalog.json
 *
 * Refresh: `SAMBANOVA_API_KEY=... bun run refresh-catalogs --provider sambanova`
 *
 * Model id namespace: PascalCase names without upstream-org prefix
 * (`DeepSeek-R1`, not `deepseek-ai/...`). ModelId regex permits
 * mixed case in suffix.
 */
const catalog: readonly RegistryEntry[] = v
  .parse(CatalogJsonSchema, catalogJson)
  .map((c) => toRegistryEntry(c, 'sambanova'));

export const sambanovaAdapter = createOpenAICompatibleAdapter({
  id: 'sambanova',
  defaultBaseURL: 'https://api.sambanova.ai/v1',
  catalog,
});
