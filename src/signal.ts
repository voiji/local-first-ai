import { getPageReportError, type ReportErrorScope } from './dom-glue';

/**
 * Reactive value primitive shaped to React's useSyncExternalStore contract:
 * - get() returns the current value (used as getSnapshot).
 * - subscribe(fn) registers fn to fire ONLY on subsequent changes (not
 *   synchronously on subscribe). Returns an unsubscribe function.
 *
 * The synchronous-fire-on-subscribe behavior Svelte's store contract expects
 * is provided by the `local-first-ai/svelte` adapter, not by this primitive.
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
      // `reportListenerError` reports it.
      for (const fn of subs) {
        try {
          fn(value);
        } catch (err) {
          reportListenerError(err);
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

/** The first argument of `console.error` for a listener error. */
export const LISTENER_ERROR_MESSAGE = 'local-first-ai: a subscriber threw. The other subscribers still ran.';

/**
 * Reports an error that a listener threw, and returns. In a browser page it
 * goes to `reportError`, which fires the `error` event of the page and writes
 * the error to the console. Elsewhere it goes to `console.error`: there a
 * global `reportError` ends the process (Bun, Deno) or does not exist (Node),
 * and a subscriber that throws must not end a server. A server with a
 * `document` stub is not a browser page (`getPageReportError`).
 *
 * `scope` is `globalThis`. A test gives a plain object that looks like a page.
 */
export function reportListenerError(err: unknown, scope: ReportErrorScope = globalThis): void {
  const report = getPageReportError(scope);
  if (report.isOk()) {
    report.value(err);
    return;
  }
  console.error(LISTENER_ERROR_MESSAGE, err);
}
