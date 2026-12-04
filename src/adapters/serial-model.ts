import type { LanguageModelV4 } from '@ai-sdk/provider';

/**
 * Calls on one shared local model run one at a time.
 *
 * A local adapter hands out ONE model instance per model. Both providers keep one
 * stop state per instance (transformers.js: one stopping criteria object; MLC: one
 * interrupt flag for the engine), and neither queues whole calls. So on a shared
 * instance an abort of one call cut ANOTHER call short, with a normal finish and
 * no error (seen in Chrome; numbers in `docs/lanes/load-fallback.md`). With one
 * call at a time, an abort can only reach the call it belongs to.
 *
 * The rules:
 *   1. `doGenerate` and `doStream` on one wrapped model run strictly one at a
 *      time, in arrival order. Two wrapped models do not block each other.
 *   2. A stream holds its turn until the PROVIDER's stream ends, errors, or the
 *      consumer cancels it. Not until `doStream` returns: the provider generates
 *      while the stream is open.
 *   3. A call whose signal is aborted on arrival, or aborts while the call waits,
 *      rejects with the signal's reason and never reaches the provider. So its
 *      abort cannot touch the call that runs.
 *   4. An abort of the running call is the provider's business, as before: the
 *      options, signal included, go to it unchanged.
 */
export function serialModel(inner: LanguageModelV4): LanguageModelV4 {
  const turns = createTurns();
  return withCalls(inner, {
    doGenerate: (options) =>
      new Promise((resolve, reject) => {
        turns.take(
          options.abortSignal,
          (release) => {
            begin(() => inner.doGenerate(options))
              .then(resolve, reject)
              .finally(release);
          },
          reject,
        );
      }),
    doStream: (options) =>
      new Promise((resolve, reject) => {
        turns.take(
          options.abortSignal,
          (release) => {
            begin(() => inner.doStream(options)).then(
              (result) => resolve({ ...result, stream: untilEnd(result.stream, release) }),
              (reason: unknown) => {
                release();
                reject(reason);
              },
            );
          },
          reject,
        );
      }),
  });
}

/**
 * `inner` with its two call methods replaced. `LanguageModelV4` has six members:
 * the four that describe the model are read from `inner`, so a wrapper cannot
 * drift from the model it wraps.
 */
export function withCalls(
  inner: LanguageModelV4,
  calls: Pick<LanguageModelV4, 'doGenerate' | 'doStream'>,
): LanguageModelV4 {
  return {
    specificationVersion: inner.specificationVersion,
    provider: inner.provider,
    modelId: inner.modelId,
    supportedUrls: inner.supportedUrls,
    doGenerate: calls.doGenerate,
    doStream: calls.doStream,
  };
}

type Release = () => void;

interface Turns {
  /**
   * Ask for the turn. `run` is called, synchronously at the moment the turn is
   * free, with a `release` that gives the turn to the next waiter. A second call
   * of `release` does nothing. `refuse` is called instead, with the signal's
   * reason, if the signal is aborted now or aborts before the turn comes. Exactly
   * one of the two is called, once.
   */
  take(signal: AbortSignal | undefined, run: (release: Release) => void, refuse: (reason: unknown) => void): void;
}

function createTurns(): Turns {
  let busy = false;
  const waiting: Array<() => void> = [];

  const grant = (run: (release: Release) => void): void => {
    let released = false;
    run(() => {
      if (released) return;
      released = true;
      const next = waiting.shift();
      if (next === undefined) busy = false;
      else next();
    });
  };

  return {
    take(signal, run, refuse) {
      if (signal?.aborted === true) {
        refuse(signal.reason);
        return;
      }
      if (!busy) {
        busy = true;
        grant(run);
        return;
      }
      // A waiter that aborts leaves the list. It held no turn, so nothing is
      // released: the call behind it still waits for the call that runs.
      const onAbort = (): void => {
        waiting.splice(waiting.indexOf(start), 1);
        refuse(signal?.reason);
      };
      const start = (): void => {
        signal?.removeEventListener('abort', onAbort);
        grant(run);
      };
      waiting.push(start);
      signal?.addEventListener('abort', onAbort, { once: true });
    },
  };
}

/**
 * Start a provider call in this same step, so no abort can arrive between the
 * grant of the turn and the provider seeing the call. A provider that throws
 * instead of rejecting gives a rejected promise.
 */
function begin<T>(call: () => PromiseLike<T>): Promise<T> {
  try {
    return Promise.resolve(call());
  } catch (reason) {
    return Promise.reject(reason);
  }
}

/**
 * The provider's stream, with the turn released when it is over.
 *
 * The source is read as fast as it produces, whether or not the consumer reads.
 * Both local providers generate inside the stream's `start`, at their own pace,
 * and never wait for a reader. So reading eagerly changes nothing for them, and
 * it means a consumer that never reads cannot hold the turn: the turn goes back
 * when the provider's stream ends, and the parts wait in this stream (at most one
 * generation's worth).
 *
 * On a consumer cancel the source is cancelled, and the turn goes back when that
 * cancel has settled, so a provider that stops its generation in `cancel` has
 * stopped before the next call starts.
 */
function untilEnd<T>(source: ReadableStream<T>, release: Release): ReadableStream<T> {
  const reader = source.getReader();
  let cancelled = false;
  const pump = async (controller: ReadableStreamDefaultController<T>): Promise<void> => {
    try {
      for (;;) {
        const next = await reader.read();
        if (cancelled) return;
        if (next.done) {
          controller.close();
          break;
        }
        controller.enqueue(next.value);
      }
    } catch (reason) {
      if (cancelled) return;
      controller.error(reason);
    }
    release();
  };
  return new ReadableStream<T>({
    start(controller) {
      // `pump` handles every failure of its own, so nothing is left to catch here.
      void pump(controller);
    },
    cancel(reason) {
      cancelled = true;
      return reader.cancel(reason).finally(release);
    },
  });
}
