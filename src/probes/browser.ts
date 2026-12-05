import { ADAPTERS } from '../adapters';
import type { LocalAdapter } from '../adapters/types';
import { type AvailabilitySnapshot, NO_AVAILABILITY } from '../availability';
import { buildRegistry } from '../registry';
import { type ModelId, modelId } from '../types/branded';
import { probeDevice } from './device';

const WEBLLM_PREFIX = 'webllm/';

/**
 * Returns every webllm suffix in the bundled registry, e.g.
 * `['Llama-3.2-1B-Instruct-q4f16_1-MLC', 'Phi-4-mini-instruct-q4f16_1-MLC',
 *   'Qwen2.5-0.5B-Instruct-q4f16_1-MLC', ...]`.
 *
 * The same set `probeBrowser()` asks the webllm adapter about when no
 * `webllmCandidates` is given, so a consumer's `cachedModels` snapshot
 * always reflects every shipped catalog entry, never just the head ones.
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
   * entries the bundled registry ships. The other local adapters are
   * always asked about their whole catalog.
   */
  readonly webllmCandidates?: readonly string[];

  /**
   * Detector for the Chrome Built-in Prompt API. Defaults to `isSupported`
   * of the Prompt API adapter, which reads the `LanguageModel` global of the
   * browser. Tests inject a synchronous boolean.
   */
  readonly detectPromptApi?: () => boolean | Promise<boolean>;

  /**
   * Detector for transformers.js. Defaults to `isSupported` of the
   * transformers.js adapter. It asks the engine package when the package is
   * there, and reads the browser when the import of the package failed.
   */
  readonly detectTransformersJs?: () => boolean | Promise<boolean>;
}

/**
 * The part of a local adapter that the probe reads: which models it
 * serves, whether one of them is in the browser's storage, and whether
 * the browser can run its engine. An adapter with no `isSupported` reads
 * as not supported.
 */
export type CacheProbedAdapter = Pick<LocalAdapter, 'id' | 'builtIn' | 'catalog' | 'isCached'> &
  Partial<Pick<LocalAdapter, 'isSupported'>>;

/**
 * Whether the browser can run the engine with this adapter id, as the
 * adapter itself answers. This file imports no engine package: the
 * adapter holds the one import of its package for the page, and this
 * question goes through it. An adapter that throws or rejects has not
 * said "supported". An engine with no adapter in the list cannot serve.
 *
 * A package whose import failed is not a "no" here. The adapter then
 * answers from the browser alone, so the engine stays a candidate and
 * its first call reports the package by name.
 */
async function supportedBy(adapters: readonly CacheProbedAdapter[], id: string): Promise<boolean> {
  const adapter = adapters.find((a) => a.id === id);
  if (adapter?.isSupported === undefined) return false;
  try {
    return await adapter.isSupported();
  } catch {
    return false;
  }
}

/**
 * What `probeBrowser` depends on beyond its options. The default is the
 * bundled local adapters. A test passes its own, so the cache answers
 * need neither IndexedDB nor the Cache API.
 */
export interface ProbeBrowserDeps {
  readonly localAdapters: readonly CacheProbedAdapter[];
}

const DEFAULT_DEPS: ProbeBrowserDeps = {
  localAdapters: ADAPTERS.filter((a) => a.kind === 'local'),
};

/**
 * The ids to ask one adapter about. Every catalog entry, except that a
 * caller's `webllmCandidates` replaces the webllm catalog. A built-in
 * adapter has no per-model cache (its `isCached` answers `true` for
 * anything), so it is asked nothing: `cachedModels` holds downloaded
 * models only.
 */
function idsToProbe(adapter: CacheProbedAdapter, opts: ProbeBrowserOpts): readonly ModelId[] {
  if (adapter.builtIn) return [];
  if (adapter.id !== 'webllm' || opts.webllmCandidates === undefined) return adapter.catalog.map((e) => e.id);
  const ids: ModelId[] = [];
  for (const suffix of opts.webllmCandidates) {
    const minted = modelId(`${WEBLLM_PREFIX}${suffix}`);
    if (minted.isOk()) ids.push(minted.value);
  }
  return ids;
}

/**
 * One adapter's answer for one model. An adapter that throws or rejects
 * has not said "cached", so the model reads as not cached and the other
 * probes go on.
 */
async function isCachedBy(adapter: CacheProbedAdapter, id: ModelId): Promise<boolean> {
  try {
    return await adapter.isCached(id);
  } catch {
    return false;
  }
}

/**
 * Build a complete `AvailabilitySnapshot` for the current browser by
 * running every probe in parallel: WebGPU device caps, cache state per
 * model of every local adapter (webllm in IndexedDB, transformers.js in
 * the Cache API), Chrome Built-in Prompt API support, transformers.js
 * support.
 *
 * Hides the assembly that consumers were doing manually — DESIGN.md
 * never named `AvailabilitySnapshot` as a consumer-facing object, but
 * keeping `aiRouter()` synchronous forced us to expose snapshot
 * construction. This helper restores the "one call, gets you ready"
 * shape:
 *
 * ```ts
 * const availability = await probeBrowser();
 * const { model, control } = aiRouter(config, { availability });
 * ```
 */
export async function probeBrowser(
  opts: ProbeBrowserOpts = {},
  deps: ProbeBrowserDeps = DEFAULT_DEPS,
): Promise<AvailabilitySnapshot> {
  if (typeof navigator === 'undefined') return NO_AVAILABILITY;

  const probes = deps.localAdapters.flatMap((adapter) => idsToProbe(adapter, opts).map((id) => ({ adapter, id })));
  const detectPromptApi = opts.detectPromptApi ?? (() => supportedBy(deps.localAdapters, 'prompt-api'));
  const detectTransformersJs = opts.detectTransformersJs ?? (() => supportedBy(deps.localAdapters, 'transformers-js'));

  const [device, cacheChecks, promptApi, transformersJs] = await Promise.all([
    probeDevice(),
    Promise.all(
      probes.map(
        async ({ adapter, id }): Promise<{ id: ModelId; cached: boolean }> => ({
          id,
          cached: await isCachedBy(adapter, id),
        }),
      ),
    ),
    Promise.resolve(detectPromptApi()),
    Promise.resolve(detectTransformersJs()),
  ]);

  const cachedModels = new Set<ModelId>();
  for (const { id, cached } of cacheChecks) {
    if (cached) cachedModels.add(id);
  }

  return { device, cachedModels, promptApi, transformersJs };
}
