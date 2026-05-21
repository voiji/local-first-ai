import { type AvailabilitySnapshot, NO_AVAILABILITY } from '../availability';
import { buildRegistry } from '../registry';
import { type ModelId, modelId } from '../types/branded';
import { createCacheProbe } from './cache';
import { probeDevice } from './device';

const WEBLLM_PREFIX = 'webllm/';

/**
 * Returns every webllm suffix in the bundled registry, e.g.
 * `['Llama-3.2-1B-Instruct-q4f16_1-MLC', 'Phi-4-mini-instruct-q4f16_1-MLC',
 *   'Qwen2.5-0.5B-Instruct-q4f16_1-MLC', ...]`.
 *
 * Built lazily on first probeBrowser() call. Earlier versions hardcoded
 * three Llama variants here — Phi, Qwen, and any future catalog entries
 * were silently skipped, so consumers' `cachedModels` snapshot missed
 * genuinely-cached models and smartRouter picked a lower-tier candidate
 * on first paint (visible as a flash of the wrong engine before the
 * reactive cache probe caught up).
 */
export function allWebllmSuffixes(): readonly string[] {
  const reg = buildRegistry(['webllm']);
  return (reg.byProvider.get('webllm') ?? []).map((e) => e.id.slice(WEBLLM_PREFIX.length));
}

export interface ProbeBrowserOpts {
  /**
   * Canonical webllm model ids to test for IndexedDB cache state. Pass
   * the same suffix you'd see in `webllm/<suffix>` (the registry's
   * canonical id minus the `webllm/` prefix). Defaults to all webllm
   * entries the bundled registry ships.
   */
  readonly webllmCandidates?: readonly string[];

  /**
   * Detector for the Chrome Built-in Prompt API. Defaults to a dynamic
   * import of `@browser-ai/core`'s `doesBrowserSupportBrowserAI()`. Tests
   * inject a synchronous boolean.
   */
  readonly detectPromptApi?: () => boolean | Promise<boolean>;

  /**
   * Detector for transformers.js. Defaults to a dynamic import of
   * `@browser-ai/transformers-js`'s `doesBrowserSupportTransformersJS()`.
   */
  readonly detectTransformersJs?: () => boolean | Promise<boolean>;
}

const defaultDetectPromptApi = async (): Promise<boolean> => {
  if (typeof navigator === 'undefined') return false;
  try {
    const mod = await import('@browser-ai/core');
    return mod.doesBrowserSupportBrowserAI();
  } catch {
    return false;
  }
};

const defaultDetectTransformersJs = async (): Promise<boolean> => {
  if (typeof navigator === 'undefined') return false;
  try {
    const mod = await import('@browser-ai/transformers-js');
    return mod.doesBrowserSupportTransformersJS();
  } catch {
    return false;
  }
};

/**
 * Build a complete `AvailabilitySnapshot` for the current browser by
 * running every probe in parallel: WebGPU device caps, IndexedDB cache
 * state per webllm candidate, Chrome Built-in Prompt API support,
 * transformers.js support.
 *
 * Hides the assembly that consumers were doing manually — DESIGN.md
 * never named `AvailabilitySnapshot` as a consumer-facing object, but
 * keeping `smartRouter()` synchronous forced us to expose snapshot
 * construction. This helper restores the "one call, gets you ready"
 * shape:
 *
 * ```ts
 * const availability = await probeBrowser();
 * const { model, control } = smartRouter(config, { availability });
 * ```
 */
export async function probeBrowser(opts: ProbeBrowserOpts = {}): Promise<AvailabilitySnapshot> {
  if (typeof navigator === 'undefined') return NO_AVAILABILITY;

  const candidates = opts.webllmCandidates ?? allWebllmSuffixes();
  const cacheProbe = createCacheProbe();
  const detectPromptApi = opts.detectPromptApi ?? defaultDetectPromptApi;
  const detectTransformersJs = opts.detectTransformersJs ?? defaultDetectTransformersJs;

  const [device, cacheChecks, promptApi, transformersJs] = await Promise.all([
    probeDevice(),
    Promise.all(
      candidates.map(
        async (c): Promise<{ suffix: string; cached: boolean }> => ({
          suffix: c,
          cached: await cacheProbe.isCached(c),
        }),
      ),
    ),
    Promise.resolve(detectPromptApi()),
    Promise.resolve(detectTransformersJs()),
  ]);

  const cachedModels = new Set<ModelId>();
  for (const { suffix, cached } of cacheChecks) {
    if (!cached) continue;
    const minted = modelId(`webllm/${suffix}`);
    if (minted.isOk()) cachedModels.add(minted.value);
  }

  return { device, cachedModels, promptApi, transformersJs };
}
