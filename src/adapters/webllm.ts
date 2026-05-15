import { createWebLLM, type WebLLMProvider } from '@browser-ai/web-llm';
import * as v from 'valibot';
import { getGPU } from '../dom-glue';
import type { RegistryEntry } from '../registry';
import type { ModelId } from '../types/branded';
import { CatalogJsonSchema, toRegistryEntry } from './catalog';
import type { BuildContext, LanguageModelBuilder, LocalAdapter } from './types';
import catalogJson from './webllm-catalog.json';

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
 * Catalog auto-curated from MLC's `prebuiltAppConfig` via
 * scripts/refresh-local-catalogs.ts. Top-1 model per VRAM tier,
 * filtered to instruction-tuned q4f16_1 variants with HF / AA
 * benchmark coverage. No hand-typed quality numbers, no hand-typed
 * entry selection.
 *
 * Refresh: `bun run scripts/refresh-local-catalogs.ts`
 */
const parsedCatalog = v.parse(CatalogJsonSchema, catalogJson);
const catalog: readonly RegistryEntry[] = parsedCatalog.map((e) => toRegistryEntry(e, 'webllm'));

/**
 * Catalog id → HF base model id for benchmark lookup. Derived from
 * the catalog json (same MLC slug → HF base id convention used by the
 * generator). Used by refresh-benchmarks.ts to know which base models
 * to fetch.
 */
const BASE_MODEL_BY_CATALOG_ID: ReadonlyMap<string, string> = new Map(
  catalog
    .map((entry): [string, string] | null => {
      const mlcSuffix = entry.id.slice('webllm/'.length);
      const baseId = mlcToBaseModelId(mlcSuffix);
      return baseId === null ? null : [entry.id, baseId];
    })
    .filter((p): p is [string, string] => p !== null),
);

/**
 * Recover the HF base model id from an MLC slug (e.g.
 * `Llama-3.2-1B-Instruct-q4f16_1-MLC` → `meta-llama/Llama-3.2-1B-Instruct`).
 * Mirrors the NAMING_MAP in scripts/refresh-local-catalogs.ts —
 * kept in sync so that catalog discovery and adapter lookup share
 * one mapping convention.
 */
function mlcToBaseModelId(mlcSuffix: string): string | null {
  const stripped = mlcSuffix.replace(/-q\df\d+_\d+-MLC(-\w+)?$/, '');
  if (/^Llama-3/.test(stripped)) return `meta-llama/${stripped}`;
  if (/^Mistral-/.test(stripped) || /^Ministral-/.test(stripped)) return `mistralai/${stripped}`;
  if (/^Qwen2(\.5|-)/.test(stripped) || /^Qwen3-/.test(stripped)) return `Qwen/${stripped}`;
  if (/^Phi-/.test(stripped)) return `microsoft/${stripped}`;
  if (/^gemma-2/.test(stripped) || /^gemma3-/.test(stripped)) return `google/${stripped}`;
  if (/^SmolLM2/.test(stripped)) return `HuggingFaceTB/${stripped}`;
  if (/^OLMo-/.test(stripped)) return `allenai/${stripped}`;
  if (/^Hermes-/.test(stripped)) return `NousResearch/${stripped}`;
  if (/^DeepSeek-R1-Distill/.test(stripped)) return `deepseek-ai/${stripped}`;
  return null;
}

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
