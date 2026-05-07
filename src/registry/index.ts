import type { ModelId, ProviderName } from '../types/branded';
import { anthropic } from './anthropic';
import { openai } from './openai';
import { promptApi } from './promptapi';
import { transformersJs } from './transformersjs';
import { webllm } from './webllm';

export interface RegistryEntry {
  /** Canonical id, format `provider/model-id`. Branded — mint via modelIdOrThrow(). */
  id: ModelId;
  /** Provider name (matches Config.providers key). */
  provider: ProviderName;
  /** True for in-process/local engines (webllm). */
  local: boolean;
  /** Quality score in [0, 1]; sourced per docs/DESIGN_DECISIONS.md. */
  quality: number;
  /** Capability bits. */
  capabilities: {
    tools: boolean;
    vision: boolean;
    audio: boolean;
    json: boolean;
    contextWindow: number;
  };
  /** Pricing tier; affects ambition: 'default' filtering. */
  costTier: 'free' | 'low' | 'medium' | 'high';
  /** Frontier-class models excluded by ambition: 'default'. */
  frontier: boolean;
  /** Approximate first-token latency ms; informs progressive enhancement. */
  typicalFirstTokenMs: number;
  /** Model download size in MB (relevant for local; null for cloud). */
  sizeMB: number | null;
  /** GPU VRAM required in MB (relevant for local; null for cloud). */
  vramMB: number | null;
}

export interface Registry {
  byId: ReadonlyMap<ModelId, RegistryEntry>;
  byProvider: ReadonlyMap<ProviderName, readonly RegistryEntry[]>;
}

export function buildRegistry(enabledProviders: readonly string[]): Registry {
  const byId = new Map<ModelId, RegistryEntry>();
  const byProvider = new Map<ProviderName, RegistryEntry[]>();

  const all: RegistryEntry[] = [
    ...(enabledProviders.includes('anthropic') ? anthropic : []),
    ...(enabledProviders.includes('openai') ? openai : []),
    ...(enabledProviders.includes('webllm') ? webllm : []),
    ...(enabledProviders.includes('prompt-api') ? promptApi : []),
    ...(enabledProviders.includes('transformers-js') ? transformersJs : []),
  ];

  for (const entry of all) {
    byId.set(entry.id, entry);
    const existing = byProvider.get(entry.provider) ?? [];
    existing.push(entry);
    byProvider.set(entry.provider, existing);
  }

  return { byId, byProvider };
}
