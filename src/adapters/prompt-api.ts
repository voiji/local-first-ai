import type { LanguageModelV4 } from '@ai-sdk/provider';
import type { BrowserAIProvider } from '@browser-ai/core';
import { getBuiltInModelState } from '../dom-glue';
import { LocalEngineUnusableError } from '../errors';
import type { RegistryEntry } from '../registry';
import { LOCAL_CATALOGS } from './local-catalogs';
import { createEnginePackage } from './serial-model';
import type { LanguageModelBuilder, LocalAdapter } from './types';

/** The Prompt API row. It lives in the core catalog module (`LOCAL_CATALOGS`). */
const catalog: readonly RegistryEntry[] = LOCAL_CATALOGS['prompt-api'];

const ENGINE = 'prompt-api';

/**
 * A call to the built-in model while Chrome does not report it `available`.
 * The router does not offer the model then, but two calls still reach it: a
 * call pinned to `prompt-api/text`, and a call of a router whose snapshot was
 * built by hand with `promptApi: true`. Without this refusal, such a call
 * waits in `LanguageModel.create()` for a download of about 4 GB.
 *
 * `state` is what `LanguageModel.availability()` reported, or `unsupported`
 * and `unknown` when it reported nothing the adapter reads (see
 * `getBuiltInModelState`). It is a `LocalEngineUnusableError`, so
 * `isLocalRefusal` holds, the router marks no health for it, and failover
 * moves to the next candidate at once. Unlike its parent, a reload is not what
 * clears it: the next call asks Chrome again.
 */
export class BuiltInModelNotReadyError extends LocalEngineUnusableError {
  constructor(public readonly state: string) {
    super(ENGINE, undefined);
    this.message = `ai-router: Chrome reports the built-in model '${state}', not 'available', so the call does not wait for it`;
    this.name = 'BuiltInModelNotReadyError';
  }
}

/**
 * Rejects unless Chrome reports the built-in model `available` now. A call
 * asks this after the package loads, so an absent package is named first:
 * building the provider model opens no session, and only its call does.
 */
async function assertOnDevice(): Promise<void> {
  const state = await getBuiltInModelState();
  if (state.isErr()) throw new BuiltInModelNotReadyError(state.error);
  if (state.value !== 'available') throw new BuiltInModelNotReadyError(state.value);
}

/** What the adapter reads from `@browser-ai/core`, the provider package. */
export type PromptApiPackage = Pick<typeof import('@browser-ai/core'), 'createBrowserAI'>;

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
 * The Prompt API adapter. The library uses ONE, `promptApi` of the engine entry
 * `src/engines/prompt-api.ts`, which passes the real import of the provider
 * package. The model itself ships with the browser, but the package that speaks
 * to it is an optional peer of this library, like the packages of the other
 * local engines: it brings `@mediapipe/tasks-text` with it, and a server never
 * needs it. A test passes an `importer` whose package is absent.
 *
 * ## The package loads when the engine is first needed
 *
 * Nothing here imports `@browser-ai/core` when this module loads. The model
 * the adapter hands out imports it in its first call. When the import fails,
 * that call rejects with `LocalEnginePackageError`, and from that call on the
 * entry reads as not available (see `createEnginePackage`).
 */
export function createPromptApiAdapter(importer: () => Promise<PromptApiPackage>): LocalAdapter {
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
        const provided = await model();
        await assertOnDevice();
        return provided.doGenerate(options);
      },
      doStream: async (options) => {
        enginePackage.assertImported();
        const provided = await model();
        await assertOnDevice();
        return provided.doStream(options);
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
     * True only when Chrome reports the built-in model `available`
     * (`LanguageModel.availability()`). The global alone says that the
     * browser has the API, not that the model is on the device. In the states
     * `downloadable` and `downloading`, `LanguageModel.create()` waits for a
     * download of about 4 GB, and a call must never wait for that. So the
     * probe reads those states, `unavailable`, an answer it does not know and
     * a rejection as "not supported", and the router does not offer the model.
     *
     * The global is read with no package, as the provider package reads it.
     * An absent package is then not mistaken for a browser without the API:
     * the entry stays a candidate, and its first call reports the package by
     * name (`createEnginePackage`).
     *
     * The router does not start the download. Chrome starts it only from
     * `LanguageModel.create()`, and from a page that has had a user gesture.
     * The page can do that. A router reads the state once, from the snapshot
     * it is built with: after the download ends, a new probe and a new router
     * see the model.
     */
    async isSupported(): Promise<boolean> {
      if (enginePackage.refused()) return false;
      const state = await getBuiltInModelState();
      return state.isOk() && state.value === 'available';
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
