/**
 * Quality resolution for catalog generation: looks up a benchmark
 * score via `baseModelId` (deterministic, refreshed by
 * refresh-benchmarks.ts) and falls back to a literal `quality` value
 * carried in include.json (editorial, hand-typed by the operator).
 *
 * Why both: HF Open LLM Leaderboard tracks upstream base model
 * weights, not provider-hosted variants. So
 *   openrouter/deepseek/deepseek-v4-flash:free  ← cloud catalog id
 * maps to
 *   deepseek-ai/DeepSeek-V4-Flash              ← HF base model id
 * via `baseModelId` in include.json. When the leaderboard hasn't
 * indexed the model yet (new release, niche variant), the include
 * literal serves as fallback so the catalog still resolves.
 *
 * The shape is co-located with refresh-catalogs.ts because both
 * scripts share it; tests import from here without dragging the
 * larger script's filesystem dependencies.
 */
import * as v from 'valibot';
import type { QualitySource } from '../src/registry';
import type { RemoteFacts } from './provider-probes';

export const IncludeEntrySchema = v.pipe(
  v.object({
    /** Suffix the provider's /models listing uses (e.g. 'deepseek/deepseek-v4-flash:free'). */
    id: v.string(),
    /**
     * Artificial Analysis slug for this model (e.g. 'claude-opus-4-7-non-reasoning').
     * Highest-priority quality source — AA's Intelligence Index is a
     * calibrated cross-provider composite. Optional; when omitted or
     * the lookup misses, resolveQuality falls through to baseModelId
     * then to the literal `quality` below.
     */
    aaSlug: v.optional(v.string()),
    /**
     * HuggingFace base model id. Used to look up quality in
     * benchmarks.json. Optional — when omitted or its lookup misses,
     * falls back to the `quality` literal below.
     */
    baseModelId: v.optional(v.string()),
    /**
     * Editorial quality literal in [0, 1]. Optional when aaSlug or
     * baseModelId resolves via benchmarks.json. Required when neither
     * upstream lookup hits — otherwise resolveQuality throws.
     */
    quality: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(1))),
    /**
     * Typical first-token latency in ms. Editorial — providers don't
     * publish this. Optional; generator defaults to 1000 when absent.
     */
    typicalFirstTokenMs: v.optional(v.number()),
    /**
     * Fact fields BELOW are fallbacks for when the provider's /models
     * listing doesn't expose them. Provider-supplied values win when
     * both are present (the listing is more authoritative than
     * hand-typed values in include.json).
     *
     * Required at MERGE time when the corresponding remote fact is
     * missing — generator skips entries with no resolved value for
     * the required facts. Optional in the schema because rich
     * extractors fill them in from /models.
     */
    contextWindow: v.optional(v.number()),
    tools: v.optional(v.boolean()),
    vision: v.optional(v.boolean()),
    costTier: v.optional(v.picklist(['free', 'low', 'medium', 'high'])),
    /**
     * Frontier flag — excludes the model from ambition: 'default' so
     * consumers explicitly opt into expensive top-tier models. No
     * provider listing publishes this; it's editorial per release
     * tier (Claude Opus, GPT-5, Gemini 2.5 Pro). Default false.
     */
    frontier: v.optional(v.boolean()),
  }),
);

export type IncludeEntry = v.InferOutput<typeof IncludeEntrySchema>;

export const IncludeListSchema = v.array(IncludeEntrySchema);

/**
 * Resolve a quality score for one include entry. Lookup precedence:
 *   1. lookup(entry.baseModelId)  ← deterministic, leaderboard-derived
 *   2. entry.quality              ← editorial literal fallback
 *   3. throw                      ← shouldn't reach (schema enforces)
 *
 * Benchmark lookup wins over literal when both are present — that's
 * the whole point of the lookup: replace hand-typed numbers with
 * leaderboard-derived ones as soon as the benchmark covers the model.
 *
 * The `lookup` parameter is `(id) => number | null` so callers can
 * pass `qualityFor` directly from src/registry/quality.ts, or pass
 * a plain function backed by a Map for unit testing.
 */
/**
 * Per-fact resolution: provider listing wins when present, include.json
 * literal serves as fallback. Each return is `T | null`; `null` means
 * the generator should skip this entry because the fact is unresolvable.
 *
 * Used for contextWindow, tools, vision, costTier — facts that
 * could come from either source.
 */
export interface RemoteFactsForMerge {
  contextWindow?: number;
  tools?: boolean;
  vision?: boolean;
  costTier?: 'free' | 'low' | 'medium' | 'high';
}

export function mergeContextWindow(remote: RemoteFactsForMerge, include: IncludeEntry): number | null {
  if (remote.contextWindow !== undefined) return remote.contextWindow;
  if (include.contextWindow !== undefined) return include.contextWindow;
  return null;
}

export function mergeTools(remote: RemoteFactsForMerge, include: IncludeEntry): boolean | null {
  if (remote.tools !== undefined) return remote.tools;
  if (include.tools !== undefined) return include.tools;
  return null;
}

export function mergeVision(remote: RemoteFactsForMerge, include: IncludeEntry): boolean {
  // Vision defaults to false (most models are text-only); explicit
  // override required to claim vision support. Mirrors the
  // "conservative default = cheap mistake" pattern.
  if (remote.vision !== undefined) return remote.vision;
  if (include.vision !== undefined) return include.vision;
  return false;
}

export function mergeCostTier(
  remote: RemoteFactsForMerge,
  include: IncludeEntry,
): 'free' | 'low' | 'medium' | 'high' | null {
  if (remote.costTier !== undefined) return remote.costTier;
  if (include.costTier !== undefined) return include.costTier;
  return null;
}

/**
 * Catalog entry written to `<provider>-catalog.json`. Strict output
 * shape — all fields required so the JSON has consistent structure
 * for adapters to consume. (Adapters' input schemas in
 * src/adapters/catalog.ts are lenient — `frontier` is optional there
 * to tolerate old catalog files written before that field existed.)
 */
export const CatalogEntrySchema = v.object({
  id: v.string(),
  quality: v.pipe(v.number(), v.minValue(0), v.maxValue(1)),
  /**
   * Provenance of the `quality` field. Written by assembleCatalog
   * based on which lookup path resolved the score:
   *   'aa'         — aaSlug hit benchmarks.json
   *   'hf-blend'   — baseModelId hit benchmarks.json
   *   'editorial'  — fell through to the literal `quality` in include.json
   * Mirrors RegistryEntry.qualitySource for tag-stable provenance
   * surfaced through `control.candidates` and consumer `quality` fns.
   */
  qualitySource: v.picklist(['aa', 'hf-blend', 'editorial', 'unknown']),
  contextWindow: v.number(),
  tools: v.boolean(),
  vision: v.boolean(),
  costTier: v.picklist(['free', 'low', 'medium', 'high']),
  frontier: v.boolean(),
  typicalFirstTokenMs: v.number(),
  /**
   * Provenance of capability fields (tools, vision, contextWindow). Either:
   *   'provider'   — provider's own /models endpoint supplied every value.
   *   'openrouter' — at least one field fell back to OpenRouter's
   *                  aggregated listing (which exposes the data many
   *                  native /models endpoints don't, e.g. Anthropic's
   *                  /v1/models returns id only).
   *
   * Surfaced for the same reason as qualitySource: consumers can read
   * it to discount entries whose capability claims rest on an external
   * aggregator vs the model's home provider.
   */
  capabilitySource: v.picklist(['provider', 'openrouter']),
});
export type CatalogEntry = v.InferOutput<typeof CatalogEntrySchema>;

const DEFAULT_TYPICAL_FIRST_TOKEN_MS = 1000;

/**
 * Derive costTier from a blended price-per-1M-tokens figure (USD).
 * Bands are uniformly applied across providers — picked so the
 * distribution roughly matches the existing editorial flagging:
 *
 *   <  $0.50  → 'free'   (free tiers + ultra-cheap)
 *   <  $2.00  → 'low'    (mini / nano / haiku class)
 *   <  $8.00  → 'medium' (sonnet / flash / standard)
 *   >= $8.00  → 'high'   (opus / pro / frontier-class)
 *
 * The thresholds themselves are editorial (someone has to pick
 * numbers), but they're one set documented in one place and applied
 * uniformly — better than per-model hand-tagging.
 */
export function costTierFromPrice(pricePerMTok: number): 'free' | 'low' | 'medium' | 'high' {
  if (pricePerMTok < 0.5) return 'free';
  if (pricePerMTok < 2) return 'low';
  if (pricePerMTok < 8) return 'medium';
  return 'high';
}

/**
 * Derive `frontier` from costTier: only 'high'-tier models are
 * frontier (i.e. excluded from `ambition: 'default'`). The flag's
 * purpose is cost protection — consumers shouldn't accidentally hit
 * top-tier prices without opting in via `ambition: 'high'`. Tying
 * frontier to cost rather than intelligence makes the meaning
 * concrete and the derivation deterministic.
 */
export function frontierFromCostTier(tier: 'free' | 'low' | 'medium' | 'high'): boolean {
  return tier === 'high';
}

/**
 * Convert AA's median time-to-first-token (seconds) to milliseconds.
 * Rounds to the nearest integer ms for stable JSON output.
 *
 * Returns null when the AA value reflects reasoning-mode latency
 * (> AA_TTFT_CEILING_MS). For reasoning models AA's median includes
 * the entire thinking preamble before any visible token; for routing
 * purposes that's misleading — the consumer's actual call may or may
 * not invoke reasoning. Caller falls back to include.json editorial
 * when this returns null.
 */
const AA_TTFT_CEILING_MS = 5_000;
export function typicalFirstTokenMsFromSeconds(seconds: number): number | null {
  const ms = Math.round(seconds * 1000);
  if (ms > AA_TTFT_CEILING_MS) return null;
  if (ms <= 0) return null;
  return ms;
}

export interface AssembleResult {
  readonly entries: readonly CatalogEntry[];
  /** Include ids that the provider listing did not carry. */
  readonly missing: readonly string[];
  /** Include ids dropped because no resolution covered a required fact. */
  readonly skipped: readonly { readonly id: string; readonly reason: string }[];
}

/**
 * AA facts looked up by the same key as quality (aaSlug for cloud,
 * HF base id for local). Catalog assembly threads this in to derive
 * costTier + frontier + typicalFirstTokenMs from measured AA data
 * when available, instead of include.json editorial.
 */
export type AaFactsLookup = (key: string) => { pricePerMTok?: number; timeToFirstTokenSeconds?: number } | null;

/**
 * Capability fallback lookup against an aggregator (OpenRouter today).
 * Called when the provider's own listing leaves a capability field
 * unresolved. Returns the aggregator's view of the same model, or null
 * if no mapping exists. Caller chooses how to merge — assembleCatalog
 * uses it as a per-field fallback after provider + include sources.
 *
 * The lookup function is responsible for the id mapping (e.g. our
 * `groq/llama-3.3-70b-versatile` → OpenRouter's
 * `meta-llama/llama-3.3-70b-instruct`). Implementations typically try
 * several id variants and return the first hit.
 */
export type CapabilityFallbackLookup = (entry: IncludeEntry) => RemoteFacts | null;

/**
 * Pure assembly: take parsed includes + extracted remote facts +
 * quality + AA-facts lookups, produce the catalog entries plus a
 * report of missing/skipped ids. No I/O; testable with fixture data.
 *
 * Caller (refresh-catalogs.ts) provides the I/O around it: file read
 * for includes, HTTP for facts, file write for the result.
 *
 * Derivation precedence per field:
 *   quality      → resolveQuality (aaSlug → baseModelId → literal)
 *   costTier     → AA pricing if aaSlug hit → provider listing → include
 *   frontier     → derived from costTier === 'high' (always derived)
 *   typicalMs    → AA time-to-first-token if aaSlug hit → include literal
 *   contextWindow / tools / vision → provider listing → include literal
 */
export function assembleCatalog(
  providerId: string,
  includes: readonly IncludeEntry[],
  facts: ReadonlyMap<string, RemoteFacts>,
  qualityLookup: (key: string) => number | null,
  aaFactsLookup: AaFactsLookup = () => null,
  capabilityFallback: CapabilityFallbackLookup = () => null,
): AssembleResult {
  const entries: CatalogEntry[] = [];
  const missing: string[] = [];
  const skipped: { id: string; reason: string }[] = [];

  for (const inc of includes) {
    const remote = facts.get(inc.id);
    if (remote === undefined) {
      missing.push(inc.id);
      continue;
    }

    // Capability fallback: when the provider's listing doesn't expose a
    // capability field and include.json doesn't carry it either, look
    // the model up at the aggregator (OpenRouter). Lazy — only fetched
    // when needed. Returns null when the aggregator has no mapping; the
    // entry then skips with its source field naming what failed.
    let fallback: RemoteFacts | null | undefined;
    const getFallback = (): RemoteFacts | null => {
      if (fallback === undefined) fallback = capabilityFallback(inc);
      return fallback;
    };

    let capabilitySource: 'provider' | 'openrouter' = 'provider';
    const recordFallback = (): void => {
      capabilitySource = 'openrouter';
    };

    let contextWindow = mergeContextWindow(remote, inc);
    if (contextWindow === null) {
      const fb = getFallback();
      if (fb?.contextWindow !== undefined) {
        contextWindow = fb.contextWindow;
        recordFallback();
      }
    }
    if (contextWindow === null) {
      skipped.push({ id: inc.id, reason: 'no contextWindow (listing + include + openrouter all unset)' });
      continue;
    }

    let tools = mergeTools(remote, inc);
    if (tools === null) {
      const fb = getFallback();
      if (fb?.tools !== undefined) {
        tools = fb.tools;
        recordFallback();
      }
    }
    if (tools === null) {
      skipped.push({ id: inc.id, reason: 'no tools (listing + include + openrouter all unset)' });
      continue;
    }

    // AA facts looked up via aaSlug (when the include carries one) —
    // gives us deterministic costTier + frontier + typicalFirstTokenMs
    // for models where the provider doesn't publish prices.
    const aaFacts = inc.aaSlug !== undefined ? aaFactsLookup(inc.aaSlug) : null;

    // costTier precedence: provider listing / include hosting facts win
    // over AA's base-model pricing. Reason: AA prices reflect what the
    // model typically costs across providers, but a specific provider
    // may host the same model free (GitHub Models for devs, Cerebras
    // free tier, OpenRouter `:free` routes). That's a hosting fact only
    // the provider/maintainer knows, and it correctly overrides AA's
    // generic estimate. AA / OpenRouter fallbacks only kick in when
    // neither the listing nor the include declares costTier.
    let costTier = mergeCostTier(remote, inc);
    if (costTier === null && aaFacts?.pricePerMTok !== undefined) {
      costTier = costTierFromPrice(aaFacts.pricePerMTok);
    }
    if (costTier === null) {
      const fb = getFallback();
      if (fb?.costTier !== undefined) {
        costTier = fb.costTier;
        recordFallback();
      }
    }
    if (costTier === null) {
      skipped.push({ id: inc.id, reason: 'no costTier (listing + include + AA + openrouter all unset)' });
      continue;
    }

    // frontier is always derived from costTier — single uniform rule,
    // no per-model hand-flagging.
    const frontier = frontierFromCostTier(costTier);

    let typicalFirstTokenMs: number;
    const aaTtft =
      aaFacts?.timeToFirstTokenSeconds !== undefined
        ? typicalFirstTokenMsFromSeconds(aaFacts.timeToFirstTokenSeconds)
        : null;
    if (aaTtft !== null) {
      typicalFirstTokenMs = aaTtft;
    } else if (inc.typicalFirstTokenMs !== undefined) {
      typicalFirstTokenMs = inc.typicalFirstTokenMs;
    } else {
      typicalFirstTokenMs = DEFAULT_TYPICAL_FIRST_TOKEN_MS;
    }

    // Vision is the only capability that defaults silently (most models
    // are text-only). Fallback applies only when provider says nothing
    // AND include is silent; the default-false branch stays as is.
    let vision = remote.vision;
    if (vision === undefined) vision = inc.vision;
    if (vision === undefined) {
      const fb = getFallback();
      if (fb?.vision !== undefined) {
        vision = fb.vision;
        recordFallback();
      }
    }
    if (vision === undefined) vision = false;

    const { quality: resolvedQuality, qualitySource } = resolveQuality(inc, qualityLookup);
    entries.push({
      id: `${providerId}/${inc.id}`,
      quality: resolvedQuality,
      qualitySource,
      contextWindow,
      tools,
      vision,
      costTier,
      frontier,
      typicalFirstTokenMs,
      capabilitySource,
    });
  }
  return { entries, missing, skipped };
}

export interface ResolvedQuality {
  readonly quality: number;
  readonly qualitySource: QualitySource;
}

/**
 * Resolve `{quality, qualitySource}` for one include entry. Precedence:
 *   1. aaSlug      → benchmarks.json hit, source = 'aa'
 *   2. baseModelId → benchmarks.json hit, source = 'hf-blend'
 *   3. literal     → editorial number from include.json, source = 'editorial'
 *   4. fallthrough → { quality: 0, qualitySource: 'unknown' }
 *
 * AA wins outright (calibrated cross-provider composite). HF base-model
 * lookup is the open-weight fallback. The literal is reserved for
 * provider-hosting facts no benchmark can know. When all three miss,
 * the entry lands as `'unknown'` with quality 0 — still in the catalog
 * (so `pin` can reach it), but ranked dead-last unless the consumer
 * overrides via Config.quality. Never throws.
 */
export function resolveQuality(entry: IncludeEntry, lookup: (key: string) => number | null): ResolvedQuality {
  if (entry.aaSlug !== undefined) {
    const aa = lookup(entry.aaSlug);
    if (aa !== null) return { quality: aa, qualitySource: 'aa' };
  }
  if (entry.baseModelId !== undefined) {
    const hf = lookup(entry.baseModelId);
    if (hf !== null) return { quality: hf, qualitySource: 'hf-blend' };
  }
  if (entry.quality !== undefined) return { quality: entry.quality, qualitySource: 'editorial' };
  return { quality: 0, qualitySource: 'unknown' };
}
