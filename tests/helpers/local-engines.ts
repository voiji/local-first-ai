import { CLOUD_ADAPTERS } from '../../src/adapters';
import type { Adapter, LanguageModelBuilder, LocalEngine, LocalEngineId, LocalEngines } from '../../src/adapters/types';
import { promptApi } from '../../src/engines/prompt-api';
import { transformersJs } from '../../src/engines/transformers-js';
import { webllm } from '../../src/engines/webllm';

/** The old names of the three engines, for tests written before the engine subpaths. */
export {
  promptApi,
  promptApi as promptApiAdapter,
  transformersJs,
  transformersJs as transformersJsAdapter,
  webllm,
  webllm as webllmAdapter,
};

/** The three engines of the page, as an application that uses all of them passes them. */
export const ALL_LOCAL: readonly LocalEngine[] = [webllm, transformersJs, promptApi];

/** The same three, as the map that `resolveConfig` builds and the gates read. */
export const ALL_ENGINES: LocalEngines = new Map<LocalEngineId, LocalEngine>(ALL_LOCAL.map((e) => [e.id, e]));

/**
 * `base` with its builder replaced: what `internals.localBuilders` did, said as
 * an engine. The gates, the catalog and the cache answers stay those of `base`,
 * so a test that swaps the model keeps the gates under test.
 */
export function withBuilder(base: LocalEngine, builder: LanguageModelBuilder): LocalEngine {
  return { ...base, createProvider: () => builder };
}

/**
 * Every adapter, cloud and local, in the order of the old `ADAPTERS` list:
 * the cloud adapters, then webllm, transformers.js and the Prompt API.
 */
export const ADAPTERS: readonly Adapter[] = [...CLOUD_ADAPTERS, ...ALL_LOCAL];
