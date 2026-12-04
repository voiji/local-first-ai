/**
 * The WebLLM adapter: the interrupt flag of the MLC engine is cleared after every
 * interrupted call.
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
import { clearedAfterInterrupt } from '../src/adapters/webllm';
import { FailedFinishError } from '../src/errors';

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
