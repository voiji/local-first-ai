/**
 * Provider-listing probes of verify-catalogs.ts, the drift detector
 * of the cloud catalogs.
 *
 * Each probe owns one provider's:
 *   - listing URL
 *   - auth requirement (env var holding API key, or null when public)
 *   - extractor mapping the provider's response shape to a normalized
 *     `RemoteFacts` record
 *
 * Adding a new provider probe:
 *   1. Append to PROVIDER_PROBES below with id + listingUrl + authEnv.
 *   2. Write a Valibot schema for the provider's response shape.
 *   3. Implement `extract(raw)` that returns Map<suffix, RemoteFacts>
 *      where `suffix` matches what `provider.languageModel(suffix)`
 *      would receive at runtime (the part of ModelId AFTER the
 *      first '/').
 *   4. verify-catalogs picks the new probe up automatically.
 */
import * as v from 'valibot';

/**
 * Normalized provider-reported facts about one model. Subset of
 * RegistryEntry — the parts the provider knows definitively.
 *
 * Quality is NOT here — providers don't publish leaderboard rankings.
 * A person writes it into the catalog, with its `qualitySource`.
 */
export interface RemoteFacts {
  contextWindow?: number;
  tools?: boolean;
  vision?: boolean;
  costTier?: 'free' | 'low' | 'medium' | 'high';
  /**
   * Provider-supplied alternate ids for this model. Populated when the
   * provider's /models listing exposes an `aliases` array or equivalent
   * `name` field — Mistral does both. Used by capability fallback to
   * try cross-aggregator lookups (e.g. Mistral's `codestral-latest` →
   * `aliases: ['codestral-2508']` → OpenRouter's `mistralai/codestral-2508`).
   */
  aliases?: string[];
}

/**
 * Runtime-validated counterpart to `RemoteFacts`. Use when parsing
 * snapshot files at the boundary. The interface stays the static
 * contract; the schema is the boundary check. Bidirectional `IsEqual`
 * keeps them in lockstep.
 */
const RemoteFactsSchemaImpl = v.object({
  contextWindow: v.exactOptional(v.number()),
  tools: v.exactOptional(v.boolean()),
  vision: v.exactOptional(v.boolean()),
  costTier: v.exactOptional(v.picklist(['free', 'low', 'medium', 'high'])),
  aliases: v.exactOptional(v.array(v.string())),
});
export const RemoteFactsSchema: v.GenericSchema<RemoteFacts> = RemoteFactsSchemaImpl;
type IsEqual<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const _checkRemoteFacts: IsEqual<v.InferOutput<typeof RemoteFactsSchemaImpl>, RemoteFacts> = true;

export interface ProviderProbe {
  id: string;
  listingUrl: string;
  /** Env var holding the API key. `null` when listing is public. */
  authEnv: string | null;
  /**
   * Header used to pass the API key. Default `'Authorization'` with
   * value `Bearer <key>`. Anthropic uses `'x-api-key'` with value `<key>`
   * (no Bearer prefix); Google uses `'x-goog-api-key'` for the public
   * generativelanguage endpoint. Set this field accordingly per provider.
   */
  authHeader?: 'Authorization' | 'x-api-key' | 'x-goog-api-key';
  /**
   * Additional headers sent on every probe request. Anthropic requires
   * `'anthropic-version'`; other providers usually leave this empty.
   */
  extraHeaders?: Record<string, string>;
  extract(raw: unknown): Map<string, RemoteFacts>;
}

// ---- OpenRouter ----------------------------------------------------------

const OpenRouterModelSchema = v.object({
  id: v.string(),
  context_length: v.optional(v.number()),
  architecture: v.optional(
    v.object({
      input_modalities: v.optional(v.array(v.string())),
    }),
  ),
  supported_parameters: v.optional(v.array(v.string())),
  pricing: v.optional(
    v.object({
      prompt: v.optional(v.string()),
      completion: v.optional(v.string()),
    }),
  ),
});
const OpenRouterListSchema = v.object({
  data: v.array(OpenRouterModelSchema),
});

export function extractOpenRouter(raw: unknown): Map<string, RemoteFacts> {
  const parsed = v.parse(OpenRouterListSchema, raw);
  const out = new Map<string, RemoteFacts>();
  for (const m of parsed.data) {
    const facts: RemoteFacts = {};
    if (m.context_length !== undefined) facts.contextWindow = m.context_length;
    if (m.supported_parameters !== undefined) facts.tools = m.supported_parameters.includes('tools');
    const modalities = m.architecture?.input_modalities;
    if (modalities !== undefined) facts.vision = modalities.includes('image');
    const costTier = costTierFromOpenRouterPricing(m.pricing);
    if (costTier !== undefined) facts.costTier = costTier;
    out.set(m.id, facts);
  }
  return out;
}

/**
 * Derive `RemoteFacts.costTier` from OpenRouter's per-token pricing.
 * OR exposes prompt + completion rates per token; we convert to a
 * `$/M tokens (3:1 in:out blend)` scale and apply the band thresholds
 * of `costTierFromBlendedPerMTok`.
 *
 * Returns undefined when pricing data is incomplete; caller falls
 * back to other sources or skips the entry.
 */
function costTierFromOpenRouterPricing(
  pricing: { prompt?: string | undefined; completion?: string | undefined } | undefined,
): 'free' | 'low' | 'medium' | 'high' | undefined {
  if (pricing === undefined) return undefined;
  const prompt = pricing.prompt !== undefined ? Number.parseFloat(pricing.prompt) : Number.NaN;
  const completion = pricing.completion !== undefined ? Number.parseFloat(pricing.completion) : Number.NaN;
  if (Number.isNaN(prompt) || Number.isNaN(completion)) return undefined;
  // Per-token → per-1M tokens, blended 3:1 input:output (AA's convention).
  const blendedPerMTok = ((prompt * 3 + completion * 1) / 4) * 1_000_000;
  return costTierFromBlendedPerMTok(blendedPerMTok);
}

// ---- GitHub Models -------------------------------------------------------

const GitHubModelSchema = v.object({
  id: v.string(),
  capabilities: v.optional(v.array(v.string())),
  supported_input_modalities: v.optional(v.array(v.string())),
  limits: v.optional(
    v.object({
      max_input_tokens: v.optional(v.number()),
    }),
  ),
});
const GitHubListSchema = v.array(GitHubModelSchema);

export function extractGitHub(raw: unknown): Map<string, RemoteFacts> {
  const parsed = v.parse(GitHubListSchema, raw);
  const out = new Map<string, RemoteFacts>();
  for (const m of parsed) {
    const facts: RemoteFacts = {};
    if (m.limits?.max_input_tokens !== undefined) facts.contextWindow = m.limits.max_input_tokens;
    if (m.capabilities !== undefined) facts.tools = m.capabilities.includes('tool-calling');
    if (m.supported_input_modalities !== undefined) facts.vision = m.supported_input_modalities.includes('image');
    // GitHub Models lists everything as free for the standard tier;
    // costTier set explicitly so generator doesn't have to default.
    facts.costTier = 'free';
    out.set(m.id, facts);
  }
  return out;
}

// ---- Groq ----------------------------------------------------------------
// Groq's /openai/v1/models returns OpenAI-wire shape with extra
// `context_window` and `active` per entry. Tools/vision NOT exposed.

const GroqModelSchema = v.object({
  id: v.string(),
  context_window: v.optional(v.number()),
  active: v.optional(v.boolean()),
});
const GroqListSchema = v.object({
  data: v.array(GroqModelSchema),
});

export function extractGroq(raw: unknown): Map<string, RemoteFacts> {
  const parsed = v.parse(GroqListSchema, raw);
  const out = new Map<string, RemoteFacts>();
  for (const m of parsed.data) {
    // Skip inactive entries — they're listed but won't serve requests.
    if (m.active === false) continue;
    const facts: RemoteFacts = {};
    if (m.context_window !== undefined) facts.contextWindow = m.context_window;
    out.set(m.id, facts);
  }
  return out;
}

// ---- Shared cost-band rule -----------------------------------------------

/**
 * Convert blended USD per 1M tokens to a costTier band. The single
 * source of truth for the bands. `extractOpenRouter` below is its one
 * caller today.
 */
export function costTierFromBlendedPerMTok(usd: number): 'free' | 'low' | 'medium' | 'high' {
  if (usd < 0.5) return 'free';
  if (usd < 2) return 'low';
  if (usd < 8) return 'medium';
  return 'high';
}

// ---- Mistral -------------------------------------------------------------
// Mistral's /v1/models returns OpenAI-wire shape with rich
// `capabilities` object exposing function_calling + vision, plus
// `max_context_length` and `deprecation` (string or null).

const MistralModelSchema = v.object({
  id: v.string(),
  max_context_length: v.optional(v.number()),
  deprecation: v.optional(v.union([v.string(), v.null()])),
  capabilities: v.optional(
    v.object({
      function_calling: v.optional(v.boolean()),
      vision: v.optional(v.boolean()),
    }),
  ),
  /**
   * Mistral exposes alternate ids per model (e.g. `codestral-latest` →
   * `aliases: ['codestral-2508']`). Used by capability fallback to map
   * Mistral's home id to OpenRouter's `mistralai/<dated>` form.
   */
  aliases: v.optional(v.array(v.string())),
});
const MistralListSchema = v.object({
  data: v.array(MistralModelSchema),
});

export function extractMistral(raw: unknown): Map<string, RemoteFacts> {
  const parsed = v.parse(MistralListSchema, raw);
  const out = new Map<string, RemoteFacts>();
  for (const m of parsed.data) {
    // Skip deprecated models — they're listed but Mistral marks them
    // for removal. Failover-against-deprecated == failover-against-soon-
    // to-vanish; better not to route there at all.
    if (m.deprecation !== undefined && m.deprecation !== null) continue;
    const facts: RemoteFacts = {};
    if (m.max_context_length !== undefined) facts.contextWindow = m.max_context_length;
    if (m.capabilities?.function_calling !== undefined) facts.tools = m.capabilities.function_calling;
    if (m.capabilities?.vision !== undefined) facts.vision = m.capabilities.vision;
    if (m.aliases !== undefined && m.aliases.length > 0) facts.aliases = m.aliases;
    out.set(m.id, facts);
  }
  return out;
}

// ---- Google (Gemini API) -------------------------------------------------
// Generative Language API at v1beta returns `{ models: [...] }` (no
// `data` wrapper). Models prefixed with "models/" — strip for the
// suffix key.  Only chat-capable entries (have generateContent in
// supportedGenerationMethods) belong in a routing catalog; embeddings
// and other specialized models are filtered out.

const GoogleModelSchema = v.object({
  name: v.string(),
  inputTokenLimit: v.optional(v.number()),
  supportedGenerationMethods: v.optional(v.array(v.string())),
});
const GoogleListSchema = v.object({
  models: v.array(GoogleModelSchema),
});

export function extractGoogle(raw: unknown): Map<string, RemoteFacts> {
  const parsed = v.parse(GoogleListSchema, raw);
  const out = new Map<string, RemoteFacts>();
  for (const m of parsed.models) {
    // Filter: only chat models (have generateContent). Embeddings,
    // tuners, etc. expose other methods and don't belong in a
    // routing catalog.
    const methods = m.supportedGenerationMethods ?? [];
    if (!methods.includes('generateContent')) continue;
    // Strip "models/" prefix; Google's name field is fully qualified
    // but the AI SDK consumes the bare suffix.
    const id = m.name.startsWith('models/') ? m.name.slice('models/'.length) : m.name;
    const facts: RemoteFacts = {};
    if (m.inputTokenLimit !== undefined) facts.contextWindow = m.inputTokenLimit;
    out.set(id, facts);
  }
  return out;
}

// ---- OpenAI-wire id-only fallback ----------------------------------------

const OpenAIWireListSchema = v.object({
  data: v.array(
    v.object({
      id: v.string(),
    }),
  ),
});

/**
 * Default extractor for OpenAI-wire-compatible listings: id existence
 * only. Providers with richer metadata get their own typed extractor.
 */
export function extractIdsOnly(raw: unknown): Map<string, RemoteFacts> {
  const parsed = v.parse(OpenAIWireListSchema, raw);
  const out = new Map<string, RemoteFacts>();
  for (const m of parsed.data) out.set(m.id, {});
  return out;
}

// ---- Registry ------------------------------------------------------------

export const PROVIDER_PROBES: readonly ProviderProbe[] = [
  {
    id: 'openrouter',
    listingUrl: 'https://openrouter.ai/api/v1/models',
    authEnv: null,
    extract: extractOpenRouter,
  },
  {
    id: 'github',
    listingUrl: 'https://models.github.ai/catalog/models',
    authEnv: null,
    extract: extractGitHub,
  },
  {
    id: 'groq',
    listingUrl: 'https://api.groq.com/openai/v1/models',
    authEnv: 'GROQ_API_KEY',
    extract: extractGroq,
  },
  {
    id: 'cerebras',
    listingUrl: 'https://api.cerebras.ai/v1/models',
    authEnv: 'CEREBRAS_API_KEY',
    extract: extractIdsOnly,
  },
  {
    id: 'nvidia',
    listingUrl: 'https://integrate.api.nvidia.com/v1/models',
    authEnv: 'NVIDIA_API_KEY',
    extract: extractIdsOnly,
  },
  {
    id: 'sambanova',
    listingUrl: 'https://api.sambanova.ai/v1/models',
    authEnv: 'SAMBANOVA_API_KEY',
    extract: extractIdsOnly,
  },
  {
    id: 'hyperbolic',
    listingUrl: 'https://api.hyperbolic.xyz/v1/models',
    authEnv: 'HYPERBOLIC_API_KEY',
    extract: extractIdsOnly,
  },
  {
    id: 'mistral',
    listingUrl: 'https://api.mistral.ai/v1/models',
    authEnv: 'MISTRAL_API_KEY',
    extract: extractMistral,
  },
  {
    // Google's public generativelanguage endpoint expects the API key
    // via x-goog-api-key header (or ?key= query string); it rejects
    // Bearer auth with 401.
    id: 'google',
    listingUrl: 'https://generativelanguage.googleapis.com/v1beta/models',
    authEnv: 'GOOGLE_API_KEY',
    authHeader: 'x-goog-api-key',
    extract: extractGoogle,
  },
  {
    // Anthropic's /v1/models returns {data: [{id, type, display_name,
    // created_at}, ...]} with no capability metadata. Uses
    // x-api-key header (not Bearer) and requires anthropic-version.
    id: 'anthropic',
    listingUrl: 'https://api.anthropic.com/v1/models',
    authEnv: 'ANTHROPIC_API_KEY',
    authHeader: 'x-api-key',
    extraHeaders: { 'anthropic-version': '2023-06-01' },
    extract: extractIdsOnly,
  },
  {
    // OpenAI's /v1/models returns OpenAI-wire shape with id +
    // created + owned_by, no capabilities. The catalog row carries
    // the rest, written by hand.
    id: 'openai',
    listingUrl: 'https://api.openai.com/v1/models',
    authEnv: 'OPENAI_API_KEY',
    extract: extractIdsOnly,
  },
];

// ---- Helpers ------------------------------------------------------------

export interface FetchResult {
  ok: boolean;
  facts?: Map<string, RemoteFacts>;
  skipReason?: string;
  error?: string;
}

/**
 * Fetch + extract a provider's listing. Returns a discriminated
 * result so callers can distinguish "skipped (no auth)" from
 * "network error" from "successful extraction." verify-catalogs uses
 * this; the upstream provider listing is fetched at most once per
 * script invocation regardless of how many times the probe is
 * referenced.
 */
export async function fetchProbeFacts(probe: ProviderProbe): Promise<FetchResult> {
  const headers: Record<string, string> = { Accept: 'application/json', ...probe.extraHeaders };
  let key = '';
  if (probe.authEnv !== null) {
    key = (process.env[probe.authEnv] ?? '').trim();
    if (key.length === 0) {
      return { ok: false, skipReason: `${probe.authEnv} not set` };
    }
    if (probe.authHeader === 'x-api-key' || probe.authHeader === 'x-goog-api-key') {
      headers[probe.authHeader] = key;
    } else {
      headers.Authorization = `Bearer ${key}`;
    }
  }
  let raw: unknown;
  try {
    const r = await fetch(probe.listingUrl, { headers });
    const body = await r.text();
    if (!r.ok) {
      return {
        ok: false,
        error: `HTTP ${r.status} ${r.statusText} fetching ${probe.listingUrl}: ${bodyExcerpt(body, key)}`,
      };
    }
    try {
      raw = JSON.parse(body);
    } catch {
      const contentType = r.headers.get('content-type') ?? 'none';
      return {
        ok: false,
        error: `HTTP ${r.status} fetching ${probe.listingUrl}: the body is not JSON (content-type ${contentType}): ${bodyExcerpt(body, key)}`,
      };
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  try {
    return { ok: true, facts: probe.extract(raw) };
  } catch (err) {
    return { ok: false, error: `response shape unexpected — ${err instanceof Error ? err.message : String(err)}` };
  }
}

/**
 * The start of a response body, for an error line. The key is taken out first:
 * a provider can echo the key it refused, and the line goes to a terminal.
 */
function bodyExcerpt(body: string, key: string): string {
  const redacted = key.length > 0 ? body.split(key).join('<redacted>') : body;
  const flat = redacted.replace(/\s+/g, ' ').trim();
  return flat.length > 300 ? `${flat.slice(0, 300)}…` : flat;
}
