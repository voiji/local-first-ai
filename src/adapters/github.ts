import * as v from 'valibot';
import type { RegistryEntry } from '../registry';
import { modelIdOrThrow } from '../types/branded';
import catalogJson from './github-catalog.json';
import { createOpenAICompatibleAdapter } from './openai-compatible';

/**
 * GitHub Models — every GitHub user gets free, rate-limited access to
 * a curated catalog of OpenAI / Meta / Mistral / Phi / xAI / Cohere
 * models via OpenAI-wire endpoint at https://models.github.ai/inference.
 *
 * Catalog is GENERATED — do not hand-edit `github-catalog.json`.
 * Pipeline:
 *   src/adapters/github-include.json  (editorial: ids + quality)
 *   + GitHub /catalog/models           (deterministic: ctx, tools, vision, costTier)
 *   = src/adapters/github-catalog.json
 *
 * Refresh: `bun run refresh-catalogs --provider github`
 * Verify: `bun run verify-catalogs --provider github`
 *
 * Auth at runtime: GitHub personal access token (classic or
 * fine-grained) with the `models` scope, passed as `apiKey` —
 * `createOpenAICompatible` forwards it as `Authorization: Bearer
 * <token>`. The /catalog/models LISTING endpoint is public; the
 * /inference endpoint requires auth.
 *
 * Rate limits are tier-based (free GitHub vs Copilot Pro) and apply
 * per-minute + per-day per-token. 429s here mean "your account's rate
 * limit hit" not "the model is overloaded globally."
 *
 * Same honest-quality-scoring caveat as other free providers (see
 * openrouter.ts header for details + escape hatches).
 *
 * Model id namespace differs from other providers — GitHub Models
 * prefixes with the upstream org (`openai/`, `meta/`, `microsoft/`),
 * so the full smart-llm id is e.g. `github/openai/gpt-4o-mini`. The
 * factory passes the suffix through verbatim.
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
    provider: 'github',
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

export const githubAdapter = createOpenAICompatibleAdapter({
  id: 'github',
  defaultBaseURL: 'https://models.github.ai/inference',
  catalog,
});
