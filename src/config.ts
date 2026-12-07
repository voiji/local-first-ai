import * as v from 'valibot';
import { ADAPTERS, ALL_LOCAL_ENGINES } from './adapters';
import type { CloudProviderName, LocalAdapter, LocalEngineId, LocalEngines } from './adapters/types';
import {
  EmptyCandidatePoolError,
  InvalidProviderConfigError,
  MissingPinnedModelError,
  NoProvidersError,
} from './errors';
import { normalizeQuality, type QualityFn } from './quality';
import { buildRegistry, type Registry } from './registry';
import { type Config, ConfigSchema, type LocalProviderConfig, type ProviderApiConfig } from './schemas';

function normalizeLocal(input: boolean | LocalProviderConfig | undefined): ResolvedLocalConfig {
  if (input === undefined || input === false) {
    return { webllm: false, transformersJs: false, promptApi: false };
  }
  if (input === true) {
    return { webllm: true, transformersJs: true, promptApi: true };
  }
  return {
    webllm: input.webllm ?? false,
    transformersJs: input.transformersJs ?? false,
    promptApi: input.promptApi ?? false,
  };
}

/**
 * The local engines that `local` enables, in a fixed order: webllm,
 * transformers.js, Prompt API. The registry puts their rows after the cloud
 * providers in this order. For now the engines are the singletons in
 * `ALL_LOCAL_ENGINES`.
 */
function enginesOf(local: ResolvedLocalConfig): LocalEngines {
  const out = new Map<LocalEngineId, LocalAdapter>();
  for (const engine of ALL_LOCAL_ENGINES.values()) {
    const key = LOCAL_ADAPTER_TO_KEY[engine.id];
    if (key !== undefined && local[key]) out.set(engine.id, engine);
  }
  return out;
}

function anyLocalEnabled(local: ResolvedLocalConfig): boolean {
  return local.webllm || local.transformersJs || local.promptApi;
}

import { modelId } from './types/branded';

/**
 * Normalized per-adapter local opt-in. All three keys are always
 * present (true | false). Resolved from the polymorphic Config.local
 * input (undefined → all false; true → all true; object → keyed).
 */
export interface ResolvedLocalConfig {
  webllm: boolean;
  transformersJs: boolean;
  promptApi: boolean;
}

/**
 * Map dashed adapter ids (the runtime/registry form) to the camelCase
 * keys consumers pass on `Config.providers.local`. Used by createBuilders
 * to look up whether a given local adapter is opted in. Centralizes the
 * dashed↔camelCase mapping so future local adapters add one entry here.
 */
export const LOCAL_ADAPTER_TO_KEY: Readonly<Record<string, keyof ResolvedLocalConfig | undefined>> = {
  webllm: 'webllm',
  'transformers-js': 'transformersJs',
  'prompt-api': 'promptApi',
};

export interface ResolvedConfig {
  registry: Registry;
  /**
   * The local engines of this router, by id, in the fixed order webllm,
   * transformers.js, Prompt API. The gates (`canLoad`, `isAvailable`) and
   * the builders read them here.
   */
  localEngines: LocalEngines;
  providers: {
    anthropic?: ProviderApiConfig;
    openai?: ProviderApiConfig;
    google?: ProviderApiConfig;
    openrouter?: ProviderApiConfig;
    groq?: ProviderApiConfig;
    cerebras?: ProviderApiConfig;
    github?: ProviderApiConfig;
    nvidia?: ProviderApiConfig;
    sambanova?: ProviderApiConfig;
    hyperbolic?: ProviderApiConfig;
    mistral?: ProviderApiConfig;
    local: ResolvedLocalConfig;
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
 * Cloud-provider ids known to this build. Derived from `ADAPTERS`
 * filtered by `kind === 'cloud'` so a new cloud adapter automatically
 * becomes resolvable without touching this file.
 */
const CLOUD_PROVIDERS: readonly CloudProviderName[] = ADAPTERS.filter((a) => a.kind === 'cloud').map((a) => a.id);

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
    const message = issue?.message ?? 'unknown validation error';
    throw new InvalidProviderConfigError(path, message);
  }

  const cfg = parsed.output;
  const local = normalizeLocal(cfg.providers.local);
  const enabled: string[] = [];
  const providers: ResolvedConfig['providers'] = { local };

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

  const localEngines = enginesOf(local);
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

  if (privacy === 'local' && !anyLocalEnabled(local)) {
    throw new EmptyCandidatePoolError(
      "privacy: 'local' requires at least one local engine enabled (set providers.local: true, or e.g. { webllm: true })",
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
