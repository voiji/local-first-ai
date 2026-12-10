/**
 * Records the errors that the code throws again in a later microtask
 * (`rethrowLater` in `src/signal.ts`). Bun fails a test on any uncaught error,
 * so while this records, `queueMicrotask` runs each callback inside a `try`
 * and keeps what it throws. Every callback still runs, in a later microtask.
 * Call `restore` in a `finally`.
 */
export function recordRethrown(): { readonly errors: unknown[]; restore(): void } {
  const real = globalThis.queueMicrotask;
  const errors: unknown[] = [];
  const recording = (callback: () => void): void =>
    real(() => {
      try {
        callback();
      } catch (err) {
        errors.push(err);
      }
    });
  Object.defineProperty(globalThis, 'queueMicrotask', { configurable: true, writable: true, value: recording });
  return {
    errors,
    restore: () => {
      Object.defineProperty(globalThis, 'queueMicrotask', { configurable: true, writable: true, value: real });
    },
  };
}
