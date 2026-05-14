import type { RegistryEntry } from '../registry';
import { modelIdOrThrow } from '../types/branded';
import { createOpenAICompatibleAdapter } from './openai-compatible';

/**
 * Groq — ultra-fast Llama / Qwen / GPT-OSS hosting on OpenAI wire.
 * Custom inference silicon delivers token throughput several × higher
 * than mainstream GPU stacks (e.g. ~280 tok/s on 70B-class models,
 * ~750 tok/s on 8B). Free tier: per-account daily request + token
 * quota. 429s here mean "this account's daily quota exhausted" not
 * "this model is rate-limited globally."
 *
 * Same honest-quality-scoring caveat as OpenRouter: paid frontier
 * models (Claude Opus 0.94, GPT-5 0.93) outrank Groq's free entries.
 * Consumer expresses cost preference via `pin` or by configuring only
 * Groq. See src/adapters/openrouter.ts header for the full rationale.
 *
 * Catalog facts:
 *   - llama-3.3-70b-versatile: 128k ctx, native tool calling. Best
 *     general-purpose entry on Groq. Same upstream weights as
 *     openrouter/meta-llama/llama-3.3-70b-instruct:free but hosted on
 *     Groq's hardware (~5× faster).
 *   - openai/gpt-oss-120b: OpenAI's 120B open-weight model with
 *     reasoning. Tool calling: yes. Strongest Groq entry on reasoning
 *     benchmarks; ~330 tok/s.
 *   - qwen/qwen3-32b: smaller, fast (~400 tok/s), tools, 128k ctx.
 *     Last fallback within Groq before crossing to other providers.
 *
 * Quality method: HF Open LLM Leaderboard + LMSYS Arena ELO,
 * normalized [0,1] / averaged.
 */
const catalog: readonly RegistryEntry[] = [
  {
    // GPT-OSS 120B: reasoning-tuned, MMLU ~85, strong on math/code.
    // Highest-quality Groq entry. Tool calling per Groq model card.
    id: modelIdOrThrow('groq/openai/gpt-oss-120b'),
    provider: 'groq',
    local: false,
    quality: 0.80,
    capabilities: { tools: true, vision: false, audio: false, json: true, contextWindow: 131_072 },
    costTier: 'free',
    frontier: false,
    typicalFirstTokenMs: 250,
    sizeMB: null,
    vramMB: null,
    builtIn: false,
  },
  {
    // Llama-3.3-70B Versatile: well-benchmarked baseline. Arena ELO
    // ~1290, MMLU ~86. Native tool calling.
    id: modelIdOrThrow('groq/llama-3.3-70b-versatile'),
    provider: 'groq',
    local: false,
    quality: 0.76,
    capabilities: { tools: true, vision: false, audio: false, json: true, contextWindow: 131_072 },
    costTier: 'free',
    frontier: false,
    typicalFirstTokenMs: 200,
    sizeMB: null,
    vramMB: null,
    builtIn: false,
  },
  {
    // Qwen3-32B: smaller MoE-class, fast. MMLU ~80, ELO ~1240. Tools
    // per Qwen3 spec. Lowest free entry on Groq.
    id: modelIdOrThrow('groq/qwen/qwen3-32b'),
    provider: 'groq',
    local: false,
    quality: 0.72,
    capabilities: { tools: true, vision: false, audio: false, json: true, contextWindow: 131_072 },
    costTier: 'free',
    frontier: false,
    typicalFirstTokenMs: 180,
    sizeMB: null,
    vramMB: null,
    builtIn: false,
  },
];

export const groqAdapter = createOpenAICompatibleAdapter({
  id: 'groq',
  defaultBaseURL: 'https://api.groq.com/openai/v1',
  catalog,
});
