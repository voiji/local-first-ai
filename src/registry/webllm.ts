import { modelIdOrThrow } from '../types/branded';
import type { RegistryEntry } from './index';

/**
 * WebLLM models bundled in the v1 registry. Quality scores are
 * conservative approximations based on the family + parameter count;
 * they're not part of the public API stability contract (per
 * docs/DESIGN_DECISIONS.md), so the refresh script will retune them
 * once we wire it.
 *
 * Canonical model IDs follow @mlc-ai/web-llm's prebuiltAppConfig.
 */
export const webllm: readonly RegistryEntry[] = [
  {
    id: modelIdOrThrow('webllm/Llama-3.2-1B-Instruct-q4f16_1-MLC'),
    provider: 'webllm',
    local: true,
    quality: 0.45,
    capabilities: { tools: true, vision: false, audio: false, json: true, contextWindow: 8_192 },
    costTier: 'free',
    frontier: false,
    typicalFirstTokenMs: 250,
    sizeMB: 800,
    vramMB: 879,
    builtIn: false,
  },
  {
    id: modelIdOrThrow('webllm/Llama-3.2-3B-Instruct-q4f16_1-MLC'),
    provider: 'webllm',
    local: true,
    quality: 0.55,
    capabilities: { tools: true, vision: false, audio: false, json: true, contextWindow: 8_192 },
    costTier: 'free',
    frontier: false,
    typicalFirstTokenMs: 350,
    sizeMB: 1900,
    vramMB: 2264,
    builtIn: false,
  },
  {
    id: modelIdOrThrow('webllm/Llama-3.1-8B-Instruct-q4f16_1-MLC-1k'),
    provider: 'webllm',
    local: true,
    quality: 0.68,
    capabilities: { tools: true, vision: false, audio: false, json: true, contextWindow: 1_024 },
    costTier: 'free',
    frontier: false,
    typicalFirstTokenMs: 600,
    sizeMB: 4500,
    vramMB: 4598,
    builtIn: false,
  },
];
