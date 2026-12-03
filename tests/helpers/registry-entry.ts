import type { RegistryEntry } from '../../src/registry';
import { modelIdOrThrow } from '../../src/types/branded';

/**
 * A cloud RegistryEntry for unit tests: an anthropic model with every
 * capability but audio, quality 0.5. `overrides` replaces any field.
 */
export const entry = (id: string, overrides: Partial<RegistryEntry> = {}): RegistryEntry => ({
  id: modelIdOrThrow(id),
  provider: 'anthropic',
  local: false,
  quality: 0.5,
  capabilities: { tools: true, vision: true, audio: false, json: true, contextWindow: 200_000 },
  costTier: 'medium',
  frontier: false,
  typicalFirstTokenMs: 700,
  sizeMB: null,
  vramMB: null,
  builtIn: false,
  qualitySource: 'editorial',
  capabilitySource: 'provider',
  ...overrides,
});

/** The same entry, with the quality the ranking tests vary given first. */
export const entryWithQuality = (id: string, quality: number, overrides: Partial<RegistryEntry> = {}): RegistryEntry =>
  entry(id, { quality, ...overrides });
