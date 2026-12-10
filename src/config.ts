import * as v from 'valibot';
import { CLOUD_ADAPTERS } from './adapters';
import type { CloudProviderName, LocalEngine, LocalEngineId, LocalEngines } from './adapters/types';
import {
  EmptyCandidatePoolError,
  InvalidConfigError,
  InvalidProviderConfigError,
  MissingPinnedModelError,
  NoProvidersError,
} from './errors';
import { normalizeQuality, type QualityFn } from './quality';
import { buildRegistry, type Registry } from './registry';
import {
  CONFIG_KEYS,
  type Config,
  ConfigSchema,
  PROVIDER_API_KEYS,
  PROVIDER_KEYS,
  type ProviderApiConfig,
} from './schemas';
import { modelId } from './types/branded';

/** The order of the local engines in the registry, after the cloud providers. */
const LOCAL_ENGINE_ORDER: readonly LocalEngineId[] = ['webllm', 'transformers-js', 'prompt-api'];

/**
 * The engines of `providers.local`, by id, in the fixed order webllm,
 * transformers.js, Prompt API. The registry puts their rows after the cloud
 * providers in this order. An engine given twice counts once. Two different
 * objects with one id are refused: the router could keep only one, and which
 * one is no choice to make in silence.
 */
function enginesOf(local: readonly LocalEngine[]): LocalEngines {
  const byId = new Map<LocalEngineId, LocalEngine>();
  for (const engine of local) {
    const held = byId.get(engine.id);
    if (held !== undefined && held !== engine) {
      throw new InvalidProviderConfigError(
        'providers.local',
        `two different engines have the id '${engine.id}'. Pass the one engine of its subpath, once.`,
      );
    }
    byId.set(engine.id, engine);
  }
  const out = new Map<LocalEngineId, LocalEngine>();
  for (const id of LOCAL_ENGINE_ORDER) {
    const engine = byId.get(id);
    if (engine !== undefined) out.set(id, engine);
  }
  return out;
}

export interface ResolvedConfig {
  registry: Registry;
  /**
   * The local engines of this router (`providers.local`), by id, in the fixed
   * order webllm, transformers.js, Prompt API. The gates (`canLoad`,
   * `isAvailable`) and the builders read them here.
   */
  localEngines: LocalEngines;
  providers: {
    anthropic?: ProviderApiConfig;
    openai?: ProviderApiConfig;
    google?: ProviderApiConfig;
    openrouter?: ProviderApiConfig;
    groq?: ProviderApiConfig;
    cerebras?: ProviderApiConfig;
    nvidia?: ProviderApiConfig;
    sambanova?: ProviderApiConfig;
    hyperbolic?: ProviderApiConfig;
    mistral?: ProviderApiConfig;
  };
  privacy: 'local' | 'any';
  costCeiling: 'standard' | 'high';
  localPreference: 'latency' | 'quality';
  costPreference: 'quality' | 'free';
  pin?: string;
  /**
   * Consumer-supplied per-entry quality score, normalized to a single
   * function form. `undefined` means "use bundled defaults" — the
   * library reads `entry.quality` at the ranking step.
   */
  quality?: QualityFn;
  /**
   * The caller's floor between local models and the cloud, as written.
   * `undefined` means the default, which `src/pipeline/policy.ts` applies.
   */
  minLocalQuality?: number;
  /** The caller's stall limit of a local call, as written. `undefined` means the default. */
  localStallMs?: number;
  /** The caller's speed floor of a local model, as written. `undefined` means the default. */
  minLocalTokensPerSecond?: number;
}

/**
 * Cloud-provider ids known to this build. Derived from `CLOUD_ADAPTERS` so a
 * new cloud adapter automatically becomes resolvable without touching this file.
 */
const CLOUD_PROVIDERS: readonly CloudProviderName[] = CLOUD_ADAPTERS.map((a) => a.id);

/** Any object, read as the caller wrote it: a loose object keeps every own key. */
const AnyObjectSchema = v.looseObject({});

/**
 * The first own key of `input` that `accepted` does not hold. `undefined` when
 * every key is accepted, and when `input` is no object: the schema then gives
 * its own error.
 *
 * It reads `Object.keys` of the caller's object. A Valibot strict object is not
 * enough: it treats a key as known when `key in entries` is true, so inherited
 * names such as `constructor`, and `__proto__` from `JSON.parse`, pass it and
 * are dropped. A key whose value is `undefined` is still a key.
 */
export function unknownKey(input: unknown, accepted: readonly string[]): string | undefined {
  if (!v.is(AnyObjectSchema, input)) return undefined;
  return Object.keys(input).find((key) => !accepted.includes(key));
}

/** The message of the error for an unknown key, the same in every place that checks one. */
function unknownKeyMessage(key: string, accepted: readonly string[]): string {
  return `unknown key '${key}'. The accepted keys are ${accepted.join(', ')}.`;
}

/**
 * The error for a refused configuration value. Its path is `parent` and `key`.
 * `parent` is the path of the object that holds the key, with a trailing dot,
 * as the code or the schema wrote it: `''` for the top level and for the
 * options, `providers.` for a provider key, `providers.anthropic.` for a key of
 * a provider object. A `parent` inside `providers` gives
 * `InvalidProviderConfigError`. Every other `parent` gives `InvalidConfigError`:
 * the top level, `providers` itself, `quality`, `<root>`, and the options.
 *
 * The class comes from `parent`, never from `key`: a caller's key spelled
 * `providers.anthropic` at the top level is not inside `providers`.
 */
export function invalidConfig(parent: string, key: string, message: string): InvalidConfigError {
  const path = `${parent}${key}`;
  return parent.startsWith('providers.')
    ? new InvalidProviderConfigError(path, message)
    : new InvalidConfigError(path, message);
}

/**
 * Throws for the first unknown own key of `input`. The path of the error is
 * `prefix` and the key, and `invalidConfig` picks its class from `prefix`.
 */
export function refuseUnknownKey(input: unknown, accepted: readonly string[], prefix = ''): void {
  const key = unknownKey(input, accepted);
  if (key !== undefined) throw invalidConfig(prefix, key, unknownKeyMessage(key, accepted));
}

/** Every model of every provider and local engine that this build knows. */
const CATALOG_IDS: readonly string[] = [...buildRegistry([...CLOUD_PROVIDERS, ...LOCAL_ENGINE_ORDER]).byId.keys()];

/**
 * Throws for a key of the record form of `quality` that names no model in the
 * catalogs. A model of a provider that this configuration does not enable is
 * accepted: an application that builds `providers` from the keys it has can
 * keep one `quality` map. The message lists the models of the provider that
 * the key names, or every model when the key names no provider.
 */
function refuseUnknownQualityId(quality: unknown): void {
  const id = unknownKey(quality, CATALOG_IDS);
  if (id === undefined) return;
  const sameProvider = CATALOG_IDS.filter((known) => known.startsWith(`${id.split('/')[0]}/`));
  const accepted = sameProvider.length > 0 ? sameProvider : CATALOG_IDS;
  throw new InvalidConfigError(`quality.${id}`, unknownKeyMessage(id, accepted));
}

/** Only the shape that `refuseUnknownConfigKeys` reads, with every key the caller wrote. */
const RawConfigSchema = v.looseObject({
  providers: v.exactOptional(AnyObjectSchema),
  quality: v.exactOptional(v.unknown()),
});

/**
 * Refuses an unknown key anywhere in a configuration, read from the caller's
 * own object before the parse: the top level, `providers`, a provider object
 * and the record form of `quality`. `resolveConfig` calls it, and so does the
 * snapshot of `createRouter()` and `with()`, whose parse would drop the key first.
 */
export function refuseUnknownConfigKeys(input: unknown): void {
  refuseUnknownKey(input, CONFIG_KEYS);
  if (!v.is(RawConfigSchema, input)) return;
  const { providers, quality } = input;
  refuseUnknownKey(providers, PROVIDER_KEYS, 'providers.');
  for (const name of CLOUD_PROVIDERS) {
    refuseUnknownKey(providers?.[name], PROVIDER_API_KEYS, `providers.${name}.`);
  }
  // The function form is no object to `unknownKey`, so it passes.
  refuseUnknownQualityId(quality);
}

/**
 * Strings that look like API keys but aren't. The router would happily
 * pass these to the provider, which would 401 on every call and mark
 * the candidate permanently unhealthy — invisible to the consumer
 * unless they're watching the failover loop. Reject up front with a
 * pointer at the right fix.
 *
 * Test fixtures use `sk-test` and `sk-ant-test`; both pass.
 */
const PLACEHOLDER_KEYS: ReadonlySet<string> = new Set([
  'browser-direct',
  'placeholder',
  'your-api-key',
  'YOUR_API_KEY',
  'your-key',
  'YOUR_KEY',
  'YOUR_ANTHROPIC_KEY',
  'YOUR_OPENAI_KEY',
]);

/**
 * The keys of `providers` in the order the caller wrote them. Read from the
 * raw input, because the schema's parse returns its keys in schema order.
 * Empty when the input has no `providers` object: the schema then refuses it.
 */
function writtenProviderOrder(input: unknown): readonly string[] {
  const shape = v.safeParse(v.looseObject({ providers: v.looseObject({}) }), input);
  return shape.success ? Object.keys(shape.output.providers) : [];
}

/**
 * The same providers with their keys in the given order. A key that `order`
 * does not name keeps its place after the named ones.
 */
function providersInOrder(providers: Config['providers'], order: readonly string[]): Config['providers'] {
  const out: Config['providers'] = {};
  for (const key of [...order, ...Object.keys(providers)]) {
    if (key === 'local') {
      if (providers.local !== undefined) out.local = providers.local;
      continue;
    }
    const name = CLOUD_PROVIDERS.find((n) => n === key);
    if (name === undefined) continue;
    const value = providers[name];
    if (value !== undefined) out[name] = value;
  }
  return out;
}

/**
 * Parses a configuration and keeps the caller's order of the providers. This
 * is the only place the configuration is parsed: `resolveConfig` and the
 * snapshot that `createRouter()` keeps both go through it, so the order survives
 * into every child router.
 */
export function parseConfig(input: unknown): v.SafeParseResult<typeof ConfigSchema> {
  const parsed = v.safeParse(ConfigSchema, input);
  if (!parsed.success) return parsed;
  const providers = providersInOrder(parsed.output.providers, writtenProviderOrder(input));
  return { ...parsed, output: { ...parsed.output, providers } };
}

/**
 * Boundary: parses raw user config via Valibot, then asserts the
 * cross-field invariants the schema can't express on its own
 * (privacy:local needs local provider; pin must exist in registry).
 *
 * Past this function, every downstream consumer can trust the shape.
 *
 * `input` is `unknown` because this is the trust boundary: a JavaScript caller
 * can pass anything, and the schema is what decides. A caller in TypeScript
 * still gets `Config` checked at the public entry points that call this.
 *
 * The cloud providers keep the order the caller wrote them in, and the
 * registry follows it. The local engines come after them in a fixed order,
 * wherever the caller wrote `local`: a local entry and a cloud entry never
 * share a tier, so their order decides nothing.
 */
export function resolveConfig(input: unknown): ResolvedConfig {
  refuseUnknownConfigKeys(input);
  const parsed = parseConfig(input);
  if (!parsed.success) {
    const issue = parsed.issues[0];
    const keys = issue?.path?.map((p) => String(p.key)) ?? [];
    const parent = keys
      .slice(0, -1)
      .map((key) => `${key}.`)
      .join('');
    const message = issue?.message ?? 'unknown validation error';
    throw invalidConfig(parent, keys.at(-1) ?? '<root>', message);
  }

  const cfg = parsed.output;
  const enabled: string[] = [];
  const providers: ResolvedConfig['providers'] = {};

  for (const key of Object.keys(cfg.providers)) {
    const name = CLOUD_PROVIDERS.find((n) => n === key);
    if (name === undefined) continue;
    const value = cfg.providers[name];
    if (value === undefined) continue;
    const apiConfig: ProviderApiConfig = v.is(v.string(), value) ? { apiKey: value } : value;
    if (PLACEHOLDER_KEYS.has(apiConfig.apiKey)) {
      throw new InvalidProviderConfigError(
        name,
        `apiKey looks like a placeholder ('${apiConfig.apiKey}'). Pass a real key from the provider, or omit the provider entirely if you don't have one wired.`,
      );
    }
    providers[name] = apiConfig;
    enabled.push(name);
  }

  const localEngines = enginesOf(cfg.providers.local ?? []);
  enabled.push(...localEngines.keys());

  if (enabled.length === 0) {
    throw new NoProvidersError();
  }

  const registry = buildRegistry(enabled);
  if (registry.byId.size === 0) {
    throw new EmptyCandidatePoolError(
      `no registry entries for the configured providers (enabled: ${enabled.join(', ')})`,
    );
  }
  const privacy = cfg.privacy ?? 'any';
  const costCeiling = cfg.costCeiling ?? 'standard';
  const localPreference = cfg.localPreference ?? 'latency';
  const costPreference = cfg.costPreference ?? 'quality';

  if (privacy === 'local' && localEngines.size === 0) {
    throw new EmptyCandidatePoolError(
      "privacy: 'local' requires at least one local engine (import { webllm } from 'local-first-ai/webllm', then providers: { local: [webllm] })",
    );
  }

  if (cfg.pin !== undefined) {
    const minted = modelId(cfg.pin);
    if (!minted.isOk() || !registry.byId.has(minted.value)) {
      throw new MissingPinnedModelError(cfg.pin);
    }
  }

  const quality = normalizeQuality(cfg.quality);
  const base = { registry, localEngines, providers, privacy, costCeiling, localPreference, costPreference };
  return {
    ...base,
    ...(cfg.pin !== undefined && { pin: cfg.pin }),
    ...(quality !== undefined && { quality }),
    ...(cfg.minLocalQuality !== undefined && { minLocalQuality: cfg.minLocalQuality }),
    ...(cfg.localStallMs !== undefined && { localStallMs: cfg.localStallMs }),
    ...(cfg.minLocalTokensPerSecond !== undefined && { minLocalTokensPerSecond: cfg.minLocalTokensPerSecond }),
  };
}
