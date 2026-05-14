import * as v from 'valibot';
import type { RegistryEntry } from '../registry';
import { modelIdOrThrow } from '../types/branded';
import { createOpenAICompatibleAdapter } from './openai-compatible';
import catalogJson from './openrouter-catalog.json';

/**
 * OpenRouter — multi-lab aggregator with OpenAI-wire endpoint and
 * free-tier variants of several open frontier-class models. Free routes
 * carry a `:free` suffix and share an OpenRouter-managed daily quota;
 * 429s here mean "this free route exhausted today" not "your account is
 * out of credit."
 *
 * Catalog is GENERATED — do not hand-edit `openrouter-catalog.json`.
 * Pipeline:
 *   src/adapters/openrouter-include.json  (editorial: ids + quality)
 *   + OpenRouter /api/v1/models           (deterministic: ctx, tools, vision, costTier)
 *   = src/adapters/openrouter-catalog.json
 *
 * Refresh: `bun run refresh-catalogs --provider openrouter`
 * Verify against current upstream: `bun run verify-catalogs --provider openrouter`
 *
 * --------------------------------------------------------------------
 * HONEST QUALITY SCORING — implications for routing behaviour
 * --------------------------------------------------------------------
 *
 * Quality numbers in include.json reflect public-benchmark capability
 * (HF Open LLM Leaderboard + LMSYS Arena ELO, normalized [0,1]), NOT
 * editorial preference for free tier. Consequence: when the consumer
 * configures BOTH OpenRouter and Anthropic/OpenAI, paid frontier
 * models (Claude Opus quality 0.94, GPT-5 quality 0.93) outrank every
 * free entry here. The router tries paid first, fails over to free
 * only on paid errors — opposite of "free-first" routing.
 *
 * For free-first behaviour the consumer expresses preference at the
 * config layer:
 *
 *   1. Pin a specific free model:
 *        config.pin = 'openrouter/deepseek/deepseek-v4-flash:free'
 *
 *   2. Configure ONLY OpenRouter (omit paid providers); failover stays
 *      within the free catalog until exhaustion → RouterError.
 *
 *   3. Two routers in userland — one pinned to free, one fully ranked.
 *      Try free first; on RouterError, retry against ranked. ~5 LOC.
 *
 * A library-level `preferFree` toggle is intentionally NOT provided.
 * See docs/patterns/reviewer-driven-trap.md — editorial preferences
 * belong in consumer config, not in the library's surface.
 */

const CatalogJsonSchema = v.array(
  v.object({
    id: v.string(),
    quality: v.pipe(v.number(), v.minValue(0), v.maxValue(1)),
    contextWindow: v.number(),
    tools: v.boolean(),
    vision: v.boolean(),
    costTier: v.picklist(['free', 'low', 'medium', 'high']),
    frontier: v.optional(v.boolean(), false),
    typicalFirstTokenMs: v.number(),
  }),
);

function toEntry(c: v.InferOutput<typeof CatalogJsonSchema>[number]): RegistryEntry {
  return {
    id: modelIdOrThrow(c.id),
    provider: 'openrouter',
    local: false,
    quality: c.quality,
    capabilities: {
      tools: c.tools,
      vision: c.vision,
      audio: false,
      json: true,
      contextWindow: c.contextWindow,
    },
    costTier: c.costTier,
    frontier: c.frontier,
    typicalFirstTokenMs: c.typicalFirstTokenMs,
    sizeMB: null,
    vramMB: null,
    builtIn: false,
  };
}

const catalog: readonly RegistryEntry[] = v.parse(CatalogJsonSchema, catalogJson).map(toEntry);

export const openrouterAdapter = createOpenAICompatibleAdapter({
  id: 'openrouter',
  defaultBaseURL: 'https://openrouter.ai/api/v1',
  catalog,
});
