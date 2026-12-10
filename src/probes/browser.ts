import * as v from 'valibot';
import type { LocalEngine, LocalEngineId } from '../adapters/types';
import { type AvailabilitySnapshot, NO_AVAILABILITY } from '../availability';
import { refuseUnknownKey } from '../config';
import { InvalidProviderConfigError } from '../errors';
import { buildRegistry } from '../registry';
import { LocalEnginesSchema } from '../schemas';
import { type ModelId, modelId } from '../types/branded';
import { probeDevice } from './device';

const WEBLLM_PREFIX = 'webllm/';

/**
 * Returns every webllm suffix in the bundled registry, e.g.
 * `['Llama-3.2-1B-Instruct-q4f16_1-MLC', 'Phi-4-mini-instruct-q4f16_1-MLC',
 *   'Qwen2.5-0.5B-Instruct-q4f16_1-MLC', ...]`.
 *
 * The same set `probeBrowser()` asks the webllm engine about when no
 * `webllmCandidates` is given, so a consumer's `cachedModels` snapshot
 * always reflects every shipped catalog entry, never just the head ones.
 */
export function allWebllmSuffixes(): readonly string[] {
  const reg = buildRegistry(['webllm']);
  return (reg.byProvider.get('webllm') ?? []).map((e) => e.id.slice(WEBLLM_PREFIX.length));
}

export interface ProbeBrowserOpts {
  /**
   * The engines to probe: pass the same list as `providers.local`. Only these
   * engines are asked, and the snapshot names them in `probedEngines`. An
   * engine that is not here reads as not supported and has no cached model.
   */
  readonly local: readonly LocalEngine[];

  /**
   * Canonical webllm model ids to test for IndexedDB cache state. Pass
   * the same suffix you'd see in `webllm/<suffix>` (the registry's
   * canonical id minus the `webllm/` prefix). Defaults to all webllm
   * entries the bundled registry ships. The other local engines are
   * always asked about their whole catalog.
   */
  readonly webllmCandidates?: readonly string[];

  /**
   * Detector for the Chrome Built-in Prompt API. Defaults to `isSupported`
   * of the Prompt API engine when it is in `local`, and to `false` when it is
   * not. The engine answers `true` only when `LanguageModel.availability()`
   * reports the model `available`: a model that must still download does not
   * count. Tests inject a synchronous boolean.
   */
  readonly detectPromptApi?: () => boolean | Promise<boolean>;

  /**
   * Detector for transformers.js. Defaults to `isSupported` of the
   * transformers.js engine when it is in `local`, and to `false` when it is
   * not. The engine asks its package when the package is there, and reads the
   * browser when the import of the package failed.
   */
  readonly detectTransformersJs?: () => boolean | Promise<boolean>;
}

/**
 * The keys that `probeBrowser()` takes, one entry per key of
 * `ProbeBrowserOpts`. The mapped type makes the list name every key, and
 * refuses a key that the interface lacks.
 */
const PROBE_OPTION_ENTRIES: { readonly [K in keyof ProbeBrowserOpts]-?: null } = {
  local: null,
  webllmCandidates: null,
  detectPromptApi: null,
  detectTransformersJs: null,
};
const PROBE_OPTION_KEYS: readonly string[] = Object.keys(PROBE_OPTION_ENTRIES);

/**
 * Whether the browser can run the engine with this id, as the engine itself
 * answers. This file imports no engine package: the engine holds the one
 * import of its package for the page, and this question goes through it. An
 * engine that throws or rejects has not said "supported". An engine that is
 * not in the list cannot serve.
 *
 * A package whose import failed is not a "no" here. The engine then answers
 * from the browser alone, so it stays a candidate and its first call reports
 * the package by name.
 */
async function supportedBy(engines: readonly LocalEngine[], id: LocalEngineId): Promise<boolean> {
  const engine = engines.find((e) => e.id === id);
  if (engine === undefined) return false;
  try {
    return await engine.isSupported();
  } catch {
    return false;
  }
}

/**
 * The ids to ask one engine about. Every catalog entry, except that a
 * caller's `webllmCandidates` replaces the webllm catalog. A built-in
 * engine has no per-model cache (its `isCached` answers `true` for
 * anything), so it is asked nothing: `cachedModels` holds downloaded
 * models only.
 */
function idsToProbe(engine: LocalEngine, opts: ProbeBrowserOpts): readonly ModelId[] {
  if (engine.builtIn) return [];
  if (engine.id !== 'webllm' || opts.webllmCandidates === undefined) return engine.catalog.map((e) => e.id);
  const ids: ModelId[] = [];
  for (const suffix of opts.webllmCandidates) {
    const minted = modelId(`${WEBLLM_PREFIX}${suffix}`);
    if (minted.isOk()) ids.push(minted.value);
  }
  return ids;
}

/**
 * One engine's answer for one model. An engine that throws or rejects has
 * not said "cached", so the model reads as not cached and the other probes
 * go on.
 */
async function isCachedBy(engine: LocalEngine, id: ModelId): Promise<boolean> {
  try {
    return await engine.isCached(id);
  } catch {
    return false;
  }
}

/**
 * The engines of `opts.local`, each object once. A value that is not a list
 * of engines is refused with the error and the message of the configuration's
 * `providers.local`. An option that `ProbeBrowserOpts` does not name is
 * refused with `InvalidConfigError`, and the message names it. A probe and a router differ on one list: two different
 * objects with one id. The probe keeps both and asks each about the cache of
 * its catalog. For transformers.js and the Prompt API it asks the first whether
 * the browser supports it. The router
 * refuses that list at construction (`enginesOf` in src/config.ts), so the
 * application hears of it there.
 */
function enginesToProbe(opts: ProbeBrowserOpts): readonly LocalEngine[] {
  refuseUnknownKey(opts, PROBE_OPTION_KEYS);
  const parsed = v.safeParse(v.object({ local: LocalEnginesSchema }), opts);
  if (!parsed.success) {
    throw new InvalidProviderConfigError('local', parsed.issues[0]?.message ?? 'local must be a list of engines');
  }
  return [...new Set(parsed.output.local)];
}

/**
 * Build a complete `AvailabilitySnapshot` for the current browser by
 * running every probe of the engines in `local` in parallel: WebGPU device
 * caps, cache state per model of each engine (webllm in IndexedDB,
 * transformers.js in the Cache API), Chrome Built-in Prompt API support,
 * transformers.js support.
 *
 * Hides the assembly that consumers were doing manually — DESIGN.md
 * never named `AvailabilitySnapshot` as a consumer-facing object, but
 * keeping `createRouter()` synchronous forced us to expose snapshot
 * construction. This helper restores the "one call, gets you ready"
 * shape:
 *
 * ```ts
 * const local = [webllm, transformersJs, promptApi];
 * const availability = await probeBrowser({ local });
 * const { model, control } = createRouter({ providers: { local } }, { availability });
 * ```
 *
 * The snapshot names the engines it asked (`probedEngines`), on every return.
 * `createRouter()` refuses a `providers.local` that holds an engine the probe did
 * not ask.
 */
export async function probeBrowser(opts: ProbeBrowserOpts): Promise<AvailabilitySnapshot> {
  const engines = enginesToProbe(opts);
  const probedEngines: ReadonlySet<LocalEngineId> = new Set(engines.map((e) => e.id));
  if (typeof navigator === 'undefined') return { ...NO_AVAILABILITY, probedEngines };

  const probes = engines.flatMap((engine) => idsToProbe(engine, opts).map((id) => ({ engine, id })));
  const detectPromptApi = opts.detectPromptApi ?? (() => supportedBy(engines, 'prompt-api'));
  const detectTransformersJs = opts.detectTransformersJs ?? (() => supportedBy(engines, 'transformers-js'));

  const [device, cacheChecks, promptApi, transformersJs] = await Promise.all([
    probeDevice(),
    Promise.all(
      probes.map(
        async ({ engine, id }): Promise<{ id: ModelId; cached: boolean }> => ({
          id,
          cached: await isCachedBy(engine, id),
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

  return { device, cachedModels, promptApi, transformersJs, probedEngines };
}
