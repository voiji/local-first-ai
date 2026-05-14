import * as v from 'valibot';
import type { RegistryEntry } from '../registry';
import { CatalogJsonSchema, toRegistryEntry } from './catalog';
import { createOpenAICompatibleAdapter } from './openai-compatible';
import catalogJson from './openrouter-catalog.json';

/**
 * OpenRouter — multi-lab aggregator with OpenAI-wire endpoint and
 * free-tier variants of several open frontier-class models. Free
 * routes carry `:free` suffix and share an OpenRouter-managed daily
 * quota; 429s mean "this free route exhausted today."
 *
 * Catalog GENERATED via:
 *   openrouter-include.json (editorial) + OpenRouter /api/v1/models
 *   (context_length, supported_parameters[], modalities, pricing)
 *   → openrouter-catalog.json
 *
 * Refresh: `bun run refresh-catalogs --provider openrouter` (listing
 * is public, no auth required).
 *
 * --------------------------------------------------------------------
 * HONEST QUALITY SCORING — implications for routing behaviour
 * --------------------------------------------------------------------
 *
 * Quality numbers reflect public-benchmark capability, NOT editorial
 * preference for free tier. When the consumer configures BOTH
 * OpenRouter and Anthropic/OpenAI, paid frontier models outrank
 * every free entry here. Router tries paid first, fails over to
 * free only on paid errors — opposite of "free-first" routing.
 *
 * For free-first behaviour express preference at the config layer:
 *
 *   1. Pin a specific free model:
 *        config.pin = 'openrouter/deepseek/deepseek-v4-flash:free'
 *
 *   2. Configure ONLY OpenRouter (omit paid providers); failover
 *      stays within free catalog until exhaustion → RouterError.
 *
 *   3. Two routers in userland — pinned free + ranked fallback.
 *
 * A library-level `preferFree` toggle is intentionally NOT provided.
 * See docs/patterns/reviewer-driven-trap.md — editorial preferences
 * belong in consumer config, not library surface.
 */
const catalog: readonly RegistryEntry[] = v
  .parse(CatalogJsonSchema, catalogJson)
  .map((c) => toRegistryEntry(c, 'openrouter'));

export const openrouterAdapter = createOpenAICompatibleAdapter({
  id: 'openrouter',
  defaultBaseURL: 'https://openrouter.ai/api/v1',
  catalog,
});
