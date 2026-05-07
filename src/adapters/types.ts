import type { LanguageModelV3 } from '@ai-sdk/provider';
import type { RegistryEntry } from '../registry';
import type { ProviderApiConfig } from '../schemas';
import type { ModelId } from '../types/branded';

/**
 * The cloud provider keys recognised by ResolvedConfig.providers. Kept in
 * sync with src/schemas.ts ConfigSchema so an adapter's `id` is a known
 * key of `resolved.providers` — the lookup in createProviderClients is
 * type-safe without a cast.
 */
export type CloudProviderName = 'anthropic' | 'openai' | 'google' | 'openrouter';

/**
 * Each engine smart-llm routes to ships as a single Adapter file. The
 * adapter owns its catalog, knows how to construct the AI-SDK V3
 * provider, and (for local engines) knows how to probe its own cache.
 *
 * Adding a new transport = drop a new adapter file. Routing / ranking /
 * eligibility logic in src/index.ts iterates adapters generically;
 * nothing knows about specific provider strings.
 */

export interface AdapterBase {
  /** Unique adapter id. Matches the `provider` field on RegistryEntry. */
  readonly id: string;
  /** Models this adapter serves. */
  readonly catalog: readonly RegistryEntry[];
}

export interface CloudAdapter extends AdapterBase {
  readonly kind: 'cloud';
  /** Cloud-provider id; matches a known key in ResolvedConfig.providers. */
  readonly id: CloudProviderName;
  /** Construct the AI SDK V3 provider with the consumer's API key. */
  createProvider(config: ProviderApiConfig): {
    languageModel(modelId: string): LanguageModelV3;
  };
}

export interface LocalAdapter extends AdapterBase {
  readonly kind: 'local';
  /**
   * `true` for browser-shipped engines (Chrome's Built-in AI / Gemini Nano).
   * Drives tier 0 in rankByTier — these win over cached webllm because the
   * runtime ships with the browser, no per-page WebGPU context needed.
   */
  readonly builtIn: boolean;
  /**
   * Quick check whether this adapter's runtime is supported in the current
   * environment. Sync or async; binary. Tests inject deterministic results.
   */
  isSupported(): boolean | Promise<boolean>;
  /**
   * Whether a specific model from this adapter's catalog is cached locally.
   * Different adapters use different storage backends (IndexedDB vs Cache
   * API); each implements its own probe. Always `true` for built-in
   * adapters where there's no per-model cache concept.
   */
  isCached(modelId: ModelId): Promise<boolean>;
  /**
   * Map a catalog id to the underlying base model id on HuggingFace, used
   * by the benchmark refresh script to look up HF Open LLM Leaderboard +
   * LMSYS Arena ELO scores. Returns null when the adapter has no benchmark
   * mapping (e.g. prompt-api / Gemini Nano isn't on HF leaderboards).
   */
  baseModelIdFor(catalogId: ModelId): string | null;
  /** Construct the AI SDK V3 provider. Local adapters take no config. */
  createProvider(): {
    languageModel(modelId: string): LanguageModelV3;
  };
}

export type Adapter = CloudAdapter | LocalAdapter;
