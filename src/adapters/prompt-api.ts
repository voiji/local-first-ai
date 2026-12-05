import type { LanguageModelV4 } from '@ai-sdk/provider';
import type { BrowserAIProvider } from '@browser-ai/core';
import type { RegistryEntry } from '../registry';
import { modelIdOrThrow } from '../types/branded';
import { createEnginePackage } from './serial-model';
import type { LanguageModelBuilder, LocalAdapter } from './types';

const catalog: readonly RegistryEntry[] = [
  {
    id: modelIdOrThrow('prompt-api/text'),
    provider: 'prompt-api',
    local: true,
    quality: 0.4,
    // No published score covers Gemini Nano; the number is written by hand.
    // It sits below the default floor (`DEFAULT_MIN_LOCAL_QUALITY`) on purpose.
    qualitySource: 'estimated',
    qualityRef: 'estimated: Gemini Nano in Chrome, no version, no published score',
    // Browser-built-in engines aren't in OpenRouter either; capability
    // fields declared at adapter level rather than aggregator-sourced.
    capabilitySource: 'provider',
    capabilities: { tools: false, vision: false, audio: false, json: false, contextWindow: 4_000 },
    costTier: 'free',
    frontier: false,
    typicalFirstTokenMs: 100,
    sizeMB: 0,
    vramMB: 0,
    builtIn: true,
  },
];

const ENGINE = 'prompt-api';

/** What the adapter reads from `@browser-ai/core`, the provider package. */
export type PromptApiPackage = Pick<typeof import('@browser-ai/core'), 'createBrowserAI'>;

/**
 * The real import of the provider package. The model itself ships with the
 * browser, but the package that speaks to it is an optional peer of this
 * library, like the packages of the other local engines: it brings
 * `@mediapipe/tasks-text` with it, and a server never needs it.
 */
const importPackage = (): Promise<PromptApiPackage> => import('@browser-ai/core');

/**
 * What the provider's model class says about the URLs it reads, copied here
 * because the lazy model must answer before the package has loaded.
 * `tests/local-engine-packages.test.ts` holds it equal to the package.
 */
const SUPPORTED_URLS: LanguageModelV4['supportedUrls'] = {
  'image/*': [/^https?:\/\/.+$/],
  'audio/*': [/^https?:\/\/.+$/],
};

/**
 * The Prompt API adapter. The library uses ONE, `promptApiAdapter`. A test
 * passes `importer` to get one whose package is absent.
 *
 * ## The package loads when the engine is first needed
 *
 * Nothing here imports `@browser-ai/core` when this module loads. The model
 * the adapter hands out imports it in its first call. When the import fails,
 * that call rejects with `LocalEnginePackageError`, and from that call on the
 * entry reads as not available (see `createEnginePackage`).
 */
export function createPromptApiAdapter(importer: () => Promise<PromptApiPackage> = importPackage): LocalAdapter {
  const enginePackage = createEnginePackage(ENGINE, '@browser-ai/core', importer);

  /** One provider for the adapter, made when the first model is built. */
  let provider: BrowserAIProvider | null = null;

  const providerModel = async (): Promise<LanguageModelV4> => {
    const { createBrowserAI } = await enginePackage.load();
    provider ??= createBrowserAI();
    return provider.languageModel('text');
  };

  /**
   * A model that is built by its first call. Each call of `doGenerate` or
   * `doStream` before that waits for the same provider model.
   */
  const lazyText = (): LanguageModelV4 => {
    let built: Promise<LanguageModelV4> | null = null;
    // The promise is made inside a call that awaits it, so its rejection
    // always has a handler.
    const model = (): Promise<LanguageModelV4> => {
      built ??= providerModel();
      return built;
    };
    return {
      specificationVersion: 'v4',
      provider: 'browser-ai',
      modelId: 'text',
      supportedUrls: SUPPORTED_URLS,
      doGenerate: async (options) => {
        enginePackage.assertImported();
        return (await model()).doGenerate(options);
      },
      doStream: async (options) => {
        enginePackage.assertImported();
        return (await model()).doStream(options);
      },
    };
  };

  const canServe = (promptApi: boolean | undefined): boolean => promptApi === true && !enginePackage.refused();

  return {
    id: ENGINE,
    kind: 'local',
    catalog,
    builtIn: true,
    /**
     * The browser has the Prompt API when it has the `LanguageModel` global.
     * That is the whole test of the provider package too, so it is read here
     * with no package. An absent package is then not mistaken for a browser
     * without the API: the entry stays a candidate, and its first call
     * reports the package by name (`createEnginePackage`).
     */
    isSupported(): boolean {
      if (enginePackage.refused()) return false;
      return typeof navigator !== 'undefined' && 'LanguageModel' in globalThis;
    },
    /**
     * Built-in engines have no per-model cache concept — Chrome ships the
     * runtime, so "cached" means "browser supports it". The per-model
     * isCached check folds into isSupported at the routing layer.
     */
    async isCached(): Promise<boolean> {
      return true;
    },
    canLoadEntry(_entry, av): boolean {
      return canServe(av.promptApi);
    },
    isEntryAvailable(_entry, av): boolean {
      return canServe(av.promptApi);
    },
    /**
     * Gemini Nano isn't on HF leaderboards or LMSYS Arena. Returns null;
     * quality stays hand-curated.
     */
    baseModelIdFor(): string | null {
      return null;
    },
    createProvider(): LanguageModelBuilder {
      return {
        languageModel: (suffix) => {
          // BrowserAIChatModelId is the literal "text"; the catalog only
          // ships `prompt-api/text`, so the suffix is always 'text' at
          // runtime. Validate at the boundary instead of casting.
          if (suffix !== 'text') {
            throw new Error(`ai-router/prompt-api: unknown model id '${suffix}' (only 'text' supported)`);
          }
          return lazyText();
        },
      };
    },
  };
}

export const promptApiAdapter: LocalAdapter = createPromptApiAdapter();
