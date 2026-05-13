import type { RegistryEntry } from '../registry';
import { modelIdOrThrow } from '../types/branded';
import { createOpenAICompatibleAdapter } from './openai-compatible';

/**
 * OpenRouter — multi-lab aggregator with OpenAI-wire endpoint and
 * free-tier variants of several open frontier-class models. Free routes
 * carry a `:free` suffix and share an OpenRouter-managed daily quota;
 * 429s here mean "this free route exhausted today" not "your account is
 * out of credit."
 *
 * --------------------------------------------------------------------
 * HONEST QUALITY SCORING — implications for routing behaviour
 * --------------------------------------------------------------------
 *
 * Quality numbers below reflect public-benchmark capability (HF Open
 * LLM Leaderboard + LMSYS Arena ELO, normalized [0,1]), NOT editorial
 * preference for free tier. Consequence: when the consumer configures
 * BOTH OpenRouter and Anthropic/OpenAI, paid frontier models (Claude
 * Opus quality 0.94, GPT-5 quality 0.93) outrank every free entry
 * here. The router tries paid first, fails over to free only on paid
 * errors — opposite of "free-first" routing.
 *
 * For free-first behaviour the consumer expresses preference at the
 * config layer, not in the library:
 *
 *   1. Pin a specific free model:
 *        config.pin = 'openrouter/deepseek/deepseek-chat-v3-0324:free'
 *      (Disables ranking; only this entry serves the call. If it
 *      errors, the router throws — no failover.)
 *
 *   2. Configure ONLY OpenRouter (omit paid providers). Failover stays
 *      within the free catalog until all entries exhaust; cascade ends
 *      with RouterError('all-exhausted').
 *
 *   3. Two routers in userland — one pinned to free, one fully ranked.
 *      Try free first; on RouterError, retry against the ranked one.
 *      ~5 lines of glue. No library surface.
 *
 * A library-level `preferFree` toggle is intentionally NOT provided.
 * See docs/patterns/reviewer-driven-trap.md — editorial preferences
 * belong in consumer config, not in the library's surface.
 *
 * --------------------------------------------------------------------
 * Catalog selection
 * --------------------------------------------------------------------
 *
 * Three entries chosen for failover diversity across upstream labs
 * (DeepSeek, Meta, NVIDIA). Library-curated; consumer-supplied
 * catalogs are not (yet) a config surface. If you need a different
 * free model, open an issue with a benchmark citation.
 *
 * Quality method: averaged + clamped to [0,1] across
 *   - HF Open LLM Leaderboard (MMLU, BBH, GSM8K, HellaSwag avg)
 *   - LMSYS Chatbot Arena ELO renormalized: (ELO - 1000) / 500
 * Refresh manually before releases by checking the same sources.
 */
const catalog: readonly RegistryEntry[] = [
  {
    // DeepSeek-V3 0324: strong general + coding. Arena ELO ~1330,
    // MMLU ~88. Highest free entry, beats Llama-3.3-70B on reasoning.
    // Tool calling: yes (OpenRouter model card).
    // Context: 65,536 input / 8,192 output per OpenRouter.
    id: modelIdOrThrow('openrouter/deepseek/deepseek-chat-v3-0324:free'),
    provider: 'openrouter',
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
    // Llama-3.3-70B Instruct: well-benchmarked baseline. Arena ELO
    // ~1290, MMLU ~86. Tool calling: yes (native function calling
    // since Llama 3.1). Context: 128k per OpenRouter listing.
    id: modelIdOrThrow('openrouter/meta-llama/llama-3.3-70b-instruct:free'),
    provider: 'openrouter',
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
  {
    // Nemotron-70B (NVIDIA RLHF'd Llama-3.1): preference-tuned, strong
    // on Arena (~1270) and instruction-following. Tool calling: marked
    // conservatively `false` — Nemotron is preference-tuned not
    // function-call-tuned, and OpenRouter's `supported_parameters` for
    // this route does NOT list `tools` at time of commit. Tool-using
    // calls bypass this entry via the capability filter — exactly the
    // intended behaviour. Verify before flipping to `true`.
    // Context: 128k per OpenRouter listing.
    id: modelIdOrThrow('openrouter/nvidia/llama-3.1-nemotron-70b-instruct:free'),
    provider: 'openrouter',
    local: false,
    quality: 0.74,
    capabilities: { tools: false, vision: false, audio: false, json: true, contextWindow: 131_072 },
    costTier: 'free',
    frontier: false,
    typicalFirstTokenMs: 1100,
    sizeMB: null,
    vramMB: null,
    builtIn: false,
  },
];

export const openrouterAdapter = createOpenAICompatibleAdapter({
  id: 'openrouter',
  defaultBaseURL: 'https://openrouter.ai/api/v1',
  catalog,
});
