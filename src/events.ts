import type { ClassifiedError, LocalCallPhase } from './errors';
import type { DropReason } from './pipeline/policy';
import { reportListenerError } from './signal';

export interface UpgradeEvent {
  readonly from: string;
  readonly to: string;
}

export interface AttemptEvent {
  readonly id: string;
  readonly ok: boolean;
  readonly error?: unknown;
}

/**
 * Fires when the router starts an attempt on a candidate, before it asks the
 * model anything. Exactly one event for the same candidate closes it:
 *
 * - `attempt` with `ok: true`, when the answer is the caller's. For a stream
 *   that is the first output part, not the end of the stream.
 * - `attempt` with `ok: false`, when the attempt failed.
 * - `attempt-aborted`, when the caller's abort ended the attempt.
 *
 * An attempt on a local model can wait for a long time in between (a queue, a
 * load), and this event is what says which model the call waits for.
 */
export interface AttemptStartEvent {
  readonly id: string;
}

/**
 * Fires when the caller's abort ends an attempt that `attempt-start` opened.
 * No `attempt` event follows for it, no health is marked and no other
 * candidate is tried. `reason` is what the call rejects with. An abort after
 * the `attempt` event of a stream (the stream was the caller's by then) fires
 * nothing.
 */
export interface AttemptAbortedEvent {
  readonly id: string;
  readonly reason: unknown;
}

/**
 * Fires when a local engine gave no sign of life for the stall limit
 * (`localStallMs`) while a call waits for it. `phase` says where the call is.
 * `silentMs` is the time since the last sign of life, in milliseconds.
 *
 * What follows depends on the other models:
 *
 * - Another model can serve, and nothing of the attempt reached the caller:
 *   the attempt fails. An `attempt` event with `ok: false` and a
 *   `LocalCallStalledError` follows, and the next candidate answers.
 * - No other model can serve, or the first token of a stream reached the
 *   caller: the call keeps waiting. This event then repeats after each further
 *   `localStallMs` of the same silence, and `silentMs` grows each time. A sign
 *   of life starts the count again. The repeats stop when the call ends or the
 *   caller aborts it.
 */
export interface CallStalledEvent {
  readonly id: string;
  readonly phase: LocalCallPhase;
  readonly silentMs: number;
}

/**
 * Fires once per call when a local model wrote fewer tokens per second than
 * the floor (`minLocalTokensPerSecond`). The model is marked slow from then on
 * (`control.slow`).
 *
 * On a stream, `tokensPerSecond` is an estimate, not a token count of the
 * engine: the estimated tokens of the text that the model wrote after its
 * first output part (`estimateTokens`, the rule is at `LOCAL_CHARS_PER_TOKEN`),
 * over the seconds that passed since that part. For a call on the provider's
 * `doGenerate` it is measured after the call: the output tokens that the
 * engine reports, over the seconds of the generation.
 */
export interface CallSlowEvent {
  readonly id: string;
  readonly tokensPerSecond: number;
}

export interface PrepErrorEvent {
  readonly id: string;
  readonly error: ClassifiedError;
  /**
   * `true` when no further prep targets remain — the rotation driver
   * has exhausted its candidate list and prep is terminal. `false`
   * when a fallback target is about to be tried.
   */
  readonly final: boolean;
}

/**
 * Fires just before a call fails, for `doGenerate` and `doStream` alike,
 * in two cases. One: the call found no candidate and policy dropped at
 * least one entry. Two: every candidate was tried and failed, and the
 * `minLocalQuality` floor held back a local model. Carries a per-entry
 * drop reason so consumers can show actionable feedback ("your
 * 33k-char prompt requires a long-context model, and none of your
 * configured providers expose one", or "the cloud is down and your
 * local model is below the floor"). A pinned call never fires it.
 */
export interface CapabilityMismatchEvent {
  /** The required capabilities inferred from the call. */
  readonly caps: {
    readonly tools: boolean;
    readonly json: boolean;
    readonly vision: boolean;
    readonly longContext: boolean;
  };
  /**
   * Catalog entry id → reason. Reasons: `'privacy'`, `'frontier'`, `'tools'`,
   * `'json'`, `'vision'`, `'longContext'`, `'localFloor'`. `'localFloor'`
   * marks a local model whose score is below `minLocalQuality` while a
   * cloud model is eligible by policy. See `src/pipeline/policy.ts` for
   * the exact semantics.
   */
  readonly droppedReasons: ReadonlyMap<string, DropReason>;
}

/**
 * Fires when prep was deferred or skipped for a reason that's
 * meaningful to the consumer's UI. Lets a "preparing…" indicator
 * stay accurate when the actual download hasn't started yet.
 *
 *   `'sequential'` — prep mode 'sequential' (default) is waiting for
 *     the first active call to settle before kicking off the
 *     download. UI should say "prep starts after this call" not
 *     "downloading".
 *   `'network'`    — connection is constrained (2g/3g/saveData),
 *     skipping prep this session entirely.
 *   `'off'`        — consumer explicitly disabled prep via
 *     `prep: 'off'`.
 *   `'memory'`     — a preparation was about to start, and its target
 *     no longer fits the memory budget that the loaded models leave
 *     (a call loaded a model after the target was chosen). The target
 *     is not loaded.
 */
export interface PrepDeferredEvent {
  readonly target: string;
  readonly reason: 'sequential' | 'network' | 'off' | 'memory';
}

/**
 * Fires once per preparation, when the load of `target` still runs after
 * `prep.budgetMs` (default 60 seconds). The preparation is not stopped and
 * nothing else changes: `control.status` stays `'preparing'`, and when the
 * load ends `upgrade` or `prep-error` follows as for a fast load. An
 * interface can say that the download takes long.
 *
 * It also fires once for the warm-up of the built-in model, when the warm-up
 * still runs after 60 seconds. `target` is the built-in row. `control.status`
 * stays `'ready'`, because the warm-up downloads nothing. The warm-up goes on,
 * and a call pinned to the built-in model stops waiting for it.
 */
export interface PrepSlowEvent {
  readonly target: string;
  /** Milliseconds since the preparation or the warm-up started. Never less than the budget or the limit. */
  readonly elapsedMs: number;
}

/**
 * Event-name → payload type. Add a key here to make the new event
 * automatically available via the unified `on(event, handler)` overload
 * with full type safety.
 */
export type EventMap = {
  upgrade: UpgradeEvent;
  attempt: AttemptEvent;
  'attempt-start': AttemptStartEvent;
  'attempt-aborted': AttemptAbortedEvent;
  'call-stalled': CallStalledEvent;
  'call-slow': CallSlowEvent;
  'prep-error': PrepErrorEvent;
  'prep-deferred': PrepDeferredEvent;
  'prep-slow': PrepSlowEvent;
  'capability-mismatch': CapabilityMismatchEvent;
};

export interface EventEmitter {
  on<E extends keyof EventMap>(event: E, handler: (e: EventMap[E]) => void): () => void;
  emit<E extends keyof EventMap>(event: E, payload: EventMap[E]): void;

  // Legacy per-event methods preserved for callers that prefer the explicit
  // form. New code should use `on(event, handler)`.
  onUpgrade(handler: (e: UpgradeEvent) => void): () => void;
  onAttempt(handler: (e: AttemptEvent) => void): () => void;
  emitUpgrade(payload: UpgradeEvent): void;
  emitAttempt(payload: AttemptEvent): void;
  emitPrepError(payload: PrepErrorEvent): void;
  emitPrepDeferred(payload: PrepDeferredEvent): void;
  emitCapabilityMismatch(payload: CapabilityMismatchEvent): void;
}

type Subs = {
  [E in keyof EventMap]: Set<(e: EventMap[E]) => void>;
};

export function createEvents(): EventEmitter {
  const subs: Subs = {
    upgrade: new Set(),
    attempt: new Set(),
    'attempt-start': new Set(),
    'attempt-aborted': new Set(),
    'call-stalled': new Set(),
    'call-slow': new Set(),
    'prep-error': new Set(),
    'prep-deferred': new Set(),
    'prep-slow': new Set(),
    'capability-mismatch': new Set(),
  };

  const fire = <E extends keyof EventMap>(set: Set<(e: EventMap[E]) => void>, payload: EventMap[E]): void => {
    for (const handler of set) {
      try {
        handler(payload);
      } catch (err) {
        // One subscriber that throws stops no other one, and its error is reported.
        reportListenerError(err);
      }
    }
  };

  return {
    on<E extends keyof EventMap>(event: E, handler: (e: EventMap[E]) => void): () => void {
      subs[event].add(handler);
      return () => {
        subs[event].delete(handler);
      };
    },
    emit<E extends keyof EventMap>(event: E, payload: EventMap[E]): void {
      fire(subs[event], payload);
    },
    onUpgrade(handler) {
      return this.on('upgrade', handler);
    },
    onAttempt(handler) {
      return this.on('attempt', handler);
    },
    emitUpgrade(payload) {
      this.emit('upgrade', payload);
    },
    emitAttempt(payload) {
      this.emit('attempt', payload);
    },
    emitPrepError(payload) {
      this.emit('prep-error', payload);
    },
    emitPrepDeferred(payload) {
      this.emit('prep-deferred', payload);
    },
    emitCapabilityMismatch(payload) {
      this.emit('capability-mismatch', payload);
    },
  };
}
