import type { LanguageModelV4 } from '@ai-sdk/provider';
import { createWebLLM, type WebLLMProvider, type WebLLMSettings } from '@browser-ai/web-llm';
import { type AppConfig, prebuiltAppConfig } from '@mlc-ai/web-llm';
import * as v from 'valibot';
import { getGPU } from '../dom-glue';
import { fitsMemoryBudget } from '../memory-budget';
import type { RegistryEntry } from '../registry';
import type { ModelId } from '../types/branded';
import { CatalogJsonSchema, toRegistryEntry } from './catalog';
import { createCallQueue, serialModel } from './serial-model';
import type { BuildContext, LanguageModelBuilder, LocalAdapter } from './types';
import catalogJson from './webllm-catalog.json';

/**
 * Per-call settings for webllm. Three potential fields:
 *   - `worker` from `ctx.workers['webllm']` (off-main-thread WebLLM).
 *   - `engineConfig.appConfig` — clone of MLC's prebuiltAppConfig with
 *     the target model's `overrides.context_window_size` set from the
 *     catalog entry's `contextWindow`. MLC reads this at `engine.reload`
 *     to size the KV-cache buffer; without this override every model
 *     uses MLC's compiled default (typically 4096), so a catalog that
 *     advertises 16384 silently truncates at runtime.
 * Returns `undefined` when nothing needs configuring — the wrapper
 * uses its built-in defaults.
 *
 * Exported pure for unit testing.
 */
export function buildWebllmSettings(ctx: BuildContext, mlcSuffix?: string): WebLLMSettings | undefined {
  const worker = ctx.workers?.webllm;
  let appConfig: AppConfig | undefined;
  if (mlcSuffix !== undefined) {
    const contextWindow = CTX_BY_MLC_ID.get(mlcSuffix);
    if (contextWindow !== undefined) appConfig = buildAppConfigWithContextOverride(mlcSuffix, contextWindow);
  }
  if (worker === undefined && appConfig === undefined) return undefined;
  return {
    ...(worker !== undefined && { worker }),
    ...(appConfig !== undefined && { engineConfig: { appConfig } }),
  };
}

/**
 * Clone `prebuiltAppConfig` and override the target MLC model record's
 * `overrides.context_window_size`. Other models in the list pass
 * through unchanged. MLC consumes this AppConfig at engine.reload to
 * size the KV-cache buffer; raising the value past 4096 lets the
 * library route long-context prompts to webllm without silent
 * truncation, paired with the matching `contextWindow` in
 * `webllm-catalog.json`.
 */
function buildAppConfigWithContextOverride(mlcId: string, contextWindow: number): AppConfig {
  const model_list = prebuiltAppConfig.model_list.map((r) =>
    r.model_id === mlcId ? { ...r, overrides: { ...r.overrides, context_window_size: contextWindow } } : r,
  );
  return { ...prebuiltAppConfig, model_list };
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
 * MLC model_id → catalog's declared contextWindow. Used by
 * buildWebllmSettings to override MLC's compiled default at engine
 * load time. Built once at module load.
 */
const CTX_BY_MLC_ID: ReadonlyMap<string, number> = new Map(
  parsedCatalog.map((e): [string, number] => [e.id.slice('webllm/'.length), e.contextWindow]),
);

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

/**
 * One model instance per MLC model id, for the life of the page.
 * `provider.languageModel()` returns a new instance on every call, and each
 * instance creates and loads its own MLC engine. The router asks for a model on
 * every attempt and the prep loader asks once more, so one shared instance is
 * what lets a request use the engine that prep loaded. A different Worker
 * replaces the entry, because the Worker is fixed at construction.
 *
 * Calls run one at a time across every instance (see `queue`).
 */
const models = new Map<string, { readonly worker: Worker | undefined; readonly model: LanguageModelV4 }>();

/**
 * One queue for the engine: the calls of ALL its models run one at a time (see
 * `serialModel`). MLC has one interrupt flag per engine, so with two calls at once
 * an abort of one call cut the other. A queue per model is not enough when there
 * is a Worker: `ctx.workers.webllm` is one Worker for every model, the worker
 * handler of `@mlc-ai/web-llm` owns ONE engine, and each model's interrupt message
 * sets the flag of that engine, whichever model it runs. With no Worker each
 * instance has an engine of its own and a queue per model would do. The rule is
 * the same there, so that there is one rule, as for transformers.js.
 */
const queue = createCallQueue();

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
  canLoadEntry(entry, av): boolean {
    if (!av.device.hasGPU) return false;
    if (entry.vramMB !== null && av.device.gpuMaxBuffer < entry.vramMB * 1024 * 1024) return false;
    return fitsMemoryBudget(entry, av);
  },
  isEntryAvailable(entry, av): boolean {
    if (!this.canLoadEntry(entry, av)) return false;
    return av.cachedModels.has(entry.id);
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
        const worker = ctx.workers?.webllm;
        const hit = models.get(suffix);
        if (hit !== undefined && hit.worker === worker) return hit.model;
        const settings = buildWebllmSettings(ctx, suffix);
        const model = serialModel(
          settings === undefined ? provider.languageModel(suffix) : provider.languageModel(suffix, settings),
          queue,
        );
        models.set(suffix, { worker, model });
        return model;
      },
    };
  },
};
