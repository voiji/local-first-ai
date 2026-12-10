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
      // One listener that throws stops no other one. Its error is not lost:
      // it is thrown again in a later microtask, where the page sees it.
      for (const fn of subs) {
        try {
          fn(value);
        } catch (err) {
          rethrowLater(err);
        }
      }
    },
    subscribe(fn) {
      subs.add(fn);
      return () => {
        subs.delete(fn);
      };
    },
  };
}

/**
 * Throws `err` again in a later microtask. A browser then fires the `error`
 * event of the page and writes the error to the console, as for any uncaught
 * error. The code that caught it goes on.
 */
export function rethrowLater(err: unknown): void {
  queueMicrotask(() => {
    throw err;
  });
}
