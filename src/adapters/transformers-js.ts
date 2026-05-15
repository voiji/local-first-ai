import { createTransformersJS, type TransformersJSProvider } from '@browser-ai/transformers-js';
import type { QualitySource, RegistryEntry } from '../registry';
import { qualityInfoFor } from '../registry/quality';
import { type ModelId, modelIdOrThrow } from '../types/branded';
import type { BuildContext, LanguageModelBuilder, LocalAdapter } from './types';

/**
 * ONNX runtime ships int8 by default (sometimes fp16) — lighter
 * quantization than webllm's q4f16_1 but still a measurable hit vs
 * the un-quantized base. 5% penalty keeps ranking principled when
 * the same base model appears in both adapters: webllm at 10% always
 * sits below transformers-js, but transformers-js sits below cloud
 * (cloud has no penalty).
 */
const ONNX_INT8_PENALTY = 0.05;

/**
 * Resolve `{quality, qualitySource}` for a quantized transformers-js entry.
 * Propagates the benchmark provenance — see webllm.ts:quantQuality for
 * the matching pattern.
 */
function quantQuality(baseModelId: string, penalty: number): { quality: number; qualitySource: QualitySource } {
  const info = qualityInfoFor(baseModelId);
  if (info === null) {
    throw new Error(
      `smart-llm/transformers-js: no benchmark entry for '${baseModelId}'. Run 'bun run scripts/refresh-benchmarks.ts' or add it to src/registry/benchmarks.json.`,
    );
  }
  return {
    quality: Number((info.quality * (1 - penalty)).toFixed(3)),
    qualitySource: info.qualitySource,
  };
}

const catalog: readonly RegistryEntry[] = [
  {
    id: modelIdOrThrow('transformers-js/HuggingFaceTB/SmolLM2-360M-Instruct'),
    provider: 'transformers-js',
    local: true,
    ...quantQuality('HuggingFaceTB/SmolLM2-360M-Instruct', ONNX_INT8_PENALTY),
    capabilities: { tools: false, vision: false, audio: false, json: true, contextWindow: 8_192 },
    costTier: 'free',
    frontier: false,
    typicalFirstTokenMs: 200,
    sizeMB: 730,
    vramMB: 800,
    builtIn: false,
    slowOnCpu: true,
  },
  {
    id: modelIdOrThrow('transformers-js/onnx-community/Qwen3-0.6B-ONNX'),
    provider: 'transformers-js',
    local: true,
    ...quantQuality('Qwen/Qwen3-0.6B', ONNX_INT8_PENALTY),
    capabilities: { tools: false, vision: false, audio: false, json: true, contextWindow: 32_768 },
    costTier: 'free',
    frontier: false,
    typicalFirstTokenMs: 250,
    sizeMB: 600,
    vramMB: 700,
    peakMemoryMB: 1300,
    builtIn: false,
    slowOnCpu: true,
  },
  {
    id: modelIdOrThrow('transformers-js/onnx-community/Llama-3.2-1B-Instruct'),
    provider: 'transformers-js',
    local: true,
    ...quantQuality('meta-llama/Llama-3.2-1B-Instruct', ONNX_INT8_PENALTY),
    capabilities: { tools: false, vision: false, audio: false, json: true, contextWindow: 131_072 },
    costTier: 'free',
    frontier: false,
    typicalFirstTokenMs: 350,
    sizeMB: 1200,
    vramMB: 1300,
    peakMemoryMB: 3000,
    builtIn: false,
    slowOnCpu: true,
  },
  {
    id: modelIdOrThrow('transformers-js/onnx-community/Qwen2.5-1.5B-Instruct'),
    provider: 'transformers-js',
    local: true,
    ...quantQuality('Qwen/Qwen2.5-1.5B-Instruct', ONNX_INT8_PENALTY),
    capabilities: { tools: false, vision: false, audio: false, json: true, contextWindow: 32_768 },
    costTier: 'free',
    frontier: false,
    typicalFirstTokenMs: 380,
    sizeMB: 1500,
    vramMB: 1600,
    peakMemoryMB: 3500,
    builtIn: false,
    slowOnCpu: true,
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

function getProvider(): TransformersJSProvider {
  if (cached) return cached;
  cached = createTransformersJS();
  return cached;
}

/**
 * Pick the ONNX runtime device. transformers.js 3.x removed `'cpu'` as
 * a browser device — only `'wasm'` and `'webgpu'` are valid in-browser.
 * `@browser-ai/transformers-js`'s default `resolveDevice` still returns
 * `'cpu'` when `navigator.gpu` is absent (Android Kiwi, Firefox without
 * WebGPU, etc.), which throws `Unsupported device "cpu"` from session
 * init. We override per-model via the `device` setting; resolveDevice's
 * first branch honors any non-`'auto'` value, short-circuiting the bug.
 *
 * Exported pure for unit testing.
 */
export function pickTransformersDevice(hasGPU: boolean): 'webgpu' | 'wasm' {
  return hasGPU ? 'webgpu' : 'wasm';
}

/**
 * Build the per-call settings object for transformers-js: device
 * derived from `hasGPU`, optional Worker forwarded from
 * `ctx.workers['transformers-js']`. Exported pure so the routing
 * decision is testable without instantiating the underlying provider.
 */
export function buildTransformersSettings(ctx: BuildContext): { device: 'webgpu' | 'wasm'; worker?: Worker } {
  const device = pickTransformersDevice(ctx.hasGPU);
  const worker = ctx.workers?.['transformers-js'];
  return worker === undefined ? { device } : { device, worker };
}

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
  /**
   * Builder closes over the device choice (WebGPU when available,
   * WASM otherwise) and forwards an optional Worker from
   * `ctx.workers['transformers-js']` into `TransformersJSModelSettings`.
   * The settings shape never crosses the adapter boundary — the router
   * just calls `languageModel(suffix, ctx)`.
   */
  createProvider(): LanguageModelBuilder {
    const provider = getProvider();
    return {
      languageModel: (suffix, ctx) => provider.languageModel(suffix, buildTransformersSettings(ctx)),
    };
  },
};
