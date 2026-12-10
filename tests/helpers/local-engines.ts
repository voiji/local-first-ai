import type { LanguageModelV4 } from '@ai-sdk/provider';
import { CLOUD_ADAPTERS } from '../../src/adapters';
import type { TransformersJsPackage } from '../../src/adapters/transformers-js';
import type { Adapter, LanguageModelBuilder, LocalEngine, LocalEngineId, LocalEngines } from '../../src/adapters/types';
import type { WebllmPackages } from '../../src/adapters/webllm';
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

/**
 * A provider package that a test model never needs: it throws when the adapter
 * asks it for a provider model, because the adapter was given its own.
 */
const unused = (what: string): never => {
  throw new Error(`test setup: the adapter asked the stub package for ${what}, and a test model was given`);
};

/**
 * A transformers.js package that resolves, for an adapter built around a test
 * model. An adapter built with no importer gets one that always fails, and
 * `isSupported` reads the package. After that read, the first call is refused
 * with `LocalEnginePackageError` before the test model is asked. A test of what
 * the test model does passes this, so that a refusal can only come from the
 * test model.
 */
export const RESOLVED_TRANSFORMERS_PACKAGE = (): Promise<TransformersJsPackage> =>
  Promise.resolve({
    createTransformersJS: () => unused('createTransformersJS'),
    doesBrowserSupportTransformersJS: () => true,
  });

/**
 * The two WebLLM packages, resolving, for an adapter built around a test model.
 * The reason is that of `RESOLVED_TRANSFORMERS_PACKAGE`: `isCached` reads the
 * MLC package. The stub has no model in its cache.
 */
export const RESOLVED_WEBLLM_PACKAGES: WebllmPackages = {
  provider: () => Promise.resolve({ createWebLLM: () => unused('createWebLLM') }),
  mlc: () => Promise.resolve({ prebuiltAppConfig: { model_list: [] }, hasModelInCache: () => Promise.resolve(false) }),
};

/**
 * A model of the built-in engine that answers at once. A router with a cloud
 * model warms the built-in model up when it is made (`startWarmUp` in
 * src/index.ts), unless its prep mode is `'off'`, and the cloud answers until
 * the warm-up ends. The page's own
 * engine has no Chrome here, so its warm-up fails and the engine then
 * remembers the model as away, for every later case that uses the engine.
 * A case that needs the built-in model to answer next to a cloud model uses
 * `warmPromptApi` and waits for the warm-up (`afterWarmUp`).
 */
const answersAtOnce: LanguageModelV4 = {
  specificationVersion: 'v4',
  provider: 'browser-ai',
  modelId: 'text',
  supportedUrls: {},
  doGenerate: () =>
    Promise.resolve({
      content: [{ type: 'text', text: 'from the built-in model' }],
      finishReason: { unified: 'stop', raw: 'stop' },
      usage: {
        inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
        outputTokens: { total: 1, text: 1, reasoning: undefined },
      },
      warnings: [],
    }),
  doStream: () => Promise.reject(new Error('test setup: answersAtOnce does not stream')),
};

/** The Prompt API engine of the page, with a model that answers at once. */
export const warmPromptApi: LocalEngine = withBuilder(promptApi, { languageModel: () => answersAtOnce });

/** Lets a warm-up whose model answers at once end, and each control read the ranking again. */
export async function afterWarmUp(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}
