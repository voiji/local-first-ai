/**
 * Records the errors that the router reports for a listener that threw
 * (`reportListenerError` in `src/signal.ts`). Bun is a server runtime, so the
 * router writes them with `console.error`, also with a `document` stub. While this records, `console.error`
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
 * A plain object that looks like the `globalThis` of a browser page for
 * `getPageReportError`: a `document`, and a `reportError` that records its
 * errors. Give it as `scope`. Bun's own `Bun` global cannot be removed from
 * `globalThis`, so a test cannot make the real one look like a page.
 */
export function browserPageScope(): {
  readonly reported: unknown[];
  readonly receivers: unknown[];
  readonly document: object;
  reportError(this: unknown, err: unknown): void;
} {
  const reported: unknown[] = [];
  const receivers: unknown[] = [];
  return {
    reported,
    receivers,
    document: {},
    reportError(err: unknown) {
      receivers.push(this);
      reported.push(err);
    },
  };
}

/**
 * Puts a `document` stub and a recording `reportError` on the real
 * `globalThis`, as happy-dom or a test setup does on a server. Bun's own
 * `reportError` ends the process, so it is never called here. Call `restore`
 * in a `finally`.
 */
export function withDocumentStub(): { readonly reported: unknown[]; restore(): void } {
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
