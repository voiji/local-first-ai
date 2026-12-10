import { afterEach, describe, expect, it } from 'bun:test';
import type { LanguageModelV4CallOptions } from '@ai-sdk/provider';
import { createRouter, probeBrowser, type RouterOptions } from '../src';
import { createPromptApiAdapter } from '../src/adapters/prompt-api';
import type { LocalEngine } from '../src/adapters/types';
import type { PrepErrorEvent, PrepSlowEvent } from '../src/events';
import type { QualityFn } from '../src/quality';
import { anthropicEndpoint } from './helpers/anthropic-endpoint';
import { createFakeClock, type FakeClock } from './helpers/fake-clock';
import { recordReported } from './helpers/reported';

/**
 * The cloud answers while Gemini Nano warms up (docs/lanes/nano-warm.md).
 *
 * In Chrome, the first `LanguageModel.create()` after Chrome starts takes
 * about 13 s, and later ones take a few milliseconds. With a cloud provider,
 * the router starts a warm-up of the built-in model when it is made. Until the
 * warm-up ends, the cloud answers. Then `control.current` moves to the built-in
 * model, `upgrade` fires once, and the built-in model answers.
 *
 * The stub's first `create()` waits until the case lets it go: that is the
 * slow first session of a cold Chrome.
 */

const NANO = 'prompt-api/text';
const SONNET = 'anthropic/claude-sonnet-5-5';

const call: LanguageModelV4CallOptions = { prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] };

interface Stub {
  readonly asked: { availability: number; create: number };
  /** Ends the first `create()`. */
  release(): void;
  /** Makes the first `create()` fail. */
  fail(error: Error): void;
}

/**
 * A `LanguageModel` that reports `state` (or what `state()` returns at each
 * question), and whose first `create()` waits for the case.
 */
function slowFirstSession(state: string | (() => string) = 'available'): Stub {
  let release = (): void => {};
  let fail = (_error: Error): void => {};
  const first = new Promise<void>((resolve, reject) => {
    release = resolve;
    fail = reject;
  });
  // A rejection that no session awaits yet is not an unhandled one.
  first.catch(() => undefined);
  const asked = { availability: 0, create: 0 };
  const session = {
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
  };
  const LanguageModel = {
    availability: () => {
      asked.availability++;
      return Promise.resolve(typeof state === 'string' ? state : state());
    },
    create: async () => {
      asked.create++;
      if (asked.create === 1) await first;
      return session;
    },
  };
  Object.defineProperty(globalThis, 'LanguageModel', { configurable: true, value: LanguageModel });
  return { asked, release, fail };
}

function asGoogleChrome(): void {
  Object.defineProperty(globalThis.navigator, 'userAgentData', {
    configurable: true,
    value: { brands: [{ brand: 'Google Chrome', version: '158' }] },
  });
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, 'LanguageModel');
  Reflect.deleteProperty(globalThis.navigator, 'userAgentData');
  Reflect.deleteProperty(globalThis.navigator, 'connection');
});

const freshEngine = (): LocalEngine => createPromptApiAdapter(() => import('@browser-ai/core'));

/** Lets the package load and the warm-up reach `create()`, or end. */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * A Chrome page whose model is `available` at the probe, with a cloud key
 * unless `cloud` is false. `prep` is the default (`'sequential'`) unless the
 * case gives one: `prep: 'off'` turns the warm-up off.
 */
async function chromePage(
  opts: { cloud?: boolean; pin?: string; clock?: FakeClock; quality?: QualityFn; prep?: RouterOptions['prep'] } = {},
) {
  asGoogleChrome();
  const local = [freshEngine()];
  const availability = await probeBrowser({ local });
  expect(availability.promptApi).toBe(true);
  const endpoint = anthropicEndpoint();
  const providers =
    opts.cloud === false ? { local } : { anthropic: { apiKey: 'sk-test', fetch: endpoint.fetch }, local };
  const r = createRouter(
    { providers, ...(opts.pin !== undefined && { pin: opts.pin }), ...(opts.quality && { quality: opts.quality }) },
    {
      availability,
      ...(opts.prep !== undefined && { prep: opts.prep }),
      ...(opts.clock !== undefined && { internals: { clock: opts.clock } }),
    },
  );
  const upgrades: string[] = [];
  const prepErrors: PrepErrorEvent[] = [];
  const starts: string[] = [];
  r.control.on('upgrade', (e) => upgrades.push(`${e.from} -> ${e.to}`));
  r.control.on('prep-error', (e) => prepErrors.push(e));
  const prepSlow: PrepSlowEvent[] = [];
  r.control.on('attempt-start', (e) => starts.push(e.id));
  r.control.on('prep-slow', (e) => prepSlow.push(e));
  return { r, endpoint, upgrades, prepErrors, prepSlow, starts };
}

/** The ids that one call tried, in order, and its text. */
async function generate(page: Awaited<ReturnType<typeof chromePage>>) {
  page.starts.length = 0;
  const result = await page.r.model.doGenerate(call);
  const text = result.content.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('');
  return { tried: [...page.starts], text };
}

describe('a Chrome page with Gemini Nano and a cloud key: the warm-up', () => {
  it('starts when the router is made, before any call', async () => {
    const stub = slowFirstSession();
    await chromePage();
    await settle();
    expect(stub.asked.create).toBe(1);
  });

  it('the cloud answers while the built-in model warms up', async () => {
    slowFirstSession();
    const page = await chromePage();
    await settle();
    expect(page.r.control.current.get().id).toBe(SONNET);
    expect(page.r.control.candidates.get().find((c) => c.id === NANO)?.available).toBe(false);
    const first = await generate(page);
    expect(first.tried).toEqual([SONNET]);
    expect(first.text).toBe('answer from claude-sonnet-5-5');
  });

  it('a stream goes to the cloud too while the built-in model warms up', async () => {
    slowFirstSession();
    const page = await chromePage();
    await settle();
    const { stream } = await page.r.model.doStream(call);
    for await (const _ of stream) {
      // Read to the end.
    }
    // The endpoint in memory answers JSON, not a stream, so each cloud model
    // fails the stream and the built-in model answers last.
    expect(page.starts[0]).toBe(SONNET);
    expect(page.starts.at(-1)).toBe(NANO);
  });

  it('when the warm-up ends, control.current moves to the built-in model, upgrade fires once, and it answers', async () => {
    const stub = slowFirstSession();
    const page = await chromePage();
    await settle();
    await generate(page);
    expect(page.upgrades).toEqual([]);

    stub.release();
    await settle();
    expect(page.r.control.current.get()).toMatchObject({ id: NANO, local: true, degraded: false });
    expect(page.upgrades).toEqual([`${SONNET} -> ${NANO}`]);

    const after = await generate(page);
    expect(after.tried).toEqual([NANO]);
    expect(after.text).toBe('from the built-in model');
    await generate(page);
    expect(page.upgrades).toEqual([`${SONNET} -> ${NANO}`]);
  });

  it('a with() child made during the warm-up moves to the built-in model too', async () => {
    const stub = slowFirstSession();
    const page = await chromePage();
    await settle();
    const child = page.r.control.with({ privacy: 'any' });
    expect(child.control.current.get().id).toBe(SONNET);
    stub.release();
    await settle();
    expect(child.control.current.get().id).toBe(NANO);
  });

  it('when the cloud fails during the warm-up, the built-in model is the last candidate', async () => {
    const stub = slowFirstSession();
    const page = await chromePage();
    await settle();
    for (const name of ['claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-opus-5-5', 'claude-fable-5-2']) {
      page.endpoint.failing.add(name);
    }
    const pending = generate(page);
    await settle();
    stub.release();
    const result = await pending;
    expect(result.tried[0]).toBe(SONNET);
    expect(result.tried.at(-1)).toBe(NANO);
    expect(result.text).toBe('from the built-in model');
  });

  it('a failed warm-up is a final prep-error, fires no upgrade, and the cloud answers until the cooldown ends', async () => {
    const clock = createFakeClock(1_000_000);
    const stub = slowFirstSession();
    const page = await chromePage({ clock });
    await settle();
    stub.fail(new Error('the GPU process crashed'));
    await settle();
    expect(page.prepErrors.map((e) => [e.id, e.final])).toEqual([[NANO, true]]);
    // A failure that is not a refusal marks the health of the model, as a
    // failed preparation does. So `current` stays on the cloud, and no
    // `upgrade` says that a model which just failed is ready.
    expect(page.upgrades).toEqual([]);
    expect(page.r.control.current.get().id).toBe(SONNET);
    expect((await generate(page)).tried).toEqual([SONNET]);
    await clock.advance(29_999);
    expect((await generate(page)).tried).toEqual([SONNET]);
    expect(page.upgrades).toEqual([]);
    // The cooldown ends after 30 000 ms, not at it. Its end alone moves
    // nothing. The next call tries the built-in model again, and when it
    // answers, `current` moves and `upgrade` fires.
    await clock.advance(2);
    expect(page.r.control.current.get().id).toBe(SONNET);
    const next = await generate(page);
    expect(next.tried).toEqual([NANO]);
    expect(next.text).toBe('from the built-in model');
    expect(page.upgrades).toEqual([`${SONNET} -> ${NANO}`]);
  });
});

describe('a call pinned to the built-in model during the warm-up', () => {
  it('waits for the warm-up and does not go to the cloud', async () => {
    const stub = slowFirstSession();
    const page = await chromePage({ pin: NANO });
    await settle();
    // The pinned router has a cloud provider, so it warms the model up too.
    expect(stub.asked.create).toBe(1);
    let done = false;
    const pending = generate(page).then((r) => {
      done = true;
      return r;
    });
    await settle();
    expect(done).toBe(false);
    // The pinned call opens no session of its own while the warm-up runs.
    expect(stub.asked.create).toBe(1);

    stub.release();
    const result = await pending;
    expect(result.tried).toEqual([NANO]);
    expect(result.text).toBe('from the built-in model');
  });

  it('after a failed warm-up that is not a refusal, the built-in model serves the pinned call, and current reads degraded during the cooldown', async () => {
    const clock = createFakeClock(1_000_000);
    const stub = slowFirstSession();
    const page = await chromePage({ pin: NANO, clock });
    await settle();
    stub.fail(new Error('the GPU process crashed'));
    await settle();
    expect(page.prepErrors.map((e) => [e.id, e.final])).toEqual([[NANO, true]]);
    // The failure marks the health of the model for 30 s. A pin keeps the
    // model, so `current` stays on it and says that it is degraded.
    expect(page.r.control.current.get()).toMatchObject({ id: NANO, degraded: true });
    await clock.advance(29_999);
    expect(page.r.control.current.get()).toMatchObject({ id: NANO, degraded: true });

    // Still in the cooldown: the pinned call opens a session of its own and
    // does not go to the cloud.
    const result = await generate(page);
    expect(result.tried).toEqual([NANO]);
    expect(result.text).toBe('from the built-in model');
    expect(stub.asked.create).toBe(2);
    // The cooldown is timed: an answer inside it does not end it.
    expect(page.r.control.current.get()).toMatchObject({ id: NANO, degraded: true });
    // The end of the cooldown alone moves nothing. The next call reads it.
    await clock.advance(2);
    expect(page.r.control.current.get()).toMatchObject({ id: NANO, degraded: true });
    expect((await generate(page)).tried).toEqual([NANO]);
    expect(page.r.control.current.get()).toMatchObject({ id: NANO, degraded: false });
  });
});

describe('a stream pinned to the built-in model during the warm-up', () => {
  it('waits for the warm-up and does not go to the cloud', async () => {
    const stub = slowFirstSession();
    const page = await chromePage({ pin: NANO });
    await settle();
    expect(stub.asked.create).toBe(1);
    let opened = false;
    const pending = Promise.resolve(page.r.model.doStream(call)).then((r) => {
      opened = true;
      return r;
    });
    await settle();
    expect(opened).toBe(false);
    expect(stub.asked.create).toBe(1);

    stub.release();
    const { stream } = await pending;
    let text = '';
    for await (const part of stream) if (part.type === 'text-delta') text += part.delta;
    expect(page.starts).toEqual([NANO]);
    expect(text).toBe('from the built-in model');
  });
});

describe('a page with no cloud provider', () => {
  it('starts no warm-up, and the built-in model answers the first call, which waits for it', async () => {
    const stub = slowFirstSession();
    const page = await chromePage({ cloud: false });
    await settle();
    expect(stub.asked.create).toBe(0);
    expect(page.r.control.current.get().id).toBe(NANO);

    let done = false;
    const pending = generate(page).then((r) => {
      done = true;
      return r;
    });
    await settle();
    expect(done).toBe(false);
    stub.release();
    const result = await pending;
    expect(result.tried).toEqual([NANO]);
    expect(page.upgrades).toEqual([]);
  });
});

describe('the warm-up starts no download', () => {
  it('in `downloadable`, the router does not count the built-in model and opens no session', async () => {
    const stub = slowFirstSession('downloadable');
    asGoogleChrome();
    const local = [freshEngine()];
    const availability = await probeBrowser({ local });
    expect(availability.promptApi).toBe(false);
    const endpoint = anthropicEndpoint();
    createRouter({ providers: { anthropic: { apiKey: 'sk-test', fetch: endpoint.fetch }, local } }, { availability });
    await settle();
    expect(stub.asked.create).toBe(0);
  });
});

/** What `promise` did within `settle()`: its value, its rejection, or 'pending'. */
async function outcome(promise: Promise<unknown>): Promise<{ state: 'ok' | 'rejected' | 'pending'; reason?: unknown }> {
  let result: { state: 'ok' | 'rejected' | 'pending'; reason?: unknown } = { state: 'pending' };
  promise.then(
    () => {
      result = { state: 'ok' };
    },
    (reason: unknown) => {
      result = { state: 'rejected', reason };
    },
  );
  await settle();
  return result;
}

describe('a call pinned to the built-in model can be aborted during the warm-up', () => {
  it('a call rejects with the reason of its signal, and the warm-up goes on', async () => {
    const stub = slowFirstSession();
    const page = await chromePage({ pin: NANO });
    await settle();
    const ac = new AbortController();
    const pending = Promise.resolve(page.r.model.doGenerate({ ...call, abortSignal: ac.signal }));
    expect((await outcome(pending)).state).toBe('pending');
    const reason = new Error('the user stopped it');
    ac.abort(reason);
    expect(await outcome(pending)).toEqual({ state: 'rejected', reason });
    expect(stub.asked.create).toBe(1);

    stub.release();
    expect((await generate(page)).text).toBe('from the built-in model');
  });

  it('a stream rejects the same way', async () => {
    slowFirstSession();
    const page = await chromePage({ pin: NANO });
    await settle();
    const ac = new AbortController();
    const pending = Promise.resolve(page.r.model.doStream({ ...call, abortSignal: ac.signal }));
    expect((await outcome(pending)).state).toBe('pending');
    const reason = new Error('the user stopped it');
    ac.abort(reason);
    expect(await outcome(pending)).toEqual({ state: 'rejected', reason });
  });

  it('a call whose signal is aborted already rejects at once', async () => {
    slowFirstSession();
    const page = await chromePage({ pin: NANO });
    await settle();
    const reason = new Error('aborted before the call');
    const pending = Promise.resolve(page.r.model.doGenerate({ ...call, abortSignal: AbortSignal.abort(reason) }));
    expect(await outcome(pending)).toEqual({ state: 'rejected', reason });
  });

  it('a call that waited takes its listener off the signal when the warm-up ends', async () => {
    const stub = slowFirstSession();
    const page = await chromePage({ pin: NANO });
    await settle();
    const ac = new AbortController();
    const removed: string[] = [];
    const remove = ac.signal.removeEventListener.bind(ac.signal);
    Object.defineProperty(ac.signal, 'removeEventListener', {
      value: (type: string, listener: EventListenerOrEventListenerObject) => {
        removed.push(type);
        remove(type, listener);
      },
    });
    const pending = Promise.resolve(page.r.model.doGenerate({ ...call, abortSignal: ac.signal }));
    await settle();
    expect(removed).toEqual([]);
    stub.release();
    await pending;
    expect(removed[0]).toBe('abort');
  });
});

describe('a warm-up that still runs after 60 s', () => {
  it('fires prep-slow once, and calls pinned to the model stop waiting for it and open their own session', async () => {
    const stub = slowFirstSession();
    const clock = createFakeClock(1_000_000);
    const page = await chromePage({ clock });
    await settle();
    const pinned = page.r.control.with({ pin: NANO });
    let done = false;
    const pending = pinned.model.doGenerate(call).then((r) => {
      done = true;
      return r;
    });
    await clock.advance(59_999);
    await settle();
    expect(page.prepSlow).toEqual([]);
    expect(done).toBe(false);

    await clock.advance(1);
    await settle();
    expect(page.prepSlow).toEqual([{ target: NANO, elapsedMs: 60_000 }]);
    const result = await pending;
    expect(result.content).toEqual([{ type: 'text', text: 'from the built-in model' }]);
    expect(stub.asked.create).toBe(2);
    // The warm-up goes on, and the model stays cold for the root.
    expect(page.r.control.current.get().id).toBe(SONNET);
    expect((await generate(page)).tried).toEqual([SONNET]);

    // A warm-up that ends late makes the model serve, as one in time does.
    stub.release();
    await settle();
    expect(page.upgrades).toEqual([`${SONNET} -> ${NANO}`]);
    expect((await generate(page)).tried).toEqual([NANO]);
    await clock.advance(120_000);
    expect(page.prepSlow).toHaveLength(1);
  });

  it('reports the time that passed when the device slept past the limit', async () => {
    slowFirstSession();
    const clock = createFakeClock(1_000_000);
    const page = await chromePage({ clock });
    await settle();
    await clock.sleep(100_000);
    expect(page.prepSlow).toEqual([{ target: NANO, elapsedMs: 100_000 }]);
  });

  it('a warm-up that ends in time leaves no timer and fires no prep-slow', async () => {
    const stub = slowFirstSession();
    const clock = createFakeClock(1_000_000);
    const page = await chromePage({ clock });
    await settle();
    expect(clock.pending()).toBe(1);
    stub.release();
    await settle();
    expect(clock.pending()).toBe(0);
    await clock.advance(60_000);
    expect(page.prepSlow).toEqual([]);
  });
});

describe('a built-in model that is away during the warm-up', () => {
  it('serves again for the router once Chrome reports it available', async () => {
    let state = 'available';
    const stub = slowFirstSession(() => state);
    // The warm-up opens no session here, so no session is slow.
    stub.release();
    const page = await chromePage();
    state = 'downloading';
    await settle();
    expect(stub.asked.create).toBe(0);
    expect(page.prepErrors.map((e) => [e.id, e.final])).toEqual([[NANO, true]]);
    expect(page.r.control.current.get().id).toBe(SONNET);
    expect((await generate(page)).tried).toEqual([SONNET]);

    // No time passes. A refusal marks no health, so the model serves as soon
    // as Chrome reports it available. With a health mark, the cloud would
    // answer for 30 s.
    state = 'available';
    const back = await generate(page);
    expect(back.tried).toEqual([NANO]);
    expect(back.text).toBe('from the built-in model');
    expect(page.r.control.current.get()).toMatchObject({ id: NANO, degraded: false });
  });
});

describe('a subscriber that throws', () => {
  it('stops no other control, and a pinned call still gets its answer', async () => {
    class UiBug extends Error {}
    const bug = new UiBug('a bug in the page');
    const reported = recordReported();
    try {
      const stub = slowFirstSession();
      const page = await chromePage();
      await settle();
      const child = page.r.control.with({ privacy: 'any' });
      const pinned = page.r.control.with({ pin: NANO });
      page.r.control.current.subscribe(() => {
        throw bug;
      });
      const answer = pinned.model.doGenerate(call);
      stub.release();
      await settle();
      expect(child.control.current.get().id).toBe(NANO);
      expect((await answer).content).toEqual([{ type: 'text', text: 'from the built-in model' }]);
      expect(reported.errors).toEqual([bug]);
    } finally {
      reported.restore();
    }
  });
});

describe('a control whose ranking throws when the warm-up ends', () => {
  it('stops no other control, and its error is reported, not left as an unhandled rejection', async () => {
    const bug = new Error('a bug in a quality function');
    let broken = false;
    // The quality function of the root router throws while `broken` is true,
    // so the `refresh` of the root control throws. A `with()` child with its
    // own quality function reads the ranking with no error.
    const quality: QualityFn = () => {
      if (broken) throw bug;
      return null;
    };
    const reported = recordReported();
    try {
      const stub = slowFirstSession();
      const page = await chromePage({ quality });
      await settle();
      const child = page.r.control.with({ quality: () => null });
      expect(child.control.current.get().id).toBe(SONNET);
      broken = true;
      stub.release();
      await settle();
      broken = false;
      // The root control comes first in the list, and its error stops no
      // later control.
      expect(child.control.current.get().id).toBe(NANO);
      expect(reported.errors).toEqual([bug]);
    } finally {
      reported.restore();
    }
  });
});

describe('a router pinned to a cloud model', () => {
  it('starts no warm-up and opens no session', async () => {
    const stub = slowFirstSession();
    await chromePage({ pin: SONNET });
    await settle();
    expect(stub.asked.create).toBe(0);
  });

  it('its with() child pinned to the built-in model opens its own session and reads as serving', async () => {
    const stub = slowFirstSession();
    const page = await chromePage({ pin: SONNET });
    const child = page.r.control.with({ pin: NANO });
    expect(child.control.current.get()).toMatchObject({ id: NANO, degraded: false });
    let done = false;
    const pending = child.model.doGenerate(call).then((r) => {
      done = true;
      return r;
    });
    await settle();
    expect(stub.asked.create).toBe(1);
    expect(done).toBe(false);
    stub.release();
    expect((await pending).content).toEqual([{ type: 'text', text: 'from the built-in model' }]);
  });
});

describe('two routers on one page', () => {
  it('each warm up, and each opens a session of its own', async () => {
    const stub = slowFirstSession();
    await chromePage();
    await chromePage();
    await settle();
    expect(stub.asked.create).toBe(2);
  });
});

describe('controls whose calls the built-in model serves during the warm-up', () => {
  it('a with() child that allows local models only reads the model as serving, and its call goes to it', async () => {
    slowFirstSession();
    const page = await chromePage();
    await settle();
    const child = page.r.control.with({ privacy: 'local' });
    expect(child.control.current.get()).toMatchObject({ id: NANO, degraded: false });
    expect(child.control.candidates.get().find((c) => c.id === NANO)?.available).toBe(true);
    page.starts.length = 0;
    const result = await child.model.doGenerate(call);
    expect(page.starts).toEqual([NANO]);
    expect(result.content).toEqual([{ type: 'text', text: 'from the built-in model' }]);
  });

  it('a control pinned to the model reads it as serving', async () => {
    slowFirstSession();
    const page = await chromePage({ pin: NANO });
    await settle();
    expect(page.r.control.current.get()).toMatchObject({ id: NANO, degraded: false });
    expect(page.r.control.candidates.get().find((c) => c.id === NANO)?.available).toBe(true);
  });
});

describe("prep: 'off' turns the warm-up off", () => {
  it('no session at router creation; call 1 goes to the built-in model and waits for its first session; no upgrade', async () => {
    const stub = slowFirstSession();
    const page = await chromePage({ prep: 'off' });
    await settle();
    expect(stub.asked.create).toBe(0);
    expect(page.r.control.current.get()).toMatchObject({ id: NANO, local: true, degraded: false });

    page.starts.length = 0;
    const first = Promise.resolve(page.r.model.doGenerate(call));
    // The call waits for the slow first session, and the cloud is not tried.
    expect((await outcome(first)).state).toBe('pending');
    expect(stub.asked.create).toBe(1);
    expect(page.starts).toEqual([NANO]);

    stub.release();
    const result = await first;
    expect(result.content).toEqual([{ type: 'text', text: 'from the built-in model' }]);
    expect(page.starts).toEqual([NANO]);
    await settle();
    expect(page.upgrades).toEqual([]);
    expect(page.prepSlow).toEqual([]);
  });

  for (const prep of ['sequential', 'concurrent'] as const) {
    it(`with prep: '${prep}', the warm-up still starts when the router is made, and the cloud answers meanwhile`, async () => {
      const stub = slowFirstSession();
      const page = await chromePage({ prep });
      await settle();
      expect(stub.asked.create).toBe(1);
      expect((await generate(page)).tried).toEqual([SONNET]);
      stub.release();
      await settle();
      expect(page.upgrades).toEqual([`${SONNET} -> ${NANO}`]);
    });
  }

  it('a connection that the router reads as constrained turns the download off, not the warm-up, which downloads nothing', async () => {
    const stub = slowFirstSession();
    Object.defineProperty(globalThis.navigator, 'connection', {
      configurable: true,
      value: Object.assign(new EventTarget(), { effectiveType: '2g', saveData: false }),
    });
    await chromePage();
    await settle();
    expect(stub.asked.create).toBe(1);
  });

  it('the same connection with respectsConnection: false keeps the warm-up', async () => {
    const stub = slowFirstSession();
    Object.defineProperty(globalThis.navigator, 'connection', {
      configurable: true,
      value: Object.assign(new EventTarget(), { effectiveType: '2g', saveData: false }),
    });
    await chromePage({ prep: { respectsConnection: false } });
    await settle();
    expect(stub.asked.create).toBe(1);
  });

  it('a with() child of a router with prep: off has no warm-up to wait for: a child pinned to the model opens its own session', async () => {
    const stub = slowFirstSession();
    const page = await chromePage({ prep: 'off' });
    const child = page.r.control.with({ pin: NANO });
    await settle();
    expect(stub.asked.create).toBe(0);
    const pending = Promise.resolve(child.model.doGenerate(call));
    expect((await outcome(pending)).state).toBe('pending');
    expect(stub.asked.create).toBe(1);
    stub.release();
    expect((await pending).content).toEqual([{ type: 'text', text: 'from the built-in model' }]);
    expect(page.upgrades).toEqual([]);
  });
});
