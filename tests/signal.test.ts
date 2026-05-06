import { describe, expect, it, mock } from 'bun:test';
import { createSignal } from '../src/signal';

describe('Signal', () => {
  it('subscribe does NOT fire synchronously on subscription', () => {
    const s = createSignal(0);
    const fn = mock();
    s.subscribe(fn);
    expect(fn).not.toHaveBeenCalled();
  });

  it('subscribe fires on subsequent set()', () => {
    const s = createSignal(0);
    const fn = mock();
    s.subscribe(fn);
    s.set(1);
    expect(fn).toHaveBeenCalledWith(1);
  });

  it('subscribe does not fire when set() value equals current', () => {
    const s = createSignal(5);
    const fn = mock();
    s.subscribe(fn);
    s.set(5);
    expect(fn).not.toHaveBeenCalled();
  });

  it('unsubscribe stops further notifications', () => {
    const s = createSignal(0);
    const fn = mock();
    const unsub = s.subscribe(fn);
    s.set(1);
    unsub();
    s.set(2);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('get() returns current value', () => {
    const s = createSignal('hello');
    expect(s.get()).toBe('hello');
    s.set('world');
    expect(s.get()).toBe('world');
  });

  it('respects custom equals option', () => {
    const s = createSignal({ id: 1 }, { equals: (a, b) => a.id === b.id });
    const fn = mock();
    s.subscribe(fn);
    s.set({ id: 1 });
    expect(fn).not.toHaveBeenCalled();
    s.set({ id: 2 });
    expect(fn).toHaveBeenCalledTimes(1);
  });
});
