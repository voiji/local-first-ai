import { describe, expect, it, mock } from 'bun:test';
import { createSignal } from '../src/signal';
import { svelteStore } from '../src/svelte';

describe('svelteStore', () => {
  it('fires synchronously on subscribe with current value', () => {
    const s = createSignal(42);
    const store = svelteStore(s);
    const fn = mock();
    store.subscribe(fn);
    expect(fn).toHaveBeenCalledWith(42);
  });

  it('fires on subsequent set()', () => {
    const s = createSignal(0);
    const store = svelteStore(s);
    const fn = mock();
    store.subscribe(fn);
    s.set(1);
    expect(fn).toHaveBeenCalledTimes(2);
    expect(fn).toHaveBeenLastCalledWith(1);
  });

  it('returned function unsubscribes', () => {
    const s = createSignal(0);
    const store = svelteStore(s);
    const fn = mock();
    const unsub = store.subscribe(fn);
    unsub();
    s.set(1);
    expect(fn).toHaveBeenCalledTimes(1);
  });
});
