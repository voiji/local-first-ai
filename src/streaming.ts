import type {
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4Content,
  LanguageModelV4GenerateResult,
  LanguageModelV4StreamPart,
  LanguageModelV4StreamResult,
} from '@ai-sdk/provider';
import { type EngineCalls, engineCallsOf } from './adapters/serial-model';
import {
  type AttemptRecord,
  failedFinishError,
  isAbort,
  isFailedFinish,
  type LocalCallPhase,
  LocalCallSlowError,
  LocalCallStalledError,
} from './errors';
import type { RegistryEntry } from './registry';
import {
  DEFAULT_LOCAL_STALL_MS,
  DEFAULT_MIN_LOCAL_TOKENS_PER_SECOND,
  estimateTokens,
  failedAttempt,
  LOCAL_SPEED_MIN_TOKENS,
  LOCAL_SPEED_WINDOW_MS,
  laterServes,
  memoryRefusal,
  OPAQUE_QUEUE_STALL_LIMITS,
  pickPool,
  type RouterDeps,
  routerFailure,
} from './router';

/**
 * True for a part that carries generated model output. The first such part commits
 * the stream to its candidate.
 *
 * This mirrors ai@7's `isOutputChunk`, the function that `ai/internal` exports,
 * written for V4 provider parts. There, text and reasoning deltas carry `text`.
 * Here, they carry `delta`. ai@7 stops its `timeout.firstChunkMs` timer only when
 * it sees an output chunk, so a part that is output for ai@7 must not wait in the
 * buffer. `tests/streaming.test.ts` pins the two rules together.
 *
 * A delta with an empty string is not output. Parts such as `text-start`,
 * `tool-input-start`, `custom`, `source`, `stream-start` and `response-metadata`
 * are not output.
 */
export function isCommitPart(part: LanguageModelV4StreamPart): boolean {
  switch (part.type) {
    case 'text-delta':
    case 'reasoning-delta':
    case 'tool-input-delta':
      return part.delta.length > 0;
    case 'file':
    case 'reasoning-file':
    case 'tool-call':
      return true;
    default:
      return false;
  }
}

export async function streamWithFailover(
  deps: RouterDeps,
  options: LanguageModelV4CallOptions,
): Promise<LanguageModelV4StreamResult> {
  const pool = pickPool(deps, options);
  const { candidates } = pool;
  const attempts: AttemptRecord[] = [];
  for (const [index, entry] of candidates.entries()) {
    deps.events?.emit('attempt-start', { id: entry.id });
    const canMoveOn = (after: 'slow' | 'stall'): boolean => laterServes(deps, candidates, index, after);
    const refused = memoryRefusal(deps, entry, index, options);
    const outcome: Outcome =
      refused !== undefined
        ? { kind: 'attempt', attempt: refused }
        : await tryCandidate(deps, entry, options, { by: 'stream', canMoveOn });
    if (outcome.kind === 'committed') {
      deps.events?.emitAttempt({ id: entry.id, ok: true });
      return outcome.result;
    }
    if (outcome.kind === 'aborted') {
      deps.events?.emit('attempt-aborted', { id: entry.id, reason: outcome.error });
      throw outcome.error;
    }
    deps.events?.emitAttempt({ id: entry.id, ok: false, error: outcome.attempt.error });
    attempts.push(outcome.attempt);
  }
  throw routerFailure(deps, options, attempts, pool);
}

type Outcome =
  | { kind: 'committed'; result: LanguageModelV4StreamResult }
  | { kind: 'aborted'; error: unknown }
  | { kind: 'attempt'; attempt: AttemptRecord };

/**
 * Who gets the output of an attempt. `'stream'`: the caller of `doStream`, part
 * by part. `'generate'`: the router, which hands the caller one result at the
 * end (`generateOnStream`), so nothing reaches the caller before the end.
 * `'provider-generate'`: the `doGenerate` of the provider itself
 * (`generateOnProvider`), which shows no token, so only the queue and the load
 * are watched.
 *
 * `canMoveOn` answers at the moment it is asked: a later candidate of this
 * call serves now (`laterServes`).
 */
interface Reader {
  readonly by: 'stream' | 'generate' | 'provider-generate';
  readonly canMoveOn: (after: 'slow' | 'stall') => boolean;
}

/**
 * What a stall does to the attempt, after the `call-stalled` event. This is
 * the one place of that decision.
 *
 * The owner's rule: the router moves on when another model can serve, and
 * otherwise it waits and reports.
 *
 * - `'fail'`: the attempt ends with the `LocalCallStalledError`, and the next
 *   candidate answers. Only when nothing of the attempt reached the caller
 *   (`replaceable`) and a later candidate serves now (`canMoveOn`).
 * - `'wait'`: the attempt goes on as the live call of the engine. Nothing is
 *   aborted, held or marked. The event fires again after each further limit of
 *   silence. A stream whose first token reached the caller always waits: the
 *   router does not change the model in the middle of an answer.
 */
function stallVerdict(stall: { readonly replaceable: boolean; readonly canMoveOn: boolean }): 'fail' | 'wait' {
  return stall.replaceable && stall.canMoveOn ? 'fail' : 'wait';
}

/**
 * A timer that fires this much later than it was set for did not run on time:
 * the device slept, or the browser froze the page. The time in between says
 * nothing about the engine.
 */
const LATE_TIMER_MS = 5_000;

/** The generated text in a part. The speed estimate counts its tokens (`estimateTokens`). */
function textOf(part: LanguageModelV4StreamPart): string {
  switch (part.type) {
    case 'text-delta':
    case 'reasoning-delta':
    case 'tool-input-delta':
      return part.delta;
    default:
      return '';
  }
}

async function tryCandidate(
  deps: RouterDeps,
  entry: RegistryEntry,
  options: LanguageModelV4CallOptions,
  readBy: Reader,
  /** The model of the entry, when the caller of this has built it already. */
  built?: LanguageModelV4,
): Promise<Outcome> {
  const start = deps.now();
  let watch: CallWatch = NO_WATCH;

  // The one rule for a failure before the commit. A limit of the router itself
  // (`watch.own`) is tested BEFORE the abort rule: the router ends its own wait
  // by aborting the signal that it gave the model, and that must never read as
  // an abort of the caller.
  const failed = (err: unknown): Outcome => {
    watch.end();
    const own = watch.own();
    if (own !== undefined) return makeAttempt(deps, entry, own, start);
    if (isAbort(err, options.abortSignal)) return { kind: 'aborted', error: err };
    return makeAttempt(deps, entry, err, start);
  };

  let result: LanguageModelV4StreamResult;
  try {
    const model = built ?? deps.resolveModel(entry);
    const engine = engineCallsOf(model);
    if (engine !== undefined) watch = watchEngineCall(deps, entry, engine, options, readBy);
    result = await watch.wait(model.doStream(watch.optionsFor(options)));
  } catch (err) {
    return failed(err);
  }

  const reader = result.stream.getReader();
  const buffered: LanguageModelV4StreamPart[] = [];

  while (true) {
    let chunk: Awaited<ReturnType<typeof reader.read>>;
    try {
      chunk = await watch.wait(reader.read());
    } catch (err) {
      // The watch left a stream that is still open, so the provider is told to
      // stop. A stream that failed by itself has nothing left to stop.
      if (watch.left()) stopUpstream(reader, err);
      else reader.releaseLock();
      return failed(err);
    }

    // A provider can report the caller's abort without throwing: it closes the
    // stream, or it sends an error part. Both go through the same rule as a throw.
    if (chunk.done) {
      reader.releaseLock();
      watch.end();
      // There is no error here to test by name, so only the first half of the
      // `isAbort` rule can apply: the caller's own signal is aborted.
      const signal = options.abortSignal;
      if (signal?.aborted === true) {
        return { kind: 'aborted', error: signal.reason };
      }
      return makeAttempt(deps, entry, new Error('stream ended before any content part'), start);
    }

    const part = chunk.value;

    if (part.type === 'error') {
      stopUpstream(reader, part.error);
      return failed(part.error);
    }

    // A finish part that arrives before any output chunk decides the candidate.
    if (part.type === 'finish') {
      // The caller's abort wins over any finish, as it does when the stream closes.
      const signal = options.abortSignal;
      if (signal?.aborted === true) {
        stopUpstream(reader, signal.reason);
        watch.end();
        return { kind: 'aborted', error: signal.reason };
      }
      if (isFailedFinish(part.finishReason)) {
        const failure = failedFinishError('stream', part.finishReason);
        stopUpstream(reader, failure);
        watch.end();
        return makeAttempt(deps, entry, failure, start);
      }
    }

    // A normal finish with no output chunk is a complete answer (for example only
    // `custom` parts). It is delivered, not dropped.
    if (isCommitPart(part) || part.type === 'finish') {
      watch.committed();
      const wrapped = buildCommittedStream(buffered, part, reader, watch);
      return {
        kind: 'committed',
        result: { ...result, stream: wrapped },
      };
    }

    buffered.push(part);
  }
}

/**
 * The watch of the router over one attempt on a model of a local engine
 * (`engineCallsOf`). An attempt on any other model has `NO_WATCH`, which
 * changes nothing: the model gets the caller's options and every wait is the
 * plain promise.
 *
 * A local engine cannot be stopped from outside. So the watch never waits for
 * the engine to agree: when it leaves, `wait` rejects at once, the signal that
 * the model was given aborts, and the engine side ends when it ends.
 *
 * The stall limit. The watch counts the time since the last sign of life of
 * the engine (`EngineCalls.onAlive`), and only while the router waits for the
 * model (`wait`). A consumer that does not read a committed stream is not a
 * silent engine: no wait is open then, and each wait starts the count again.
 * When the count reaches `localStallMs`, the router emits `call-stalled`, and
 * `stallVerdict` decides. If another model can serve, the watch leaves with a
 * `LocalCallStalledError`, which is also the reason of the abort, and the
 * queue of the engine reads that reason (`CallQueue.stalled`). If none can,
 * the watch keeps waiting, and the event fires again after each further
 * `localStallMs` of the same silence, with the whole silence in `silentMs`.
 *
 * A stall timer that fires late (`LATE_TIMER_MS`) says that the device slept.
 * The count then starts again from now, once. A second late timer with no sign
 * of life in between is a stall.
 *
 * A call in the queue behind a generation that shows no token
 * (`EngineCalls.opaque`) is not silent while that generation is younger than
 * `OPAQUE_QUEUE_STALL_LIMITS` stall limits. After that the stall rule applies.
 *
 * The speed floor. The watch counts the text that the engine produces for
 * this call, at the moment it produces it, so a slow reader does not make a
 * model slow. The size of a stream part is not a token: WebLLM sends about one
 * token per part, and transformers.js about one word. So the speed is an
 * estimate that does not depend on the parts: the tokens of the text after the
 * first output part (`estimateTokens`), over the time that really passed since
 * that part. It is asked `LOCAL_SPEED_WINDOW_MS` after the first output part,
 * if the engine still writes. A window with no text yet is asked again one
 * window later, and the whole time then counts, so a model that writes one
 * token every 13 seconds is measured. The first window that holds text decides,
 * once. An answer that ended sooner is not measured. After a timer that ran
 * late (the device slept), the measure starts again. It also starts again at
 * the next output part after a `call-stalled` event in the generation, and
 * after a silence as long as `localStallMs`, which stops the speed timer.
 * Below
 * `minLocalTokensPerSecond` the router emits `call-slow` and marks the model
 * slow. A `doGenerate` attempt is then left with a `LocalCallSlowError` if a
 * later candidate serves now (`laterServes`). A stream goes on, because its
 * tokens reached the caller.
 *
 * A total silence after the first output part is never measured as a speed.
 * The stall limit reports it.
 */
interface CallWatch {
  /** The options for the model: the caller's, with the signal of the watch. */
  optionsFor(options: LanguageModelV4CallOptions): LanguageModelV4CallOptions;
  /**
   * `pending`, or a rejection the moment the watch leaves: with the reason of
   * the caller's abort, or with the limit of the router that fired.
   */
  wait<T>(pending: PromiseLike<T>): Promise<T>;
  /** The limit of the router that ended the attempt, if one did. */
  own(): LocalCallStalledError | LocalCallSlowError | undefined;
  /** True once the watch has left: the caller aborted, or a limit fired. */
  left(): boolean;
  /** The parts of the attempt now go to whoever reads them (`Reader`). */
  committed(): void;
  /** The attempt is over. Stops every timer and every listener. */
  end(): void;
}

const NO_WATCH: CallWatch = {
  optionsFor: (options) => options,
  wait: (pending) => Promise.resolve(pending),
  own: () => undefined,
  left: () => false,
  committed: () => undefined,
  end: () => undefined,
};

/** The local engines that each router has made an attempt on. */
const enginesSeen = new WeakMap<RouterDeps, Set<EngineCalls>>();

/**
 * The stall that holds a local engine that this router has used, if one does
 * (`CallQueue.stalled`). While an engine is held, its models read as not
 * available, so a call can fail with no attempt on them. `RouterError` then
 * says why. An engine that only another router of the page has used is not seen.
 */
export function heldEngineOf(deps: RouterDeps): LocalCallStalledError | undefined {
  for (const engine of enginesSeen.get(deps) ?? []) {
    const stall = engine.stalled();
    if (stall !== null) return stall;
  }
  return undefined;
}

/** The timer of the router: the one that was given, or `setTimeout`. The warm-up of the built-in model uses it too. */
export function timerOf(deps: Pick<RouterDeps, 'setTimer'>): (run: () => void, ms: number) => () => void {
  if (deps.setTimer !== undefined) return deps.setTimer;
  return (run, ms) => {
    const id = setTimeout(run, ms);
    return () => clearTimeout(id);
  };
}

const NOTHING = (): void => undefined;

/**
 * When the generation that shows no token began, per engine queue
 * (`EngineCalls.queue`), so every model of one engine reads one time. The call that
 * runs it writes the time (`generateOnProvider`), and a call in the queue
 * behind it reads the time for the bound of its exemption. The value is an
 * object so that a call takes away only the time that it wrote itself.
 */
const opaqueSince = new WeakMap<object, { readonly at: number }>();

function watchEngineCall(
  deps: RouterDeps,
  entry: RegistryEntry,
  engine: EngineCalls,
  options: LanguageModelV4CallOptions,
  readBy: Reader,
): CallWatch {
  const seen = enginesSeen.get(deps) ?? new Set<EngineCalls>();
  enginesSeen.set(deps, seen);
  seen.add(engine);
  const caller = options.abortSignal;
  const ctrl = new AbortController();
  // The owner's rule on arrival: a call that no other model can serve is not
  // refused at a held engine. It waits in the queue and reports.
  if (!readBy.canMoveOn('stall')) engine.waitBehindHold(ctrl.signal);
  const setTimer = timerOf(deps);
  const stallMs = deps.config.localStallMs ?? DEFAULT_LOCAL_STALL_MS;
  let gone = false;
  let over = false;
  let own: LocalCallStalledError | LocalCallSlowError | undefined;
  /** How many waits of the router are open. */
  let waits = 0;
  let lastSign = deps.now();
  /** True from the first output part that the engine produced for this call. */
  let wroteToken = false;
  let cancelStall = NOTHING;
  /** When the stall timer that waits now is due. */
  let stallDueAt = 0;
  /** True from a late stall timer until the next sign of life. */
  let sleptOnce = false;
  /** The estimated tokens of the text after the first output part. */
  let tokens = 0;
  let firstTokenAt = 0;
  /** When the speed timer that waits now is due. */
  let speedDueAt = 0;
  let cancelSpeedCheck = NOTHING;
  /** True from the window that held text: the speed is decided once per call. */
  let speedDecided = false;
  /**
   * True if the next output part starts the speed measure again: after a
   * `call-stalled` event of this call in the generation, and after a silence
   * as long as the stall limit, which stops the speed timer.
   */
  let measureAgain = false;
  const floor = deps.config.minLocalTokensPerSecond ?? DEFAULT_MIN_LOCAL_TOKENS_PER_SECOND;
  let giveUp: (reason: unknown) => void = () => undefined;
  const gaveUp = new Promise<never>((_resolve, reject) => {
    giveUp = reject;
  });
  // A watch that leaves while nothing waits has no reader for its rejection.
  gaveUp.catch(() => undefined);

  const leave = (reason: unknown): void => {
    if (gone) return;
    gone = true;
    end();
    ctrl.abort(reason);
    giveUp(reason);
  };

  const onCallerAbort = (): void => leave(caller?.reason);

  const phaseNow = (): LocalCallPhase => {
    if (wroteToken) return 'generation';
    const phase = engine.phaseOf(ctrl.signal);
    return phase === 'queue' || phase === 'load' ? phase : 'first-token';
  };

  const armStall = (ms: number): void => {
    cancelStall();
    stallDueAt = deps.now() + ms;
    cancelStall = stallMs > 0 ? setTimer(checkStall, ms) : NOTHING;
  };

  const checkStall = (): void => {
    cancelStall = NOTHING;
    if (over || gone) return;
    // Nobody waits for the model: the count starts with the next wait.
    if (waits === 0) return;
    // The call that has the turn runs on the provider's `doGenerate`, which
    // shows no token. A wait in the queue behind it is not silence.
    // The exemption has a bound, counted from the start of that generation.
    // A generation that the router did not start has no known start: the last
    // sign of life of the engine stands in. Past the bound the call ahead is
    // taken for hung, and the stall rule applies.
    const exemptMs =
      OPAQUE_QUEUE_STALL_LIMITS * stallMs - (deps.now() - (opaqueSince.get(engine.queue)?.at ?? lastSign));
    if (exemptMs > 0 && engine.opaque() && engine.phaseOf(ctrl.signal) === 'queue') {
      armStall(Math.min(stallMs, exemptMs));
      return;
    }
    // The timer ran late: the device slept. Its silence is not the engine's.
    if (deps.now() - stallDueAt > LATE_TIMER_MS && !sleptOnce) {
      sleptOnce = true;
      lastSign = deps.now();
      armStall(stallMs);
      return;
    }
    const silentMs = deps.now() - lastSign;
    if (silentMs < stallMs) {
      armStall(stallMs - silentMs);
      return;
    }
    const phase = phaseNow();
    // The provider's own `doGenerate` shows no token, so a silent generation
    // is not a stall there. The phases only go forward: nothing is left to watch.
    if (readBy.by === 'provider-generate' && phase !== 'queue' && phase !== 'load') return;
    deps.events?.emit('call-stalled', { id: entry.id, phase, silentMs });
    // A listener of the event can abort the caller. The watch has left then
    // with the reason of the abort, and the stall must not replace it.
    if (gone) return;
    if (phase === 'generation') measureAgain = true;
    // The caller of `doStream` holds the stream after the commit. Everything
    // else can still go to another candidate.
    const replaceable = !(readBy.by === 'stream' && committed);
    if (stallVerdict({ replaceable, canMoveOn: readBy.canMoveOn('stall') }) === 'wait') {
      // The silence goes on from the same sign of life, so the next event
      // reports the whole of it.
      armStall(stallMs);
      return;
    }
    const stall = new LocalCallStalledError(entry.id, phase, silentMs);
    own = stall;
    leave(stall);
  };

  const armSpeed = (): void => {
    speedDueAt = deps.now() + LOCAL_SPEED_WINDOW_MS;
    cancelSpeedCheck = setTimer(checkSpeed, LOCAL_SPEED_WINDOW_MS);
  };

  const checkSpeed = (): void => {
    cancelSpeedCheck = NOTHING;
    if (over || gone) return;
    // The timer ran late: the device slept. The measure starts again from now.
    if (deps.now() - speedDueAt > LATE_TIMER_MS) {
      firstTokenAt = deps.now();
      tokens = 0;
      armSpeed();
      return;
    }
    // No text yet after the first output part: there is nothing to divide.
    // The next window asks again, and then the whole time counts.
    if (tokens === 0) {
      // A silence as long as the stall limit belongs to the stall rule. The
      // speed timer stops here, and the next output part starts it again.
      if (stallMs > 0 && deps.now() - lastSign >= stallMs) measureAgain = true;
      else armSpeed();
      return;
    }
    speedDecided = true;
    const tokensPerSecond = tokens / ((deps.now() - firstTokenAt) / 1000);
    if (tokensPerSecond >= floor) return;
    deps.events?.emit('call-slow', { id: entry.id, tokensPerSecond });
    deps.slow?.mark(entry.id, tokensPerSecond);
    // A listener of the event or of the mark can abort the caller. The abort wins.
    if (gone) return;
    if (readBy.by !== 'generate' || !readBy.canMoveOn('slow')) return;
    const slow = new LocalCallSlowError(entry.id, tokensPerSecond, floor);
    own = slow;
    leave(slow);
  };

  let committed = false;

  const offAlive = engine.onAlive((sign) => {
    lastSign = deps.now();
    sleptOnce = false;
    const phase = engine.phaseOf(ctrl.signal);
    // The engine has written the whole answer of this call. Whatever the
    // consumer has read of it, there is no speed left to measure.
    if (phase === 'over') {
      cancelSpeedCheck();
      cancelSpeedCheck = NOTHING;
      return;
    }
    if (sign.kind !== 'part' || phase !== 'generation' || !isCommitPart(sign.part)) return;
    if (wroteToken && !measureAgain) {
      tokens += estimateTokens(textOf(sign.part));
      return;
    }
    // The first output part, or the first one after a reported stall. The
    // silence of a stall is not a speed: the measure starts here, from zero.
    wroteToken = true;
    measureAgain = false;
    tokens = 0;
    firstTokenAt = deps.now();
    cancelSpeedCheck();
    cancelSpeedCheck = NOTHING;
    if (floor > 0 && !speedDecided) armSpeed();
  });

  const end = (): void => {
    over = true;
    cancelStall();
    cancelStall = NOTHING;
    cancelSpeedCheck();
    cancelSpeedCheck = NOTHING;
    offAlive();
    caller?.removeEventListener('abort', onCallerAbort);
  };

  if (caller?.aborted === true) onCallerAbort();
  else caller?.addEventListener('abort', onCallerAbort, { once: true });

  return {
    optionsFor: (given) => ({ ...given, abortSignal: ctrl.signal }),
    wait: async (pending) => {
      if (waits === 0 && !over && !gone) {
        lastSign = deps.now();
        armStall(stallMs);
      }
      waits++;
      try {
        return await Promise.race([pending, gaveUp]);
      } finally {
        waits--;
        if (waits === 0) {
          cancelStall();
          cancelStall = NOTHING;
        }
      }
    },
    own: () => own,
    left: () => gone,
    committed: () => {
      committed = true;
    },
    end,
  };
}

/**
 * Tells the provider to stop a stream that the router gives up on, in case the
 * provider keeps it open. Cancel FIRST, then release: a released reader cannot
 * cancel. The cancel is not awaited, because a slow or failing cancel must not
 * delay or replace the outcome. Its rejection has no reader: the outcome already
 * carries the real failure.
 */
function stopUpstream(reader: ReadableStreamDefaultReader<LanguageModelV4StreamPart>, reason: unknown): void {
  reader.cancel(reason).catch(() => undefined);
  reader.releaseLock();
}

function makeAttempt(deps: RouterDeps, entry: RegistryEntry, err: unknown, start: number): Outcome {
  return { kind: 'attempt', attempt: failedAttempt(deps, entry, err, start) };
}

function buildCommittedStream(
  buffered: readonly LanguageModelV4StreamPart[],
  current: LanguageModelV4StreamPart,
  reader: ReadableStreamDefaultReader<LanguageModelV4StreamPart>,
  watch: CallWatch,
): ReadableStream<LanguageModelV4StreamPart> {
  const replay = [...buffered, current];
  let replayIdx = 0;
  let released = false;
  const release = (): void => {
    if (released) return;
    released = true;
    reader.releaseLock();
  };

  return new ReadableStream({
    async pull(controller) {
      if (replayIdx < replay.length) {
        const item = replay[replayIdx++];
        if (item !== undefined) controller.enqueue(item);
        return;
      }
      try {
        const { value, done } = await watch.wait(reader.read());
        if (done) {
          watch.end();
          controller.close();
          release();
          return;
        }
        controller.enqueue(value);
      } catch (err) {
        watch.end();
        // The watch left a stream that is still open: the caller aborted, or a
        // limit of the router fired. The provider is told to stop, and the
        // stream ends here at once, with the limit when it was one.
        if (watch.left()) reader.cancel(err).catch(() => undefined);
        controller.error(watch.own() ?? err);
        release();
      }
    },
    // Cancel the upstream FIRST, then release. A released reader cannot cancel:
    // `reader.cancel()` rejects on it, and the provider stream keeps running.
    async cancel(reason) {
      watch.end();
      try {
        await reader.cancel(reason);
      } finally {
        release();
      }
    },
  });
}

type Generated =
  | { kind: 'generated'; result: LanguageModelV4GenerateResult }
  | { kind: 'aborted'; error: unknown }
  | { kind: 'attempt'; attempt: AttemptRecord };

/**
 * One `doGenerate` attempt on a model of a local engine, run on the stream of
 * the engine. The router reads the stream to its end and hands the caller one
 * result, so the caller sees what `doGenerate` gives: nothing before the end.
 * On the stream each token is visible, which the provider's own `doGenerate`
 * does not give. The stall limit and the speed floor need that.
 *
 * Nothing reaches the caller before the end, so any failure up to the end is a
 * failed attempt and the router goes on: an `error` part, a stream that fails
 * or closes with no `finish` part, a failed finish, a limit of the router.
 */
export async function generateOnStream(
  deps: RouterDeps,
  entry: RegistryEntry,
  model: LanguageModelV4,
  options: LanguageModelV4CallOptions,
  canMoveOn: (after: 'slow' | 'stall') => boolean,
): Promise<Generated> {
  const start = deps.now();
  const outcome = await tryCandidate(deps, entry, options, { by: 'generate', canMoveOn }, model);
  if (outcome.kind !== 'committed') return outcome;

  const parts: LanguageModelV4StreamPart[] = [];
  const reader = outcome.result.stream.getReader();
  const failed = (err: unknown): Generated => {
    // A limit of the router is not named `AbortError`, so only an abort of the
    // caller passes this test.
    if (isAbort(err, options.abortSignal)) return { kind: 'aborted', error: err };
    return { kind: 'attempt', attempt: failedAttempt(deps, entry, err, start) };
  };
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      if (next.value.type === 'error') {
        reader.cancel(next.value.error).catch(() => undefined);
        return failed(next.value.error);
      }
      parts.push(next.value);
    }
  } catch (err) {
    return failed(err);
  }

  const built = resultOfParts(outcome.result, parts);
  if (built === undefined) return failed(new Error('stream ended before a finish part'));
  // The `doGenerate` of both providers gives a text part for an empty answer too.
  const emptyText: LanguageModelV4Content = { type: 'text', text: '' };
  const result = built.content.some((part) => part.type === 'text')
    ? built
    : { ...built, content: [...built.content, emptyText] };
  if (isFailedFinish(result.finishReason)) {
    const signal = options.abortSignal;
    if (signal?.aborted === true) return { kind: 'aborted', error: signal.reason };
    return failed(failedFinishError('generation', result.finishReason, result));
  }
  return { kind: 'generated', result };
}

/**
 * One `doGenerate` attempt on a model of a local engine, on the `doGenerate`
 * of the provider itself. A call that carries tools runs here: the stream of
 * the WebLLM provider drops the text that follows a tool call, and its
 * `doGenerate` keeps it.
 *
 * Every `doGenerate` on an engine with `generateOn: 'provider'` runs here too
 * (WebLLM): the stream of that provider drops the usage and the finish reason,
 * and a result must not get worse.
 *
 * No token is visible on this path. So the speed is measured after the call
 * (`speedAfterCall`), the call is never left for being slow, and the stall
 * limit covers the queue and the load only. A caller abort still wins at
 * once. It throws what ended the wait: the limit of the router that fired, the
 * reason of the caller's abort, or the error of the provider.
 */
export async function generateOnProvider(
  deps: RouterDeps,
  entry: RegistryEntry,
  model: LanguageModelV4,
  engine: EngineCalls,
  options: LanguageModelV4CallOptions,
  canMoveOn: (after: 'slow' | 'stall') => boolean,
): Promise<LanguageModelV4GenerateResult> {
  const watch = watchEngineCall(deps, entry, engine, options, { by: 'provider-generate', canMoveOn });
  const given = watch.optionsFor(options);
  const signal = given.abortSignal;
  let generationStart: { readonly at: number } | undefined;
  const offStart = engine.onAlive((sign) => {
    if (sign.kind !== 'generating' || signal === undefined) return;
    if (engine.phaseOf(signal) !== 'generation' || generationStart !== undefined) return;
    generationStart = { at: deps.now() };
    opaqueSince.set(engine.queue, generationStart);
  });
  try {
    const result = await watch.wait(model.doGenerate(given));
    if (generationStart !== undefined) speedAfterCall(deps, entry, result, deps.now() - generationStart.at);
    return result;
  } catch (err) {
    throw watch.own() ?? err;
  } finally {
    offStart();
    // The engine gives the turn to the next call before this line runs. That
    // call can have written its own start by now, and its start stays. A call
    // that never generated wrote none, and so it takes none away.
    if (opaqueSince.get(engine.queue) === generationStart) opaqueSince.delete(engine.queue);
    watch.end();
  }
}

/**
 * The speed floor for a call that ran on the provider's `doGenerate`. No token
 * was visible during the call, so the speed is read afterward: the output
 * tokens that the engine reports in `usage`, over the time of the generation.
 * That time includes the reading of the prompt. Below the floor the router
 * emits `call-slow` and marks the model slow for later calls. The call itself
 * is never left: its answer is already here.
 *
 * Nothing is estimated. A result with no output token count is not measured.
 * The provider passes on no decode rate of the engine, so the prompt reading
 * cannot be taken out. An answer with fewer than `LOCAL_SPEED_MIN_TOKENS`
 * output tokens is therefore not measured.
 * A generation shorter than `LOCAL_SPEED_WINDOW_MS` is not measured, as on the
 * stream path.
 */
function speedAfterCall(
  deps: RouterDeps,
  entry: RegistryEntry,
  result: LanguageModelV4GenerateResult,
  generationMs: number,
): void {
  const floor = deps.config.minLocalTokensPerSecond ?? DEFAULT_MIN_LOCAL_TOKENS_PER_SECOND;
  const written = result.usage.outputTokens.total;
  if (floor <= 0 || written === undefined || generationMs < LOCAL_SPEED_WINDOW_MS) return;
  if (written < LOCAL_SPEED_MIN_TOKENS) return;
  const tokensPerSecond = written / (generationMs / 1000);
  if (tokensPerSecond >= floor) return;
  deps.events?.emit('call-slow', { id: entry.id, tokensPerSecond });
  deps.slow?.mark(entry.id, tokensPerSecond);
}

/**
 * The `doGenerate` result that the parts of a finished stream amount to, or
 * `undefined` when the stream had no `finish` part.
 *
 * Text and reasoning: one content part per block, in the order the blocks
 * began, holding the joined deltas. A tool call, a tool result, a file, a
 * source and the other whole parts: as they are, in order. The deltas of a
 * tool input are dropped, because the `tool-call` part that follows holds the
 * whole input. Warnings come from `stream-start`, the response metadata from
 * `response-metadata`, and the finish reason, the usage and the provider
 * metadata from `finish`.
 */
export function resultOfParts(
  stream: Pick<LanguageModelV4StreamResult, 'request' | 'response'>,
  parts: readonly LanguageModelV4StreamPart[],
): LanguageModelV4GenerateResult | undefined {
  const content: LanguageModelV4Content[] = [];
  const open = new Map<string, { type: 'text' | 'reasoning'; text: string }>();
  let warnings: LanguageModelV4GenerateResult['warnings'] = [];
  let metadata: NonNullable<LanguageModelV4GenerateResult['response']> = {};
  let finish: Extract<LanguageModelV4StreamPart, { type: 'finish' }> | undefined;

  const block = (type: 'text' | 'reasoning', id: string): { type: 'text' | 'reasoning'; text: string } => {
    const key = `${type}:${id}`;
    const hit = open.get(key);
    if (hit !== undefined) return hit;
    const made = { type, text: '' };
    open.set(key, made);
    content.push(made);
    return made;
  };

  for (const part of parts) {
    switch (part.type) {
      case 'text-start':
        block('text', part.id);
        break;
      case 'text-delta':
        block('text', part.id).text += part.delta;
        break;
      case 'text-end':
        open.delete(`text:${part.id}`);
        break;
      case 'reasoning-start':
        block('reasoning', part.id);
        break;
      case 'reasoning-delta':
        block('reasoning', part.id).text += part.delta;
        break;
      case 'reasoning-end':
        open.delete(`reasoning:${part.id}`);
        break;
      case 'stream-start':
        warnings = part.warnings;
        break;
      case 'response-metadata':
        metadata = {
          ...metadata,
          ...(part.id !== undefined && { id: part.id }),
          ...(part.timestamp !== undefined && { timestamp: part.timestamp }),
          ...(part.modelId !== undefined && { modelId: part.modelId }),
        };
        break;
      case 'finish':
        finish = part;
        break;
      case 'tool-input-start':
      case 'tool-input-delta':
      case 'tool-input-end':
      case 'ping':
      case 'raw':
      case 'error':
        break;
      default:
        content.push(part);
    }
  }

  if (finish === undefined) return undefined;
  const headers = stream.response?.headers;
  const response = { ...metadata, ...(headers !== undefined && { headers }) };
  return {
    content,
    finishReason: finish.finishReason,
    usage: finish.usage,
    warnings,
    ...(finish.providerMetadata !== undefined && { providerMetadata: finish.providerMetadata }),
    ...(stream.request !== undefined && { request: stream.request }),
    ...(Object.keys(response).length > 0 && { response }),
  };
}
