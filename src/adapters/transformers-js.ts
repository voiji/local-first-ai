import { createTransformersJS, type TransformersJSProvider } from '@browser-ai/transformers-js';
import type { RegistryEntry } from '../registry';
import { type ModelId, modelIdOrThrow } from '../types/branded';
import type { LocalAdapter } from './types';

const catalog: readonly RegistryEntry[] = [
  {
    id: modelIdOrThrow('transformers-js/HuggingFaceTB/SmolLM2-360M-Instruct'),
    provider: 'transformers-js',
    local: true,
    quality: 0.35,
    capabilities: { tools: false, vision: false, audio: false, json: true, contextWindow: 8_192 },
    costTier: 'free',
    frontier: false,
    typicalFirstTokenMs: 200,
    sizeMB: 730,
    vramMB: 800,
    builtIn: false,
  },
  {
    id: modelIdOrThrow('transformers-js/onnx-community/Qwen3-0.6B-ONNX'),
    provider: 'transformers-js',
    local: true,
    quality: 0.42,
    capabilities: { tools: false, vision: false, audio: false, json: true, contextWindow: 32_768 },
    costTier: 'free',
    frontier: false,
    typicalFirstTokenMs: 250,
    sizeMB: 600,
    vramMB: 700,
    builtIn: false,
  },
  {
    id: modelIdOrThrow('transformers-js/onnx-community/Llama-3.2-1B-Instruct'),
    provider: 'transformers-js',
    local: true,
    quality: 0.5,
    capabilities: { tools: false, vision: false, audio: false, json: true, contextWindow: 131_072 },
    costTier: 'free',
    frontier: false,
    typicalFirstTokenMs: 350,
    sizeMB: 1200,
    vramMB: 1300,
    builtIn: false,
  },
];

/**
 * Catalog id → HF base model id. Transformers.js entries are typically
 * ONNX-converted versions hosted under `onnx-community/...` or similar
 * orgs; the underlying base model is what HF leaderboard scores.
 */
const BASE_MODEL_BY_CATALOG_ID: ReadonlyMap<string, string> = new Map([
  ['transformers-js/HuggingFaceTB/SmolLM2-360M-Instruct', 'HuggingFaceTB/SmolLM2-360M-Instruct'],
  ['transformers-js/onnx-community/Qwen3-0.6B-ONNX', 'Qwen/Qwen3-0.6B'],
  ['transformers-js/onnx-community/Llama-3.2-1B-Instruct', 'meta-llama/Llama-3.2-1B-Instruct'],
]);

let cached: TransformersJSProvider | null = null;

export const transformersJsAdapter: LocalAdapter = {
  id: 'transformers-js',
  kind: 'local',
  catalog,
  builtIn: false,
  async isSupported(): Promise<boolean> {
    if (typeof navigator === 'undefined') return false;
    try {
      const mod = await import('@browser-ai/transformers-js');
      return mod.doesBrowserSupportTransformersJS();
    } catch {
      return false;
    }
  },
  async isCached(modelId): Promise<boolean> {
    if (typeof caches === 'undefined') return false;
    const baseModel = BASE_MODEL_BY_CATALOG_ID.get(modelId);
    if (baseModel === undefined) return false;
    try {
      const cache = await caches.open('transformers-cache');
      const probeUrl = `https://huggingface.co/${baseModel}/resolve/main/config.json`;
      const hit = await cache.match(probeUrl);
      return hit !== undefined;
    } catch {
      return false;
    }
  },
  baseModelIdFor(catalogId: ModelId): string | null {
    return BASE_MODEL_BY_CATALOG_ID.get(catalogId) ?? null;
  },
  createProvider(): TransformersJSProvider {
    if (cached) return cached;
    cached = createTransformersJS();
    return cached;
  },
};
