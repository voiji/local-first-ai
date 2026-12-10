/**
 * Records the errors that the router reports for a listener that threw
 * (`reportListenerError` in `src/signal.ts`). Bun has no `document`, so the
 * router writes them with `console.error`. While this records, `console.error`
 * keeps each call's arguments and writes nothing. Call `restore` in a
 * `finally`.
 */
export function recordReported(): { readonly calls: unknown[][]; readonly errors: unknown[]; restore(): void } {
  const real = console.error;
  const calls: unknown[][] = [];
  console.error = (...args: unknown[]): void => {
    calls.push(args);
  };
  return {
    calls,
    get errors() {
      return calls.map((args) => args[1]);
    },
    restore: () => {
      console.error = real;
    },
  };
}

/**
 * Makes `globalThis` look like a browser page for `getPageReportError`: a
 * `document`, and a `reportError` that records its errors. Bun's own
 * `reportError` ends the process, so it is never called here. Call `restore`
 * in a `finally`.
 */
export function asBrowserPage(): { readonly reported: unknown[]; restore(): void } {
  const realReport = Object.getOwnPropertyDescriptor(globalThis, 'reportError');
  const reported: unknown[] = [];
  Object.defineProperty(globalThis, 'document', { configurable: true, writable: true, value: {} });
  Object.defineProperty(globalThis, 'reportError', {
    configurable: true,
    writable: true,
    value: (err: unknown) => {
      reported.push(err);
    },
  });
  return {
    reported,
    restore: () => {
      Reflect.deleteProperty(globalThis, 'document');
      if (realReport === undefined) Reflect.deleteProperty(globalThis, 'reportError');
      else Object.defineProperty(globalThis, 'reportError', realReport);
    },
  };
}
