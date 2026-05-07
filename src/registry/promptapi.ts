import { modelIdOrThrow } from '../types/branded';
import type { RegistryEntry } from './index';

/**
 * Chrome's Built-in Prompt API model. One canonical entry per session
 * because the browser exposes a single underlying engine (Gemini Nano
 * variant). Quality score is a conservative best-guess; refresh script
 * can retune.
 */
export const promptApi: readonly RegistryEntry[] = [
  {
    id: modelIdOrThrow('prompt-api/text'),
    provider: 'prompt-api',
    local: true,
    quality: 0.4,
    capabilities: { tools: false, vision: false, audio: false, json: false, contextWindow: 4_000 },
    costTier: 'free',
    frontier: false,
    typicalFirstTokenMs: 100,
    sizeMB: 0,
    vramMB: 0,
    builtIn: true,
  },
];
