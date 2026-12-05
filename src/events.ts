import type { ClassifiedError } from './errors';
import type { DropReason } from './pipeline/policy';

export interface UpgradeEvent {
  readonly from: string;
  readonly to: string;
}

export interface AttemptEvent {
  readonly id: string;
  readonly ok: boolean;
  readonly error?: unknown;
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
 */
export interface PrepDeferredEvent {
  readonly target: string;
  readonly reason: 'sequential' | 'network' | 'off';
}

/**
 * Fires once per preparation, when the load of `target` still runs after
 * `prep.budgetMs` (default 60 seconds). The preparation is not stopped and
 * nothing else changes: `control.status` stays `'preparing'`, and when the
 * load ends `upgrade` or `prep-error` follows as for a fast load. An
 * interface can say that the download takes long.
 */
export interface PrepSlowEvent {
  readonly target: string;
  /** Milliseconds since the preparation started. Never less than the budget. */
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
    'prep-error': new Set(),
    'prep-deferred': new Set(),
    'prep-slow': new Set(),
    'capability-mismatch': new Set(),
  };

  const fire = <E extends keyof EventMap>(set: Set<(e: EventMap[E]) => void>, payload: EventMap[E]): void => {
    for (const handler of set) {
      try {
        handler(payload);
      } catch {
        /* one bad subscriber shouldn't take down others */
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
