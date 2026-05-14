import type { RegistryEntry } from '../registry';
import { modelIdOrThrow } from '../types/branded';
import { createOpenAICompatibleAdapter } from './openai-compatible';

/**
 * GitHub Models — every GitHub user gets free, rate-limited access to
 * a curated catalog of OpenAI / Meta / Mistral / Phi / xAI / Cohere
 * models via OpenAI-wire endpoint at https://models.github.ai/inference.
 *
 * Auth: GitHub personal access token (classic or fine-grained) with
 * the `models` scope, passed as `apiKey` — `createOpenAICompatible`
 * forwards it as `Authorization: Bearer <token>` which matches GitHub
 * Models' expected header.
 *
 * Rate limits are tier-based (free GitHub vs Copilot Pro) and apply
 * per-minute + per-day per-token. 429s here mean "your account's rate
 * limit hit" not "the model is overloaded globally."
 *
 * Same honest-quality-scoring caveat as other free providers: paid
 * frontier models (when configured) outrank these entries.
 *
 * Catalog facts (GitHub Models listing):
 *   - openai/gpt-4o-mini: OpenAI's cost-efficient model. Tool calling
 *     native, vision yes. Most-requested entry for general use.
 *   - meta/llama-3.3-70b-instruct: same weights as Cerebras/Groq.
 *     Tool calling native. 128k context.
 *   - microsoft/phi-4: 14B reasoning-tuned, MMLU ~85, surprisingly
 *     strong for its size. Tool calling per Microsoft Phi-4 spec.
 *
 * Note: model id namespace differs from other providers — GitHub
 * Models prefixes with the upstream org (`openai/`, `meta/`,
 * `microsoft/`), so the full smart-llm id is e.g.
 * `github/openai/gpt-4o-mini`. The factory passes the suffix
 * (`openai/gpt-4o-mini`) through verbatim.
 */
const catalog: readonly RegistryEntry[] = [
  {
    // GPT-4o-mini: OpenAI cost-tier, MMLU ~82. Vision + tools. Strongest
    // general-purpose entry on GitHub Models for everyday use.
    id: modelIdOrThrow('github/openai/gpt-4o-mini'),
    provider: 'github',
    local: false,
    quality: 0.78,
    capabilities: { tools: true, vision: true, audio: false, json: true, contextWindow: 128_000 },
    costTier: 'free',
    frontier: false,
    typicalFirstTokenMs: 800,
    sizeMB: null,
    vramMB: null,
    builtIn: false,
  },
  {
    // Llama-3.3-70B: same Meta weights as elsewhere. Tool calling.
    id: modelIdOrThrow('github/meta/llama-3.3-70b-instruct'),
    provider: 'github',
    local: false,
    quality: 0.76,
    capabilities: { tools: true, vision: false, audio: false, json: true, contextWindow: 131_072 },
    costTier: 'free',
    frontier: false,
    typicalFirstTokenMs: 900,
    sizeMB: null,
    vramMB: null,
    builtIn: false,
  },
  {
    // Phi-4 14B: Microsoft's reasoning-tuned small model. MMLU ~85,
    // strong on math/code given size. Tool calling per Phi-4 spec.
    // Context 16k — narrower than others; consumer must be aware.
    id: modelIdOrThrow('github/microsoft/phi-4'),
    provider: 'github',
    local: false,
    quality: 0.70,
    capabilities: { tools: true, vision: false, audio: false, json: true, contextWindow: 16_000 },
    costTier: 'free',
    frontier: false,
    typicalFirstTokenMs: 600,
    sizeMB: null,
    vramMB: null,
    builtIn: false,
  },
];

export const githubAdapter = createOpenAICompatibleAdapter({
  id: 'github',
  defaultBaseURL: 'https://models.github.ai/inference',
  catalog,
});
