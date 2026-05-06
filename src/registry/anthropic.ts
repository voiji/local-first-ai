import { modelIdOrThrow } from '../types/branded';
import type { RegistryEntry } from './index';

export const anthropic: readonly RegistryEntry[] = [
  {
    id: modelIdOrThrow('anthropic/claude-opus-4-7'),
    provider: 'anthropic',
    local: false,
    quality: 0.94,
    capabilities: { tools: true, vision: true, audio: false, json: true, contextWindow: 200_000 },
    costTier: 'high',
    frontier: true,
    typicalFirstTokenMs: 1100,
    sizeMB: null,
  },
  {
    id: modelIdOrThrow('anthropic/claude-sonnet-4-6'),
    provider: 'anthropic',
    local: false,
    quality: 0.88,
    capabilities: { tools: true, vision: true, audio: false, json: true, contextWindow: 200_000 },
    costTier: 'medium',
    frontier: false,
    typicalFirstTokenMs: 700,
    sizeMB: null,
  },
  {
    id: modelIdOrThrow('anthropic/claude-sonnet-4-5'),
    provider: 'anthropic',
    local: false,
    quality: 0.83,
    capabilities: { tools: true, vision: true, audio: false, json: true, contextWindow: 200_000 },
    costTier: 'medium',
    frontier: false,
    typicalFirstTokenMs: 700,
    sizeMB: null,
  },
  {
    id: modelIdOrThrow('anthropic/claude-haiku-4-5'),
    provider: 'anthropic',
    local: false,
    quality: 0.78,
    capabilities: { tools: true, vision: true, audio: false, json: true, contextWindow: 200_000 },
    costTier: 'low',
    frontier: false,
    typicalFirstTokenMs: 450,
    sizeMB: null,
  },
];
