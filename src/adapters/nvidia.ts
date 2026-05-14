import * as v from 'valibot';
import type { RegistryEntry } from '../registry';
import { CatalogJsonSchema, toRegistryEntry } from './catalog';
import catalogJson from './nvidia-catalog.json';
import { createOpenAICompatibleAdapter } from './openai-compatible';

/**
 * NVIDIA build (build.nvidia.com) — NVIDIA-hosted catalog with free
 * evaluation tier. OpenAI-wire at https://integrate.api.nvidia.com/v1.
 *
 * Catalog GENERATED via:
 *   nvidia-include.json (editorial: full facts) + NVIDIA /v1/models
 *   (id existence only) → nvidia-catalog.json
 *
 * DeepSeek-R1 marked tools=false conservatively (DeepSeek-R1 tool
 * calling varies by deployment; verify against integrate.api.nvidia.com
 * before flipping).
 *
 * Refresh: `NVIDIA_API_KEY=... bun run refresh-catalogs --provider nvidia`
 */
const catalog: readonly RegistryEntry[] = v
  .parse(CatalogJsonSchema, catalogJson)
  .map((c) => toRegistryEntry(c, 'nvidia'));

export const nvidiaAdapter = createOpenAICompatibleAdapter({
  id: 'nvidia',
  defaultBaseURL: 'https://integrate.api.nvidia.com/v1',
  catalog,
});
