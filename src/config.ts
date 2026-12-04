import * as v from 'valibot';
import { ADAPTERS } from './adapters';
import type { CloudProviderName } from './adapters/types';
import {
  EmptyCandidatePoolError,
  InvalidProviderConfigError,
  MissingPinnedModelError,
  NoProvidersError,
} from './errors';
import { normalizeQuality, type QualityFn } from './quality';
import { buildRegistry, type Registry } from './registry';
import { ConfigSchema, type LocalProviderConfig, type ProviderApiConfig } from './schemas';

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
 * Boundary: parses raw user config via Valibot, then asserts the
 * cross-field invariants the schema can't express on its own
 * (privacy:local needs local provider; pin must exist in registry).
 *
 * Past this function, every downstream consumer can trust the shape.
 *
 * `input` is `unknown` because this is the trust boundary: a JavaScript caller
 * can pass anything, and the schema is what decides. A caller in TypeScript
 * still gets `Config` checked at the public entry points that call this.
 */
export function resolveConfig(input: unknown): ResolvedConfig {
  const parsed = v.safeParse(ConfigSchema, input);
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

  for (const name of CLOUD_PROVIDERS) {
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

  if (local.webllm) enabled.push('webllm');
  if (local.promptApi) enabled.push('prompt-api');
  if (local.transformersJs) enabled.push('transformers-js');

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
  const base = { registry, providers, privacy, costCeiling, localPreference, costPreference };
  return {
    ...base,
    ...(cfg.pin !== undefined && { pin: cfg.pin }),
    ...(quality !== undefined && { quality }),
    ...(cfg.minLocalQuality !== undefined && { minLocalQuality: cfg.minLocalQuality }),
  };
}
