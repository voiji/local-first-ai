/**
 * The WebLLM adapter: the interrupt flag of the MLC engine is cleared after every
 * interrupted call, and a Worker from the caller runs one model.
 *
 * `@mlc-ai/web-llm` keeps one interrupt flag per engine. Its interrupt call sets
 * it. Only two places clear it: the start of a generation with no stream and the
 * start of a stream. The path with no stream reads the flag BEFORE it reaches the
 * place that clears it, finds it set, and returns an empty message with finish
 * reason `abort`. So after one interrupted call, every call with no stream
 * returned empty text as a success, until a stream ran (seen in Chrome: the
 * numbers are in `docs/lanes/load-fallback.md`).
 *
 * The fake below models that flag as the MLC source has it, and the abort listener
 * as the provider package has it. No test here loads a real engine.
 */

import { describe, expect, it } from 'bun:test';
import type {
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4GenerateResult,
  LanguageModelV4StreamPart,
} from '@ai-sdk/provider';
import { type LoadableModel, serialModel } from '../src/adapters/serial-model';
import {
  clearedAfterInterrupt,
  createWebllmAdapter,
  missingRuntimeFunction,
  type WebllmProviderPackage,
} from '../src/adapters/webllm';
import type { AvailabilitySnapshot } from '../src/availability';
import { webllm as webllmAdapter } from '../src/engines/webllm';
import {
  FailedFinishError,
  isLocalRefusal,
  LocalEngineRuntimeError,
  LocalEngineUnusableError,
  LocalWorkerHeldError,
  WEBLLM_RUNTIME_RANGE,
} from '../src/errors';
import type { RegistryEntry } from '../src/registry';
import type { ModelId } from '../src/types/branded';
import { RESOLVED_WEBLLM_PACKAGES } from './helpers/local-engines';

/** One turn of the event loop: every promise reaction queued so far has run. */
const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

const callOptions = (
  text: string,
  abortSignal?: AbortSignal,
  maxOutputTokens?: number,
): LanguageModelV4CallOptions => ({
  prompt: [{ role: 'user', content: [{ type: 'text', text }] }],
  ...(abortSignal !== undefined && { abortSignal }),
  ...(maxOutputTokens !== undefined && { maxOutputTokens }),
});

const promptText = (options: LanguageModelV4CallOptions): string =>
  options.prompt
    .flatMap((m) => (m.role === 'user' ? m.content.flatMap((p) => (p.type === 'text' ? [p.text] : [])) : []))
    .join('');

const textOf = (result: LanguageModelV4GenerateResult): string =>
  result.content.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('');

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};

interface FakeOptions {
  /** A stream rejects instead of running, while this answers true. */
  readonly failStreams?: () => boolean;
  /** Awaited after the tokens of a call with no stream, before the provider removes its abort listener. */
  readonly beforeGenerateReturns?: () => Promise<void>;
  /** The load step. With it the model starts unloaded, and each call loads first, as the provider does. */
  readonly load?: () => Promise<void>;
}

/**
 * A provider model on one MLC engine. Every answer is the prompt, one token per
 * character, one token per turn of the event loop.
 *
 *   - `interruptSignal` is the engine's flag. `interrupt` is the engine's interrupt call.
 *   - `generateLoop` is the engine's generation with no stream: it clears the
 *     flag, then reads it before each token.
 *   - `doGenerate` is the path with no stream: it reads the flag first, and only
 *     an unset flag lets it reach `generateLoop`.
 *   - `doStream` is the engine's stream: it clears the flag, then reads it before each token.
 *   - Both calls listen for the caller's abort from their start to their end, as
 *     the provider package does, and the listener only sets the flag.
 */
function fakeMlcModel(options: FakeOptions = {}) {
  let interruptSignal = false;
  const log: string[] = [];
  const counts = { generates: 0, streams: 0, loads: 0 };
  let loaded = options.load === undefined;

  /** The provider's engine step: every call loads the model first if it has not loaded. */
  const engine = async (): Promise<void> => {
    if (loaded) return;
    counts.loads += 1;
    await options.load?.();
    loaded = true;
  };

  const interrupt = (): void => {
    interruptSignal = true;
  };

  const tokens = async (text: string, limit: number, onToken: (token: string) => void): Promise<'stop' | 'abort'> => {
    for (const token of [...text].slice(0, limit)) {
      if (interruptSignal) return 'abort';
      await turn();
      onToken(token);
    }
    return 'stop';
  };

  const generateLoop = async (text: string, limit: number): Promise<{ message: string; finish: 'stop' | 'abort' }> => {
    interruptSignal = false;
    let message = '';
    const finish = await tokens(text, limit, (token) => {
      message += token;
    });
    return { message, finish };
  };

  const model: LoadableModel = {
    specificationVersion: 'v4',
    provider: 'web-llm',
    modelId: 'fake-mlc',
    supportedUrls: {},
    availability: () => Promise.resolve(loaded ? 'available' : 'downloadable'),
    async createSessionWithProgress() {
      await engine();
      return model;
    },
    async doGenerate(call) {
      counts.generates += 1;
      await engine();
      const text = promptText(call);
      log.push(`generate:start:${text}`);
      call.abortSignal?.addEventListener('abort', interrupt);
      try {
        const limit = call.maxOutputTokens ?? Number.POSITIVE_INFINITY;
        const { message, finish } = interruptSignal
          ? { message: '', finish: 'abort' as const }
          : await generateLoop(text, limit);
        await options.beforeGenerateReturns?.();
        return {
          content: [{ type: 'text', text: message }],
          finishReason: finish === 'abort' ? { unified: 'other', raw: 'abort' } : { unified: 'stop', raw: 'stop' },
          usage,
          warnings: [],
        };
      } finally {
        call.abortSignal?.removeEventListener('abort', interrupt);
        log.push(`generate:end:${text}`);
      }
    },
    async doStream(call) {
      counts.streams += 1;
      await engine();
      const text = promptText(call);
      if (options.failStreams?.() === true) throw new Error('the stream did not start');
      log.push(`stream:start:${text}`);
      call.abortSignal?.addEventListener('abort', interrupt);
      const stream = new ReadableStream<LanguageModelV4StreamPart>({
        async start(controller) {
          interruptSignal = false;
          controller.enqueue({ type: 'text-start', id: 't' });
          const finish = await tokens(text, call.maxOutputTokens ?? Number.POSITIVE_INFINITY, (token) => {
            controller.enqueue({ type: 'text-delta', id: 't', delta: token });
          });
          controller.enqueue({ type: 'text-end', id: 't' });
          controller.enqueue({
            type: 'finish',
            finishReason: finish === 'abort' ? { unified: 'other', raw: 'abort' } : { unified: 'stop', raw: 'stop' },
            usage,
          });
          controller.close();
          call.abortSignal?.removeEventListener('abort', interrupt);
          log.push(`stream:end:${text}`);
        },
      });
      return { stream };
    },
  };

  return { model, log, counts, interrupted: () => interruptSignal };
}

/** Read a stream to its end. `onText` is called for each text part with the text so far. */
async function drain(
  stream: ReadableStream<LanguageModelV4StreamPart>,
  onText?: (soFar: string) => void,
): Promise<{ text: string; finish: string | undefined }> {
  const reader = stream.getReader();
  let text = '';
  let finish: string | undefined;
  for (;;) {
    const next = await reader.read();
    if (next.done) return { text, finish };
    if (next.value.type === 'text-delta') {
      text += next.value.delta;
      onText?.(text);
    }
    if (next.value.type === 'finish') finish = next.value.finishReason.raw;
  }
}

/** What `call` rejects with, or `null` when it resolves. */
const failure = (call: PromiseLike<unknown>): Promise<unknown> =>
  Promise.resolve(call).then(
    () => null,
    (reason: unknown) => reason,
  );

/** The model as the adapter stores it: the interrupt rule inside the engine's queue. */
const wrapped = (inner: LoadableModel): LanguageModelV4 => serialModel(clearedAfterInterrupt(inner));

/** A stream on `model` that its caller aborts on the first text. */
async function abortedStream(model: LanguageModelV4): Promise<{ text: string; finish: string | undefined }> {
  const ac = new AbortController();
  const { stream } = await model.doStream(callOptions('a long answer', ac.signal));
  return drain(stream, () => ac.abort());
}

describe('the fake has the defect of the MLC engine', () => {
  it('after an aborted stream, a call with no stream returns empty text as a success, until a stream runs', async () => {
    const { model } = fakeMlcModel();
    expect(textOf(await model.doGenerate(callOptions('apple')))).toBe('apple');

    const aborted = await abortedStream(model);
    expect(aborted.finish).toBe('abort');
    expect(aborted.text.length).toBeLessThan('a long answer'.length);

    for (let i = 0; i < 2; i += 1) {
      const poisoned = await model.doGenerate(callOptions('apple'));
      expect(textOf(poisoned)).toBe('');
      expect(poisoned.finishReason).toEqual({ unified: 'other', raw: 'abort' });
    }

    const { stream } = await model.doStream(callOptions('count'));
    expect(await drain(stream)).toEqual({ text: 'count', finish: 'stop' });
    expect(textOf(await model.doGenerate(callOptions('apple')))).toBe('apple');
  });
});

describe('the WebLLM interrupt flag is cleared after an interrupted call', () => {
  it('after a stream that its caller aborts, the next calls with no stream answer in full', async () => {
    const { model: inner, interrupted } = fakeMlcModel();
    const model = wrapped(inner);

    const aborted = await abortedStream(model);
    expect(aborted.finish).toBe('abort');
    expect(aborted.text.length).toBeLessThan('a long answer'.length);
    expect(interrupted()).toBe(false);

    for (let i = 0; i < 2; i += 1) {
      const result = await model.doGenerate(callOptions('apple'));
      expect(textOf(result)).toBe('apple');
      expect(result.finishReason).toEqual({ unified: 'stop', raw: 'stop' });
    }
  });

  it('after a stream that its consumer cancels, the next call with no stream answers in full', async () => {
    const { model: inner } = fakeMlcModel();
    const model = wrapped(inner);

    const { stream } = await model.doStream(callOptions('a long answer'));
    const reader = stream.getReader();
    for (;;) {
      const next = await reader.read();
      if (next.done || next.value.type === 'text-delta') break;
    }
    await reader.cancel();

    expect(textOf(await model.doGenerate(callOptions('apple')))).toBe('apple');
  });

  it('after a call with no stream that its caller aborts, the next call with no stream answers in full', async () => {
    const { model: inner } = fakeMlcModel();
    const model = wrapped(inner);

    const ac = new AbortController();
    const running = model.doGenerate(callOptions('a long answer', ac.signal));
    await turn();
    await turn();
    ac.abort();
    const cut = await running;
    // The interrupted answer itself is the provider's, unchanged: short text, finish `other`.
    expect(cut.finishReason).toEqual({ unified: 'other', raw: 'abort' });
    expect(textOf(cut).length).toBeLessThan('a long answer'.length);

    expect(textOf(await model.doGenerate(callOptions('apple')))).toBe('apple');
  });

  it('an interrupt that lands after the generation has ended is cleared too', async () => {
    // With a Worker the interrupt is a message, and it can arrive after a generation
    // that finished in full. The flag is set all the same.
    const ac = new AbortController();
    const { model: inner, interrupted } = fakeMlcModel({
      beforeGenerateReturns: async () => {
        ac.abort();
      },
    });
    const model = wrapped(inner);

    const full = await model.doGenerate(callOptions('whole', ac.signal));
    expect(textOf(full)).toBe('whole');
    expect(full.finishReason).toEqual({ unified: 'stop', raw: 'stop' });
    expect(interrupted()).toBe(false);

    expect(textOf(await model.doGenerate(callOptions('apple')))).toBe('apple');
  });

  it('the turn is kept until the flag is clear: a waiting call starts after the clearing stream has ended', async () => {
    const { model: inner, log } = fakeMlcModel();
    const model = wrapped(inner);

    const first = abortedStream(model);
    const second = model.doGenerate(callOptions('apple'));
    await first;
    expect(textOf(await second)).toBe('apple');

    const clearingEnd = log.indexOf('stream:end:.');
    expect(clearingEnd).toBeGreaterThan(log.indexOf('stream:end:a long answer'));
    expect(log.indexOf('generate:start:apple')).toBeGreaterThan(clearingEnd);
  });

  it('a call that nobody interrupts starts no clearing stream', async () => {
    const { model: inner, counts } = fakeMlcModel();
    const model = wrapped(inner);

    await model.doGenerate(callOptions('apple'));
    const { stream } = await model.doStream(callOptions('count'));
    await drain(stream);
    await model.doGenerate(callOptions('apple'));

    expect(counts).toEqual({ generates: 2, streams: 1, loads: 0 });
  });

  it('the clearing stream asks for one token', async () => {
    const { model: inner, log } = fakeMlcModel();
    const seen: LanguageModelV4CallOptions[] = [];
    const model = wrapped({
      ...inner,
      doStream: (options) => {
        seen.push(options);
        return inner.doStream(options);
      },
    });

    await abortedStream(model);
    await model.doGenerate(callOptions('apple'));

    expect(seen).toHaveLength(2);
    expect(seen[1]?.maxOutputTokens).toBe(1);
    expect(seen[1]?.abortSignal).toBeUndefined();
    expect(log.filter((line) => line.startsWith('stream:start:'))).toHaveLength(2);
  });

  it('a load that fails for a caller that has aborted starts no second load', async () => {
    // The model never loaded, so there is no engine and no flag. A clearing
    // stream here would be a second load, for nobody.
    const { model: inner, counts } = fakeMlcModel({ load: () => Promise.reject(new Error('the load failed')) });
    const model = wrapped(inner);

    const ac = new AbortController();
    const running = failure(model.doGenerate(callOptions('apple', ac.signal)));
    ac.abort();
    expect(await running).toEqual(new Error('the load failed'));
    const streaming = failure(model.doStream(callOptions('apple', ac.signal)));
    expect(await streaming).toBe(ac.signal.reason);

    expect(counts).toEqual({ generates: 1, streams: 0, loads: 1 });
  });
});

describe('a stream that fails for a caller that has aborted', () => {
  it('doStream that rejects after an abort on a loaded model clears the flag first, then rejects with its own reason', async () => {
    const { model: inner, log, counts, interrupted } = fakeMlcModel();
    const ac = new AbortController();
    const refusal = new Error('the stream did not start');
    const model = wrapped({
      ...inner,
      // The provider's stream: the clearing stream runs, any other call is
      // interrupted by its caller and then rejects.
      doStream: (options) => {
        if (promptText(options) === '.') return inner.doStream(options);
        void inner.doGenerate(callOptions('a long answer', ac.signal));
        return turn().then(() => {
          ac.abort();
          return Promise.reject(refusal);
        });
      },
    });

    const outcome = failure(model.doStream(callOptions('count', ac.signal)));
    // A call behind it waits for the turn, so it starts after the flag is clear.
    const next = model.doGenerate(callOptions('apple'));

    expect(await outcome).toBe(refusal);
    // The clearing stream had ended when the rejection reached the caller.
    expect(log).toContain('stream:end:.');
    expect(counts.streams).toBe(1);
    expect(interrupted()).toBe(false);
    expect(textOf(await next)).toBe('apple');
    expect(log.indexOf('generate:start:apple')).toBeGreaterThan(log.indexOf('stream:end:.'));
  });

  it('doStream that rejects while nobody aborted starts no clearing stream', async () => {
    const { model: inner, counts } = fakeMlcModel({ failStreams: () => true });
    const model = wrapped(inner);

    expect(await failure(model.doStream(callOptions('count')))).toEqual(new Error('the stream did not start'));
    // One stream: the call itself. No clearing stream followed it.
    expect(counts).toEqual({ generates: 0, streams: 1, loads: 0 });
  });

  /** A provider stream that sends one part and then errors, when the test says so. */
  function failingSource(broken: Error) {
    let fail: () => void = () => {};
    const stream = new ReadableStream<LanguageModelV4StreamPart>({
      start(controller) {
        controller.enqueue({ type: 'text-delta', id: 't', delta: 'par' });
        fail = () => controller.error(broken);
      },
    });
    return { stream, fail: () => fail() };
  }

  it('a source that errors after an abort ends only when the clearing step has run', async () => {
    const { model: inner, log, interrupted } = fakeMlcModel();
    const broken = new Error('the source broke');
    const source = failingSource(broken);
    const ac = new AbortController();
    const model = clearedAfterInterrupt({
      ...inner,
      doStream: (options) => (promptText(options) === '.' ? inner.doStream(options) : Promise.resolve(source)),
    });

    const { stream } = await model.doStream(callOptions('count', ac.signal));
    const reader = stream.getReader();
    // The part reaches the reader at once, before the source is over.
    expect(await reader.read()).toEqual({ done: false, value: { type: 'text-delta', id: 't', delta: 'par' } });

    // The caller aborts, the engine's flag is set, and the source errors.
    void inner.doGenerate(callOptions('a long answer', ac.signal));
    await turn();
    ac.abort();
    expect(interrupted()).toBe(true);
    source.fail();

    expect(await failure(reader.read())).toBe(broken);
    // The reader saw the error only after the clearing stream had ended.
    expect(log).toContain('stream:end:.');
    expect(interrupted()).toBe(false);
  });

  it('a source that errors while nobody aborted passes its error on, and no clearing stream runs', async () => {
    const { model: inner, counts } = fakeMlcModel();
    const broken = new Error('the source broke');
    const source = failingSource(broken);
    const model = clearedAfterInterrupt({ ...inner, doStream: () => Promise.resolve(source) });

    const { stream } = await model.doStream(callOptions('count'));
    const reader = stream.getReader();
    await reader.read();
    source.fail();

    expect(await failure(reader.read())).toBe(broken);
    expect(counts.streams).toBe(0);
  });
});

describe('a flag that could not be cleared is an error, never an empty answer', () => {
  it('when the clearing stream fails, the next call with no stream throws and the one after it answers', async () => {
    let fail = false;
    const { model: inner } = fakeMlcModel({ failStreams: () => fail });
    const model = wrapped(inner);

    const ac = new AbortController();
    const { stream } = await model.doStream(callOptions('a long answer', ac.signal));
    fail = true;
    await drain(stream, () => ac.abort());

    // The clearing stream failed, so the engine still holds the flag. The call
    // does not return the engine's empty answer: it throws, and failover moves on.
    expect(await failure(model.doGenerate(callOptions('apple')))).toBeInstanceOf(FailedFinishError);

    // That call tried to clear the flag and could not. The next one meets the flag
    // too, throws too, and clears it: this time the stream runs.
    fail = false;
    expect(await failure(model.doGenerate(callOptions('apple')))).toBeInstanceOf(FailedFinishError);
    expect(textOf(await model.doGenerate(callOptions('apple')))).toBe('apple');
  });

  it('the error carries the finish reason and the dropped result', async () => {
    const { model: inner } = fakeMlcModel({ failStreams: () => true });
    const model = wrapped(inner);

    const ac = new AbortController();
    const running = model.doGenerate(callOptions('a long answer', ac.signal));
    await turn();
    ac.abort();
    await running;

    const outcome = await failure(model.doGenerate(callOptions('apple')));
    expect(outcome).toBeInstanceOf(FailedFinishError);
    if (!(outcome instanceof FailedFinishError)) return;
    expect(outcome.finishReason).toEqual({ unified: 'other', raw: 'abort' });
    expect(outcome.result?.content).toEqual([{ type: 'text', text: '' }]);
  });
});

describe('webllm: a Worker from the caller runs one model', () => {
  // Each model instance makes its own engine object on the one Worker, and that
  // object takes the Worker's only message listener. After a second model loaded,
  // a call on the first model never ended, and every later WebLLM call waited
  // behind it (seen in Chrome, see the lane report).
  const SMALL = 'SmolLM2-360M-Instruct-q4f16_1-MLC';
  const NEXT = 'Qwen3.5-0.8B-q4f16_1-MLC';
  const fakeWorker = (): Worker => ({ postMessage: () => {}, terminate: () => {} }) as unknown as Worker;

  const gpu: AvailabilitySnapshot = {
    device: { hasGPU: true, gpuMaxBuffer: 2 ** 40, memoryGB: 64, tabBudgetMB: 65536 },
    cachedModels: new Set<ModelId>(webllmAdapter.catalog.map((e) => e.id)),
    promptApi: false,
    transformersJs: false,
  };

  /** A fresh adapter whose provider hands out the given fakes by model id. */
  function adapterWith(fakes: Readonly<Record<string, ReturnType<typeof fakeMlcModel>>>) {
    const adapter = createWebllmAdapter((suffix) => {
      const fake = fakes[suffix];
      if (fake === undefined) throw new Error(`no fake for ${suffix}`);
      return fake.model;
    }, RESOLVED_WEBLLM_PACKAGES);
    const builder = adapter.createProvider();
    return {
      adapter,
      model: (suffix: string, worker?: Worker): LanguageModelV4 =>
        builder.languageModel(suffix, { hasGPU: true, ...(worker !== undefined && { workers: { webllm: worker } }) }),
    };
  }
  const entryOf = (adapter: { catalog: readonly RegistryEntry[] }, suffix: string): RegistryEntry => {
    const found = adapter.catalog.find((e) => e.id === `webllm/${suffix}`);
    if (found === undefined) throw new Error(`no catalog entry for ${suffix}`);
    return found;
  };
  /** A fake that starts unloaded, as a real model does. */
  const unloaded = (load: () => Promise<void> = () => Promise.resolve()) => fakeMlcModel({ load });

  it('while the first model holds the Worker, every other model reads as not available', async () => {
    const { adapter, model } = adapterWith({ [SMALL]: unloaded(), [NEXT]: unloaded() });
    const worker = fakeWorker();
    const loadable = () => adapter.catalog.map((e) => [e.id, adapter.canLoadEntry(e, gpu)]);
    const available = () => adapter.catalog.map((e) => [e.id, adapter.isEntryAvailable(e, gpu)]);
    expect(loadable()).toEqual(adapter.catalog.map((e) => [e.id, true]));
    expect(available()).toEqual(adapter.catalog.map((e) => [e.id, true]));

    expect(textOf(await model(SMALL, worker).doGenerate(callOptions('apple')))).toBe('apple');

    const onlySmall = adapter.catalog.map((e) => [e.id, e.id === entryOf(adapter, SMALL).id]);
    expect(loadable()).toEqual(onlySmall);
    expect(available()).toEqual(onlySmall);
  });

  for (const path of ['doGenerate', 'doStream'] as const) {
    it(`${path}: an attempt on a second model fails at once, and its provider is not asked`, async () => {
      const first = unloaded();
      const second = unloaded();
      const { model } = adapterWith({ [SMALL]: first, [NEXT]: second });
      const worker = fakeWorker();
      await model(SMALL, worker).doGenerate(callOptions('apple'));

      const refused = await failure(model(NEXT, worker)[path](callOptions('pear')));

      expect(refused).toBeInstanceOf(LocalWorkerHeldError);
      if (!(refused instanceof LocalWorkerHeldError)) return;
      expect(refused.engine).toBe('webllm');
      expect(refused.heldBy).toBe(`webllm/${SMALL}`);
      expect(refused.model).toBe(`webllm/${NEXT}`);
      expect(refused.message).toContain(`held by model 'webllm/${SMALL}' until the page reloads`);
      expect(second.counts).toEqual({ generates: 0, streams: 0, loads: 0 });

      // The first model still answers, with its own text, and did not load again.
      expect(textOf(await model(SMALL, worker).doGenerate(callOptions('apple')))).toBe('apple');
      expect(first.counts.loads).toBe(1);
    });
  }

  it('the attempt is refused on arrival, while the call of the first model still runs', async () => {
    const first = unloaded();
    const second = unloaded();
    const { model } = adapterWith({ [SMALL]: first, [NEXT]: second });
    const worker = fakeWorker();

    const running = model(SMALL, worker).doGenerate(callOptions('a long answer'));
    await turn();
    await turn();
    expect(await failure(model(NEXT, worker).doGenerate(callOptions('pear')))).toBeInstanceOf(LocalWorkerHeldError);
    expect(first.log).not.toContain('generate:end:a long answer');

    expect(textOf(await running)).toBe('a long answer');
    expect(second.counts.loads).toBe(0);
  });

  it('two first calls at once: the model whose load starts first holds the Worker, the other loads nothing', async () => {
    const first = unloaded();
    const second = unloaded();
    const { model } = adapterWith({ [SMALL]: first, [NEXT]: second });
    const worker = fakeWorker();

    const a = model(SMALL, worker).doGenerate(callOptions('apple'));
    const b = failure(model(NEXT, worker).doGenerate(callOptions('pear')));

    expect(textOf(await a)).toBe('apple');
    expect(await b).toBeInstanceOf(LocalWorkerHeldError);
    expect(second.counts).toEqual({ generates: 0, streams: 0, loads: 0 });
  });

  it('a failed load gives the Worker back: another model can take it', async () => {
    const loadFailure = new Error('Failed to initialize WebLLM engine: no such model');
    const first = unloaded(() => Promise.reject(loadFailure));
    const second = unloaded();
    const { adapter, model } = adapterWith({ [SMALL]: first, [NEXT]: second });
    const worker = fakeWorker();

    expect(await failure(model(SMALL, worker).doGenerate(callOptions('apple')))).toBe(loadFailure);
    expect(first.counts).toEqual({ generates: 0, streams: 0, loads: 1 });
    expect(adapter.catalog.map((e) => adapter.canLoadEntry(e, gpu))).toEqual(adapter.catalog.map(() => true));

    expect(textOf(await model(NEXT, worker).doGenerate(callOptions('pear')))).toBe('pear');
    expect(adapter.canLoadEntry(entryOf(adapter, NEXT), gpu)).toBe(true);
    expect(adapter.canLoadEntry(entryOf(adapter, SMALL), gpu)).toBe(false);
    expect(await failure(model(SMALL, worker).doGenerate(callOptions('apple')))).toBeInstanceOf(LocalWorkerHeldError);
    expect(first.counts.loads).toBe(1);
  });

  it('a failed generation does not give the Worker back', async () => {
    const loaded = unloaded();
    const first = {
      ...loaded,
      model: { ...loaded.model, doGenerate: () => Promise.reject(new Error('the generation failed')) },
    };
    const second = unloaded();
    const { model } = adapterWith({ [SMALL]: first, [NEXT]: second });
    const worker = fakeWorker();

    expect(await failure(model(SMALL, worker).doGenerate(callOptions('apple')))).toEqual(
      new Error('the generation failed'),
    );
    expect(loaded.counts.loads).toBe(1);

    expect(await failure(model(NEXT, worker).doGenerate(callOptions('pear')))).toBeInstanceOf(LocalWorkerHeldError);
    expect(second.counts.loads).toBe(0);
  });

  /** A load that the test ends by hand. */
  function manualLoad() {
    let resolve: () => void = () => {};
    let reject: (reason: unknown) => void = () => {};
    const promise = new Promise<void>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { load: () => promise, resolve, reject };
  }
  const turns = async (count: number): Promise<void> => {
    for (let i = 0; i < count; i += 1) await turn();
  };
  /** What `call` has resolved with so far: `'pending'` while it has not settled. */
  const settledNow = (call: PromiseLike<unknown>): Promise<unknown> =>
    Promise.race([Promise.resolve(call), turn().then(() => 'pending')]);

  // The load step is one function for both engines (`loadFirst`), and WebLLM
  // runs it with a Worker and with none.
  for (const [setup, workerOf] of [
    ['with a Worker', fakeWorker],
    ['with no Worker', () => undefined],
  ] as const) {
    describe(`the load step, ${setup}`, () => {
      for (const path of ['doGenerate', 'doStream'] as const) {
        it(`${path}: a caller that aborts during the load is rejected at once, and no generation runs for it`, async () => {
          const load = manualLoad();
          const first = unloaded(load.load);
          const { model } = adapterWith({ [SMALL]: first, [NEXT]: unloaded() });
          const worker = workerOf();
          const caller = new AbortController();
          const reason = new Error('caller left during the load');

          const call = failure(model(SMALL, worker)[path](callOptions('a long answer for nobody', caller.signal, 25)));
          await turns(3);
          expect(first.counts).toEqual({ generates: 0, streams: 0, loads: 1 });

          caller.abort(reason);
          // The load has not ended, and the caller has its answer.
          expect(await settledNow(call)).toBe(reason);

          // The load keeps the turn: a second call on the model starts no second
          // load and no generation while the load runs.
          const again = model(SMALL, worker).doGenerate(callOptions('apple'));
          await turns(5);
          expect(first.counts).toEqual({ generates: 0, streams: 0, loads: 1 });
          expect(await settledNow(again)).toBe('pending');

          load.resolve();
          expect(textOf(await again)).toBe('apple');
          // One generation, the one of the second call. The caller that left got
          // none, and no clearing stream ran for it.
          expect(first.counts).toEqual({ generates: 1, streams: 0, loads: 1 });
          expect(first.log).toEqual(['generate:start:apple', 'generate:end:apple']);
        });

        it(`${path}: a call that aborts before the loaded model is asked never reaches it`, async () => {
          const fake = unloaded();
          const { model } = adapterWith({ [SMALL]: fake });
          const worker = workerOf();
          await model(SMALL, worker).doGenerate(callOptions('apple'));
          // One turn, so the first call has given its turn back and the next call
          // gets the turn on arrival. A call that still waits is refused by the queue.
          await turn();
          const before = { ...fake.counts };

          // The call has the turn. The abort comes before the model is asked.
          const caller = new AbortController();
          const reason = new Error('caller left');
          const call = failure(model(SMALL, worker)[path](callOptions('a long answer', caller.signal)));
          caller.abort(reason);

          expect(await call).toBe(reason);
          expect(fake.counts).toEqual(before);
          expect(fake.interrupted()).toBe(false);
          // The turn is free again.
          expect(textOf(await model(SMALL, worker).doGenerate(callOptions('pear')))).toBe('pear');
        });
      }

      it('a load that fails after its caller has left is not left unhandled, and the next call loads again', async () => {
        const load = manualLoad();
        let fail = true;
        const first = unloaded(() => (fail ? load.load() : Promise.resolve()));
        const { model } = adapterWith({ [SMALL]: first });
        const worker = workerOf();
        const caller = new AbortController();
        const reason = new Error('caller left during the load');

        const call = failure(model(SMALL, worker).doGenerate(callOptions('apple', caller.signal)));
        await turns(3);
        caller.abort(reason);
        expect(await call).toBe(reason);

        // Nobody waits for the load any more. bun fails a test in which a
        // rejection is left unhandled, so the turns after the failure are the check.
        load.reject(new Error('the load failed'));
        await turns(5);

        fail = false;
        expect(textOf(await model(SMALL, worker).doGenerate(callOptions('apple')))).toBe('apple');
        expect(first.counts).toEqual({ generates: 1, streams: 0, loads: 2 });
      });
    });
  }

  it('an owner whose caller aborts during the load keeps the Worker', async () => {
    const load = manualLoad();
    const first = unloaded(load.load);
    const second = unloaded();
    const { adapter, model } = adapterWith({ [SMALL]: first, [NEXT]: second });
    const worker = fakeWorker();
    const caller = new AbortController();
    const reason = new Error('caller left during the load');

    const call = failure(model(SMALL, worker).doGenerate(callOptions('apple', caller.signal)));
    await turns(3);
    caller.abort(reason);
    expect(await call).toBe(reason);

    // The load still runs on the Worker, so the Worker is still held.
    expect(await failure(model(NEXT, worker).doGenerate(callOptions('pear')))).toBeInstanceOf(LocalWorkerHeldError);
    expect(adapter.canLoadEntry(entryOf(adapter, SMALL), gpu)).toBe(true);
    expect(adapter.canLoadEntry(entryOf(adapter, NEXT), gpu)).toBe(false);
    // The load can still fail and give the Worker back, so the other model is not off.
    expect(adapter.isOff(entryOf(adapter, NEXT), gpu)).toBe(false);

    load.resolve();
    await turns(5);
    // And after the load: the model loaded, so it is the holder for the page.
    expect(await failure(model(NEXT, worker).doGenerate(callOptions('pear')))).toBeInstanceOf(LocalWorkerHeldError);
    expect(adapter.isOff(entryOf(adapter, NEXT), gpu)).toBe(true);
    expect(textOf(await model(SMALL, worker).doGenerate(callOptions('apple')))).toBe('apple');
    expect(first.counts.loads).toBe(1);
    expect(second.counts).toEqual({ generates: 0, streams: 0, loads: 0 });
  });

  it('a load that fails after its caller has left gives the Worker back', async () => {
    const load = manualLoad();
    const first = unloaded(load.load);
    const second = unloaded();
    const { adapter, model } = adapterWith({ [SMALL]: first, [NEXT]: second });
    const worker = fakeWorker();
    const caller = new AbortController();

    const call = failure(model(SMALL, worker).doGenerate(callOptions('apple', caller.signal)));
    await turns(3);
    caller.abort(new Error('caller left during the load'));
    await call;
    expect(adapter.canLoadEntry(entryOf(adapter, NEXT), gpu)).toBe(false);

    load.reject(new Error('the load failed'));
    await turns(5);
    expect(adapter.isOff(entryOf(adapter, NEXT), gpu)).toBe(false);

    expect(adapter.canLoadEntry(entryOf(adapter, NEXT), gpu)).toBe(true);
    expect(textOf(await model(NEXT, worker).doGenerate(callOptions('pear')))).toBe('pear');
  });

  describe('availability and a direct attempt agree, whatever Worker the router that asks has', () => {
    // `canLoadEntry` gets no Worker: it answers for the page. So the attempt
    // follows the same page rule. Once a Worker of the engine holds a model, the
    // engine runs that model only, on every Worker and with none.
    it('the holder serves and reads as loadable, every other model is refused and reads as not loadable', async () => {
      for (const name of ['no Worker', 'another Worker', 'the same Worker'] as const) {
        const first = unloaded();
        const second = unloaded();
        const { adapter, model } = adapterWith({ [SMALL]: first, [NEXT]: second });
        const held = fakeWorker();
        await model(SMALL, held).doGenerate(callOptions('apple'));
        const worker = name === 'no Worker' ? undefined : name === 'another Worker' ? fakeWorker() : held;

        const other = await failure(model(NEXT, worker).doGenerate(callOptions('pear')));
        expect([name, adapter.canLoadEntry(entryOf(adapter, NEXT), gpu)]).toEqual([name, other === null]);
        // The load of the holder succeeded, so only a page reload ends the hold.
        // The other model is off for the page. The holder is not.
        expect([name, adapter.isOff(entryOf(adapter, NEXT), gpu)]).toEqual([name, true]);
        expect([name, adapter.isOff(entryOf(adapter, SMALL), gpu)]).toEqual([name, false]);
        expect([name, other instanceof LocalWorkerHeldError]).toEqual([name, true]);
        expect(second.counts).toEqual({ generates: 0, streams: 0, loads: 0 });

        const holder = await failure(model(SMALL, worker).doGenerate(callOptions('apple')));
        expect([name, adapter.canLoadEntry(entryOf(adapter, SMALL), gpu)]).toEqual([name, holder === null]);
        expect([name, holder]).toEqual([name, null]);
      }
    });

    it('a model that loaded with no Worker is refused once a Worker of the engine holds another model', async () => {
      // The limit of the page rule, pinned: the model that loaded first on the
      // main thread loses, and it reads as not loadable too.
      const first = unloaded();
      const second = unloaded();
      const { adapter, model } = adapterWith({ [SMALL]: first, [NEXT]: second });
      expect(textOf(await model(NEXT).doGenerate(callOptions('pear')))).toBe('pear');

      expect(textOf(await model(SMALL, fakeWorker()).doGenerate(callOptions('apple')))).toBe('apple');

      expect(adapter.canLoadEntry(entryOf(adapter, NEXT), gpu)).toBe(false);
      expect(await failure(model(NEXT).doGenerate(callOptions('pear')))).toBeInstanceOf(LocalWorkerHeldError);
      expect(second.counts).toEqual({ generates: 1, streams: 0, loads: 1 });
    });

    it('a failed load of the holder frees the page: a model with no Worker loads again', async () => {
      const first = unloaded(() => Promise.reject(new Error('the load failed')));
      const second = unloaded();
      const { adapter, model } = adapterWith({ [SMALL]: first, [NEXT]: second });

      expect(await failure(model(SMALL, fakeWorker()).doGenerate(callOptions('apple')))).toEqual(
        new Error('the load failed'),
      );

      expect(adapter.canLoadEntry(entryOf(adapter, NEXT), gpu)).toBe(true);
      expect(textOf(await model(NEXT).doGenerate(callOptions('pear')))).toBe('pear');
    });

    it('the holder on a second Worker whose load fails there keeps its first Worker', async () => {
      let fail = false;
      const first = unloaded();
      const again = unloaded(() => (fail ? Promise.reject(new Error('the second load failed')) : Promise.resolve()));
      let builds = 0;
      const adapter = createWebllmAdapter((suffix) => {
        if (suffix !== SMALL) return unloaded().model;
        builds += 1;
        return builds === 1 ? first.model : again.model;
      }, RESOLVED_WEBLLM_PACKAGES);
      const builder = adapter.createProvider();
      const on = (suffix: string, worker: Worker): LanguageModelV4 =>
        builder.languageModel(suffix, { hasGPU: true, workers: { webllm: worker } });
      const held = fakeWorker();
      await on(SMALL, held).doGenerate(callOptions('apple'));

      fail = true;
      expect(await failure(on(SMALL, fakeWorker()).doGenerate(callOptions('apple')))).toEqual(
        new Error('the second load failed'),
      );

      // The first Worker still runs the holder, so the page is still held.
      expect(adapter.canLoadEntry(entryOf(adapter, NEXT), gpu)).toBe(false);
      expect(await failure(on(NEXT, held).doGenerate(callOptions('pear')))).toBeInstanceOf(LocalWorkerHeldError);
    });
  });

  it('with no Worker nothing changes: two models both load and answer, and both stay available', async () => {
    const first = unloaded();
    const second = unloaded();
    const { adapter, model } = adapterWith({ [SMALL]: first, [NEXT]: second });

    expect(textOf(await model(SMALL).doGenerate(callOptions('apple')))).toBe('apple');
    expect(textOf(await model(NEXT).doGenerate(callOptions('pear')))).toBe('pear');
    expect(textOf(await model(SMALL).doGenerate(callOptions('apple')))).toBe('apple');

    // Each model loaded once, in the load step of its own first call.
    expect(first.counts).toEqual({ generates: 2, streams: 0, loads: 1 });
    expect(second.counts).toEqual({ generates: 1, streams: 0, loads: 1 });
    expect(adapter.catalog.map((e) => adapter.canLoadEntry(e, gpu))).toEqual(adapter.catalog.map(() => true));
    expect(adapter.catalog.map((e) => adapter.isEntryAvailable(e, gpu))).toEqual(adapter.catalog.map(() => true));
  });
});

describe('webllm: a runtime older than the model library', () => {
  // Seen 2026-12-11 in an application with an @mlc-ai/web-llm below the peer
  // range: every WebLLM load failed with this message, twice per model, and
  // nothing named the version (board row ai-router-6v4).
  const RUNTIME = 'Failed to initialize WebLLM engine: Cannot find global function runtime.TVMTensorAllocWithScope';
  const SMALL = 'SmolLM2-360M-Instruct-q4f16_1-MLC';
  const NEXT = 'Qwen3.5-0.8B-q4f16_1-MLC';
  const LIB = 'https://example.test/web-llm-models/v0_2_87/Qwen3.5-0.8B-q4f16_1-ctx4k_cs1k-webgpu.wasm';
  const gpu: AvailabilitySnapshot = {
    device: { hasGPU: true, gpuMaxBuffer: 2 ** 40, memoryGB: 64, tabBudgetMB: 65536 },
    cachedModels: new Set<ModelId>(webllmAdapter.catalog.map((e) => e.id)),
    promptApi: false,
    transformersJs: false,
  };

  /** An adapter whose packages resolve, and whose provider hands out a model that fails its load with `reason`. */
  function adapterFailingWith(reason: () => Error) {
    const builds: string[] = [];
    const packages = {
      mlc: () =>
        Promise.resolve({
          prebuiltAppConfig: {
            model_list: [
              { model: 'o', model_id: SMALL, model_lib: 'https://example.test/other.wasm' },
              { model: 'm', model_id: NEXT, model_lib: LIB },
            ],
          },
          hasModelInCache: () => Promise.resolve(true),
        }),
      provider: () =>
        Promise.resolve({
          createWebLLM: () =>
            ({
              languageModel: (suffix: string) => {
                builds.push(suffix);
                return fakeMlcModel({ load: () => Promise.reject(reason()) }).model;
              },
            }) as unknown as ReturnType<WebllmProviderPackage['createWebLLM']>,
        }),
    };
    const adapter = createWebllmAdapter(undefined, packages);
    const model = (suffix: string): LanguageModelV4 => adapter.createProvider().languageModel(suffix, { hasGPU: true });
    return { adapter, model, builds };
  }

  for (const path of ['doGenerate', 'doStream'] as const) {
    it(`${path}: the load rejects with LocalEngineRuntimeError, which names the function, the library and the range`, async () => {
      const { model } = adapterFailingWith(() => new Error(RUNTIME));
      const err = await failure(model(NEXT)[path](callOptions('pear')));
      expect(err).toBeInstanceOf(LocalEngineRuntimeError);
      expect(err).toBeInstanceOf(LocalEngineUnusableError);
      expect(isLocalRefusal(err)).toBe(true);
      if (!(err instanceof LocalEngineRuntimeError)) throw err;
      expect(err.name).toBe('LocalEngineRuntimeError');
      expect(err.missing).toBe('runtime.TVMTensorAllocWithScope');
      expect(err.modelLibrary).toBe(LIB);
      expect(err.message).toBe(
        `local-first-ai: local engine 'webllm' cannot run its models, because the installed @mlc-ai/web-llm runtime has no runtime.TVMTensorAllocWithScope, which the model library ${LIB} needs. Install @mlc-ai/web-llm ${WEBLLM_RUNTIME_RANGE}, and make sure that the application has one copy of it`,
      );
      expect(err.cause).toEqual(new Error(RUNTIME));
    });
  }

  it('after it, the engine refuses every model at once, and no entry reads as loadable or available', async () => {
    const { adapter, model, builds } = adapterFailingWith(() => new Error(RUNTIME));
    const first = await failure(model(NEXT).doGenerate(callOptions('pear')));

    const second = await failure(model(SMALL).doGenerate(callOptions('apple')));
    // The same error, and the second model was not asked to load.
    expect(second).toBe(first);
    expect(builds).toEqual([NEXT]);
    expect(adapter.catalog.map((e) => adapter.canLoadEntry(e, gpu))).toEqual(adapter.catalog.map(() => false));
    expect(adapter.catalog.map((e) => adapter.isEntryAvailable(e, gpu))).toEqual(adapter.catalog.map(() => false));
    expect(adapter.isOff(adapter.catalog[0] as RegistryEntry, gpu)).toBe(true);
  });

  it('with no model library known, the message says "the model library"', async () => {
    const adapter = createWebllmAdapter(
      () => fakeMlcModel({ load: () => Promise.reject(new Error(RUNTIME)) }).model,
      RESOLVED_WEBLLM_PACKAGES,
    );
    const err = await failure(
      adapter.createProvider().languageModel(NEXT, { hasGPU: true }).doGenerate(callOptions('pear')),
    );
    if (!(err instanceof LocalEngineRuntimeError)) throw err;
    expect(err.modelLibrary).toBeUndefined();
    expect(err.message).toContain('has no runtime.TVMTensorAllocWithScope, which the model library needs.');
  });

  it('the function is found in a cause too', () => {
    expect(missingRuntimeFunction(new Error('load failed', { cause: new Error(RUNTIME) }))).toBe(
      'runtime.TVMTensorAllocWithScope',
    );
    expect(missingRuntimeFunction(new Error('out of memory'))).toBeNull();
    expect(missingRuntimeFunction('Cannot find global function runtime.X')).toBeNull();
    // Five errors deep is read; a sixth is not.
    const chain = (depth: number): Error =>
      depth === 1 ? new Error(RUNTIME) : new Error(`level ${depth}`, { cause: chain(depth - 1) });
    expect(missingRuntimeFunction(chain(5))).toBe('runtime.TVMTensorAllocWithScope');
    expect(missingRuntimeFunction(chain(6))).toBeNull();
    // A cause that points at itself ends the walk.
    const loop = new Error('the load failed');
    loop.cause = loop;
    expect(missingRuntimeFunction(loop)).toBeNull();
  });

  it('any other load failure is the error it was, and the engine stays usable', async () => {
    const { adapter, model } = adapterFailingWith(() => new Error('out of memory'));
    expect(await failure(model(NEXT).doGenerate(callOptions('pear')))).toEqual(new Error('out of memory'));
    expect(adapter.canLoadEntry(adapter.catalog[0] as RegistryEntry, gpu)).toBe(true);
  });

  it('the range in the message is the peer range of package.json', async () => {
    const pkg: { peerDependencies: Record<string, string> } = await Bun.file(
      new URL('../package.json', import.meta.url),
    ).json();
    expect(WEBLLM_RUNTIME_RANGE).toBe(pkg.peerDependencies['@mlc-ai/web-llm'] ?? '');
  });
});
