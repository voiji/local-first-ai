import type { LanguageModelV4, LanguageModelV4CallOptions } from '@ai-sdk/provider';
import { LocalWorkerHeldError } from '../errors';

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
 *   1. `doGenerate` and `doStream` on one queue run strictly one at a time, in
 *      arrival order. A model wrapped with no `queue` has a queue of its own.
 *      Models that share a stop state (one engine, one Worker) must be given the
 *      same queue (`createCallQueue`). Two queues do not block each other.
 *   2. A stream holds its turn until the PROVIDER's stream ends or errors. Not
 *      until `doStream` returns: the provider generates while the stream is open.
 *      And not until the consumer cancels: see `untilEnd`.
 *   3. A call whose signal is aborted on arrival, or aborts while the call waits,
 *      rejects with the signal's reason and never reaches the provider. So its
 *      abort cannot touch the call that runs.
 *   4. An abort of the running call is the provider's business. `doGenerate`
 *      gets the options unchanged. `doStream` gets them with one change: its
 *      signal is the caller's signal combined with a signal of this wrapper, which
 *      aborts when the consumer cancels the stream.
 */
export function serialModel(inner: LanguageModelV4, queue: CallQueue = createCallQueue()): LanguageModelV4 {
  return withCalls(inner, {
    doGenerate: (options) =>
      new Promise((resolve, reject) => {
        queue.take(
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
        queue.take(
          options.abortSignal,
          (release) => {
            const cancelled = new AbortController();
            const abortSignal =
              options.abortSignal === undefined
                ? cancelled.signal
                : AbortSignal.any([options.abortSignal, cancelled.signal]);
            begin(() => inner.doStream({ ...options, abortSignal })).then(
              (result) =>
                resolve({
                  ...result,
                  stream: untilEnd(result.stream, release, (reason) => cancelled.abort(reason)),
                }),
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

/**
 * What a local adapter needs from a provider model: the `LanguageModelV4` surface
 * and the load step. The language model classes of both provider packages have both.
 */
export type LoadableModel = LanguageModelV4 & {
  /** `'available'` once the model has loaded. */
  availability(): Promise<'unavailable' | 'downloadable' | 'downloading' | 'available'>;
  /** Downloads the model and creates its session or engine. Rejects when either fails. */
  createSessionWithProgress(): Promise<object>;
};

/** What differs between the engines in the load step of `loadFirst`. */
export interface LoadRules {
  /**
   * Throws when the model cannot run in this page (its engine is unusable, or its
   * Worker is held by another model). Called on arrival, and again in the turn.
   */
  refuse(): void;
  /** Called right before a load starts. Throws as `refuse` does. */
  claim(): void;
  /**
   * Called with the reason when the load step itself rejected. Never called for
   * an abort of the caller: the load takes no signal, so it cannot fail BECAUSE
   * the caller left.
   */
  loadFailed(reason: unknown): void;
}

/**
 * `calls`, with the model loaded first. This is the ONE load step of both local
 * adapters. Each call takes one turn of `queue` for its load, if the model needs
 * one, and for the provider call after it. So two calls never start two loads.
 *
 * `inner` is the provider model: it answers `availability` and runs the load.
 * `calls` is what serves once the model has loaded: `inner` itself, or a wrapper
 * around its two call methods. The adapter runs the load step itself
 * (`createSessionWithProgress`), so that it sees a load failure AS a load
 * failure. A failure of `calls` after that is a generation failure.
 *
 * The rules:
 *   1. On arrival, `rules.refuse` runs: a call does not wait its turn to learn
 *      that its engine is gone or that its Worker is held by another model.
 *   2. In its turn the call asks the model whether it has loaded. An abort
 *      before that answer rejects with the signal's reason. No load starts and
 *      the model is not asked to generate. The provider does not look at a signal
 *      that aborted before the generation began, so without this check it
 *      generates in full for a caller that has left.
 *   3. `rules.claim` runs right before the load step: the Worker is held from
 *      the moment a load starts on it, and by no call that left before that.
 *   4. A caller that aborts during the load is answered at once, with the
 *      signal's reason. The provider cannot stop a load, so the load goes on and
 *      keeps the turn until it settles: the next call does not start a second
 *      load. The claim stays, because the load still runs.
 *   5. When the load has ended, a call whose signal is aborted rejects with the
 *      reason and never reaches `calls`. This check is outside the catch of the
 *      load, so an abort alone never reaches `rules.loadFailed`.
 *   6. A load that rejects calls `rules.loadFailed`, also after its caller has
 *      left, and the call rejects with the load's reason.
 *
 * Two promises per call, on purpose. The queued one holds the turn until the
 * load and the provider call are over. The returned one is the caller's: it
 * follows the queued one, except that an abort during the load rejects it at
 * once. After that the queued promise still rejects, when the load ends, with
 * the abort reason or the load failure. The race has handled it, so it is not an
 * unhandled rejection.
 */
export function loadFirst(
  inner: LoadableModel,
  calls: LanguageModelV4,
  queue: CallQueue,
  rules: LoadRules,
): LanguageModelV4 {
  const loaded = async (signal: AbortSignal | undefined, leave: (reason: unknown) => void): Promise<void> => {
    rules.refuse();
    const ready = (await inner.availability()) === 'available';
    rules.refuse();
    signal?.throwIfAborted();
    if (ready) return;
    const onAbort = (): void => leave(signal?.reason);
    rules.claim();
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      await inner.createSessionWithProgress();
    } catch (err) {
      rules.loadFailed(err);
      throw err;
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
    signal?.throwIfAborted();
  };

  const run = <T>(
    options: LanguageModelV4CallOptions,
    start: (model: LanguageModelV4, options: LanguageModelV4CallOptions) => PromiseLike<T>,
  ): Promise<T> => {
    rules.refuse();
    let leave: (reason: unknown) => void = () => {};
    const left = new Promise<never>((_resolve, reject) => {
      leave = reject;
    });
    const queued = serialModel(
      withCalls(calls, {
        doGenerate: async (o) => {
          await loaded(o.abortSignal, leave);
          return calls.doGenerate(o);
        },
        doStream: async (o) => {
          await loaded(o.abortSignal, leave);
          return calls.doStream(o);
        },
      }),
      queue,
    );
    return Promise.race([start(queued, options), left]);
  };

  return withCalls(calls, {
    doGenerate: async (options) => run(options, (model, o) => model.doGenerate(o)),
    doStream: async (options) => run(options, (model, o) => model.doStream(o)),
  });
}

type Release = () => void;

/** One turn at a time, in arrival order. Made by `createCallQueue`. */
export interface CallQueue {
  /**
   * Ask for the turn. `run` is called, synchronously at the moment the turn is
   * free, with a `release` that gives the turn to the next waiter. A second call
   * of `release` does nothing. `refuse` is called instead, with the signal's
   * reason, if the signal is aborted now or aborts before the turn comes. Exactly
   * one of the two is called, once.
   */
  take(signal: AbortSignal | undefined, run: (release: Release) => void, refuse: (reason: unknown) => void): void;
}

/**
 * A queue of its own. Give one queue to every model that shares a stop state, so
 * that their calls run one at a time across all of them.
 */
export function createCallQueue(): CallQueue {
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
 * The provider's stream, with the turn released when the PROVIDER's stream is over.
 *
 * The source is read as fast as it produces, whether or not the consumer reads.
 * Both local providers generate inside the stream's `start`, at their own pace,
 * and never wait for a reader. So reading eagerly changes nothing for them, and
 * it means a consumer that never reads cannot hold the turn: the turn goes back
 * when the provider's stream ends, and the parts wait in this stream (at most one
 * generation's worth).
 *
 * A consumer cancel does not end the turn. Neither provider's stream has a
 * `cancel` handler: a cancel of the source settles at once and the generation
 * goes on. So on a cancel the source is NOT cancelled. `stop` aborts the signal
 * the provider was given, and the source is read to its end with every part
 * dropped (the consumer said it wants none). The turn goes back when the source
 * ends or its read rejects, which is when the generation has stopped. A provider
 * that does not answer the abort keeps the turn until its generation is done.
 * The consumer's `cancel()` settles at once: it does not wait for that.
 *
 * A cancel after the source has ended aborts nothing: the turn has gone to
 * another call by then.
 */
function untilEnd<T>(source: ReadableStream<T>, release: Release, stop: (reason: unknown) => void): ReadableStream<T> {
  const reader = source.getReader();
  let cancelled = false;
  let ended = false;
  const pump = async (controller: ReadableStreamDefaultController<T>): Promise<void> => {
    try {
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        if (!cancelled) controller.enqueue(next.value);
      }
      ended = true;
      if (!cancelled) controller.close();
    } catch (reason) {
      ended = true;
      if (!cancelled) controller.error(reason);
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
      if (!ended) stop(reason);
    },
  });
}

/**
 * A model as a tenant of a Worker. `id` is its catalog id, which availability and
 * the error name. `key` tells two loads apart: two builds of one model are two
 * loads, so an adapter that loads per device puts the device in the key.
 */
export interface WorkerTenant {
  readonly key: string;
  readonly id: string;
}

/** Which model holds each Worker of one engine. Made by `createWorkerOwners`. */
export interface WorkerOwners {
  /**
   * Throws `LocalWorkerHeldError` when `worker` is held by another tenant. Does
   * nothing when it is free, held by `tenant`, or `undefined`.
   */
  assertFree(worker: Worker | undefined, tenant: WorkerTenant): void;
  /** `assertFree`, and then `tenant` holds `worker`. Call it when a load starts. */
  claim(worker: Worker | undefined, tenant: WorkerTenant): void;
  /** `worker` is free again, if `tenant` holds it. For a load that failed. */
  release(worker: Worker | undefined, tenant: WorkerTenant): void;
  /**
   * True when at least one Worker of the engine is held and no Worker is held by
   * the model `id`. Such a model reads as not available: it can load on no Worker
   * that is in use.
   */
  blocks(id: string): boolean;
}

/**
 * One Worker runs ONE model, for the life of the page.
 *
 * A caller can give one Worker per local engine, and the adapter gives it to
 * every model of that engine. Both provider packages break when a second model
 * loads on it. WebLLM: the second model's engine replaces the Worker's only
 * message listener, a later call on the first model never ends, and every later
 * call waits behind it in the engine's queue. transformers.js: the worker handler
 * holds one model, and a call on the first model returns the second model's text
 * with no error. Both were seen in Chrome (`docs/lanes/load-fallback.md`).
 *
 * So the first model whose load STARTS on a Worker holds it. Any other model that
 * is asked to run on that Worker is refused with `LocalWorkerHeldError` before
 * its provider is touched. Nothing ends a hold but `release`, which an adapter
 * calls only when the holder's own load failed and the engine can still be used.
 *
 * With no Worker (`undefined`) nothing is held and nothing is refused.
 *
 * `blocks` cannot see which Worker a router has: availability is asked per entry,
 * with no Worker. It answers for the page. Two routers that give two Workers to
 * one engine each see the other's holder as available, and the attempt on it is
 * then refused. A router with no Worker on a page where another router's Worker
 * is held sees the other models as not available, though it could load them.
 */
export function createWorkerOwners(engine: string): WorkerOwners {
  const holders = new Map<Worker, WorkerTenant>();

  const assertFree = (worker: Worker | undefined, tenant: WorkerTenant): void => {
    if (worker === undefined) return;
    const holder = holders.get(worker);
    if (holder !== undefined && holder.key !== tenant.key) {
      throw new LocalWorkerHeldError(engine, holder.id, tenant.id);
    }
  };

  return {
    assertFree,
    claim(worker, tenant) {
      assertFree(worker, tenant);
      if (worker !== undefined) holders.set(worker, tenant);
    },
    release(worker, tenant) {
      if (worker !== undefined && holders.get(worker)?.key === tenant.key) holders.delete(worker);
    },
    blocks(id) {
      if (holders.size === 0) return false;
      for (const holder of holders.values()) if (holder.id === id) return false;
      return true;
    },
  };
}
