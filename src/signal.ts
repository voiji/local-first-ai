/**
 * Reactive value primitive shaped to React's useSyncExternalStore contract:
 * - get() returns the current value (used as getSnapshot).
 * - subscribe(fn) registers fn to fire ONLY on subsequent changes (not
 *   synchronously on subscribe). Returns an unsubscribe function.
 *
 * The synchronous-fire-on-subscribe behavior Svelte's store contract expects
 * is provided by the `ai-router/svelte` adapter, not by this primitive.
 */
export interface Signal<T> {
  get(): T;
  subscribe(listener: (value: T) => void): () => void;
}

export interface WritableSignal<T> extends Signal<T> {
  set(value: T): void;
}

export interface SignalOptions<T> {
  equals?: (a: T, b: T) => boolean;
}

export function createSignal<T>(initial: T, opts?: SignalOptions<T>): WritableSignal<T> {
  let value = initial;
  const equals = opts?.equals ?? Object.is;
  const subs = new Set<(v: T) => void>();

  return {
    get: () => value,
    set(next: T) {
      if (equals(value, next)) return;
      value = next;
      for (const fn of subs) fn(value);
    },
    subscribe(fn) {
      subs.add(fn);
      return () => {
        subs.delete(fn);
      };
    },
  };
}
