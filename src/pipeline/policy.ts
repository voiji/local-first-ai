import type { RegistryEntry } from '../registry';
import type { RequiredCapabilities } from './capability';
import { LONG_CONTEXT_TOKENS } from './constants';

export { LONG_CONTEXT_TOKENS };

export interface PolicyConfig {
  readonly privacy: 'local' | 'any';
  readonly ambition: 'default' | 'high';
}

export function filterEligible(
  caps: RequiredCapabilities,
  config: PolicyConfig,
  entries: readonly RegistryEntry[],
): readonly RegistryEntry[] {
  return entries.filter((entry) => {
    if (config.privacy === 'local' && !entry.local) return false;
    if (config.ambition === 'default' && entry.frontier) return false;
    if (caps.tools && !entry.capabilities.tools) return false;
    if (caps.json && !entry.capabilities.json) return false;
    if (caps.vision && !entry.capabilities.vision) return false;
    if (caps.longContext && entry.capabilities.contextWindow < LONG_CONTEXT_TOKENS) return false;
    return true;
  });
}
