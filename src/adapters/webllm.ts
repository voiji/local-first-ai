import { createWebLLM, type WebLLMProvider } from '@browser-ai/web-llm';
import { getGPU } from '../dom-glue';
import type { RegistryEntry } from '../registry';
import { type ModelId, modelIdOrThrow } from '../types/branded';
import type { LocalAdapter } from './types';

const catalog: readonly RegistryEntry[] = [
  {
    id: modelIdOrThrow('webllm/Llama-3.2-1B-Instruct-q4f16_1-MLC'),
    provider: 'webllm',
    local: true,
    quality: 0.45,
    capabilities: { tools: true, vision: false, audio: false, json: true, contextWindow: 8_192 },
    costTier: 'free',
    frontier: false,
    typicalFirstTokenMs: 250,
    sizeMB: 800,
    vramMB: 879,
    builtIn: false,
  },
  {
    id: modelIdOrThrow('webllm/Llama-3.2-3B-Instruct-q4f16_1-MLC'),
    provider: 'webllm',
    local: true,
    quality: 0.55,
    capabilities: { tools: true, vision: false, audio: false, json: true, contextWindow: 8_192 },
    costTier: 'free',
    frontier: false,
    typicalFirstTokenMs: 350,
    sizeMB: 1900,
    vramMB: 2264,
    builtIn: false,
  },
  {
    id: modelIdOrThrow('webllm/Llama-3.1-8B-Instruct-q4f16_1-MLC-1k'),
    provider: 'webllm',
    local: true,
    quality: 0.68,
    capabilities: { tools: true, vision: false, audio: false, json: true, contextWindow: 1_024 },
    costTier: 'free',
    frontier: false,
    typicalFirstTokenMs: 600,
    sizeMB: 4500,
    vramMB: 4598,
    builtIn: false,
  },
];

/**
 * Catalog id (e.g. `webllm/Llama-3.2-1B-Instruct-q4f16_1-MLC`) → HF
 * base model id (e.g. `meta-llama/Llama-3.2-1B-Instruct`) for benchmark
 * lookup. Hardcoded mapping; the refresh script reads it.
 */
const BASE_MODEL_BY_CATALOG_ID: ReadonlyMap<string, string> = new Map([
  ['webllm/Llama-3.2-1B-Instruct-q4f16_1-MLC', 'meta-llama/Llama-3.2-1B-Instruct'],
  ['webllm/Llama-3.2-3B-Instruct-q4f16_1-MLC', 'meta-llama/Llama-3.2-3B-Instruct'],
  ['webllm/Llama-3.1-8B-Instruct-q4f16_1-MLC-1k', 'meta-llama/Llama-3.1-8B-Instruct'],
]);

let cached: WebLLMProvider | null = null;

export const webllmAdapter: LocalAdapter = {
  id: 'webllm',
  kind: 'local',
  catalog,
  builtIn: false,
  isSupported: () => getGPU().isOk(),
  async isCached(modelId): Promise<boolean> {
    if (typeof indexedDB === 'undefined') return false;
    try {
      const mod = await import('@mlc-ai/web-llm');
      const suffix = modelId.includes('/') ? modelId.slice(modelId.indexOf('/') + 1) : modelId;
      return await mod.hasModelInCache(suffix);
    } catch {
      return false;
    }
  },
  baseModelIdFor(catalogId: ModelId): string | null {
    return BASE_MODEL_BY_CATALOG_ID.get(catalogId) ?? null;
  },
  createProvider(): WebLLMProvider {
    if (cached) return cached;
    cached = createWebLLM();
    return cached;
  },
};
