import type { RegistryEntry } from '../registry';
import { modelIdOrThrow } from '../types/branded';
import { createOpenAICompatibleAdapter } from './openai-compatible';

/**
 * Hyperbolic — GPU-hosted open-model inference. Free tier per-account
 * monthly quota. OpenAI-wire at https://api.hyperbolic.xyz/v1.
 *
 * Same honest-quality-scoring caveat as other free providers.
 *
 * Catalog facts (Hyperbolic model listing):
 *   - DeepSeek-V3: tools, ~65k ctx. Same upstream weights as
 *     OpenRouter's deepseek-chat-v3-0324:free.
 *   - Meta-Llama-3.1-405B-Instruct: largest open model freely
 *     hostable. MMLU ~88, Arena ELO ~1310. Tools native.
 *   - Llama-3.3-70B-Instruct: same weights as elsewhere. Tools.
 *   - Qwen2.5-72B-Instruct: tools, 128k.
 */
const catalog: readonly RegistryEntry[] = [
  {
    // Llama-3.1-405B: largest open model. Quality matches frontier
    // tier on benchmarks but slower TTFT on free hardware.
    id: modelIdOrThrow('hyperbolic/meta-llama/Meta-Llama-3.1-405B-Instruct'),
    provider: 'hyperbolic',
    local: false,
    quality: 0.84,
    capabilities: { tools: true, vision: false, audio: false, json: true, contextWindow: 131_072 },
    costTier: 'free',
    frontier: false,
    typicalFirstTokenMs: 2500,
    sizeMB: null,
    vramMB: null,
    builtIn: false,
  },
  {
    // DeepSeek-V3 baseline (non-R1). Same upstream as OpenRouter free.
    id: modelIdOrThrow('hyperbolic/deepseek-ai/DeepSeek-V3'),
    provider: 'hyperbolic',
    local: false,
    quality: 0.82,
    capabilities: { tools: true, vision: false, audio: false, json: true, contextWindow: 65_536 },
    costTier: 'free',
    frontier: false,
    typicalFirstTokenMs: 1200,
    sizeMB: null,
    vramMB: null,
    builtIn: false,
  },
  {
    // Llama-3.3-70B baseline.
    id: modelIdOrThrow('hyperbolic/meta-llama/Llama-3.3-70B-Instruct'),
    provider: 'hyperbolic',
    local: false,
    quality: 0.76,
    capabilities: { tools: true, vision: false, audio: false, json: true, contextWindow: 131_072 },
    costTier: 'free',
    frontier: false,
    typicalFirstTokenMs: 1000,
    sizeMB: null,
    vramMB: null,
    builtIn: false,
  },
];

export const hyperbolicAdapter = createOpenAICompatibleAdapter({
  id: 'hyperbolic',
  defaultBaseURL: 'https://api.hyperbolic.xyz/v1',
  catalog,
});
