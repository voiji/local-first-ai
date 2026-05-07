import { createTransformersJS, type TransformersJSProvider } from '@browser-ai/transformers-js';
import type { RegistryEntry } from '../registry';
import { qualityFor } from '../registry/quality';
import { type ModelId, modelIdOrThrow } from '../types/branded';
import type { LocalAdapter } from './types';

/**
 * ONNX runtime ships int8 by default (sometimes fp16) — lighter
 * quantization than webllm's q4f16_1 but still a measurable hit vs
 * the un-quantized base. 5% penalty keeps ranking principled when
 * the same base model appears in both adapters: webllm at 10% always
 * sits below transformers-js, but transformers-js sits below cloud
 * (cloud has no penalty).
 */
const ONNX_INT8_PENALTY = 0.05;

function quantQuality(baseModelId: string, penalty: number): number {
  const base = qualityFor(baseModelId);
  if (base === null) {
    throw new Error(
      `smart-llm/transformers-js: no benchmark entry for '${baseModelId}'. Run 'bun run scripts/refresh-benchmarks.ts' or add it to src/registry/benchmarks.json.`,
    );
  }
  return Number((base * (1 - penalty)).toFixed(3));
}

const catalog: readonly RegistryEntry[] = [
  {
    id: modelIdOrThrow('transformers-js/HuggingFaceTB/SmolLM2-360M-Instruct'),
    provider: 'transformers-js',
    local: true,
    quality: quantQuality('HuggingFaceTB/SmolLM2-360M-Instruct', ONNX_INT8_PENALTY),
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
    quality: quantQuality('Qwen/Qwen3-0.6B', ONNX_INT8_PENALTY),
    capabilities: { tools: false, vision: false, audio: false, json: true, contextWindow: 32_768 },
    costTier: 'free',
    frontier: false,
    typicalFirstTokenMs: 250,
    sizeMB: 600,
    vramMB: 700,
    peakMemoryMB: 1300,
    builtIn: false,
  },
  {
    id: modelIdOrThrow('transformers-js/onnx-community/Llama-3.2-1B-Instruct'),
    provider: 'transformers-js',
    local: true,
    quality: quantQuality('meta-llama/Llama-3.2-1B-Instruct', ONNX_INT8_PENALTY),
    capabilities: { tools: false, vision: false, audio: false, json: true, contextWindow: 131_072 },
    costTier: 'free',
    frontier: false,
    typicalFirstTokenMs: 350,
    sizeMB: 1200,
    vramMB: 1300,
    peakMemoryMB: 3000,
    builtIn: false,
  },
  {
    id: modelIdOrThrow('transformers-js/onnx-community/Qwen2.5-1.5B-Instruct'),
    provider: 'transformers-js',
    local: true,
    quality: quantQuality('Qwen/Qwen2.5-1.5B-Instruct', ONNX_INT8_PENALTY),
    capabilities: { tools: false, vision: false, audio: false, json: true, contextWindow: 32_768 },
    costTier: 'free',
    frontier: false,
    typicalFirstTokenMs: 380,
    sizeMB: 1500,
    vramMB: 1600,
    peakMemoryMB: 3500,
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
  ['transformers-js/onnx-community/Qwen2.5-1.5B-Instruct', 'Qwen/Qwen2.5-1.5B-Instruct'],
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
