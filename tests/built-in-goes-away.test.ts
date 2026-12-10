import { afterEach, describe, expect, it } from 'bun:test';
import type { LanguageModelV4, LanguageModelV4CallOptions } from '@ai-sdk/provider';
import { aiRouter, NO_AVAILABILITY, probeBrowser, RouterError } from '../src';
import { createPromptApiAdapter } from '../src/adapters/prompt-api';
import type { LocalEngine } from '../src/adapters/types';
import { BuiltInModelNotReadyError } from '../src/errors';
import { anthropicEndpoint } from './helpers/anthropic-endpoint';
import { afterWarmUp, webllm } from './helpers/local-engines';

/**
 * The built-in model can stop being ready after the probe: Chrome evicts it,
 * or a policy turns it off. The call-time check then refuses the call with
 * `BuiltInModelNotReadyError`, a refusal (`isLocalRefusal`), so the router
 * marks no health. The engine remembers what Chrome said, and reads its
 * entry as unable to serve from then on (`canLoadEntry` and
 * `isEntryAvailable`). Before each call, while it remembers a state that is
 * not `available`, the router asks Chrome again, so the call after the model
 * comes back goes to it.
 *
 * Each case builds its own engine: the memory is the engine's, and the
 * engine of `ai-router/prompt-api` is one object for the whole page.
 */

const NANO = 'prompt-api/text';
const SONNET = 'anthropic/claude-sonnet-5-5';

const call: LanguageModelV4CallOptions = { prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] };

interface Stub {
  state: string;
  imageState: string | undefined;
  /** The answer to a question that sets `topK`, when it differs from `state`. */
  topKState: string | undefined;
  readonly asked: { availability: number; create: number };
}

/** A `LanguageModel` whose state a case moves, and that serves a session when asked. */
function stubLanguageModel(initial: string): Stub {
  const stub: Stub = {
    state: initial,
    imageState: undefined,
    topKState: undefined,
    asked: { availability: 0, create: 0 },
  };
  const LanguageModel = {
    availability: (options?: { expectedInputs?: readonly { type: string }[]; topK?: number }) => {
      stub.asked.availability++;
      const image = options?.expectedInputs?.some((i) => i.type === 'image') === true;
      if (image && stub.imageState !== undefined) return Promise.resolve(stub.imageState);
      if (options?.topK !== undefined && stub.topKState !== undefined) return Promise.resolve(stub.topKState);
      return Promise.resolve(stub.state);
    },
    create: () => {
      stub.asked.create++;
      return Promise.resolve({
        prompt: () => Promise.resolve('from the built-in model'),
        promptStreaming: () =>
          new ReadableStream<string>({
            start(controller) {
              controller.enqueue('from the built-in model');
              controller.close();
            },
          }),
        addEventListener: () => undefined,
        destroy: () => undefined,
      });
    },
  };
  Object.defineProperty(globalThis, 'LanguageModel', { configurable: true, value: LanguageModel });
  return stub;
}

/** The probe gives the built-in row its measured number only in Google Chrome. */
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

const freshEngine = (): LocalEngine => createPromptApiAdapter(() => import('@browser-ai/core'));

/** A Chrome page whose model is `available` at the probe, with a cloud key. */
async function chromePage(engine: LocalEngine = freshEngine()) {
  asGoogleChrome();
  const local = [engine];
  const availability = await probeBrowser({ local });
  expect(availability.promptApi).toBe(true);
  const endpoint = anthropicEndpoint();
  const r = aiRouter(
    { providers: { anthropic: { apiKey: 'sk-test', fetch: endpoint.fetch }, local } },
    { availability, prep: 'off' },
  );
  const upgrades: string[] = [];
  r.control.on('upgrade', (e) => upgrades.push(`${e.from} -> ${e.to}`));
  // With a cloud key the router warms the model up first, and the cloud
  // answers until then (docs/lanes/nano-warm.md). The cases start once the
  // warm-up has ended, so the model serves, as it did before the warm-up.
  await afterWarmUp();
  expect(upgrades.splice(0)).toEqual([`${SONNET} -> ${NANO}`]);
  return { r, upgrades };
}

/** The ids that one call tried, in order. */
async function attempts(r: { model: LanguageModelV4; control: ReturnType<typeof aiRouter>['control'] }) {
  const starts: string[] = [];
  const off = r.control.on('attempt-start', (e) => starts.push(e.id));
  try {
    await r.model.doGenerate(call);
  } finally {
    off();
  }
  return starts;
}

describe('the built-in model goes away after the probe', () => {
  it('one call tries it and fails over; the calls after it do not try it', async () => {
    const stub = stubLanguageModel('available');
    const { r } = await chromePage();
    expect(r.control.current.get().id).toBe(NANO);

    stub.state = 'downloadable';
    const before = stub.asked.availability;
    expect(await attempts(r)).toEqual([NANO, SONNET]);
    // The refused call asked Chrome once: the plain question, at the call.
    expect(stub.asked.availability - before).toBe(1);
    expect(await attempts(r)).toEqual([SONNET]);
    expect(await attempts(r)).toEqual([SONNET]);
    // One session: the warm-up's. The refused call opened none.
    expect(stub.asked.create).toBe(1);
  });

  it('control.current stops naming it after the refused call, and no upgrade is announced', async () => {
    const stub = stubLanguageModel('available');
    const { r, upgrades } = await chromePage();

    stub.state = 'downloadable';
    await attempts(r);
    const current = r.control.current.get();
    expect([current.id, current.local]).toEqual([SONNET, false]);
    expect(r.control.candidates.get().find((c) => c.id === NANO)?.available).toBe(false);
    expect(upgrades).toEqual([]);
  });

  it('while it is away, each call asks Chrome once, before it routes', async () => {
    const stub = stubLanguageModel('available');
    const { r } = await chromePage();
    stub.state = 'unavailable';
    await attempts(r);

    for (let i = 0; i < 3; i++) {
      const before = stub.asked.availability;
      expect(await attempts(r)).toEqual([SONNET]);
      expect(stub.asked.availability - before).toBe(1);
    }
  });

  it('while it is ready, the router asks Chrome once per call, at the call, and nothing before it routes', async () => {
    const stub = stubLanguageModel('available');
    const { r } = await chromePage();

    for (let i = 0; i < 3; i++) {
      const before = { ...stub.asked };
      expect(await attempts(r)).toEqual([NANO]);
      // One question is the engine's check at the call. The other is the
      // package's own, before it opens the session of the call.
      expect(stub.asked.create - before.create).toBe(1);
      expect(stub.asked.availability - before.availability).toBe(2);
    }
  });

  it('a stream after the refused call does not try it either', async () => {
    const stub = stubLanguageModel('available');
    const engine = freshEngine();
    const { r } = await chromePage(engine);
    stub.state = 'downloading';
    await attempts(r);

    // The probe now sees `downloading` and says `false`. A snapshot built by
    // hand says `true`, so only the memory of the engine keeps the model out.
    const handMade = aiRouter(
      { providers: { local: [engine] } },
      {
        availability: { ...(await probeBrowser({ local: [engine] })), promptApi: true },
        prep: 'off',
      },
    );
    const starts: string[] = [];
    handMade.control.on('attempt-start', (e) => starts.push(e.id));
    const err = await Promise.resolve(handMade.model.doStream(call)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RouterError);
    expect(starts).toEqual([]);
    // One session: the warm-up's, in `chromePage`. The stream opened none.
    expect(stub.asked.create).toBe(1);
  });
});

describe('the built-in model comes back', () => {
  it('the call after Chrome reports it `available` goes to it, and control.current names it again', async () => {
    const stub = stubLanguageModel('available');
    const { r, upgrades } = await chromePage();
    stub.state = 'downloadable';
    await attempts(r);
    await attempts(r);

    stub.state = 'available';
    const before = stub.asked.availability;
    expect(await attempts(r)).toEqual([NANO]);
    // Three questions on that call: before it routes, at the call, and in the package.
    expect(stub.asked.availability - before).toBe(3);
    expect(r.control.current.get().id).toBe(NANO);
    expect(upgrades).toEqual([`${SONNET} -> ${NANO}`]);
    // Two sessions: the warm-up's, and the call's.
    expect(stub.asked.create).toBe(2);
  });

  it('a stream on a local-only page goes to it again', async () => {
    const stub = stubLanguageModel('available');
    const engine = freshEngine();
    asGoogleChrome();
    const r = aiRouter(
      { providers: { local: [engine] } },
      { availability: await probeBrowser({ local: [engine] }), prep: 'off' },
    );
    stub.state = 'downloadable';
    const refused = await Promise.resolve(r.model.doStream(call)).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(RouterError);
    if (refused instanceof RouterError) expect(refused.cause).toBeInstanceOf(BuiltInModelNotReadyError);

    stub.state = 'available';
    const result = await r.model.doStream(call);
    const parts: unknown[] = [];
    for await (const part of result.stream) parts.push(part);
    expect(parts.some((p) => typeof p === 'object' && p !== null && 'delta' in p)).toBe(true);
  });
});

describe('what the engine remembers', () => {
  it('a call with an image that Chrome cannot take yet does not keep text calls from the model', async () => {
    const stub = stubLanguageModel('available');
    stub.imageState = 'downloadable';
    const engine = freshEngine();
    const { r } = await chromePage(engine);
    const pinned = r.control.with({ pin: NANO });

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
    const err = await Promise.resolve(pinned.model.doGenerate(image)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RouterError);
    expect(r.control.current.get().id).toBe(NANO);
    // The text call asks Chrome nothing before it routes: one question at the
    // call, one in the package.
    const before = stub.asked.availability;
    expect(await attempts(r)).toEqual([NANO]);
    expect(stub.asked.availability - before).toBe(2);
  });

  it('a snapshot that says `false` stays `false`: the model coming back is not asked about', async () => {
    const stub = stubLanguageModel('downloadable');
    asGoogleChrome();
    const local = [freshEngine()];
    const availability = await probeBrowser({ local });
    expect(availability.promptApi).toBe(false);
    const endpoint = anthropicEndpoint();
    const r = aiRouter(
      { providers: { anthropic: { apiKey: 'sk-test', fetch: endpoint.fetch }, local } },
      { availability, prep: 'off' },
    );

    stub.state = 'available';
    const before = stub.asked.availability;
    expect(await attempts(r)).toEqual([SONNET]);
    expect(stub.asked.availability).toBe(before);
  });

  it('an engine that is not built in is not asked before the call, though its row cannot serve', async () => {
    stubLanguageModel('available');
    asGoogleChrome();
    let asked = 0;
    const counted: LocalEngine = {
      ...webllm,
      isSupported: () => {
        asked++;
        return true;
      },
    };
    const local = [freshEngine(), counted];
    const r = aiRouter({ providers: { local } }, { availability: await probeBrowser({ local }), prep: 'off' });
    asked = 0;
    expect(await attempts(r)).toEqual([NANO]);
    expect(asked).toBe(0);
  });

  it('a call with sampling settings that Chrome refuses does not keep plain text calls from the model', async () => {
    const stub = stubLanguageModel('available');
    // Chrome answers per question: these settings are `unavailable`, plain text is `available`.
    stub.topKState = 'unavailable';
    const { r } = await chromePage();
    const pinned = r.control.with({ pin: NANO });

    const err = await Promise.resolve(pinned.model.doGenerate({ ...call, topK: 900 })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RouterError);
    expect(r.control.current.get().id).toBe(NANO);
    const before = stub.asked.availability;
    expect(await attempts(r)).toEqual([NANO]);
    expect(stub.asked.availability - before).toBe(2);
  });

  it('a question before the call that rejects leaves the model away, and the call routes without it', async () => {
    const stub = stubLanguageModel('available');
    const engine = freshEngine();
    const { r } = await chromePage(engine);
    stub.state = 'downloadable';
    await attempts(r);

    const rejecting: LocalEngine = {
      ...engine,
      isSupported: () => Promise.reject(new Error('test: the question failed')),
    };
    asGoogleChrome();
    const endpoint = anthropicEndpoint();
    const other = aiRouter(
      { providers: { anthropic: { apiKey: 'sk-test', fetch: endpoint.fetch }, local: [rejecting] } },
      { availability: { ...(await probeBrowser({ local: [engine] })), promptApi: true }, prep: 'off' },
    );
    stub.state = 'available';
    expect(await attempts(other)).toEqual([SONNET]);
  });

  it('a question before the call that throws leaves the model away, and the call routes without it', async () => {
    const stub = stubLanguageModel('available');
    const engine = freshEngine();
    const { r } = await chromePage(engine);
    stub.state = 'downloadable';
    await attempts(r);

    // `isSupported` may answer with no promise, so it may also throw with none.
    const throwing: LocalEngine = {
      ...engine,
      isSupported: () => {
        throw new Error('test: the question failed');
      },
    };
    asGoogleChrome();
    const endpoint = anthropicEndpoint();
    const other = aiRouter(
      { providers: { anthropic: { apiKey: 'sk-test', fetch: endpoint.fetch }, local: [throwing] } },
      { availability: { ...(await probeBrowser({ local: [engine] })), promptApi: true }, prep: 'off' },
    );
    stub.state = 'available';
    expect(await attempts(other)).toEqual([SONNET]);
  });

  it('while its model is ready, the built-in engine is not asked before the call, whatever it reads of rows not its own', async () => {
    stubLanguageModel('available');
    const engine = freshEngine();
    let asked = 0;
    const counted: LocalEngine = {
      ...engine,
      // An engine answers for its own rows only. This one reads every other
      // row as unable to serve, so a router that asked about a row of
      // another provider would ask this engine again.
      isEntryAvailable: (e, av) => e.provider === engine.id && engine.isEntryAvailable(e, av),
      isSupported: () => {
        asked++;
        return engine.isSupported();
      },
    };
    const { r } = await chromePage(counted);
    expect(r.control.current.get().id).toBe(NANO);
    asked = 0;

    for (let i = 0; i < 3; i++) {
      expect(await attempts(r)).toEqual([NANO]);
    }
    expect(asked).toBe(0);
  });

  it('a pinned control keeps naming its pin while the model is away', async () => {
    const stub = stubLanguageModel('available');
    const { r } = await chromePage();
    const pinned = r.control.with({ pin: NANO });

    stub.state = 'downloadable';
    await attempts(r);
    expect(pinned.control.current.get()).toMatchObject({ id: NANO, degraded: true });
  });
});

describe('the engine says it is off while the model is away', () => {
  it('isOff turns true at the refused call and false when Chrome reports `available` again', async () => {
    const stub = stubLanguageModel('available');
    const engine = freshEngine();
    const { r } = await chromePage(engine);
    expect(engine.catalog.map((e) => engine.isOff(e, NO_AVAILABILITY))).toEqual([false]);

    stub.state = 'downloadable';
    await attempts(r);
    expect(engine.catalog.map((e) => engine.isOff(e, NO_AVAILABILITY))).toEqual([true]);

    stub.state = 'available';
    expect(await engine.isSupported()).toBe(true);
    expect(engine.catalog.map((e) => engine.isOff(e, NO_AVAILABILITY))).toEqual([false]);
  });
});
