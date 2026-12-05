import { describe, expect, it } from 'bun:test';
import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4StreamPart } from '@ai-sdk/provider';
import * as fc from 'fast-check';
import { reportLoadProgress } from '../src/adapters/serial-model';
import { createEvents, type EventEmitter, type PrepDeferredEvent } from '../src/events';
import { warmUpLoader, wrapWithPrepTrigger } from '../src/prep-trigger';
import type { Prepare, PrepareStatus } from '../src/prepare';
import type { RegistryEntry } from '../src/registry';
import { createSignal } from '../src/signal';
import { type ModelId, modelIdOrThrow } from '../src/types/branded';

const TARGET: RegistryEntry = {
  id: modelIdOrThrow('webllm/test-model'),
  provider: 'webllm',
  local: true,
  quality: 0.5,
  qualitySource: 'estimated',
  capabilitySource: 'provider',
  capabilities: { tools: true, vision: false, audio: false, json: true, contextWindow: 8192 },
  costTier: 'free',
  frontier: false,
  typicalFirstTokenMs: 300,
  sizeMB: 800,
  vramMB: 900,
  builtIn: false,
};

interface FakePrepare {
  readonly prepare: Prepare;
  readonly started: ModelId[];
}

function makeFakePrepare(): FakePrepare {
  const started: ModelId[] = [];
  const status = createSignal<PrepareStatus>({ state: 'idle' });
  return {
    started,
    prepare: {
      start: (target) => {
        started.push(target);
      },
      exhaust: () => {},
      abort: () => {},
      status,
    },
  };
}

interface FakeBase {
  readonly model: LanguageModelV4;
  readonly cancelObserved: { reason: unknown | null };
}

function makeFakeBase(parts: LanguageModelV4StreamPart[]): FakeBase {
  const cancelObserved: { reason: unknown | null } = { reason: null };
  let underlyingCanceled = false;
  return {
    cancelObserved,
    model: {
      specificationVersion: 'v4',
      provider: 'fake',
      modelId: 'fake',
      supportedUrls: {},
      doGenerate: () => Promise.reject(new Error('doGenerate not used in this test')),
      doStream: async () => {
        let i = 0;
        return {
          stream: new ReadableStream<LanguageModelV4StreamPart>({
            pull(controller) {
              if (underlyingCanceled) {
                controller.close();
                return;
              }
              if (i < parts.length) {
                const part = parts[i++];
                if (part !== undefined) controller.enqueue(part);
              } else {
                controller.close();
              }
            },
            cancel(reason) {
              underlyingCanceled = true;
              cancelObserved.reason = reason;
            },
          }),
          request: { body: undefined },
          response: { headers: {} },
        };
      },
    },
  };
}

const callOptions = () => ({
  prompt: [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'hi' }] }],
});

describe('wrapWithPrepTrigger — doStream', () => {
  it('sequential: trigger does NOT fire after doStream returns but before stream is read', async () => {
    const fake = makeFakePrepare();
    const base = makeFakeBase([
      { type: 'text-start', id: '0' },
      { type: 'text-delta', id: '0', delta: 'a' },
      { type: 'text-end', id: '0' },
    ]);
    const wrapped = wrapWithPrepTrigger(base.model, fake.prepare, TARGET, 'sequential');

    const result = await wrapped.doStream(callOptions());
    // The doStream promise resolved, but the consumer hasn't read
    // the stream yet — trigger must still be silent.
    expect(fake.started).toEqual([]);
    // Cleanup so the test doesn't leak a held reader.
    await result.stream.cancel();
  });

  it('sequential: trigger fires AFTER the stream is fully consumed', async () => {
    const fake = makeFakePrepare();
    const base = makeFakeBase([
      { type: 'text-start', id: '0' },
      { type: 'text-delta', id: '0', delta: 'hello' },
      { type: 'text-delta', id: '0', delta: ' world' },
      { type: 'text-end', id: '0' },
    ]);
    const wrapped = wrapWithPrepTrigger(base.model, fake.prepare, TARGET, 'sequential');

    const result = await wrapped.doStream(callOptions());
    const reader = result.stream.getReader();
    const received: string[] = [];
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value.type === 'text-delta') received.push(value.delta);
    }
    expect(received).toEqual(['hello', ' world']);
    expect(fake.started).toEqual([TARGET.id]);
  });

  it('sequential: trigger fires on consumer cancellation, even mid-stream', async () => {
    const fake = makeFakePrepare();
    const base = makeFakeBase([
      { type: 'text-start', id: '0' },
      { type: 'text-delta', id: '0', delta: 'a' },
      { type: 'text-delta', id: '0', delta: 'b' },
      { type: 'text-delta', id: '0', delta: 'c' },
    ]);
    const wrapped = wrapWithPrepTrigger(base.model, fake.prepare, TARGET, 'sequential');

    const result = await wrapped.doStream(callOptions());
    const reader = result.stream.getReader();
    await reader.read(); // text-start
    await reader.read(); // first delta
    await reader.cancel('consumer-cancel');
    expect(fake.started).toEqual([TARGET.id]);
    // Cancel must propagate to the underlying stream too — otherwise
    // the provider keeps generating tokens we'll never read.
    expect(base.cancelObserved.reason).toBe('consumer-cancel');
  });

  it("concurrent: trigger fires synchronously on doStream's first call (sub-microtask)", async () => {
    const fake = makeFakePrepare();
    const base = makeFakeBase([{ type: 'text-end', id: '0' }]);
    const wrapped = wrapWithPrepTrigger(base.model, fake.prepare, TARGET, 'concurrent');

    const streamPromise = wrapped.doStream(callOptions());
    // Concurrent mode flips trigger BEFORE the await yields, so the
    // synchronous tick after the call sees prep already started.
    expect(fake.started).toEqual([TARGET.id]);
    // Drain so the test doesn't leak the stream.
    const result = await streamPromise;
    await result.stream.cancel();
  });

  it("sequential: emits 'prep-deferred' once on the first call, never on concurrent or repeated calls", async () => {
    const fake = makeFakePrepare();
    const events: PrepDeferredEvent[] = [];
    const emitter: EventEmitter = createEvents();
    emitter.on('prep-deferred', (e) => events.push(e));

    const baseSeq = makeFakeBase([{ type: 'text-end', id: '0' }]);
    const seqWrapped = wrapWithPrepTrigger(baseSeq.model, fake.prepare, TARGET, 'sequential', emitter);
    const r1 = await seqWrapped.doStream(callOptions());
    await r1.stream.cancel();
    // Two more calls — emitter should still only have one event.
    const r2 = await seqWrapped.doStream(callOptions());
    await r2.stream.cancel();
    try {
      await seqWrapped.doGenerate(callOptions());
    } catch {
      /* doGenerate not supported by fake base — finally still fires trigger */
    }
    expect(events).toHaveLength(1);
    expect(events[0]?.target).toBe(TARGET.id);
    expect(events[0]?.reason).toBe('sequential');

    // Fresh wrapper in concurrent mode: no 'prep-deferred' at all.
    const concurrentEvents: PrepDeferredEvent[] = [];
    const concEmitter: EventEmitter = createEvents();
    concEmitter.on('prep-deferred', (e) => concurrentEvents.push(e));
    const baseConc = makeFakeBase([{ type: 'text-end', id: '0' }]);
    const concWrapped = wrapWithPrepTrigger(
      baseConc.model,
      makeFakePrepare().prepare,
      TARGET,
      'concurrent',
      concEmitter,
    );
    const r3 = await concWrapped.doStream(callOptions());
    await r3.stream.cancel();
    expect(concurrentEvents).toHaveLength(0);
  });

  it('idempotent: trigger fires once across many doStream / doGenerate calls', async () => {
    const fake = makeFakePrepare();
    const base = makeFakeBase([{ type: 'text-end', id: '0' }]);
    const wrapped = wrapWithPrepTrigger(base.model, fake.prepare, TARGET, 'sequential');

    // First stream consumed → trigger fires.
    const r1 = await wrapped.doStream(callOptions());
    const reader1 = r1.stream.getReader();
    while (!(await reader1.read()).done) {
      /* drain */
    }
    expect(fake.started).toEqual([TARGET.id]);

    // Second call would re-trigger if not idempotent — but trigger has
    // already fired once. doStream's wrapper still runs but skips the
    // start.
    const r2 = await wrapped.doStream(callOptions());
    const reader2 = r2.stream.getReader();
    while (!(await reader2.read()).done) {
      /* drain */
    }
    expect(fake.started).toEqual([TARGET.id]); // still only one entry
  });
});

/** A model that records what `doGenerate` was given. `during` runs inside the call. */
function recordingModel(during: () => void | Promise<void> = () => {}): {
  readonly model: LanguageModelV4;
  readonly generates: LanguageModelV4CallOptions[];
} {
  const generates: LanguageModelV4CallOptions[] = [];
  const model: LanguageModelV4 = {
    specificationVersion: 'v4',
    provider: 'fake',
    modelId: 'fake',
    supportedUrls: {},
    doGenerate: async (options) => {
      generates.push(options);
      await during();
      return {
        content: [{ type: 'text', text: 'x' }],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: {
          inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: 1, text: 1, reasoning: undefined },
        },
        warnings: [],
      };
    },
    doStream: () => Promise.reject(new Error('the loader must not stream')),
  };
  return { model, generates };
}

describe('warmUpLoader: the default loader of a preparation', () => {
  it('runs one generation, capped at one output token, with the signal of the run', async () => {
    const { model, generates } = recordingModel();
    const asked: ModelId[] = [];
    const load = warmUpLoader((target) => {
      asked.push(target);
      return model;
    });
    const signal = new AbortController().signal;
    await load(TARGET.id, signal, () => {});
    expect(asked).toEqual([TARGET.id]);
    expect(generates.length).toBe(1);
    // The answer is thrown away. With no cap the model writes a whole answer:
    // that delays `ready` and holds the queue of the engine.
    expect(generates[0]?.maxOutputTokens).toBe(1);
    expect(generates[0]?.abortSignal).toBe(signal);
    // A prompt that every local model accepts: one user turn with one character.
    expect(generates[0]?.prompt).toEqual([{ role: 'user', content: [{ type: 'text', text: '.' }] }]);
  });

  it('reports 0 before the generation and 1 after it', async () => {
    const seen: number[] = [];
    const { model } = recordingModel(() => {
      expect(seen).toEqual([0]);
    });
    await warmUpLoader(() => model)(TARGET.id, new AbortController().signal, (p) => seen.push(p));
    expect(seen).toEqual([0, 1]);
  });

  it('rejects with the failure of the generation and reports no 1', async () => {
    const seen: number[] = [];
    const cause = new Error('load failed');
    const { model } = recordingModel(() => {
      throw cause;
    });
    const run = warmUpLoader(() => model)(TARGET.id, new AbortController().signal, (p) => seen.push(p));
    await expect(run).rejects.toBe(cause);
    expect(seen).toEqual([0]);
  });

  it('rejects, and does not throw, when the model cannot be built', async () => {
    const cause = new Error('no client');
    const load = warmUpLoader(() => {
      throw cause;
    });
    await expect(load(TARGET.id, new AbortController().signal, () => {})).rejects.toBe(cause);
  });

  // The provider reports download fractions while the generation waits for
  // the load. An adapter passes them on with `reportLoadProgress`.
  const loadWith = async (reported: readonly number[]): Promise<number[]> => {
    const seen: number[] = [];
    const { model } = recordingModel(() => {
      for (const fraction of reported) reportLoadProgress(model, fraction);
    });
    await warmUpLoader(() => model)(TARGET.id, new AbortController().signal, (p) => seen.push(p));
    return seen;
  };

  it('forwards the download fractions of the load between the 0 and the 1', async () => {
    expect(await loadWith([0.125, 0.5, 0.875])).toEqual([0, 0.125, 0.5, 0.875, 1]);
  });

  it('never goes back: a fraction that is not above the last one is dropped', async () => {
    // transformers.js adds a file to its total when the file starts, so its fraction can fall.
    expect(await loadWith([0.5, 0.25, 0.5, 0.75, 0.6])).toEqual([0, 0.5, 0.75, 1]);
  });

  it('keeps 1 for the end of the load: a 1 from the provider is not forwarded', async () => {
    // A small file that finishes first gives 1 long before the weights are there.
    expect(await loadWith([1, 0.25, 1, 0.5])).toEqual([0, 0.25, 0.5, 1]);
  });

  it('drops what is no fraction: below 0, above 1, NaN and infinite values', async () => {
    const reported = [-0.5, Number.NaN, 0.25, 7, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0.5];
    expect(await loadWith(reported)).toEqual([0, 0.25, 0.5, 1]);
  });

  it('any reports give a sequence from 0 to 1 that only rises', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.double(), { maxLength: 20 }), async (reported) => {
        const seen = await loadWith(reported);
        expect(seen[0]).toBe(0);
        expect(seen.at(-1)).toBe(1);
        for (let i = 1; i < seen.length; i += 1) {
          expect(seen[i]).toBeGreaterThan(seen[i - 1] ?? Number.NaN);
          expect(seen[i]).toBeLessThanOrEqual(1);
        }
      }),
    );
  });

  it('stops listening when the load is over: a late report reaches nothing', async () => {
    const seen: number[] = [];
    const { model } = recordingModel();
    await warmUpLoader(() => model)(TARGET.id, new AbortController().signal, (p) => seen.push(p));
    reportLoadProgress(model, 0.5);
    expect(seen).toEqual([0, 1]);
  });

  it('stops listening when the generation fails', async () => {
    const seen: number[] = [];
    const { model } = recordingModel(() => {
      throw new Error('load failed');
    });
    await expect(
      warmUpLoader(() => model)(TARGET.id, new AbortController().signal, (p) => seen.push(p)),
    ).rejects.toThrow(Error);
    reportLoadProgress(model, 0.5);
    expect(seen).toEqual([0]);
  });
});
