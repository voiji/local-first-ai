import type { Signal } from '../signal';

/**
 * Adapt a Signal to Svelte's store contract: subscribe fires synchronously
 * with the current value, then on every subsequent change.
 */
export function svelteStore<T>(signal: Signal<T>): { subscribe(run: (v: T) => void): () => void } {
  return {
    subscribe(run: (v: T) => void) {
      run(signal.get());
      return signal.subscribe(run);
    },
  };
}
