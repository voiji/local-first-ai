/**
 * Calls on one shared local model run one at a time (`src/adapters/serial-model.ts`).
 *
 * Both local providers keep one stop state per instance, so two calls at once on a
 * shared instance let an abort of one call cut the other, with no error (seen in
 * Chrome, see `docs/lanes/load-fallback.md`). The wrapper gives each instance a
 * queue. These tests drive it with a fake inner model that records every call and
 * settles only when the test says so. Order is read from the fake's event log,
 * never from elapsed time.
 */

import { describe, expect, it } from 'bun:test';
import type {
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4GenerateResult,
  LanguageModelV4StreamPart,
} from '@ai-sdk/provider';
import fc from 'fast-check';
import { serialModel } from '../src/adapters/serial-model';
import { transformersJsAdapter } from '../src/adapters/transformers-js';
import { webllmAdapter } from '../src/adapters/webllm';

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
 * the call's own signal aborts. It counts the calls in flight.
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
        cancel() {
          if (streams.delete(name)) end(name, 'cancel');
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

  it('a stream the consumer cancels releases the turn and cancels the inner stream', async () => {
    const inner = fakeInner();
    const model = serialModel(inner.model);
    const s = await model.doStream(call('s'));
    const b = model.doGenerate(call('b'));

    inner.emit('s', 'one');
    await s.stream.cancel(new Error('enough'));

    await inner.started('b');
    inner.finish('b');
    expect(await b).toEqual(result('b'));
    expect(inner.log).toEqual(['start s', 'cancel s', 'start b', 'end b']);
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

  /** One turn of the event loop: every promise reaction queued so far has run. */
  const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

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

  it('transformers-js', async () => {
    const model = transformersJsAdapter.createProvider().languageModel('org/queue-check-model', { hasGPU: false });
    expect(await settled(model.doGenerate(call('a', AbortSignal.abort(reason))))).toEqual({ ok: false, reason });
    expect(await settled(model.doStream(call('a', AbortSignal.abort(reason))))).toEqual({ ok: false, reason });
  });
});
