import type { LanguageModelV4, LanguageModelV4CallOptions } from '@ai-sdk/provider';
import type { BrowserAIProvider } from '@browser-ai/core';
import { type BuiltInModelAvailabilityOptions, type BuiltInModelState, getBuiltInModelState } from '../dom-glue';
import { BuiltInModelNotReadyError } from '../errors';
import type { RegistryEntry } from '../registry';
import { LOCAL_CATALOGS } from './local-catalogs';
import { createEnginePackage } from './serial-model';
import type { LanguageModelBuilder, LocalAdapter } from './types';

/** The Prompt API row. It lives in the core catalog module (`LOCAL_CATALOGS`). */
const catalog: readonly RegistryEntry[] = LOCAL_CATALOGS['prompt-api'];

const ENGINE = 'prompt-api';

/**
 * The options of `LanguageModel.availability()` that `@browser-ai/core` asks
 * with before it opens a session for this call (its session manager builds
 * them from the prompt and the sampling settings): `temperature`
 * and `topK` when the call sets them, and `expectedInputs` with each kind of
 * file in a user message, `image` for `image/*` and `audio` for `audio/*`, in
 * the order of first use. The package does not export the rule, so it is
 * written here, and `tests/prompt-api-availability.test.ts` holds the two
 * questions equal.
 */
function availabilityOptionsOf(options: LanguageModelV4CallOptions): BuiltInModelAvailabilityOptions {
  const inputs = new Set<'image' | 'audio'>();
  for (const message of options.prompt) {
    if (message.role !== 'user') continue;
    for (const part of message.content) {
      if (part.type !== 'file') continue;
      if (part.mediaType.startsWith('image/')) inputs.add('image');
      else if (part.mediaType.startsWith('audio/')) inputs.add('audio');
    }
  }
  return {
    ...(options.temperature !== undefined && { temperature: options.temperature }),
    ...(options.topK !== undefined && { topK: options.topK }),
    ...(inputs.size > 0 && { expectedInputs: [...inputs].map((type) => ({ type })) }),
  };
}

/** What Chrome reported: a state of `LanguageModel.availability()`, or why there was none. */
type ReportedState = BuiltInModelState | 'unsupported' | 'unknown';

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

  /**
   * The state of the model for text, as Chrome reported it in the last check
   * that the router acts on, while that state is not `available`. `null`
   * before any such check, and from the check that reported `available` on.
   *
   * A call that reaches the model and finds it not ready sets it
   * (`assertOnDevice`). From then on the entry reads as unable to serve
   * (`canServe`), as the rule of `isLocalRefusal` asks of the engine that
   * refused. The model is not broken, so the router marks no health, and no
   * cooldown ends this: only a check that sees `available` does. The router
   * asks again before each call while the entry reads so (`isSupported`).
   *
   * One value for the page, as Chrome's state is. It always holds the answer
   * to the plain question (`{}`), the question of a text call with no
   * sampling settings: a call with an image, or with a `topK` that Chrome
   * cannot take, keeps no plain text call from the model. The probe's answer
   * goes into the snapshot, so the probe only clears this and never sets it.
   */
  let away: ReportedState | null = null;

  /** Asks Chrome, and returns `null` for `available`, else what it reported. */
  const ask = async (options: BuiltInModelAvailabilityOptions): Promise<ReportedState | null> => {
    const state = await getBuiltInModelState(options);
    if (state.isErr()) return state.error;
    return state.value === 'available' ? null : state.value;
  };

  /**
   * Rejects unless Chrome reports the built-in model `available` now, for the
   * inputs of this call. It asks the question that `@browser-ai/core` asks
   * next (`availabilityOptionsOf`), so the package reaches
   * `LanguageModel.create()` only when every kind of input is `available`. A
   * call asks this after the package loads, so an absent package is named
   * first: building the provider model opens no session, and only its call
   * does. The answer to the plain question is remembered (`away`). When the
   * question of the call is another one and Chrome refuses it, the engine
   * asks the plain question too: one more question, on a refused call only.
   */
  const assertOnDevice = async (options: LanguageModelV4CallOptions): Promise<void> => {
    const question = availabilityOptionsOf(options);
    const notReady = await ask(question);
    const plain = Object.keys(question).length === 0;
    away = plain || notReady === null ? notReady : await ask({});
    if (notReady !== null) throw new BuiltInModelNotReadyError(notReady);
  };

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
        await assertOnDevice(options);
        return provided.doGenerate(options);
      },
      doStream: async (options) => {
        enginePackage.assertImported();
        const provided = await model();
        await assertOnDevice(options);
        return provided.doStream(options);
      },
    };
  };

  /**
   * The snapshot offers the model, the package did not fail, and no check
   * since the last `available` found the model away. The memory can only
   * take the model away: a snapshot that says `false` stays `false`.
   */
  const canServe = (promptApi: boolean | undefined): boolean =>
    promptApi === true && !enginePackage.refused() && away === null;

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
     * The page can do that. A router built from a snapshot that says `false`
     * does not ask again: after the download ends, a new probe and a new
     * router see the model.
     *
     * The router also calls this before each call while the engine remembers
     * that the model went away (`away`). An answer of `available` clears the
     * memory, so that call can go to the model. Another answer keeps the
     * model away.
     */
    async isSupported(): Promise<boolean> {
      if (enginePackage.refused()) return false;
      const notReady = await ask({});
      if (notReady === null) away = null;
      return notReady === null;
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
    isOff(): boolean {
      return enginePackage.refused() || away !== null;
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
            throw new Error(`local-first-ai/prompt-api: unknown model id '${suffix}' (only 'text' supported)`);
          }
          return lazyText();
        },
      };
    },
  };
}
