import type { RegistryEntry } from '../registry';
import { modelIdOrThrow } from '../types/branded';
import { createOpenAICompatibleAdapter } from './openai-compatible';

/**
 * SambaNova Cloud — Reconfigurable Dataflow Unit (RDU) silicon
 * hosting Llama / DeepSeek / Qwen variants. Free tier per-account
 * daily quota. OpenAI-wire at https://api.sambanova.ai/v1.
 *
 * Same honest-quality-scoring caveat as other free providers.
 *
 * Catalog facts (SambaNova Cloud model listing):
 *   - Meta-Llama-3.3-70B-Instruct: same Meta weights. Tool calling
 *     native. ~570 tok/s on SambaNova RDU.
 *   - DeepSeek-R1: reasoning-tuned. Tools conservative false (same
 *     reasoning as NVIDIA adapter — DeepSeek-R1's tool support
 *     varies; verify before flipping).
 *   - Qwen3-32B: tools, 128k ctx.
 */
const catalog: readonly RegistryEntry[] = [
  {
    // DeepSeek-R1 on SambaNova RDU. Highest free entry here.
    id: modelIdOrThrow('sambanova/DeepSeek-R1'),
    provider: 'sambanova',
    local: false,
    quality: 0.85,
    capabilities: { tools: false, vision: false, audio: false, json: true, contextWindow: 131_072 },
    costTier: 'free',
    frontier: false,
    typicalFirstTokenMs: 800,
    sizeMB: null,
    vramMB: null,
    builtIn: false,
  },
  {
    // Llama-3.3-70B on SambaNova: same Meta weights, RDU hardware.
    id: modelIdOrThrow('sambanova/Meta-Llama-3.3-70B-Instruct'),
    provider: 'sambanova',
    local: false,
    quality: 0.76,
    capabilities: { tools: true, vision: false, audio: false, json: true, contextWindow: 131_072 },
    costTier: 'free',
    frontier: false,
    typicalFirstTokenMs: 400,
    sizeMB: null,
    vramMB: null,
    builtIn: false,
  },
  {
    // Qwen3-32B: tools, 128k ctx, MMLU ~80.
    id: modelIdOrThrow('sambanova/Qwen3-32B'),
    provider: 'sambanova',
    local: false,
    quality: 0.72,
    capabilities: { tools: true, vision: false, audio: false, json: true, contextWindow: 131_072 },
    costTier: 'free',
    frontier: false,
    typicalFirstTokenMs: 350,
    sizeMB: null,
    vramMB: null,
    builtIn: false,
  },
];

export const sambanovaAdapter = createOpenAICompatibleAdapter({
  id: 'sambanova',
  defaultBaseURL: 'https://api.sambanova.ai/v1',
  catalog,
});
