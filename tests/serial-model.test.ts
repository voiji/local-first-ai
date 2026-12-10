/**
 * Calls on one shared local model run one at a time (`src/adapters/serial-model.ts`).
 *
 * Both local providers keep one stop state per instance, so two calls at once on a
 * shared instance let an abort of one call cut the other, with no error (seen in
 * Chrome, see `docs/lanes/load-fallback.md`). The wrapper gives each instance a
 * queue, or several instances one queue. These tests drive it with a fake inner
 * model that records every call and settles only when the test says so. Order is
 * read from the fake's event log, never from elapsed time.
 *
 * Two fakes. `fakeInner` ends a call when the test says so, or when the call's
 * signal aborts. `providerLike` streams the way the real providers do: it
 * generates inside the stream's `start` and a cancel of its stream stops nothing.
 */

import { describe, expect, it } from 'bun:test';
import type {
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4GenerateResult,
  LanguageModelV4StreamPart,
} from '@ai-sdk/provider';
import fc from 'fast-check';
import {
  createCallQueue,
  type LoadableModel,
  type LoadRules,
  loadFirst,
  reportLoadProgress,
  serialModel,
  watchLoadProgress,
} from '../src/adapters/serial-model';
import { createTransformersJsAdapter } from '../src/adapters/transformers-js';
import { createWebllmAdapter } from '../src/adapters/webllm';
import { transformersJs as transformersJsAdapter } from '../src/engines/transformers-js';
import { webllm as webllmAdapter } from '../src/engines/webllm';
import { RESOLVED_TRANSFORMERS_PACKAGE, RESOLVED_WEBLLM_PACKAGES } from './helpers/local-engines';

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(reason: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => {};
  let reject: (reason: unknown) => void = () => {};
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const result = (text: string): LanguageModelV4GenerateResult => ({
  content: [{ type: 'text', text }],
  finishReason: { unified: 'stop', raw: undefined },
  usage: {
    inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: 1, text: 1, reasoning: undefined },
  },
  warnings: [],
});

const delta = (text: string): LanguageModelV4StreamPart => ({ type: 'text-delta', id: 't', delta: text });

/** The call's name is its prompt text, so the fake can log which call it sees. */
const call = (name: string, abortSignal?: AbortSignal): LanguageModelV4CallOptions => ({
  prompt: [{ role: 'user', content: [{ type: 'text', text: name }] }],
  ...(abortSignal !== undefined && { abortSignal }),
});

function nameOf(options: LanguageModelV4CallOptions): string {
  const first = options.prompt[0];
  if (first?.role !== 'user') return '?';
  const part = first.content[0];
  return part?.type === 'text' ? part.text : '?';
}

/**
 * An inner model that does what a provider does: it starts work when called, it
 * ends when the test settles the call, and it rejects (or errors its stream) when
 * the call's own signal aborts. It counts the calls in flight. Its stream has no
 * `cancel` handler, as the streams of the real providers have none.
 */
function fakeInner() {
  const log: string[] = [];
  const started = new Map<string, Deferred<void>>();
  const generations = new Map<string, Deferred<LanguageModelV4GenerateResult>>();
  const streams = new Map<string, ReadableStreamDefaultController<LanguageModelV4StreamPart>>();
  let inFlight = 0;
  let maxInFlight = 0;
  let current: { readonly name: string; readonly kind: 'generate' | 'stream' } | null = null;

  const startedOf = (name: string): Deferred<void> => {
    const hit = started.get(name);
    if (hit !== undefined) return hit;
    const made = deferred<void>();
    started.set(name, made);
    return made;
  };
  const begin = (name: string, kind: 'generate' | 'stream'): void => {
    current = { name, kind };
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    log.push(`start ${name}`);
    startedOf(name).resolve();
  };
  const end = (name: string, how: string): void => {
    current = null;
    inFlight -= 1;
    log.push(`${how} ${name}`);
  };
  const streamOf = (name: string): ReadableStreamDefaultController<LanguageModelV4StreamPart> => {
    const c = streams.get(name);
    if (c === undefined) throw new Error(`no open stream for ${name}`);
    streams.delete(name);
    return c;
  };

  const model: LanguageModelV4 = {
    specificationVersion: 'v4',
    provider: 'fake-provider',
    modelId: 'fake-model',
    supportedUrls: { 'image/*': [/^https:/] },
    doGenerate(options) {
      const name = nameOf(options);
      begin(name, 'generate');
      const d = deferred<LanguageModelV4GenerateResult>();
      generations.set(name, d);
      options.abortSignal?.addEventListener('abort', () => d.reject(options.abortSignal?.reason));
      return d.promise.then(
        (value) => {
          end(name, 'end');
          return value;
        },
        (reason: unknown) => {
          end(name, 'fail');
          throw reason;
        },
      );
    },
    doStream(options) {
      const name = nameOf(options);
      begin(name, 'stream');
      const stream = new ReadableStream<LanguageModelV4StreamPart>({
        start(controller) {
          streams.set(name, controller);
          options.abortSignal?.addEventListener('abort', () => {
            if (!streams.delete(name)) return;
            end(name, 'fail');
            controller.error(options.abortSignal?.reason);
          });
        },
      });
      return Promise.resolve({ stream });
    },
  };

  return {
    model,
    log,
    maxInFlight: () => maxInFlight,
    inFlight: () => inFlight,
    /** Resolves when the inner model has been asked to run the call. */
    started: (name: string) => startedOf(name).promise,
    finish: (name: string) => generations.get(name)?.resolve(result(name)),
    fail: (name: string, reason: unknown) => generations.get(name)?.reject(reason),
    emit: (name: string, text: string) => streams.get(name)?.enqueue(delta(text)),
    closeStream: (name: string) => {
      const c = streamOf(name);
      end(name, 'end');
      c.close();
    },
    errorStream: (name: string, reason: unknown) => {
      const c = streamOf(name);
      end(name, 'fail');
      c.error(reason);
    },
    /** The call that is running in the inner model, if any. */
    running: () => current,
  };
}

/** One turn of the event loop: every promise reaction queued so far has run. */
const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** More parts than any test lets a generation produce. A generation that reaches it was never stopped. */
const NEVER_STOPPED = 5000;

/**
 * An inner model that streams the way both local providers do
 * (`@browser-ai/transformers-js`, `@browser-ai/web-llm`): the generation runs
 * inside the stream's `start`, at its own pace, and the stream has no `cancel`
 * handler. So a cancel of the stream stops nothing, and a generation counts as
 * running until its own loop ends.
 *
 * `stopsOnAbort: true` is a provider that sees the abort: the loop ends at the
 * next part and the stream closes normally, as transformers.js does.
 * `stopsOnAbort: false` is a provider that missed it (an abort that lands before
 * the provider listens is lost): the loop runs until the test calls `finish`.
 */
function providerLike(behaviour: { readonly stopsOnAbort: boolean }) {
  const log: string[] = [];
  const signals = new Map<string, AbortSignal | undefined>();
  const produced = new Map<string, number>();
  const finished = new Set<string>();
  let running = 0;
  let maxRunning = 0;

  const model: LanguageModelV4 = {
    specificationVersion: 'v4',
    provider: 'fake-provider',
    modelId: 'provider-like',
    supportedUrls: {},
    doGenerate: () => Promise.reject(new Error('providerLike only streams')),
    doStream(options) {
      const name = nameOf(options);
      signals.set(name, options.abortSignal);
      const stream = new ReadableStream<LanguageModelV4StreamPart>({
        async start(controller) {
          running += 1;
          maxRunning = Math.max(maxRunning, running);
          log.push(`start ${name}`);
          let count = 0;
          while (count < NEVER_STOPPED && !finished.has(name)) {
            if (behaviour.stopsOnAbort && options.abortSignal?.aborted === true) break;
            controller.enqueue(delta(`${name}${count}`));
            count += 1;
            await turn();
          }
          produced.set(name, count);
          running -= 1;
          log.push(`end ${name}`);
          controller.close();
        },
      });
      return Promise.resolve({ stream });
    },
  };

  return {
    model,
    log,
    running: () => running,
    maxRunning: () => maxRunning,
    /** The signal the inner model was given for the call. */
    signalOf: (name: string) => signals.get(name),
    /** How many parts the generation produced. Set when it has ended. */
    produced: (name: string) => produced.get(name),
    /** The generation ends normally at its next part. */
    finish: (name: string) => finished.add(name),
  };
}

const settled = <T>(p: PromiseLike<T>): Promise<{ ok: true; value: T } | { ok: false; reason: unknown }> =>
  Promise.resolve(p).then(
    (value) => ({ ok: true as const, value }),
    (reason: unknown) => ({ ok: false as const, reason }),
  );

describe('serialModel: the surface', () => {
  it('presents the inner model as a LanguageModelV4', () => {
    const inner = fakeInner();
    const model = serialModel(inner.model);
    expect(model.specificationVersion).toBe('v4');
    expect(model.provider).toBe('fake-provider');
    expect(model.modelId).toBe('fake-model');
    expect(model.supportedUrls).toBe(inner.model.supportedUrls);
    expect(Object.keys(model).sort()).toEqual(Object.keys(inner.model).sort());
  });

  it('passes the call options to the inner model unchanged and returns its result', async () => {
    const seen: LanguageModelV4CallOptions[] = [];
    const answer = result('a');
    const model = serialModel({
      ...fakeInner().model,
      doGenerate: (options) => {
        seen.push(options);
        return Promise.resolve(answer);
      },
    });
    const options = call('a', new AbortController().signal);
    expect(await model.doGenerate(options)).toBe(answer);
    expect(seen).toEqual([options]);
    expect(seen[0]).toBe(options);
  });
});

describe('serialModel: doGenerate', () => {
  it('runs calls one at a time, in arrival order', async () => {
    const inner = fakeInner();
    const model = serialModel(inner.model);
    const a = model.doGenerate(call('a'));
    const b = model.doGenerate(call('b'));
    const c = model.doGenerate(call('c'));

    await inner.started('a');
    inner.finish('a');
    expect(await a).toEqual(result('a'));
    await inner.started('b');
    inner.finish('b');
    expect(await b).toEqual(result('b'));
    await inner.started('c');
    inner.finish('c');
    expect(await c).toEqual(result('c'));

    expect(inner.log).toEqual(['start a', 'end a', 'start b', 'end b', 'start c', 'end c']);
    expect(inner.maxInFlight()).toBe(1);
  });

  it('a rejected call releases the turn', async () => {
    const inner = fakeInner();
    const model = serialModel(inner.model);
    const boom = new Error('boom');
    const a = settled(model.doGenerate(call('a')));
    const b = model.doGenerate(call('b'));

    await inner.started('a');
    inner.fail('a', boom);
    expect(await a).toEqual({ ok: false, reason: boom });
    await inner.started('b');
    inner.finish('b');
    expect(await b).toEqual(result('b'));
    expect(inner.log).toEqual(['start a', 'fail a', 'start b', 'end b']);
  });

  it('an inner model that throws instead of rejecting releases the turn', async () => {
    const inner = fakeInner();
    const boom = new Error('thrown');
    let first = true;
    const model = serialModel({
      ...inner.model,
      doGenerate: (options) => {
        if (first) {
          first = false;
          throw boom;
        }
        return inner.model.doGenerate(options);
      },
    });
    expect(await settled(model.doGenerate(call('a')))).toEqual({ ok: false, reason: boom });
    const b = model.doGenerate(call('b'));
    await inner.started('b');
    inner.finish('b');
    expect(await b).toEqual(result('b'));
  });

  it('a call that is already aborted on arrival rejects with the reason and never reaches the inner model', async () => {
    const inner = fakeInner();
    const model = serialModel(inner.model);
    const reason = new Error('gone before it came');
    expect(await settled(model.doGenerate(call('a', AbortSignal.abort(reason))))).toEqual({ ok: false, reason });
    expect(await settled(model.doStream(call('s', AbortSignal.abort(reason))))).toEqual({ ok: false, reason });
    expect(inner.log).toEqual([]);

    // The refused calls took no turn: the next call runs.
    const b = model.doGenerate(call('b'));
    await inner.started('b');
    inner.finish('b');
    expect(await b).toEqual(result('b'));
  });

  it('an abort while a call waits rejects it with the reason, and the inner model never sees it', async () => {
    const inner = fakeInner();
    const model = serialModel(inner.model);
    const waiting = new AbortController();
    const reason = new Error('stop waiting');
    const a = model.doGenerate(call('a'));
    const b = settled(model.doGenerate(call('b', waiting.signal)));
    const c = model.doGenerate(call('c'));

    await inner.started('a');
    waiting.abort(reason);
    expect(await b).toEqual({ ok: false, reason });
    // The running call is untouched by the abort of the waiting one.
    expect(inner.log).toEqual(['start a']);

    inner.finish('a');
    expect(await a).toEqual(result('a'));
    await inner.started('c');
    inner.finish('c');
    expect(await c).toEqual(result('c'));
    expect(inner.log).toEqual(['start a', 'end a', 'start c', 'end c']);
    expect(inner.maxInFlight()).toBe(1);
  });

  it('an abort of the running call goes to the inner model and leaves the queued call intact', async () => {
    const inner = fakeInner();
    const model = serialModel(inner.model);
    const running = new AbortController();
    const reason = new Error('stop running');
    const a = settled(model.doGenerate(call('a', running.signal)));
    const b = model.doGenerate(call('b'));

    await inner.started('a');
    running.abort(reason);
    expect(await a).toEqual({ ok: false, reason });
    await inner.started('b');
    inner.finish('b');
    expect(await b).toEqual(result('b'));
    expect(inner.log).toEqual(['start a', 'fail a', 'start b', 'end b']);
  });

  it('two models do not block each other', async () => {
    const one = fakeInner();
    const two = fakeInner();
    const first = serialModel(one.model).doGenerate(call('a'));
    const second = serialModel(two.model).doGenerate(call('b'));

    // Both are in flight at once: neither has been finished yet.
    await one.started('a');
    await two.started('b');
    expect([one.inFlight(), two.inFlight()]).toEqual([1, 1]);
    two.finish('b');
    expect(await second).toEqual(result('b'));
    one.finish('a');
    expect(await first).toEqual(result('a'));
  });
});

describe('serialModel: doStream', () => {
  const readAll = async (stream: ReadableStream<LanguageModelV4StreamPart>): Promise<LanguageModelV4StreamPart[]> => {
    const parts: LanguageModelV4StreamPart[] = [];
    const reader = stream.getReader();
    for (;;) {
      const next = await reader.read();
      if (next.done) return parts;
      parts.push(next.value);
    }
  };

  it('keeps the other fields of the stream result', async () => {
    const inner = fakeInner();
    const request = { body: { messages: 1 } };
    const model = serialModel({
      ...inner.model,
      doStream: async (options) => ({ ...(await inner.model.doStream(options)), request }),
    });
    const s = await model.doStream(call('s'));
    expect(s.request).toBe(request);
    inner.closeStream('s');
    expect(await readAll(s.stream)).toEqual([]);
  });

  it('a stream holds the turn until it ends, not until doStream returns', async () => {
    const inner = fakeInner();
    const model = serialModel(inner.model);
    const s = await model.doStream(call('s'));
    const b = model.doGenerate(call('b'));

    inner.emit('s', 'one');
    inner.emit('s', 'two');
    const reader = s.stream.getReader();
    expect(await reader.read()).toEqual({ done: false, value: delta('one') });
    expect(await reader.read()).toEqual({ done: false, value: delta('two') });
    inner.closeStream('s');
    expect(await reader.read()).toEqual({ done: true, value: undefined });

    await inner.started('b');
    inner.finish('b');
    expect(await b).toEqual(result('b'));
    expect(inner.log).toEqual(['start s', 'end s', 'start b', 'end b']);
    expect(inner.maxInFlight()).toBe(1);
  });

  it('a stream that errors releases the turn and passes the error on', async () => {
    const inner = fakeInner();
    const model = serialModel(inner.model);
    const boom = new Error('stream broke');
    const s = await model.doStream(call('s'));
    const b = model.doGenerate(call('b'));

    inner.emit('s', 'one');
    inner.errorStream('s', boom);
    expect(await settled(readAll(s.stream))).toEqual({ ok: false, reason: boom });

    await inner.started('b');
    inner.finish('b');
    expect(await b).toEqual(result('b'));
    expect(inner.log).toEqual(['start s', 'fail s', 'start b', 'end b']);
  });

  it('a stream the consumer cancels aborts the inner call, and the turn goes back when the inner stream has ended', async () => {
    const inner = fakeInner();
    const model = serialModel(inner.model);
    const s = await model.doStream(call('s'));
    const b = model.doGenerate(call('b'));

    inner.emit('s', 'one');
    await s.stream.cancel(new Error('enough'));

    await inner.started('b');
    inner.finish('b');
    expect(await b).toEqual(result('b'));
    // The inner stream ended because its signal aborted, not because it was cancelled.
    expect(inner.log).toEqual(['start s', 'fail s', 'start b', 'end b']);
  });

  it('a cancelled stream keeps the turn until the provider has stopped generating', async () => {
    const inner = providerLike({ stopsOnAbort: true });
    const model = serialModel(inner.model);
    const s = await model.doStream(call('s'));
    const b = model.doStream(call('b'));
    await turn();
    expect(inner.running()).toBe(1);

    await s.stream.cancel(new Error('enough'));
    const second = await b;
    inner.finish('b');
    await readAll(second.stream);

    expect(inner.log).toEqual(['start s', 'end s', 'start b', 'end b']);
    expect(inner.maxRunning()).toBe(1);
    // The abort is what ended the first generation: it did not run to its limit.
    expect(inner.produced('s')).toBeLessThan(NEVER_STOPPED);
  });

  it('a cancelled stream whose provider ignores the abort keeps the turn until the generation is done, and cancel() does not wait', async () => {
    const inner = providerLike({ stopsOnAbort: false });
    const model = serialModel(inner.model);
    const s = await model.doStream(call('s'));
    const b = model.doStream(call('b'));
    await turn();

    // The consumer's cancel settles while the generation still runs.
    await s.stream.cancel(new Error('enough'));
    expect(inner.running()).toBe(1);
    for (let i = 0; i < 20; i += 1) await turn();
    // The provider still generates, so the next call has not started.
    expect(inner.log).toEqual(['start s']);
    expect(inner.running()).toBe(1);

    inner.finish('s');
    const second = await b;
    inner.finish('b');
    const parts = await readAll(second.stream);

    expect(inner.log).toEqual(['start s', 'end s', 'start b', 'end b']);
    expect(inner.maxRunning()).toBe(1);
    // The second call lost nothing to the drain of the first.
    expect(parts).toHaveLength(inner.produced('b') ?? -1);
  });

  it('the inner call gets a signal that aborts on a cancel with the cancel reason, and on the caller abort with the caller reason', async () => {
    const cancelReason = new Error('enough');
    const cancelledOne = providerLike({ stopsOnAbort: true });
    const s = await serialModel(cancelledOne.model).doStream(call('s', new AbortController().signal));
    expect(cancelledOne.signalOf('s')?.aborted).toBe(false);
    await s.stream.cancel(cancelReason);
    expect(cancelledOne.signalOf('s')?.aborted).toBe(true);
    expect(cancelledOne.signalOf('s')?.reason).toBe(cancelReason);

    // With no signal from the caller the inner call still gets one.
    const noSignal = providerLike({ stopsOnAbort: true });
    const t = await serialModel(noSignal.model).doStream(call('t'));
    expect(noSignal.signalOf('t')?.aborted).toBe(false);
    await t.stream.cancel(cancelReason);
    expect(noSignal.signalOf('t')?.reason).toBe(cancelReason);

    const callerReason = new Error('caller left');
    const caller = new AbortController();
    const abortedOne = providerLike({ stopsOnAbort: true });
    const u = await serialModel(abortedOne.model).doStream(call('u', caller.signal));
    caller.abort(callerReason);
    expect(abortedOne.signalOf('u')?.reason).toBe(callerReason);
    await readAll(u.stream);
    expect(abortedOne.log).toEqual(['start u', 'end u']);
  });

  it('a cancel after the inner stream has ended aborts nothing', async () => {
    const inner = providerLike({ stopsOnAbort: true });
    const model = serialModel(inner.model);
    const s = await model.doStream(call('s'));
    inner.finish('s');
    while (inner.running() > 0) await turn();
    await turn();

    await s.stream.cancel(new Error('too late to matter'));
    expect(inner.signalOf('s')?.aborted).toBe(false);
  });

  it('a stream nobody reads releases the turn when the inner stream ends, and keeps every part', async () => {
    const inner = fakeInner();
    const model = serialModel(inner.model);
    const s = await model.doStream(call('s'));
    const b = model.doGenerate(call('b'));

    inner.emit('s', 'one');
    inner.emit('s', 'two');
    inner.emit('s', 'three');
    inner.closeStream('s');
    // No read has happened. The next call still gets its turn.
    await inner.started('b');
    inner.finish('b');
    expect(await b).toEqual(result('b'));
    expect(inner.log).toEqual(['start s', 'end s', 'start b', 'end b']);

    expect(await readAll(s.stream)).toEqual([delta('one'), delta('two'), delta('three')]);
  });

  it('a doStream that rejects releases the turn', async () => {
    const inner = fakeInner();
    const boom = new Error('no stream');
    let first = true;
    const model = serialModel({
      ...inner.model,
      doStream: (options) => {
        if (first) {
          first = false;
          return Promise.reject(boom);
        }
        return inner.model.doStream(options);
      },
    });
    expect(await settled(model.doStream(call('s')))).toEqual({ ok: false, reason: boom });
    const b = model.doGenerate(call('b'));
    await inner.started('b');
    inner.finish('b');
    expect(await b).toEqual(result('b'));
  });

  it('an abort while a stream call waits rejects it, and an abort of the running stream leaves the next call intact', async () => {
    const inner = fakeInner();
    const model = serialModel(inner.model);
    const running = new AbortController();
    const waiting = new AbortController();
    const stopRunning = new Error('stop running');
    const stopWaiting = new Error('stop waiting');
    const s = await model.doStream(call('s', running.signal));
    const t = settled(model.doStream(call('t', waiting.signal)));
    const u = model.doStream(call('u'));

    waiting.abort(stopWaiting);
    expect(await t).toEqual({ ok: false, reason: stopWaiting });
    running.abort(stopRunning);
    expect(await settled(readAll(s.stream))).toEqual({ ok: false, reason: stopRunning });

    const third = await u;
    inner.emit('u', 'whole');
    inner.closeStream('u');
    expect(await readAll(third.stream)).toEqual([delta('whole')]);
    expect(inner.log).toEqual(['start s', 'fail s', 'start u', 'end u']);
    expect(inner.maxInFlight()).toBe(1);
  });
});

describe('serialModel: several models on one queue', () => {
  it('a call on one model does not start until the call on the other has ended', async () => {
    const queue = createCallQueue();
    const one = fakeInner();
    const two = fakeInner();
    const a = serialModel(one.model, queue).doGenerate(call('a'));
    const b = serialModel(two.model, queue).doGenerate(call('b'));

    await one.started('a');
    for (let i = 0; i < 5; i += 1) await turn();
    expect(two.log).toEqual([]);

    one.finish('a');
    expect(await a).toEqual(result('a'));
    await two.started('b');
    two.finish('b');
    expect(await b).toEqual(result('b'));
  });

  it('a stream on one model holds the turn of the other, and its abort does not reach the other', async () => {
    const queue = createCallQueue();
    const one = fakeInner();
    const two = fakeInner();
    const running = new AbortController();
    const reason = new Error('stop a');
    const a = await serialModel(one.model, queue).doStream(call('a', running.signal));
    const b = serialModel(two.model, queue).doGenerate(call('b'));

    one.emit('a', 'one');
    for (let i = 0; i < 5; i += 1) await turn();
    expect(two.log).toEqual([]);

    running.abort(reason);
    expect(await settled(a.stream.getReader().read())).toEqual({
      ok: true,
      value: { done: false, value: delta('one') },
    });
    await two.started('b');
    // The abort came before the second model saw its call, and that call is whole.
    expect(one.log).toEqual(['start a', 'fail a']);
    two.finish('b');
    expect(await b).toEqual(result('b'));
    expect(two.log).toEqual(['start b', 'end b']);
  });

  it('the calls of both models run in arrival order', async () => {
    const queue = createCallQueue();
    const order: string[] = [];
    const named = (name: string): LanguageModelV4 => ({
      ...fakeInner().model,
      doGenerate: async (options) => {
        order.push(`${name}:${nameOf(options)}`);
        await turn();
        return result(name);
      },
    });
    const one = serialModel(named('one'), queue);
    const two = serialModel(named('two'), queue);
    await Promise.all([
      one.doGenerate(call('a')),
      two.doGenerate(call('b')),
      one.doGenerate(call('c')),
      two.doGenerate(call('d')),
    ]);
    expect(order).toEqual(['one:a', 'two:b', 'one:c', 'two:d']);
  });
});

describe('serialModel: property', () => {
  type Op =
    | { readonly op: 'call'; readonly kind: 'generate' | 'stream'; readonly aborted: boolean }
    | { readonly op: 'abort'; readonly pick: number }
    | { readonly op: 'settle'; readonly ok: boolean }
    | { readonly op: 'cancel'; readonly pick: number };

  const opArb: fc.Arbitrary<Op> = fc.oneof(
    fc.record({
      op: fc.constant('call' as const),
      kind: fc.constantFrom('generate' as const, 'stream' as const),
      aborted: fc.boolean(),
    }),
    fc.record({ op: fc.constant('abort' as const), pick: fc.nat() }),
    fc.record({ op: fc.constant('settle' as const), ok: fc.boolean() }),
    fc.record({ op: fc.constant('cancel' as const), pick: fc.nat() }),
  );

  it('for any interleaving of calls, aborts, cancels and endings, the inner model never has two calls in flight, runs them in arrival order, and loses none', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(opArb, { maxLength: 30 }), async (ops) => {
        const inner = fakeInner();
        const model = serialModel(inner.model);
        const calls: {
          readonly name: string;
          readonly controller: AbortController;
          readonly outcome: Promise<{ ok: true; value: unknown } | { ok: false; reason: unknown }>;
          stream: ReadableStream<LanguageModelV4StreamPart> | null;
        }[] = [];
        const settleRunning = (ok: boolean): void => {
          const running = inner.running();
          if (running === null) return;
          if (running.kind === 'generate') {
            if (ok) inner.finish(running.name);
            else inner.fail(running.name, new Error(`fail ${running.name}`));
          } else if (ok) inner.closeStream(running.name);
          else inner.errorStream(running.name, new Error(`fail ${running.name}`));
        };

        for (const step of ops) {
          if (step.op === 'call') {
            const name = `c${calls.length}`;
            const controller = new AbortController();
            if (step.aborted) controller.abort(new Error(`abort ${name}`));
            const options = call(name, controller.signal);
            if (step.kind === 'generate') {
              calls.push({ name, controller, outcome: settled(model.doGenerate(options)), stream: null });
            } else {
              const entry: (typeof calls)[number] = {
                name,
                controller,
                stream: null,
                outcome: settled(
                  Promise.resolve(model.doStream(options)).then((r) => {
                    entry.stream = r.stream;
                    return r;
                  }),
                ),
              };
              calls.push(entry);
            }
          } else if (step.op === 'abort') {
            const target = calls[step.pick % Math.max(calls.length, 1)];
            if (target !== undefined && !target.controller.signal.aborted) {
              target.controller.abort(new Error(`abort ${target.name}`));
            }
          } else if (step.op === 'cancel') {
            const target = calls[step.pick % Math.max(calls.length, 1)];
            if (target?.stream != null && !target.stream.locked) await settled(target.stream.cancel());
          } else {
            settleRunning(step.ok);
          }
          await turn();
          expect(inner.inFlight()).toBeLessThanOrEqual(1);
        }

        // Let everything that is still open end, so no call is left without an outcome.
        for (let guard = 0; guard <= calls.length; guard += 1) {
          settleRunning(true);
          await turn();
        }
        const outcomes = await Promise.all(calls.map((c) => c.outcome));

        expect(inner.maxInFlight()).toBeLessThanOrEqual(1);
        expect(inner.inFlight()).toBe(0);
        const startedNames = inner.log.filter((l) => l.startsWith('start ')).map((l) => l.slice('start '.length));
        // Arrival order is kept among the calls that ran.
        expect(startedNames).toEqual(calls.map((c) => c.name).filter((n) => startedNames.includes(n)));
        calls.forEach((c, i) => {
          const outcome = outcomes[i];
          if (startedNames.includes(c.name)) return;
          // A call the inner model never saw was refused with its own abort reason.
          expect(c.controller.signal.aborted).toBe(true);
          expect(outcome).toEqual({ ok: false, reason: c.controller.signal.reason });
        });
      }),
      { numRuns: 200 },
    );
  });
});

describe('the local adapters queue their shared instance', () => {
  // The real providers, with no engine to run on. A call that is aborted on arrival
  // is refused by the queue with the caller's own reason. Without the queue the
  // call reaches the provider, which fails or answers in its own way.
  const reason = new Error('aborted on arrival');

  it('webllm', async () => {
    const model = webllmAdapter.createProvider().languageModel('queue-check-model', { hasGPU: true });
    expect(await settled(model.doGenerate(call('a', AbortSignal.abort(reason))))).toEqual({ ok: false, reason });
    expect(await settled(model.doStream(call('a', AbortSignal.abort(reason))))).toEqual({ ok: false, reason });
  });

  it('webllm: two models share one queue', async () => {
    // With a Worker, every WebLLM model runs on the one MLC engine of the Worker,
    // which has one interrupt flag. So a call on a second model waits for the call
    // on the first. A call that waits and aborts is refused with its own reason. A
    // call with a queue of its own would have reached the provider at once, and
    // failed in the provider's way: there is no engine here.
    const builder = webllmAdapter.createProvider();
    const first = settled(builder.languageModel('queue-check-one', { hasGPU: true }).doGenerate(call('a')));
    const waiting = new AbortController();
    const second = settled(
      builder.languageModel('queue-check-two', { hasGPU: true }).doGenerate(call('b', waiting.signal)),
    );
    waiting.abort(reason);
    expect(await second).toEqual({ ok: false, reason });
    // The first call did reach the provider, which has no engine to run on.
    const outcome = await first;
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.reason).not.toBe(reason);
  });

  it('transformers-js', async () => {
    const model = transformersJsAdapter.createProvider().languageModel('org/queue-check-model', { hasGPU: false });
    expect(await settled(model.doGenerate(call('a', AbortSignal.abort(reason))))).toEqual({ ok: false, reason });
    expect(await settled(model.doStream(call('a', AbortSignal.abort(reason))))).toEqual({ ok: false, reason });
  });
});

/**
 * A provider model whose load step reports download fractions, as the load step
 * of both provider packages does. `given` holds what each load step was called with.
 */
function downloadingModel(fractions: readonly number[]): {
  readonly model: LoadableModel;
  readonly given: unknown[];
} {
  let loaded = false;
  const given: unknown[] = [];
  const model: LoadableModel = {
    specificationVersion: 'v4',
    provider: 'fake',
    modelId: 'fake',
    supportedUrls: {},
    availability: () => Promise.resolve(loaded ? 'available' : 'downloadable'),
    async createSessionWithProgress(onDownloadProgress) {
      given.push(onDownloadProgress);
      for (const fraction of fractions) {
        await Promise.resolve();
        onDownloadProgress?.(fraction);
      }
      loaded = true;
      return model;
    },
    doGenerate: () => Promise.resolve(result('x')),
    doStream: () => Promise.resolve({ stream: new ReadableStream({ start: (c) => c.close() }) }),
  };
  return { model, given };
}

const NO_RULES: LoadRules = { refuse: () => {}, claim: () => {}, loaded: () => {}, loadFailed: () => {} };

describe('loadFirst: download progress', () => {
  it('passes its progress callback to the load step of the provider, unchanged', async () => {
    const { model: inner, given } = downloadingModel([0.25, 0.5, 1]);
    const seen: number[] = [];
    const onProgress = (fraction: number): void => {
      seen.push(fraction);
    };
    const model = loadFirst(inner, inner, createCallQueue(), NO_RULES, onProgress);
    await model.doGenerate(call('a'));
    expect(given).toEqual([onProgress]);
    expect(seen).toEqual([0.25, 0.5, 1]);
    // The model has loaded: the next call runs no load step and reports nothing.
    await model.doGenerate(call('b'));
    expect(given.length).toBe(1);
    expect(seen).toEqual([0.25, 0.5, 1]);
  });

  it('with no progress callback the load step gets none, and the load runs', async () => {
    const { model: inner, given } = downloadingModel([0.5]);
    const model = loadFirst(inner, inner, createCallQueue(), NO_RULES);
    await model.doGenerate(call('a'));
    expect(given).toEqual([undefined]);
  });
});

describe('watchLoadProgress', () => {
  it('a watcher hears what is reported for its model, until it stops', () => {
    const a = downloadingModel([]).model;
    const b = downloadingModel([]).model;
    const seenA: number[] = [];
    const seenB: number[] = [];
    const stopA = watchLoadProgress(a, (fraction) => seenA.push(fraction));
    watchLoadProgress(b, (fraction) => seenB.push(fraction));
    reportLoadProgress(a, 0.25);
    reportLoadProgress(b, 0.75);
    expect(seenA).toEqual([0.25]);
    expect(seenB).toEqual([0.75]);
    stopA();
    stopA();
    reportLoadProgress(a, 0.5);
    reportLoadProgress(b, 1);
    expect(seenA).toEqual([0.25]);
    expect(seenB).toEqual([0.75, 1]);
  });

  it('a report for a model with no watcher does nothing, and two watchers both hear', () => {
    const { model } = downloadingModel([]);
    expect(() => reportLoadProgress(model, 0.5)).not.toThrow();
    const first: number[] = [];
    const second: number[] = [];
    watchLoadProgress(model, (fraction) => first.push(fraction));
    watchLoadProgress(model, (fraction) => second.push(fraction));
    reportLoadProgress(model, 0.5);
    expect(first).toEqual([0.5]);
    expect(second).toEqual([0.5]);
  });

  // The path of the default loader of a preparation: it asks the adapter for
  // the model, watches it, and runs one call. The fractions of the provider's
  // load step must arrive, for both engines.
  const adapters = {
    webllm: (inner: LoadableModel) =>
      createWebllmAdapter(() => inner, RESOLVED_WEBLLM_PACKAGES)
        .createProvider()
        .languageModel('SmolLM2-360M-Instruct-q4f16_1-MLC', { hasGPU: true }),
    'transformers-js': (inner: LoadableModel) =>
      createTransformersJsAdapter(() => inner, RESOLVED_TRANSFORMERS_PACKAGE)
        .createProvider()
        .languageModel('org/progress-model', { hasGPU: false }),
  };
  for (const [engine, build] of Object.entries(adapters)) {
    it(`the model of the ${engine} adapter reports the fractions of its load to a watcher`, async () => {
      const { model: inner, given } = downloadingModel([0.1, 0.6, 1]);
      const model = build(inner);
      const seen: number[] = [];
      const stop = watchLoadProgress(model, (fraction) => seen.push(fraction));
      await model.doGenerate(call('a'));
      expect(given.length).toBe(1);
      expect(seen).toEqual([0.1, 0.6, 1]);
      stop();
    });
  }
});
