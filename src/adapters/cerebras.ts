import type { RegistryEntry } from '../registry';
import { modelIdOrThrow } from '../types/branded';
import { createOpenAICompatibleAdapter } from './openai-compatible';

/**
 * Cerebras — wafer-scale inference silicon, fastest open-model token
 * throughput in production (~2000 tok/s on Llama-3.3-70B as of 2026).
 * Free tier: per-account daily request quota.
 *
 * Same honest-quality-scoring caveat as OpenRouter/Groq: paid frontier
 * models outrank Cerebras's free entries. Consumer expresses cost
 * preference via `pin` or by configuring only Cerebras.
 *
 * Catalog facts (Cerebras Inference API model listing):
 *   - llama-3.3-70b: 128k ctx, native tool calling, ~2000 tok/s.
 *     Same Meta weights as Groq's llama-3.3-70b-versatile but
 *     ~7× faster.
 *   - llama-4-scout-17b-16e-instruct: Llama 4 MoE variant. Tool
 *     calling per Meta Llama 4 spec. Reasoning-tuned.
 *   - qwen-3-32b: 128k ctx, tools. Smaller fallback within Cerebras.
 *
 * Quality method: HF Open LLM Leaderboard + LMSYS Arena ELO,
 * normalized [0,1] / averaged.
 */
const catalog: readonly RegistryEntry[] = [
  {
    // Llama-3.3-70B on Cerebras: same weights as Groq, ~7× throughput.
    // Throughput doesn't affect quality score (benchmarks are identical
    // upstream) but typicalFirstTokenMs reflects the speed.
    id: modelIdOrThrow('cerebras/llama-3.3-70b'),
    provider: 'cerebras',
    local: false,
    quality: 0.76,
    capabilities: { tools: true, vision: false, audio: false, json: true, contextWindow: 131_072 },
    costTier: 'free',
    frontier: false,
    typicalFirstTokenMs: 150,
    sizeMB: null,
    vramMB: null,
    builtIn: false,
  },
  {
    // Llama-4 Scout 17Bx16E (MoE): newer architecture, ~similar quality
    // to Llama-3.3-70B at much lower active params. Tool calling per
    // Llama 4 spec.
    id: modelIdOrThrow('cerebras/llama-4-scout-17b-16e-instruct'),
    provider: 'cerebras',
    local: false,
    quality: 0.74,
    capabilities: { tools: true, vision: false, audio: false, json: true, contextWindow: 131_072 },
    costTier: 'free',
    frontier: false,
    typicalFirstTokenMs: 130,
    sizeMB: null,
    vramMB: null,
    builtIn: false,
  },
  {
    // Qwen3-32B: smaller, MMLU ~80, ELO ~1240. Tools native.
    id: modelIdOrThrow('cerebras/qwen-3-32b'),
    provider: 'cerebras',
    local: false,
    quality: 0.72,
    capabilities: { tools: true, vision: false, audio: false, json: true, contextWindow: 131_072 },
    costTier: 'free',
    frontier: false,
    typicalFirstTokenMs: 130,
    sizeMB: null,
    vramMB: null,
    builtIn: false,
  },
];

export const cerebrasAdapter = createOpenAICompatibleAdapter({
  id: 'cerebras',
  defaultBaseURL: 'https://api.cerebras.ai/v1',
  catalog,
});
