import { afterEach, describe, expect, it } from 'bun:test';
import type { LanguageModelV4CallOptions } from '@ai-sdk/provider';
import { aiRouter, probeBrowser, RouterError } from '../src';
import { createPromptApiAdapter } from '../src/adapters/prompt-api';
import { getBuiltInModelState } from '../src/dom-glue';
import { BuiltInModelNotReadyError, LocalEnginePackageError } from '../src/errors';
import { anthropicEndpoint } from './helpers/anthropic-endpoint';

/**
 * The built-in model counts only when Chrome reports it `available`
 * (`LanguageModel.availability()`). The global alone says that the browser
 * has the API, not that the model is on the device. `downloadable` and
 * `downloading` mean that the first `LanguageModel.create()` waits for a
 * download of about 4 GB, so the router does not offer the model then.
 *
 * Each case puts a stub `LanguageModel` on `globalThis`. bun has a
 * `navigator`, so the probe reads it as it would in a page.
 */

const NANO = 'prompt-api/text';
const SONNET = 'anthropic/claude-sonnet-5-5';

/** What the stub was asked, so that a case can show that no session was opened. */
interface Stub {
  readonly asked: { availability: number; create: number };
}

function stubLanguageModel(answer: () => Promise<unknown>): Stub {
  const asked = { availability: 0, create: 0 };
  const LanguageModel = {
    availability: () => {
      asked.availability++;
      return answer();
    },
    create: () => {
      asked.create++;
      return new Promise<never>(() => {
        // A download of about 4 GB: it does not end within a test.
      });
    },
  };
  Object.defineProperty(globalThis, 'LanguageModel', { configurable: true, value: LanguageModel });
  return { asked };
}

/**
 * Makes the page read as Google Chrome: the probe gives the built-in row its
 * measured number only then (`promptApiRowFor`). bun's own user agent names
 * no browser.
 */
function asGoogleChrome(): void {
  Object.defineProperty(globalThis.navigator, 'userAgentData', {
    configurable: true,
    value: { brands: [{ brand: 'Google Chrome', version: '158' }] },
  });
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, 'LanguageModel');
  Reflect.deleteProperty(globalThis.navigator, 'userAgentData');
});

/**
 * An engine of its own for each case. The engine remembers a model that a
 * call found not ready, for the whole page, and the engine of
 * `ai-router/prompt-api` is one object for every test file.
 */
const freshEngine = () => createPromptApiAdapter(() => import('@browser-ai/core'));

/** The package is never needed: the probe reads the global, and no case calls the model. */
const neverImported = (): Promise<never> => Promise.reject(new Error('test setup: the package was imported'));

const call: LanguageModelV4CallOptions = { prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] };

describe('the Prompt API engine asks Chrome whether the model is on the device', () => {
  it('`available`: supported', async () => {
    const stub = stubLanguageModel(() => Promise.resolve('available'));
    expect(await createPromptApiAdapter(neverImported).isSupported()).toBe(true);
    expect(stub.asked).toEqual({ availability: 1, create: 0 });
  });

  for (const state of ['downloadable', 'downloading', 'unavailable']) {
    it(`\`${state}\`: not supported, and no session is opened`, async () => {
      const stub = stubLanguageModel(() => Promise.resolve(state));
      expect(await createPromptApiAdapter(neverImported).isSupported()).toBe(false);
      expect(stub.asked).toEqual({ availability: 1, create: 0 });
    });
  }

  it('an answer that is no known state: not supported', async () => {
    stubLanguageModel(() => Promise.resolve('available-after-download'));
    expect(await createPromptApiAdapter(neverImported).isSupported()).toBe(false);
  });

  it('`availability()` rejects: not supported', async () => {
    stubLanguageModel(() => Promise.reject(new Error('NotAllowedError')));
    expect(await createPromptApiAdapter(neverImported).isSupported()).toBe(false);
  });

  it('a global with no `availability`: not supported', async () => {
    Object.defineProperty(globalThis, 'LanguageModel', { configurable: true, value: {} });
    expect(await createPromptApiAdapter(neverImported).isSupported()).toBe(false);
  });

  it('a global that is a function with an `availability`, as a class is in Chrome: read the same way', async () => {
    const LanguageModel = Object.assign(() => undefined, { availability: () => Promise.resolve('available') });
    Object.defineProperty(globalThis, 'LanguageModel', { configurable: true, value: LanguageModel });
    expect(await createPromptApiAdapter(neverImported).isSupported()).toBe(true);
  });
});

describe('getBuiltInModelState names why it has no state', () => {
  it('no global: unsupported', async () => {
    const state = await getBuiltInModelState();
    expect(state.isErr() && state.error).toBe('unsupported');
  });

  it('a global with no `availability`: unsupported', async () => {
    Object.defineProperty(globalThis, 'LanguageModel', { configurable: true, value: {} });
    const state = await getBuiltInModelState();
    expect(state.isErr() && state.error).toBe('unsupported');
  });

  it('a rejection: unknown', async () => {
    stubLanguageModel(() => Promise.reject(new Error('NotAllowedError')));
    const state = await getBuiltInModelState();
    expect(state.isErr() && state.error).toBe('unknown');
  });

  it('an answer that is no known state: unknown', async () => {
    stubLanguageModel(() => Promise.resolve('readily'));
    const state = await getBuiltInModelState();
    expect(state.isErr() && state.error).toBe('unknown');
  });

  it('a known state: that state', async () => {
    stubLanguageModel(() => Promise.resolve('downloading'));
    const state = await getBuiltInModelState();
    expect(state.isOk() && state.value).toBe('downloading');
  });
});

describe('an engine whose package failed to import', () => {
  it('is not supported, though Chrome reports the model `available`', async () => {
    stubLanguageModel(() => Promise.resolve('available'));
    const adapter = createPromptApiAdapter(neverImported);
    expect(await adapter.isSupported()).toBe(true);
    const model = adapter.createProvider().languageModel('text', { hasGPU: false });
    await expect(model.doGenerate(call)).rejects.toThrow(LocalEnginePackageError);
    expect(await adapter.isSupported()).toBe(false);
  });
});

describe('probeBrowser reads the state into `promptApi`', () => {
  for (const [state, expected] of [
    ['available', true],
    ['downloadable', false],
    ['downloading', false],
    ['unavailable', false],
  ] as const) {
    it(`\`${state}\` -> promptApi ${expected}`, async () => {
      stubLanguageModel(() => Promise.resolve(state));
      const snapshot = await probeBrowser({ local: [freshEngine()] });
      expect(snapshot.promptApi).toBe(expected);
    });
  }
});

describe('a Chrome page whose model is `downloadable`, with a cloud key', () => {
  it('the first call goes to the cloud and never waits for the download', async () => {
    const stub = stubLanguageModel(() => Promise.resolve('downloadable'));
    const endpoint = anthropicEndpoint();
    const local = [freshEngine()];
    const availability = await probeBrowser({ local });
    const r = aiRouter(
      { providers: { anthropic: { apiKey: 'sk-test', fetch: endpoint.fetch }, local } },
      { availability, prep: 'off' },
    );
    const starts: string[] = [];
    r.control.on('attempt-start', (e) => starts.push(e.id));

    expect(r.control.current.get().id).toBe(SONNET);
    await r.model.doGenerate(call);
    expect(starts).toEqual([SONNET]);
    expect(stub.asked.create).toBe(0);
  });

  it('with no cloud provider, the call fails at once and opens no session', async () => {
    const stub = stubLanguageModel(() => Promise.resolve('downloadable'));
    const local = [freshEngine()];
    const availability = await probeBrowser({ local });
    const r = aiRouter({ providers: { local } }, { availability, prep: 'off' });

    await expect(r.model.doGenerate(call)).rejects.toThrow(RouterError);
    expect(stub.asked.create).toBe(0);
  });
});

describe('a Chrome page whose model is `available`, with a cloud key', () => {
  it('the built-in model ranks first, and the cloud is current while it warms up', async () => {
    // The `create()` of this stub never ends, so the warm-up never ends
    // (docs/lanes/nano-warm.md). The router asks for one session, and the
    // cloud stays current.
    const stub = stubLanguageModel(() => Promise.resolve('available'));
    asGoogleChrome();
    const endpoint = anthropicEndpoint();
    const local = [freshEngine()];
    const availability = await probeBrowser({ local });
    const r = aiRouter(
      { providers: { anthropic: { apiKey: 'sk-test', fetch: endpoint.fetch }, local } },
      { availability, prep: 'off' },
    );
    expect(r.control.candidates.get()[0]).toMatchObject({ id: NANO, available: false });
    for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0));
    expect(stub.asked.create).toBe(1);
    expect(r.control.current.get().id).toBe(SONNET);
  });
});

/**
 * A call that the snapshot cannot stop: a pin skips the policy and the
 * availability gate, and a snapshot built by hand can say `promptApi: true`
 * on a page whose model is not on the device. The engine asks Chrome again at
 * the call, so even these calls do not wait for the download.
 */
describe('a call that reaches the built-in model while Chrome reports it not `available`', () => {
  /** Rejects if the call is still running after one second: the call waits for the download. */
  const withinASecond = <T>(p: PromiseLike<T>): Promise<T> =>
    Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('the call waited')), 1000))]);

  for (const state of ['downloadable', 'downloading', 'unavailable']) {
    it(`\`${state}\`, pinned: the call fails at once and opens no session`, async () => {
      const stub = stubLanguageModel(() => Promise.resolve(state));
      const local = [freshEngine()];
      const availability = await probeBrowser({ local });
      const r = aiRouter({ providers: { local }, pin: NANO }, { availability, prep: 'off' });

      const err = await withinASecond(r.model.doGenerate(call)).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(RouterError);
      expect(stub.asked.create).toBe(0);
      if (!(err instanceof RouterError)) return;
      expect(err.cause).toBeInstanceOf(BuiltInModelNotReadyError);
      expect(err.cause).toMatchObject({
        state,
        engine: 'prompt-api',
        name: 'BuiltInModelNotReadyError',
        message: expect.stringContaining(`'${state}'`),
      });
    });
  }

  it('`downloadable`, a snapshot that says `promptApi: true`: the stream fails at once and opens no session', async () => {
    const stub = stubLanguageModel(() => Promise.resolve('downloadable'));
    const local = [freshEngine()];
    const probed = await probeBrowser({ local });
    const availability = { ...probed, promptApi: true };
    const r = aiRouter({ providers: { local } }, { availability, prep: 'off' });

    const err = await withinASecond(r.model.doStream(call)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RouterError);
    expect(stub.asked.create).toBe(0);
    if (!(err instanceof RouterError)) return;
    expect(err.cause).toMatchObject({ state: 'downloadable' });
  });

  it('no global at the call, a snapshot that says `promptApi: true`: the state is `unsupported`', async () => {
    // The probe sees no global and says `false`. The snapshot is built by
    // hand to say `true`, with no pin, so only the snapshot offers the model.
    const local = [freshEngine()];
    const probed = await probeBrowser({ local });
    expect(probed.promptApi).toBe(false);
    const r = aiRouter({ providers: { local } }, { availability: { ...probed, promptApi: true }, prep: 'off' });

    const err = await withinASecond(r.model.doGenerate(call)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RouterError);
    if (!(err instanceof RouterError)) return;
    expect(err.cause).toBeInstanceOf(BuiltInModelNotReadyError);
    expect(err.cause).toMatchObject({ state: 'unsupported' });
  });

  it('`available`, pinned: the call opens a session and serves its text', async () => {
    const sessions: string[] = [];
    const LanguageModel = {
      availability: () => Promise.resolve('available'),
      create: () => {
        sessions.push('created');
        return Promise.resolve({
          prompt: () => Promise.resolve('from the built-in model'),
          addEventListener: () => undefined,
          destroy: () => undefined,
        });
      },
    };
    Object.defineProperty(globalThis, 'LanguageModel', { configurable: true, value: LanguageModel });
    const local = [freshEngine()];
    const r = aiRouter(
      { providers: { local }, pin: NANO },
      { availability: await probeBrowser({ local }), prep: 'off' },
    );

    const result = await withinASecond(r.model.doGenerate(call));
    expect(result.content).toEqual([{ type: 'text', text: 'from the built-in model' }]);
    expect(sessions).toEqual(['created']);
  });
});

/**
 * Chrome answers `availability()` per kind of input. `@browser-ai/core` asks
 * with the kinds of the call (`expectedInputs`, from the file parts of the
 * user messages) before it opens a session, and opens one on `downloadable`.
 * The engine asks the same question first, so that a call reaches
 * `LanguageModel.create()` only when every kind of input is `available`.
 */
describe('the call-time check asks with the inputs of the call', () => {
  const image: LanguageModelV4CallOptions = {
    prompt: [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'what is this?' },
          { type: 'file', mediaType: 'image/png', data: { type: 'data', data: 'iVBORw0KGgo=' } },
        ],
      },
    ],
  };

  /** A stub that records the options of each `availability()` call and serves a session. */
  function recordingStub(answer: (options: unknown) => string) {
    const asked: unknown[] = [];
    const created: unknown[] = [];
    const LanguageModel = {
      availability: (options?: unknown) => {
        asked.push(options);
        return Promise.resolve(answer(options));
      },
      create: (options?: unknown) => {
        created.push(options);
        return Promise.resolve({
          prompt: () => Promise.resolve('from the built-in model'),
          addEventListener: () => undefined,
          destroy: () => undefined,
        });
      },
    };
    Object.defineProperty(globalThis, 'LanguageModel', { configurable: true, value: LanguageModel });
    return { asked, created };
  }

  const imageDownloadable = (options: unknown): string =>
    JSON.stringify(options ?? {}).includes('"image"') ? 'downloadable' : 'available';

  it('text `available`, image `downloadable`: a pinned call with an image fails at once and opens no session', async () => {
    const stub = recordingStub(imageDownloadable);
    const local = [createPromptApiAdapter(() => import('@browser-ai/core'))];
    const r = aiRouter(
      { providers: { local }, pin: NANO },
      { availability: await probeBrowser({ local }), prep: 'off' },
    );

    const err = await Promise.resolve(r.model.doGenerate(image)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RouterError);
    expect(stub.created).toEqual([]);
    if (!(err instanceof RouterError)) return;
    expect(err.cause).toBeInstanceOf(BuiltInModelNotReadyError);
    expect(err.cause).toMatchObject({ state: 'downloadable' });
  });

  it('the same stub: a stream with an image fails at once and opens no session', async () => {
    const stub = recordingStub(imageDownloadable);
    const local = [createPromptApiAdapter(() => import('@browser-ai/core'))];
    const r = aiRouter(
      { providers: { local }, pin: NANO },
      { availability: await probeBrowser({ local }), prep: 'off' },
    );

    const err = await Promise.resolve(r.model.doStream(image)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RouterError);
    expect(stub.created).toEqual([]);
    if (!(err instanceof RouterError)) return;
    expect(err.cause).toMatchObject({ name: 'BuiltInModelNotReadyError', state: 'downloadable' });
  });

  it('the engine asks with the options that the package asks with, for an image, an audio clip and sampling settings', async () => {
    const stub = recordingStub(() => 'available');
    const local = [createPromptApiAdapter(() => import('@browser-ai/core'))];
    const r = aiRouter(
      { providers: { local }, pin: NANO },
      { availability: await probeBrowser({ local }), prep: 'off' },
    );
    stub.asked.length = 0;

    const withAudio: LanguageModelV4CallOptions = {
      prompt: [
        {
          role: 'user',
          content: [
            ...(image.prompt[0]?.role === 'user' ? image.prompt[0].content : []),
            { type: 'file', mediaType: 'audio/wav', data: { type: 'data', data: 'UklGRg==' } },
          ],
        },
      ],
      temperature: 0.5,
      topK: 3,
    };
    await r.model.doGenerate(withAudio);
    expect(stub.asked).toHaveLength(2);
    const [engine, providerPackage] = stub.asked;
    // Strict: a key that holds `undefined` is a different question.
    expect(engine).toStrictEqual(providerPackage);
    expect(engine).toEqual({ temperature: 0.5, topK: 3, expectedInputs: [{ type: 'image' }, { type: 'audio' }] });
    expect(stub.created).toHaveLength(1);
  });

  it('a text call: the engine asks with the options that the package asks with', async () => {
    const stub = recordingStub(() => 'available');
    const local = [createPromptApiAdapter(() => import('@browser-ai/core'))];
    const r = aiRouter(
      { providers: { local }, pin: NANO },
      { availability: await probeBrowser({ local }), prep: 'off' },
    );
    stub.asked.length = 0;

    await r.model.doGenerate(call);
    expect(stub.asked).toHaveLength(2);
    expect(stub.asked[0]).toStrictEqual(stub.asked[1]);
    expect(stub.asked[0]).toStrictEqual({});
  });

  it('an image in an assistant message is no expected input', async () => {
    // The package refuses a file in an assistant message before it asks
    // Chrome, so only the engine asks here.
    const stub = recordingStub(() => 'available');
    const local = [createPromptApiAdapter(() => import('@browser-ai/core'))];
    const r = aiRouter(
      { providers: { local }, pin: NANO },
      { availability: await probeBrowser({ local }), prep: 'off' },
    );
    stub.asked.length = 0;

    await Promise.resolve(
      r.model.doGenerate({
        prompt: [
          { role: 'user', content: [{ type: 'text', text: 'draw a dot' }] },
          {
            role: 'assistant',
            content: [{ type: 'file', mediaType: 'image/png', data: { type: 'data', data: 'iVBORw0KGgo=' } }],
          },
          { role: 'user', content: [{ type: 'text', text: 'and?' }] },
        ],
      }),
    ).catch(() => undefined);
    expect(stub.asked).toEqual([{}]);
    expect(stub.created).toEqual([]);
  });

  it('a file of another kind in a user message is no expected input', async () => {
    // The package refuses a text file before it asks Chrome, so only the
    // engine asks here.
    const stub = recordingStub(() => 'available');
    const local = [createPromptApiAdapter(() => import('@browser-ai/core'))];
    const r = aiRouter(
      { providers: { local }, pin: NANO },
      { availability: await probeBrowser({ local }), prep: 'off' },
    );
    stub.asked.length = 0;

    await Promise.resolve(
      r.model.doGenerate({
        prompt: [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'read this' },
              { type: 'file', mediaType: 'text/plain', data: { type: 'data', data: 'aGk=' } },
            ],
          },
        ],
      }),
    ).catch(() => undefined);
    expect(stub.asked).toEqual([{}]);
    expect(stub.created).toEqual([]);
  });
});
