import { createWebLLM, type WebLLMProvider } from '@browser-ai/web-llm';
import { getGPU } from '../dom-glue';
import type { QualitySource, RegistryEntry } from '../registry';
import { qualityInfoFor } from '../registry/quality';
import { type ModelId, modelIdOrThrow } from '../types/branded';
import type { BuildContext, LanguageModelBuilder, LocalAdapter } from './types';

/**
 * Per-call settings for webllm: an optional Worker forwarded from
 * `ctx.workers['webllm']`. Returns `undefined` when no worker is
 * configured (so the caller passes nothing through, preserving
 * webllm's default in-page behaviour). Exported pure for unit
 * testing.
 */
export function buildWebllmSettings(ctx: BuildContext): { worker: Worker } | undefined {
  const worker = ctx.workers?.webllm;
  return worker === undefined ? undefined : { worker };
}

/**
 * q4f16_1 quantization quality drop vs the unquantized base. Empirical
 * literature (MLC, Llama.cpp benchmarks) reports 5–10% degradation; we
 * use 10% as a conservative routing penalty so smart-llm prefers the
 * cloud original when both are available.
 */
const Q4F16_1_PENALTY = 0.1;

/**
 * Resolve `{quality, qualitySource}` for a quantized webllm entry.
 * Looks up the un-quantized base in benchmarks.json, applies the
 * quantization penalty, and propagates the provenance source from the
 * benchmark data — so a webllm catalog entry built from AA-sourced
 * data inherits `qualitySource: 'aa'`, an HF-sourced base inherits
 * `'hf-blend'`, and a hand-curated base inherits `'editorial'`.
 */
function quantQuality(baseModelId: string, penalty: number): { quality: number; qualitySource: QualitySource } {
  const info = qualityInfoFor(baseModelId);
  if (info === null) {
    // No benchmark covers this base model. Land in the catalog as
    // 'unknown' rather than throwing — keeps the entry reachable via
    // `pin`, lets consumers override via Config.quality. Library no
    // longer pretends to rate models it can't measure.
    return { quality: 0, qualitySource: 'unknown' };
  }
  return {
    quality: Number((info.quality * (1 - penalty)).toFixed(3)),
    qualitySource: info.qualitySource,
  };
}

const catalog: readonly RegistryEntry[] = [
  {
    id: modelIdOrThrow('webllm/Llama-3.2-1B-Instruct-q4f16_1-MLC'),
    provider: 'webllm',
    local: true,
    ...quantQuality('meta-llama/Llama-3.2-1B-Instruct', Q4F16_1_PENALTY),
    capabilities: { tools: true, vision: false, audio: false, json: true, contextWindow: 8_192 },
    costTier: 'free',
    frontier: false,
    typicalFirstTokenMs: 250,
    sizeMB: 800,
    vramMB: 879,
    builtIn: false,
  },
  {
    id: modelIdOrThrow('webllm/Qwen2.5-1.5B-Instruct-q4f16_1-MLC'),
    provider: 'webllm',
    local: true,
    ...quantQuality('Qwen/Qwen2.5-1.5B-Instruct', Q4F16_1_PENALTY),
    capabilities: { tools: true, vision: false, audio: false, json: true, contextWindow: 32_768 },
    costTier: 'free',
    frontier: false,
    typicalFirstTokenMs: 280,
    sizeMB: 950,
    vramMB: 1100,
    builtIn: false,
  },
  {
    id: modelIdOrThrow('webllm/Llama-3.2-3B-Instruct-q4f16_1-MLC'),
    provider: 'webllm',
    local: true,
    ...quantQuality('meta-llama/Llama-3.2-3B-Instruct', Q4F16_1_PENALTY),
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
    ...quantQuality('meta-llama/Llama-3.1-8B-Instruct', Q4F16_1_PENALTY),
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
  ['webllm/Qwen2.5-1.5B-Instruct-q4f16_1-MLC', 'Qwen/Qwen2.5-1.5B-Instruct'],
  ['webllm/Llama-3.2-3B-Instruct-q4f16_1-MLC', 'meta-llama/Llama-3.2-3B-Instruct'],
  ['webllm/Llama-3.1-8B-Instruct-q4f16_1-MLC-1k', 'meta-llama/Llama-3.1-8B-Instruct'],
]);

let cached: WebLLMProvider | null = null;

function getProvider(): WebLLMProvider {
  if (cached) return cached;
  cached = createWebLLM();
  return cached;
}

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
  /**
   * Builder forwards `WebLLMSettings.worker` from `ctx.workers['webllm']`
   * when supplied. MLC's WebLLM engine runs in the Worker, keeping the
   * main thread free during heavy WebGPU shader compilation stalls.
   * No device override needed — webllm is WebGPU-only and fails fast
   * on unsupported hardware via `canLoad`'s `hasGPU` gate. Each adapter
   * requires its own Worker built from its own handler; the
   * transformers-js worker won't satisfy webllm.
   */
  createProvider(): LanguageModelBuilder {
    const provider = getProvider();
    return {
      languageModel: (suffix, ctx) => {
        const settings = buildWebllmSettings(ctx);
        return settings === undefined ? provider.languageModel(suffix) : provider.languageModel(suffix, settings);
      },
    };
  },
};
