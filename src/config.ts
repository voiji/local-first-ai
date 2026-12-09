import * as v from 'valibot';
import { CLOUD_ADAPTERS } from './adapters';
import type { CloudProviderName, LocalEngine, LocalEngineId, LocalEngines } from './adapters/types';
import {
  EmptyCandidatePoolError,
  InvalidProviderConfigError,
  MissingPinnedModelError,
  NoProvidersError,
} from './errors';
import { normalizeQuality, type QualityFn } from './quality';
import { buildRegistry, type Registry } from './registry';
import { type Config, ConfigSchema, type ProviderApiConfig } from './schemas';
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

/**
 * The keys that `providers` accepts: the cloud providers, then `local`. The
 * error for an unknown key lists them. `tests/config.test.ts` checks that the
 * schema accepts each of them.
 */
export const PROVIDER_KEYS: readonly string[] = [...CLOUD_PROVIDERS, 'local'];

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
 * snapshot that `aiRouter()` keeps both go through it, so the order survives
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
  const parsed = parseConfig(input);
  if (!parsed.success) {
    const issue = parsed.issues[0];
    const path = issue?.path?.map((p) => p.key).join('.') ?? '<root>';
    // `providers` is the one strict object of the schema, and `expected:
    // 'never'` is its issue for a key it does not name. Valibot reports the
    // first such key only.
    if (issue?.type === 'strict_object' && issue.expected === 'never') {
      const key = String(issue.path?.at(-1)?.key);
      throw new InvalidProviderConfigError(
        path,
        `unknown key '${key}'. The accepted keys are ${PROVIDER_KEYS.join(', ')}.`,
      );
    }
    const message = issue?.message ?? 'unknown validation error';
    throw new InvalidProviderConfigError(path, message);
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
      "privacy: 'local' requires at least one local engine (import { webllm } from 'ai-router/webllm', then providers: { local: [webllm] })",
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
