/**
 * Hold one timer of a router that has no timer seam, and fire it by hand.
 *
 * The preparation budget of `createRouter` is a `setTimeout` of the page. A test
 * that must show what happens BEFORE and AFTER the budget cannot depend on
 * real time: under machine load the real budget can pass before the test
 * reads the state. This helper swaps the `setTimeout` and `clearTimeout`
 * globals for wrappers that capture the timers with ONE delay (a delay that
 * only the budget uses) and pass every other timer to the real functions.
 * `restore()` puts the originals back.
 */
export interface HeldBudgetTimer {
  /** Run each held timer that is still live, and drop it. Returns how many ran. */
  fire(): number;
  /** The held timers that are still live: set and not cleared. */
  pending(): number;
  restore(): void;
}

export function holdBudgetTimer(delayMs: number): HeldBudgetTimer {
  const realSet = globalThis.setTimeout;
  const realClear = globalThis.clearTimeout;
  const held = new Map<object, () => void>();

  const define = (name: 'setTimeout' | 'clearTimeout', value: unknown): void => {
    Object.defineProperty(globalThis, name, { value, writable: true, configurable: true, enumerable: true });
  };

  define('setTimeout', (run: () => void, ms?: number, ...rest: unknown[]): unknown => {
    if (ms !== delayMs) return realSet(run, ms, ...rest);
    const handle = {};
    held.set(handle, run);
    return handle;
  });
  define('clearTimeout', (handle: unknown): void => {
    if (typeof handle === 'object' && handle !== null && held.delete(handle)) return;
    Reflect.apply(realClear, globalThis, [handle]);
  });

  return {
    fire() {
      const runs = [...held.values()];
      held.clear();
      for (const run of runs) run();
      return runs.length;
    },
    pending: () => held.size,
    restore() {
      define('setTimeout', realSet);
      define('clearTimeout', realClear);
    },
  };
}
