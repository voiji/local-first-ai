import * as v from 'valibot';
import type { RegistryEntry } from '../registry';
import { CatalogJsonSchema, toRegistryEntry } from './catalog';
import catalogJson from './nvidia-catalog.json';
import { createOpenAICompatibleAdapter } from './openai-compatible';

/**
 * NVIDIA build (build.nvidia.com) — NVIDIA-hosted catalog with free
 * evaluation tier. OpenAI-wire at https://integrate.api.nvidia.com/v1.
 *
 * The catalog (nvidia-catalog.json) is kept by hand. No script writes it.
 * `NVIDIA_API_KEY=... bun run verify-catalogs -- --provider nvidia`
 * checks that the model names still exist at the provider.
 *
 * DeepSeek-R1 marked tools=false conservatively (DeepSeek-R1 tool
 * calling varies by deployment; verify against integrate.api.nvidia.com
 * before flipping).
 */
const catalog: readonly RegistryEntry[] = v
  .parse(CatalogJsonSchema, catalogJson)
  .map((c) => toRegistryEntry(c, 'nvidia'));

export const nvidiaAdapter = createOpenAICompatibleAdapter({
  id: 'nvidia',
  defaultBaseURL: 'https://integrate.api.nvidia.com/v1',
  catalog,
});
