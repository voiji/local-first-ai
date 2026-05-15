import { createTransformersJS, type TransformersJSProvider } from '@browser-ai/transformers-js';
import * as v from 'valibot';
import type { RegistryEntry } from '../registry';
import type { ModelId } from '../types/branded';
import { CatalogJsonSchema, toRegistryEntry } from './catalog';
import catalogJson from './transformers-js-catalog.json';
import type { BuildContext, LanguageModelBuilder, LocalAdapter } from './types';

/**
 * Catalog built from the operational seed list in
 * scripts/refresh-local-catalogs.ts. Quality + qualitySource derived
 * at refresh time via qualityInfoFor against benchmarks.json; entries
 * with no benchmark coverage land as qualitySource: 'unknown'.
 *
 * Full auto-discovery from HuggingFace's ONNX-community org listing
 * is deferred (Phase F.2 follow-up) — the listing doesn't publish
 * structured vramMB / peakMemoryMB the way MLC does for webllm.
 *
 * Refresh: `bun run scripts/refresh-local-catalogs.ts`
 */
const parsedCatalog = v.parse(CatalogJsonSchema, catalogJson);
const catalog: readonly RegistryEntry[] = parsedCatalog.map((e) => toRegistryEntry(e, 'transformers-js'));

/**
 * Catalog id → HF base model id for benchmark lookup. Same convention
 * as webllm: derive from the catalog id by stripping the provider
 * prefix and applying ONNX-community naming rules. Kept in sync with
 * the seed list in scripts/refresh-local-catalogs.ts.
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
