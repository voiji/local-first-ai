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
 * Internal event emitter used by Control. Separate methods per event
 * keep the implementation type-safe under TS strict mode (function-
 * parameter contravariance breaks the unified `on(event, handler)`
 * overload pattern). The Control public surface (DESIGN.md§55) layers
 * the overloaded `on()` on top by dispatching to these.
 */
export interface EventEmitter {
  onUpgrade(handler: (e: UpgradeEvent) => void): () => void;
  onAttempt(handler: (e: AttemptEvent) => void): () => void;
  emitUpgrade(payload: UpgradeEvent): void;
  emitAttempt(payload: AttemptEvent): void;
}

export function createEvents(): EventEmitter {
  const upgradeSubs = new Set<(e: UpgradeEvent) => void>();
  const attemptSubs = new Set<(e: AttemptEvent) => void>();

  const fire = <T>(subs: ReadonlySet<(e: T) => void>, payload: T): void => {
    for (const handler of subs) {
      try {
        handler(payload);
      } catch {
        /* one bad handler shouldn't take down others */
      }
    }
  };

  return {
    onUpgrade(handler) {
      upgradeSubs.add(handler);
      return () => {
        upgradeSubs.delete(handler);
      };
    },
    onAttempt(handler) {
      attemptSubs.add(handler);
      return () => {
        attemptSubs.delete(handler);
      };
    },
    emitUpgrade(payload) {
      fire(upgradeSubs, payload);
    },
    emitAttempt(payload) {
      fire(attemptSubs, payload);
    },
  };
}
