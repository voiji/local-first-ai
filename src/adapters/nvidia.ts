import type { RegistryEntry } from '../registry';
import { modelIdOrThrow } from '../types/branded';
import { createOpenAICompatibleAdapter } from './openai-compatible';

/**
 * NVIDIA build (build.nvidia.com) — NVIDIA-hosted model catalog with
 * free API access during evaluation. OpenAI-wire endpoint at
 * https://integrate.api.nvidia.com/v1. Auth: NGC API key as apiKey,
 * forwarded as Bearer header by the factory.
 *
 * Free tier: per-account request quota. 429s indicate quota
 * exhaustion. NVIDIA-curated catalog includes Llama, Nemotron, Qwen,
 * DeepSeek — all on NVIDIA GPU infrastructure with predictable
 * latency.
 *
 * Same honest-quality-scoring caveat as other free providers.
 *
 * Catalog facts (NVIDIA build model listing):
 *   - meta/llama-3.3-70b-instruct: same Meta weights as elsewhere.
 *     Tool calling native.
 *   - nvidia/llama-3.3-nemotron-super-49b-v1: NVIDIA's
 *     reasoning-tuned variant of Llama 3.3. Tool calling per the
 *     Nemotron Super spec.
 *   - deepseek-ai/deepseek-r1: DeepSeek's reasoning model. Tool
 *     calling: conservative `false` — DeepSeek-R1's native function
 *     calling support varies by deployment; flip to true once
 *     verified against integrate.api.nvidia.com.
 *
 * Quality method: HF Open LLM Leaderboard + LMSYS Arena ELO,
 * normalized [0,1] / averaged.
 */
const catalog: readonly RegistryEntry[] = [
  {
    // DeepSeek-R1 on NVIDIA: reasoning-tuned, Arena ELO ~1410 (very
    // strong). Tools conservative false.
    id: modelIdOrThrow('nvidia/deepseek-ai/deepseek-r1'),
    provider: 'nvidia',
    local: false,
    quality: 0.85,
    capabilities: { tools: false, vision: false, audio: false, json: true, contextWindow: 131_072 },
    costTier: 'free',
    frontier: false,
    typicalFirstTokenMs: 1500,
    sizeMB: null,
    vramMB: null,
    builtIn: false,
  },
  {
    // Nemotron Super 49B: NVIDIA RLHF + reasoning-tune of Llama 3.3.
    // Tool calling per Nemotron Super model card.
    id: modelIdOrThrow('nvidia/nvidia/llama-3.3-nemotron-super-49b-v1'),
    provider: 'nvidia',
    local: false,
    quality: 0.78,
    capabilities: { tools: true, vision: false, audio: false, json: true, contextWindow: 131_072 },
    costTier: 'free',
    frontier: false,
    typicalFirstTokenMs: 900,
    sizeMB: null,
    vramMB: null,
    builtIn: false,
  },
  {
    // Llama-3.3-70B baseline on NVIDIA hardware.
    id: modelIdOrThrow('nvidia/meta/llama-3.3-70b-instruct'),
    provider: 'nvidia',
    local: false,
    quality: 0.76,
    capabilities: { tools: true, vision: false, audio: false, json: true, contextWindow: 131_072 },
    costTier: 'free',
    frontier: false,
    typicalFirstTokenMs: 800,
    sizeMB: null,
    vramMB: null,
    builtIn: false,
  },
];

export const nvidiaAdapter = createOpenAICompatibleAdapter({
  id: 'nvidia',
  defaultBaseURL: 'https://integrate.api.nvidia.com/v1',
  catalog,
});
