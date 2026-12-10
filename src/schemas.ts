import * as v from 'valibot';
import { isLocalEngineId } from './adapters/local-catalogs';
import type { LocalEngine, LocalEngineId } from './adapters/types';
import type { QualityConfig, QualityFn } from './quality';

/**
 * Compile-time strict structural equality. Uses the variance trick:
 * TS treats `<T>() => T extends A ? 1 : 2` and `<T>() => T extends B ? 1 : 2`
 * as distinct unless A and B are nominally identical — including
 * presence/absence of optional fields. Naive `[A] extends [B] &
 * [B] extends [A]` is too permissive (extra optional fields in either
 * direction slip through).
 *
 * Module-level usage:
 *   const _check: IsEqual<v.InferOutput<typeof SchemaImpl>, Interface> = true;
 *
 * Run the check against the *un-annotated* schema (e.g. `SchemaImpl`).
 * If you check against an externally annotated `v.GenericSchema<T>`,
 * `InferOutput` short-circuits to `T` and the check becomes tautological.
 */
type IsEqual<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

export interface ProviderApiConfig {
  apiKey: string;
  baseURL?: string;
  /**
   * Extra headers forwarded to the underlying AI SDK provider. Use for
   * provider-specific knobs the schema doesn't model (OpenAI org/project,
   * vendor auth augmentations). Headers added here merge with whatever
   * the AI SDK provider sets internally.
   */
  headers?: Record<string, string>;
  /**
   * Custom fetch implementation. Forwarded to the underlying AI SDK
   * provider. Useful for corp proxies with custom CAs, request/response
   * telemetry, retry interceptors, or a mocked fetch in consumer tests.
   * Signature matches `globalThis.fetch` — same as AI SDK's
   * `FetchFunction` type.
   */
  fetch?: typeof globalThis.fetch;
}

/**
 * Every JS number, `NaN` included. Valibot's `v.number()` rejects `NaN`;
 * the union keeps the exact acceptance set of a `typeof === 'number'`
 * check for sites that read numbers off untyped carriers.
 */
export const AnyNumberSchema = v.union([v.number(), v.nan()]);

// Strict: a key it does not name fails the parse. `resolveConfig` names the
// key before the parse runs (`refuseUnknownConfigKeys` in src/config.ts).
const ProviderApiConfigSchemaImpl = v.strictObject({
  apiKey: v.pipe(v.string(), v.minLength(1)),
  // Accept absolute URLs (server-side, full origin) AND relative paths
  // (browser-side proxy pattern: `/api/anthropic-proxy`). See
  // docs/DEPLOYMENT.md Pattern C. Strict URL parsing rejected the
  // relative-path form the docs document — loosen to non-empty string.
  // Malformed URLs fail loud at the provider's first fetch call.
  baseURL: v.exactOptional(v.pipe(v.string(), v.minLength(1))),
  headers: v.exactOptional(v.record(v.string(), v.string())),
  // Valibot can't structurally validate fetch signature; accept any
  // function and trust the type at consumer call sites. Same pattern
  // as QualityFn below.
  fetch: v.exactOptional(
    v.custom<typeof globalThis.fetch>((input) => v.is(v.function(), input), 'fetch must be a function'),
  ),
});
export const ProviderApiConfigSchema: v.GenericSchema<ProviderApiConfig> = ProviderApiConfigSchemaImpl;
/** The keys that a provider object accepts, read from its schema. */
export const PROVIDER_API_KEYS: readonly string[] = Object.keys(ProviderApiConfigSchemaImpl.entries);
const _checkProviderApiConfig: IsEqual<v.InferOutput<typeof ProviderApiConfigSchemaImpl>, ProviderApiConfig> = true;

const CloudProviderSchema = v.union([v.pipe(v.string(), v.minLength(1)), ProviderApiConfigSchema]);

/**
 * What `providers.local` takes, said in the error when it gets something else.
 * Before 1.0 it took `true` or an object of booleans, and those are refused
 * with this message, not ignored.
 */
const LOCAL_ENGINE_MESSAGE =
  "local takes the engines from the subpaths, for example: import { webllm } from 'local-first-ai/webllm'; then providers: { local: [webllm] }. The engines are webllm (local-first-ai/webllm), transformersJs (local-first-ai/transformers-js) and promptApi (local-first-ai/prompt-api).";

/**
 * The shape of a local engine, as far as a test can see it: the methods the
 * router calls, a known id and the catalog. A function is checked as a
 * function, not by what it does.
 */
const LocalEngineShape = v.looseObject({
  kind: v.literal('local'),
  id: v.custom<LocalEngineId>((input) => v.is(v.string(), input) && isLocalEngineId(input)),
  builtIn: v.boolean(),
  catalog: v.array(v.looseObject({ id: v.string() })),
  isSupported: v.function(),
  isCached: v.function(),
  canLoadEntry: v.function(),
  isEntryAvailable: v.function(),
  baseModelIdFor: v.function(),
  createProvider: v.function(),
  isOff: v.function(),
});

/**
 * Whether `input` is a local engine: an object with `kind: 'local'`, a known
 * engine id, and the methods of `LocalEngine`. A structural test: the engines
 * of `local-first-ai/webllm`, `local-first-ai/transformers-js` and `local-first-ai/prompt-api`
 * pass it, and so does an object built by hand with the same members.
 */
export function isLocalEngine(input: unknown): input is LocalEngine {
  return v.is(LocalEngineShape, input);
}

const LocalEngineSchema = v.custom<LocalEngine>(isLocalEngine, LOCAL_ENGINE_MESSAGE);

/**
 * `providers.local`: a list of engines. `true`, `false`, an object, strings
 * and a list with an `undefined` entry (a misspelled import) fail the parse.
 */
export const LocalEnginesSchema = v.pipe(v.array(LocalEngineSchema, LOCAL_ENGINE_MESSAGE), v.readonly());

/**
 * One `quality` score: a number from 0 to 1, both included. `NaN` and the
 * infinities are not scores. The object form of `quality` is parsed with it
 * at construction. The function form returns its value later, so
 * `resolveScore` in `src/quality.ts` parses each result with it.
 */
export const QualityScoreSchema = v.pipe(v.number(), v.minValue(0), v.maxValue(1));

/**
 * Object form of `quality`: a per-model score override map. Keys must
 * be non-empty strings (canonical `provider/model-id`); values must be
 * numbers in [0, 1]. Out-of-range values fail validation at construction.
 */
const QualityScoresSchema = v.record(v.pipe(v.string(), v.minLength(1)), QualityScoreSchema);

/**
 * Function form of `quality`. Valibot can't structurally validate
 * function arity or return shape, so we accept any function here. Each
 * result is parsed when the function runs: `resolveScore` in
 * `src/quality.ts` applies `QualityScoreSchema` to it. Runtime errors from
 * the function propagate as call failures (see DESIGN.md§Behavior§Ranking).
 */
export const QualityFnSchema = v.custom<QualityFn>(
  (input) => v.is(v.function(), input),
  'quality must be a Record<ModelId, number> or a function (entry, ctx) => number | null',
);

const QualityConfigSchema = v.union([QualityScoresSchema, QualityFnSchema]);

export interface Config {
  providers: {
    anthropic?: string | ProviderApiConfig;
    openai?: string | ProviderApiConfig;
    google?: string | ProviderApiConfig;
    openrouter?: string | ProviderApiConfig;
    groq?: string | ProviderApiConfig;
    cerebras?: string | ProviderApiConfig;
    nvidia?: string | ProviderApiConfig;
    sambanova?: string | ProviderApiConfig;
    hyperbolic?: string | ProviderApiConfig;
    mistral?: string | ProviderApiConfig;
    /**
     * The local engines the router can use, from the subpaths
     * (`import { webllm } from 'local-first-ai/webllm'`). Absent or empty: no local
     * model. An engine given twice counts once.
     */
    local?: readonly LocalEngine[];
  };
  privacy?: 'local' | 'any';
  costCeiling?: 'standard' | 'high';
  /**
   * Tradeoff between boot latency and model quality among local
   * engines.
   *
   *   'latency' (default): browser-built-in (prompt-api / Gemini Nano,
   *     Phi Silica) wins over cached webllm regardless of quality.
   *     Strictly faster first token; quality gap is the cost.
   *
   *   'quality': within local entries, treat tier 0 (built-in) and tier 1
   *     (cached webllm) as one tier and let `entry.quality` decide. A
   *     cached Qwen3.5-4B (quality 0.79) wins over Nano (0.67 in Google
   *     Chrome, 0.4 elsewhere); a cached Qwen3.5-2B (0.55) loses to Nano
   *     in Chrome.
   *
   * Cloud and uncached-local tiers are unaffected.
   */
  localPreference?: 'latency' | 'quality';
  /**
   * Within-tier cost preference for ranking.
   *
   *   'quality' (default): rank by quality only — the library's
   *     catalog defaults (or your `quality` override) decide.
   *
   *   'free': free-tier (`costTier: 'free'`) candidates sort above paid
   *     ones within the same tier. Enables free-tier-first hopping
   *     across multiple cloud providers — when one provider's free
   *     quota exhausts (429 with Retry-After), the router rotates to
   *     the next free candidate. Quality still decides within the free
   *     and paid bands.
   *
   * Tier ordering (built-in / cached-local / cloud / uncached-local) is
   * structural and unaffected by this knob — a cached local model that
   * passes the `minLocalQuality` floor still beats a free cloud model.
   */
  costPreference?: 'quality' | 'free';
  pin?: string;
  quality?: QualityConfig;
  /**
   * The floor between local models and the cloud: a number from 0 to 1,
   * both included. A local model whose score is below the floor does not
   * serve while a cloud model is eligible by policy, and is not downloaded
   * in the background. The score is the catalog quality, or your `quality`
   * override where one applies. A score equal to the floor passes.
   *
   * The floor reads policy, not health. While the cloud is down a local
   * model below the floor still does not serve, and the call fails.
   *
   * With no eligible cloud model (no cloud provider, or `privacy: 'local'`)
   * the floor drops nothing. The best local model that fits serves, and
   * `control.current` reports `belowFloor: true` when its score is below
   * the floor. A pinned model bypasses the floor and reports the same flag.
   *
   * Default: `0.5`, exported from the package as
   * `DEFAULT_MIN_LOCAL_QUALITY`. `0` turns the floor off.
   */
  minLocalQuality?: number;
  /**
   * The stall limit of a call on a local engine (WebLLM, transformers.js), in
   * milliseconds. When the engine gives no sign of life for this long, the
   * `call-stalled` event fires. A sign of life is the grant of the turn on the
   * engine, a progress report of the load, the end of the load, or a token.
   * So a long download that reports progress is no stall.
   *
   * The router moves on when another model can serve, and otherwise it waits
   * and reports. To move on, the attempt fails with `LocalCallStalledError`
   * and the next candidate answers. The engine is not stopped: its models read
   * as not available until the call that was left ends. A call that waits
   * fires `call-stalled` again after each further limit. A stream whose first
   * token reached the caller always waits.
   *
   * Default: `60_000`, exported from the package as `DEFAULT_LOCAL_STALL_MS`.
   * `0` turns the limit off. Cloud models and the Prompt API have no limit.
   */
  localStallMs?: number;
  /**
   * The speed floor of a local model (WebLLM, transformers.js), in tokens per
   * second. On a stream the router estimates the speed from the text, 10
   * seconds after the first token, once per call. An answer that ends sooner is
   * not measured. A WebLLM `doGenerate`, and a `doGenerate` with tools on
   * transformers.js too, shows no token during the call. It is measured after
   * the call, from the token count of the engine, if the answer has at least 64
   * output tokens.
   *
   * Below the floor the router emits `call-slow` and marks the model slow
   * (`control.slow`). A slow model ranks after every model that is not slow,
   * and still serves when no other model can. A `doGenerate` call on
   * transformers.js moves to the next candidate at once when one can serve. A
   * stream goes on, because its tokens reached the caller.
   *
   * Default: `1`, exported from the package as
   * `DEFAULT_MIN_LOCAL_TOKENS_PER_SECOND`. `0` turns the floor off.
   */
  minLocalTokensPerSecond?: number;
}

/**
 * The entries of `providers`. Their keys are the keys that `providers`
 * accepts, and `PROVIDER_KEYS` reads them from here, so the error for an
 * unknown key cannot list a key the schema refuses or leave out one it takes.
 */
const ProvidersEntries = {
  anthropic: v.exactOptional(CloudProviderSchema),
  openai: v.exactOptional(CloudProviderSchema),
  google: v.exactOptional(CloudProviderSchema),
  openrouter: v.exactOptional(CloudProviderSchema),
  groq: v.exactOptional(CloudProviderSchema),
  cerebras: v.exactOptional(CloudProviderSchema),
  nvidia: v.exactOptional(CloudProviderSchema),
  sambanova: v.exactOptional(CloudProviderSchema),
  hyperbolic: v.exactOptional(CloudProviderSchema),
  mistral: v.exactOptional(CloudProviderSchema),
  local: v.exactOptional(LocalEnginesSchema),
};

/** The keys that `providers` accepts, in the order the schema names them. */
export const PROVIDER_KEYS: readonly string[] = Object.keys(ProvidersEntries);

// Strict at both levels: a key it does not name fails the parse. `v.object`
// drops such a key in silence, so a misspelled `privacy` sent text to the cloud
// and a misspelled provider served nothing. Valibot treats a key as known when
// `key in entries` is true, so an inherited name such as `constructor` passes a
// strict object. `refuseUnknownConfigKeys` in src/config.ts reads the caller's
// own keys before the parse, refuses those names too, and names the key.
const ConfigSchemaImpl = v.strictObject({
  providers: v.strictObject(ProvidersEntries),
  privacy: v.exactOptional(v.picklist(['local', 'any'])),
  costCeiling: v.exactOptional(v.picklist(['standard', 'high'])),
  localPreference: v.exactOptional(v.picklist(['latency', 'quality'])),
  costPreference: v.exactOptional(v.picklist(['quality', 'free'])),
  pin: v.exactOptional(v.string()),
  quality: v.exactOptional(QualityConfigSchema),
  minLocalQuality: v.exactOptional(v.pipe(v.number(), v.minValue(0), v.maxValue(1))),
  localStallMs: v.exactOptional(v.pipe(v.number(), v.finite(), v.minValue(0))),
  minLocalTokensPerSecond: v.exactOptional(v.pipe(v.number(), v.finite(), v.minValue(0))),
});
export const ConfigSchema: v.GenericSchema<Config> = ConfigSchemaImpl;
/** The keys that the top level of the configuration accepts, read from its schema. */
export const CONFIG_KEYS: readonly string[] = Object.keys(ConfigSchemaImpl.entries);
const _checkConfig: IsEqual<v.InferOutput<typeof ConfigSchemaImpl>, Config> = true;

/**
 * Best-effort shape of a provider-thrown error. Used by classifyError.
 * Both `status` and `response.status` may be set by different SDKs.
 */
export interface ProviderErrorShape {
  message?: string;
  status?: number;
  response?: { status?: number };
}

const ProviderErrorShapeSchemaImpl = v.object({
  message: v.exactOptional(v.string()),
  status: v.exactOptional(v.number()),
  response: v.exactOptional(v.object({ status: v.exactOptional(v.number()) })),
});
export const ProviderErrorShapeSchema: v.GenericSchema<ProviderErrorShape> = ProviderErrorShapeSchemaImpl;
const _checkProviderErrorShape: IsEqual<v.InferOutput<typeof ProviderErrorShapeSchemaImpl>, ProviderErrorShape> = true;
