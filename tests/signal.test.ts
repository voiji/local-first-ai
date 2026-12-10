import { describe, expect, it, mock } from 'bun:test';
import { createSignal, reportListenerError } from '../src/signal';
import { browserPageScope, recordReported, withDocumentStub } from './helpers/reported';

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
  it('a listener that throws stops no other listener, and outside a browser page its error goes to console.error', () => {
    class ListenerBug extends Error {}
    const bug = new ListenerBug('a bug in one listener');
    const reported = recordReported();
    try {
      const s = createSignal(0);
      const seen: number[] = [];
      s.subscribe(() => {
        throw bug;
      });
      s.subscribe((v) => seen.push(v));
      // Not thrown again, so a server process goes on.
      expect(() => s.set(1)).not.toThrow();
      expect(seen).toEqual([1]);
      expect(reported.calls).toEqual([['local-first-ai: a subscriber threw. The other subscribers still ran.', bug]]);
    } finally {
      reported.restore();
    }
  });

  it('in a browser page, the error of a listener goes to reportError and not to console.error', () => {
    const bug = new Error('a bug in one listener');
    const page = browserPageScope();
    const reported = recordReported();
    try {
      reportListenerError(bug, page);
      expect(page.reported).toEqual([bug]);
      expect(page.receivers).toEqual([page]);
      expect(reported.calls).toEqual([]);
    } finally {
      reported.restore();
    }
  });

  it('on Bun with a document stub, the error of a listener goes to console.error and not to reportError', () => {
    // The real globalThis: Bun's own `Bun` global is the sign of a server
    // runtime. Its `reportError` would end this process with exit code 1.
    const bug = new Error('a bug in one listener');
    const stub = withDocumentStub();
    const reported = recordReported();
    try {
      const s = createSignal(0);
      const seen: number[] = [];
      s.subscribe(() => {
        throw bug;
      });
      s.subscribe((v) => seen.push(v));
      s.set(1);
      expect(seen).toEqual([1]);
      expect(stub.reported).toEqual([]);
      expect(reported.calls).toEqual([['local-first-ai: a subscriber threw. The other subscribers still ran.', bug]]);
    } finally {
      reported.restore();
      stub.restore();
    }
  });

  it('a page with a fake Bun global sends the error of a listener to console.error', () => {
    const bug = new Error('a bug in one listener');
    const page = { ...browserPageScope(), Bun: {} };
    const reported = recordReported();
    try {
      reportListenerError(bug, page);
      expect(page.reported).toEqual([]);
      expect(reported.calls).toEqual([['local-first-ai: a subscriber threw. The other subscribers still ran.', bug]]);
    } finally {
      reported.restore();
    }
  });
});
