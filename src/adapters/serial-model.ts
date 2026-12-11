import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4StreamPart } from '@ai-sdk/provider';
import { LocalCallStalledError, LocalEngineHeldError, LocalEnginePackageError, LocalWorkerHeldError } from '../errors';

/**
 * The package of a local engine, imported at most once for the page.
 * Made by `createEnginePackage`.
 */
export interface EnginePackage<M> {
  /**
   * The module, for a call that needs the engine. Rejects with
   * `LocalEnginePackageError` when the import failed, and from then on
   * `refused` answers `true`.
   */
  load(): Promise<M>;
  /**
   * The module, or `null` when the import failed. For a probe (is the engine
   * supported, is a model in the cache): it never rejects, and it refuses
   * nothing, so a probe alone never takes the engine out of the candidates.
   */
  peek(): Promise<M | null>;
  /**
   * Throws `LocalEnginePackageError` when the import is known to have failed.
   * Does nothing while the import has not been tried or has not settled.
   */
  assertImported(): void;
  /** True once a call was refused because the import failed. */
  refused(): boolean;
}

/**
 * The local engine packages are optional peers of this library. An adapter
 * imports its package through this, at the moment the engine is first needed,
 * so the library loads with none of them installed.
 *
 * The rules:
 *   1. `importer` runs at most once, whoever asks first and whatever the
 *      outcome. A failed import is not tried again: a package that is absent
 *      stays absent for the page.
 *   2. What is kept is a promise that never rejects, so an import that fails
 *      with nobody waiting is not an unhandled rejection.
 *   3. A failure is loud once and quiet after. The first call that needs the
 *      engine rejects with `LocalEnginePackageError`, which the router records
 *      as an attempt (and a preparation reports as its error). From that call
 *      on `refused` is true, the adapter answers `canLoadEntry` with `false`,
 *      and the engine is out of the candidates. A probe that met the failure
 *      first does not count: nobody would have seen an error.
 *
 * `importer` is a parameter so that a test can pass one that rejects. The
 * adapters pass the real `import()`.
 */
export function createEnginePackage<M>(
  engine: string,
  packageName: string,
  importer: () => Promise<M>,
): EnginePackage<M> {
  type Outcome =
    | { readonly ok: true; readonly module: M }
    | { readonly ok: false; readonly error: LocalEnginePackageError };
  let pending: Promise<Outcome> | null = null;
  let known: Outcome | null = null;
  let refused = false;

  const settle = (): Promise<Outcome> => {
    pending ??= begin(importer)
      .then(
        (module): Outcome => ({ ok: true, module }),
        (cause: unknown): Outcome => ({ ok: false, error: new LocalEnginePackageError(engine, packageName, cause) }),
      )
      .then((outcome) => {
        known = outcome;
        return outcome;
      });
    return pending;
  };

  const refuse = (error: LocalEnginePackageError): LocalEnginePackageError => {
    refused = true;
    return error;
  };

  return {
    async load() {
      const outcome = await settle();
      if (outcome.ok) return outcome.module;
      throw refuse(outcome.error);
    },
    async peek() {
      const outcome = await settle();
      return outcome.ok ? outcome.module : null;
    },
    assertImported() {
      if (known !== null && !known.ok) throw refuse(known.error);
    },
    refused: () => refused,
  };
}

/**
 * A provider model that is built when it is first asked something. `described`
 * holds what a `LanguageModelV4` must say at once, with no package loaded.
 * `build` imports the engine package and makes the provider model. It runs
 * once: every method waits for the same model. When `build` rejects, every
 * method rejects with that reason.
 */
export function lazyModel(
  described: Pick<LanguageModelV4, 'provider' | 'modelId' | 'supportedUrls'>,
  build: () => Promise<LoadableModel>,
): LoadableModel {
  let built: Promise<LoadableModel> | null = null;
  // The promise is made inside a method that awaits it, so its rejection
  // always has a handler.
  const model = (): Promise<LoadableModel> => {
    built ??= begin(build);
    return built;
  };
  return {
    specificationVersion: 'v4',
    provider: described.provider,
    modelId: described.modelId,
    supportedUrls: described.supportedUrls,
    availability: async () => (await model()).availability(),
    createSessionWithProgress: async (onDownloadProgress) =>
      (await model()).createSessionWithProgress(onDownloadProgress),
    doGenerate: async (options) => (await model()).doGenerate(options),
    doStream: async (options) => (await model()).doStream(options),
  };
}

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
  /**
   * Downloads the model and creates its session or engine. Rejects when either
   * fails. Both provider packages call `onDownloadProgress` with the fraction
   * of the download that is there, from 0 to 1. The fraction of
   * transformers.js can fall: it counts a file only from the moment the file
   * starts, so the total grows during the load.
   */
  createSessionWithProgress(onDownloadProgress?: LoadProgressListener): Promise<object>;
};

/** Hears the fractions that the load step of a provider reports. */
export type LoadProgressListener = (fraction: number) => void;

/** Who watches the load of each model that a local adapter hands out. */
const loadWatchers = new WeakMap<LanguageModelV4, Set<LoadProgressListener>>();

/**
 * Hear the download fractions of the load of `model`, as the provider reports
 * them. `model` is what a local adapter handed out. Returns the function that
 * stops the watch.
 *
 * A call cannot carry a callback: the call options of `LanguageModelV4` have no
 * place for one. And an adapter hands out one instance per model, built once,
 * so a callback given when the model is built reaches the first caller only.
 * So the watch is by model. Whichever call starts the load, every watcher of
 * the model hears its fractions.
 */
export function watchLoadProgress(model: LanguageModelV4, listener: LoadProgressListener): () => void {
  const watchers = loadWatchers.get(model) ?? new Set<LoadProgressListener>();
  loadWatchers.set(model, watchers);
  watchers.add(listener);
  return () => {
    watchers.delete(listener);
  };
}

/** The queue of each model that `loadFirst` handed out. */
const engineQueues = new WeakMap<LanguageModelV4, CallQueue>();

/**
 * Tell the watchers of `model` a fraction. An adapter passes this to
 * `loadFirst` as the progress callback of the model that it hands out. The
 * fraction also counts as a sign of life of the engine of the model
 * (`engineCallsOf`).
 */
export function reportLoadProgress(model: LanguageModelV4, fraction: number): void {
  // A fraction is a sign of life of the engine, whoever watches the load.
  engineQueues.get(model)?.alive({ kind: 'progress' });
  const watchers = loadWatchers.get(model);
  if (watchers === undefined) return;
  for (const listener of [...watchers]) listener(fraction);
}

/** What differs between the engines in the load step of `loadFirst`. */
export interface LoadRules {
  /**
   * Throws when the model cannot run in this page (its engine is unusable, or its
   * Worker is held by another model). Called on arrival, and again in the turn.
   */
  refuse(): void;
  /** Called right before a load starts. Throws as `refuse` does. */
  claim(): void;
  /** Called when the load step resolved, also after its caller has left. */
  loaded(): void;
  /**
   * Called with the reason when the load step itself rejected. Never called for
   * an abort of the caller: the load takes no signal, so it cannot fail BECAUSE
   * the caller left.
   */
  loadFailed(reason: unknown): void;
  /**
   * A clearer error for a failed load, called after `loadFailed`. The load
   * rejects with it, or with its own reason when `explain` is absent or
   * returns `null`. An adapter sets it for a failure that it knows.
   */
  readonly explain?: (reason: unknown) => Error | null;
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
 *      left, and the call rejects with the load's reason. A load that resolves
 *      calls `rules.loaded`, also after its caller has left.
 *   7. While the queue is held by a call that a stall limit gave up on
 *      (`CallQueue.stalled`), a call rejects on arrival with a
 *      `LocalEngineHeldError` that carries that stall. It does not wait behind
 *      a call that may never end. The exception is a call that the router lets
 *      wait, because no other model can serve it (`EngineCalls.waitBehindHold`).
 *
 * The model that this returns reports the signs of life of its engine and the
 * phase of each call (`engineCallsOf`). The router reads them for its stall
 * limit and its speed floor. This function holds no clock.
 *
 * Two promises per call, on purpose. The queued one holds the turn until the
 * load and the provider call are over. The returned one is the caller's: it
 * follows the queued one, except that an abort during the load rejects it at
 * once. After that the queued promise still rejects, when the load ends, with
 * the abort reason or the load failure. The race has handled it, so it is not an
 * unhandled rejection.
 *
 * `onProgress` goes to the load step of the provider unchanged. It hears the
 * download fractions of every load that this model starts.
 */
export function loadFirst(
  inner: LoadableModel,
  calls: LanguageModelV4,
  queue: CallQueue,
  rules: LoadRules,
  onProgress?: LoadProgressListener,
  opts: { readonly generateOn?: EngineCalls['generateOn'] } = {},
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
      await inner.createSessionWithProgress(onProgress);
    } catch (err) {
      rules.loadFailed(err);
      throw rules.explain?.(err) ?? err;
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
    rules.loaded();
    queue.alive({ kind: 'loaded' });
    signal?.throwIfAborted();
  };

  const run = <T>(
    options: LanguageModelV4CallOptions,
    start: (model: LanguageModelV4, options: LanguageModelV4CallOptions) => PromiseLike<T>,
  ): Promise<T> => {
    // Rule 7. The engine is held by a call that a stall limit gave up on. A
    // call that the router lets wait (`EngineCalls.waitBehindHold`) goes into
    // the queue all the same.
    const held = queue.stalled();
    const waits = options.abortSignal !== undefined && holdWaiters.has(options.abortSignal);
    if (held !== null && !waits) throw new LocalEngineHeldError(held);
    rules.refuse();
    let leave: (reason: unknown) => void = () => {};
    const left = new Promise<never>((_resolve, reject) => {
      leave = reject;
    });
    // The phase is kept under the signal the caller gave: it is the one thing
    // that the caller and this call both hold (see `EngineCalls.phaseOf`).
    const own = options.abortSignal;
    const phase = (now: CallPhase): void => {
      if (own !== undefined) callPhases.set(own, now);
    };
    phase('queue');
    const queued = serialModel(
      withCalls(calls, {
        doGenerate: async (o) => {
          phase('load');
          let counted = false;
          try {
            await loaded(o.abortSignal, leave);
            phase('generation');
            // The provider's `doGenerate` shows no token until it ends.
            opaqueRuns.set(queue, (opaqueRuns.get(queue) ?? 0) + 1);
            counted = true;
            queue.alive({ kind: 'generating' });
            return await calls.doGenerate(o);
          } finally {
            if (counted) opaqueRuns.set(queue, (opaqueRuns.get(queue) ?? 1) - 1);
            phase('over');
            queue.alive({ kind: 'end' });
          }
        },
        doStream: async (o) => {
          phase('load');
          const over = (): void => {
            phase('over');
            queue.alive({ kind: 'end' });
          };
          try {
            await loaded(o.abortSignal, leave);
            phase('generation');
            const result = await calls.doStream(o);
            return { ...result, stream: tapped(result.stream, (part) => queue.alive({ kind: 'part', part }), over) };
          } catch (reason) {
            over();
            throw reason;
          }
        },
      }),
      queue,
    );
    return Promise.race([start(queued, options), left]);
  };

  const model = withCalls(calls, {
    doGenerate: async (options) => run(options, (queued, o) => queued.doGenerate(o)),
    doStream: async (options) => run(options, (queued, o) => queued.doStream(o)),
  });
  engineQueues.set(model, queue);
  engineCalls.set(model, {
    onAlive: queue.onAlive,
    phaseOf: (signal) => callPhases.get(signal),
    stalled: queue.stalled,
    waitBehindHold: (signal) => {
      holdWaiters.add(signal);
    },
    generateOn: opts.generateOn ?? 'stream',
    opaque: () => (opaqueRuns.get(queue) ?? 0) > 0,
    queue,
  });
  return model;
}

/** Where one call on a model of `loadFirst` is. `'over'` from the end of its provider call on. */
export type CallPhase = 'queue' | 'load' | 'generation' | 'over';

/**
 * A sign of life of an engine: something that only a working engine does.
 * `'turn'` is the grant of the queue turn to a call. `'progress'` is a fraction
 * that the load step reported. `'loaded'` is the end of a load. `'part'` is a
 * part that the provider stream of the running call produced. `'generating'`
 * is the start of a generation on the provider's `doGenerate`, which gives no
 * other sign until it ends. `'end'` is the end of the provider call that had
 * the turn.
 */
export type EngineSign =
  | { readonly kind: 'turn' | 'progress' | 'loaded' | 'generating' | 'end' }
  | { readonly kind: 'part'; readonly part: LanguageModelV4StreamPart };

/** What the router can ask about a model that `loadFirst` handed out. See `engineCallsOf`. */
export interface EngineCalls {
  /**
   * Hear every sign of life of the engine of the model, from every call on
   * every model of that engine. A call that waits for its turn hears the signs
   * of the call that runs. Returns the function that stops the watch.
   */
  onAlive(listener: (sign: EngineSign) => void): () => void;
  /** Where the call that was given this `abortSignal` is. `undefined` for a signal that no call brought. */
  phaseOf(signal: AbortSignal): CallPhase | undefined;
  /** The stall that left the engine with an abandoned call, or `null`. See `CallQueue.stalled`. */
  stalled(): LocalCallStalledError | null;
  /**
   * The call that brings this `abortSignal` is not refused at a held engine.
   * It waits for its turn behind the call that was left. The router says this
   * for a call that no other candidate can serve.
   */
  waitBehindHold(signal: AbortSignal): void;
  /**
   * Where a `doGenerate` of the router runs on this model. `'stream'`: on
   * `doStream`, where each token is visible. `'provider'`: on the provider's
   * own `doGenerate`, for an engine whose stream gives a poorer result. The
   * stream of the WebLLM provider drops the usage and the finish reason.
   */
  readonly generateOn: 'stream' | 'provider';
  /**
   * True while a generation runs on the provider's `doGenerate` on this
   * engine. It shows no token, so a silent engine says nothing in that time.
   */
  opaque(): boolean;
  /**
   * The queue of the engine: one object for every model of that engine. A fact
   * about the engine and not about one model is kept by this key. The start of
   * the generation that shows no token is one.
   */
  readonly queue: object;
}

/** How many generations run on the provider's `doGenerate`, per engine queue. */
const opaqueRuns = new WeakMap<CallQueue, number>();
const callPhases = new WeakMap<AbortSignal, CallPhase>();
const holdWaiters = new WeakSet<AbortSignal>();
const engineCalls = new WeakMap<LanguageModelV4, EngineCalls>();

/**
 * The calls of the engine behind `model`, when `model` is what `loadFirst`
 * handed out. `undefined` for every other model: a cloud model, the Prompt API
 * model, a model of a test.
 *
 * It is by model for the reason `watchLoadProgress` is: the call options of
 * `LanguageModelV4` have no place for a callback, and the configuration of a
 * router does not reach an adapter. So the router keeps the clock, and asks
 * here what the engine did.
 */
export function engineCallsOf(model: LanguageModelV4): EngineCalls | undefined {
  return engineCalls.get(model);
}

/**
 * `source`, with `onPart` called for each part at the moment the provider
 * produced it, and `onEnd` called once when the source has ended or failed.
 * `untilEnd` reads this stream as fast as the provider produces, so the
 * moments are those of the engine and not those of a consumer.
 */
function tapped<T>(source: ReadableStream<T>, onPart: (part: T) => void, onEnd: () => void): ReadableStream<T> {
  const reader = source.getReader();
  return new ReadableStream<T>({
    async pull(controller) {
      try {
        const next = await reader.read();
        if (next.done) {
          onEnd();
          controller.close();
          return;
        }
        onPart(next.value);
        controller.enqueue(next.value);
      } catch (reason) {
        onEnd();
        controller.error(reason);
      }
    },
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
  /** Tell every listener of `onAlive` a sign of life. The queue tells `'turn'` itself. */
  alive(sign: EngineSign): void;
  /** Hear every sign of life told to this queue. Returns the function that stops the watch. */
  onAlive(listener: (sign: EngineSign) => void): () => void;
  /**
   * The stall that left the turn with an abandoned call, or `null`.
   *
   * A stall limit cannot stop an engine. It aborts the signal of its call with a
   * `LocalCallStalledError` as the reason and stops waiting. When that call has
   * the turn, or waits behind the call that has it, the queue keeps the error
   * here. The turn stays with the call that runs, so no later call meets the
   * engine while the old call is in it, and a late answer has no other call to
   * reach. When the call that has the turn ends, the turn is released and this
   * answers `null` again.
   */
  stalled(): LocalCallStalledError | null;
}

/**
 * A queue of its own. Give one queue to every model that shares a stop state, so
 * that their calls run one at a time across all of them.
 */
export function createCallQueue(): CallQueue {
  let busy = false;
  const waiting: Array<() => void> = [];
  const listeners = new Set<(sign: EngineSign) => void>();
  let stall: LocalCallStalledError | null = null;

  const alive = (sign: EngineSign): void => {
    for (const listener of Array.from(listeners)) listener(sign);
  };

  /** Keeps the reason when it is a stall. Only called while a call has the turn. */
  const noteStall = (reason: unknown): void => {
    if (reason instanceof LocalCallStalledError) stall = reason;
  };

  const grant = (signal: AbortSignal | undefined, run: (release: Release) => void): void => {
    let released = false;
    const onAbort = (): void => noteStall(signal?.reason);
    signal?.addEventListener('abort', onAbort, { once: true });
    alive({ kind: 'turn' });
    run(() => {
      if (released) return;
      released = true;
      signal?.removeEventListener('abort', onAbort);
      // The call that held the turn is over, so the engine is free again.
      stall = null;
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
        grant(signal, run);
        return;
      }
      // A waiter that aborts leaves the list. It held no turn, so nothing is
      // released: the call behind it still waits for the call that runs. A
      // waiter that leaves because of a stall says that the call that runs
      // was silent for the whole limit.
      const onAbort = (): void => {
        waiting.splice(waiting.indexOf(start), 1);
        noteStall(signal?.reason);
        refuse(signal?.reason);
      };
      const start = (): void => {
        signal?.removeEventListener('abort', onAbort);
        grant(signal, run);
      };
      waiting.push(start);
      signal?.addEventListener('abort', onAbort, { once: true });
    },
    alive,
    onAlive(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    stalled: () => stall,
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
 * A model as a tenant of a Worker. `id` is its catalog id, which the error names.
 * `key` tells two loads apart: two builds of one model are two loads, so an
 * adapter that loads per device puts the device in the key.
 */
export interface WorkerTenant {
  readonly key: string;
  readonly id: string;
}

/** Which model holds the Workers of one engine. Made by `createWorkerOwners`. */
export interface WorkerOwners {
  /**
   * Throws `LocalWorkerHeldError` when a Worker of the engine is held by another
   * tenant. Does nothing when no Worker is held or `tenant` is the holder.
   */
  assertFree(tenant: WorkerTenant): void;
  /**
   * `assertFree`, and then `tenant` holds `worker`. Call it when a load starts.
   * With no Worker (`undefined`) it holds nothing.
   */
  claim(worker: Worker | undefined, tenant: WorkerTenant): void;
  /**
   * `tenant` no longer holds `worker`. For a load that failed. Does nothing
   * after `keep`.
   */
  release(worker: Worker | undefined, tenant: WorkerTenant): void;
  /**
   * The load of `tenant` on `worker` is over, and the hold stays for the page:
   * `release` no longer ends it. For a load that succeeded, and for an engine
   * that never gives a Worker back. Does nothing when `tenant` is not the
   * holder or there is no Worker.
   */
  keep(worker: Worker | undefined, tenant: WorkerTenant): void;
  /**
   * True when a Worker of the engine is held and the tenant with this `key` is
   * not the holder. It is the same rule as `assertFree`, as an answer: the
   * availability check reads it, so availability and an attempt cannot disagree.
   */
  blocks(key: string): boolean;
  /**
   * `blocks`, and only a page reload ends it (`keep`). False while the load of
   * the holder still runs: that load can fail and give the Worker back.
   */
  blocksForGood(key: string): boolean;
}

/**
 * One Worker runs ONE model, for the life of the page. And an engine with a held
 * Worker runs that model only.
 *
 * A caller can give one Worker per local engine, and the adapter gives it to
 * every model of that engine. Both provider packages break when a second model
 * loads on it. WebLLM: the second model's engine replaces the Worker's only
 * message listener, a later call on the first model never ends, and every later
 * call waits behind it in the engine's queue. transformers.js: the worker handler
 * holds one model, and a call on the first model returns the second model's text
 * with no error. Both were seen in Chrome (`docs/lanes/load-fallback.md`).
 *
 * So the first model whose load STARTS on a Worker is the holder. Any other model
 * of the engine is refused with `LocalWorkerHeldError` before its provider is
 * touched. Only `release` ends a hold, and an adapter calls it only when the
 * holder's own load failed and the engine can still be used. Once the load of
 * the holder succeeded (`keep`), nothing ends the hold but a page reload, and
 * every other model of the engine is refused for the page (`blocksForGood`).
 * transformers.js never calls `release`, so each of its holds lasts until the
 * page reloads.
 *
 * The rule is for the PAGE, not for one Worker. Availability is asked per entry
 * with no Worker (`canLoadEntry` gets the entry and the availability snapshot),
 * so `blocks` cannot know which Worker the router that asks has. An attempt
 * follows the same rule, so that the two agree. The limit this accepts: on a page
 * with two routers, a router with no Worker or with a second Worker cannot run
 * another model of the engine once the first router's Worker holds one, though
 * the engine could load it there. That includes a model that had loaded with no
 * Worker before the hold began.
 *
 * The holder can load on a second Worker or with no Worker: that is the same
 * model. While nothing is held, nothing is refused.
 */
export function createWorkerOwners(engine: string): WorkerOwners {
  /** The holder and every Worker it holds. Both empty, or both set. */
  let holder: WorkerTenant | null = null;
  const held = new Set<Worker>();
  /** True once the hold lasts for the page (`keep`). Then `holder` is never null again. */
  let kept = false;

  const assertFree = (tenant: WorkerTenant): void => {
    if (holder !== null && holder.key !== tenant.key) {
      throw new LocalWorkerHeldError(engine, holder.id, tenant.id);
    }
  };
  const blocks = (key: string): boolean => holder !== null && holder.key !== key;

  return {
    assertFree,
    claim(worker, tenant) {
      assertFree(tenant);
      if (worker === undefined) return;
      holder = tenant;
      held.add(worker);
    },
    release(worker, tenant) {
      if (kept || worker === undefined || holder?.key !== tenant.key) return;
      held.delete(worker);
      if (held.size === 0) holder = null;
    },
    keep(worker, tenant) {
      if (worker !== undefined && holder?.key === tenant.key) kept = true;
    },
    blocks,
    blocksForGood: (key) => kept && blocks(key),
  };
}
