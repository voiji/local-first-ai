import { afterEach, describe, expect, it } from 'bun:test';
import type { LanguageModelV4CallOptions } from '@ai-sdk/provider';
import { aiRouter, probeBrowser } from '../src';
import { createPromptApiAdapter } from '../src/adapters/prompt-api';
import type { LocalEngine } from '../src/adapters/types';
import type { PrepErrorEvent } from '../src/events';
import { anthropicEndpoint } from './helpers/anthropic-endpoint';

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

/** A `LanguageModel` that reports `state`, and whose first `create()` waits for the case. */
function slowFirstSession(state = 'available'): Stub {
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
      return Promise.resolve(state);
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
});

const freshEngine = (): LocalEngine => createPromptApiAdapter(() => import('@browser-ai/core'));

/** Lets the package load and the warm-up reach `create()`, or end. */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

/** A Chrome page whose model is `available` at the probe, with a cloud key unless `cloud` is false. */
async function chromePage(opts: { cloud?: boolean; pin?: string } = {}) {
  asGoogleChrome();
  const local = [freshEngine()];
  const availability = await probeBrowser({ local });
  expect(availability.promptApi).toBe(true);
  const endpoint = anthropicEndpoint();
  const providers =
    opts.cloud === false ? { local } : { anthropic: { apiKey: 'sk-test', fetch: endpoint.fetch }, local };
  const r = aiRouter({ providers, ...(opts.pin !== undefined && { pin: opts.pin }) }, { availability, prep: 'off' });
  const upgrades: string[] = [];
  const prepErrors: PrepErrorEvent[] = [];
  const starts: string[] = [];
  r.control.on('upgrade', (e) => upgrades.push(`${e.from} -> ${e.to}`));
  r.control.on('prep-error', (e) => prepErrors.push(e));
  r.control.on('attempt-start', (e) => starts.push(e.id));
  return { r, endpoint, upgrades, prepErrors, starts };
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

  it('a failed warm-up is reported as a final prep-error, and the cloud keeps answering', async () => {
    const stub = slowFirstSession();
    const page = await chromePage();
    await settle();
    stub.fail(new Error('the GPU process crashed'));
    await settle();
    expect(page.prepErrors.map((e) => [e.id, e.final])).toEqual([[NANO, true]]);
    expect(page.upgrades).toEqual([]);
    expect(page.r.control.current.get().id).toBe(SONNET);
    expect((await generate(page)).tried).toEqual([SONNET]);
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
    aiRouter({ providers: { anthropic: { apiKey: 'sk-test', fetch: endpoint.fetch }, local } }, { availability });
    await settle();
    expect(stub.asked.create).toBe(0);
  });
});
