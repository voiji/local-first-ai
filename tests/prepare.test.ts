import { describe, expect, it } from 'bun:test';
import { createPrepare, type PrepareDeps, type PrepareStatus } from '../src/prepare';
import { type ModelId, modelIdOrThrow } from '../src/types/branded';

const TARGET = modelIdOrThrow('webllm/Llama-3.2-1B-Instruct-q4f16_1-MLC');

const wait = (ms: number) => new Promise<void>((res) => setTimeout(res, ms));

const collectStatuses = (prep: ReturnType<typeof createPrepare>): PrepareStatus[] => {
  const seen: PrepareStatus[] = [prep.status.get()];
  prep.status.subscribe((s) => seen.push(s));
  return seen;
};

const successDeps = (options: { progressSteps?: number; budgetMs?: number } = {}): PrepareDeps => ({
  budgetMs: options.budgetMs ?? 60_000,
  async loadEngine(_target: ModelId, signal: AbortSignal, onProgress) {
    const steps = options.progressSteps ?? 4;
    for (let i = 1; i <= steps; i++) {
      if (signal.aborted) throw new DOMException('aborted', 'AbortError');
      await wait(2);
      onProgress(i / steps);
    }
  },
});

const hangingDeps = (budgetMs: number): PrepareDeps => ({
  budgetMs,
  loadEngine(_target, signal) {
    return new Promise<void>((_, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    });
  },
});

describe('createPrepare', () => {
  it("starts in 'idle' status", () => {
    const prep = createPrepare(successDeps());
    expect(prep.status.get()).toEqual({ state: 'idle' });
  });

  it("transitions to 'preparing' with progress 0 on start", async () => {
    const prep = createPrepare(successDeps());
    prep.start(TARGET);
    expect(prep.status.get()).toEqual({ state: 'preparing', target: TARGET, progress: 0 });
    await wait(20);
  });

  it("progress callbacks update status incrementally and end on 'ready'", async () => {
    const prep = createPrepare(successDeps({ progressSteps: 4 }));
    const seen = collectStatuses(prep);
    prep.start(TARGET);
    await wait(50);
    const finalStatus = prep.status.get();
    expect(finalStatus).toEqual({ state: 'ready', target: TARGET });
    const progresses = seen
      .filter((s): s is Extract<PrepareStatus, { state: 'preparing' }> => s.state === 'preparing')
      .map((s) => s.progress);
    expect(progresses).toContain(0);
    expect(progresses).toContain(0.25);
    expect(progresses).toContain(1);
  });

  it("a load that outlasts the budget stays 'preparing', is reported as slow once, and ends 'ready'", async () => {
    const slow: { target: ModelId; elapsedMs: number }[] = [];
    let signalSeen: AbortSignal | undefined;
    let finish: () => void = () => {};
    const prep = createPrepare({
      budgetMs: 30,
      loadEngine: (_target, signal) => {
        signalSeen = signal;
        return new Promise<void>((resolve) => {
          finish = resolve;
        });
      },
      onSlow: (target, elapsedMs) => slow.push({ target, elapsedMs }),
    });
    const seen = collectStatuses(prep);
    prep.start(TARGET);
    await wait(120);

    // Four budgets later: one report, and the run still loads.
    expect(slow.length).toBe(1);
    expect(slow[0]?.target).toBe(TARGET);
    expect(slow[0]?.elapsedMs).toBeGreaterThanOrEqual(30);
    expect(signalSeen?.aborted).toBe(false);
    expect(prep.status.get()).toEqual({ state: 'preparing', target: TARGET, progress: 0 });

    finish();
    await wait(20);
    expect(prep.status.get()).toEqual({ state: 'ready', target: TARGET });
    expect(seen).toEqual([
      { state: 'idle' },
      { state: 'preparing', target: TARGET, progress: 0 },
      { state: 'ready', target: TARGET },
    ]);
    expect(slow.length).toBe(1);
  });

  it("a load that fails after the budget ends 'downgraded' with reason 'error'", async () => {
    let fail: (err: unknown) => void = () => {};
    const prep = createPrepare({
      budgetMs: 10,
      loadEngine: () =>
        new Promise<void>((_resolve, reject) => {
          fail = reject;
        }),
    });
    prep.start(TARGET);
    await wait(40);
    fail(new Error('out of memory'));
    await wait(20);
    const s = prep.status.get();
    expect(s.state).toBe('downgraded');
    if (s.state === 'downgraded') {
      expect(s.reason).toBe('error');
      expect(s.error?.cause).toBeInstanceOf(Error);
    }
  });

  it('a load that ends inside the budget is never reported as slow', async () => {
    const slow: ModelId[] = [];
    const prep = createPrepare({ ...successDeps({ budgetMs: 30 }), onSlow: (target) => slow.push(target) });
    prep.start(TARGET);
    await wait(100);
    expect(prep.status.get()).toEqual({ state: 'ready', target: TARGET });
    expect(slow).toEqual([]);
  });

  it("transitions to 'downgraded' with reason 'aborted' when abort() is called", async () => {
    const prep = createPrepare(hangingDeps(60_000));
    prep.start(TARGET);
    await wait(5);
    prep.abort();
    await wait(20);
    const s = prep.status.get();
    expect(s.state).toBe('downgraded');
    if (s.state === 'downgraded') expect(s.reason).toBe('aborted');
  });

  it("transitions to 'downgraded' with reason 'error' when loadEngine rejects unexpectedly", async () => {
    const deps: PrepareDeps = {
      budgetMs: 60_000,
      loadEngine: () => Promise.reject(new Error('out of memory')),
    };
    const prep = createPrepare(deps);
    prep.start(TARGET);
    await wait(20);
    const s = prep.status.get();
    expect(s.state).toBe('downgraded');
    if (s.state === 'downgraded') expect(s.reason).toBe('error');
  });

  it('ignores start() while already preparing (idempotent)', async () => {
    let calls = 0;
    const deps: PrepareDeps = {
      budgetMs: 60_000,
      loadEngine: () => {
        calls++;
        return new Promise<void>(() => {});
      },
    };
    const prep = createPrepare(deps);
    prep.start(TARGET);
    prep.start(TARGET);
    prep.start(TARGET);
    await wait(5);
    expect(calls).toBe(1);
  });

  it('abort() on idle status is a no-op (no throw, no state change)', () => {
    const prep = createPrepare(successDeps());
    expect(() => prep.abort()).not.toThrow();
    expect(prep.status.get()).toEqual({ state: 'idle' });
  });

  it('downgraded payload carries the classified error on async reject', async () => {
    const deps: PrepareDeps = {
      budgetMs: 60_000,
      loadEngine: () => Promise.reject(new Error('out of memory')),
    };
    const prep = createPrepare(deps);
    prep.start(TARGET);
    await wait(20);
    const s = prep.status.get();
    expect(s.state).toBe('downgraded');
    if (s.state === 'downgraded') {
      expect(s.reason).toBe('error');
      expect(s.error).toBeDefined();
      expect(s.error?.cause).toBeInstanceOf(Error);
    }
  });

  it('downgraded payload carries the classified error on sync throw inside loadEngine', async () => {
    const deps: PrepareDeps = {
      budgetMs: 60_000,
      loadEngine: () => {
        throw new Error('synchronous boom');
      },
    };
    const prep = createPrepare(deps);
    prep.start(TARGET);
    await wait(20);
    const s = prep.status.get();
    expect(s.state).toBe('downgraded');
    if (s.state === 'downgraded') {
      expect(s.reason).toBe('error');
      expect(s.error?.cause).toBeInstanceOf(Error);
    }
  });

  it('classifies status codes carried on the rejected error', async () => {
    const err = Object.assign(new Error('quota exceeded'), { status: 429 });
    const deps: PrepareDeps = {
      budgetMs: 60_000,
      loadEngine: () => Promise.reject(err),
    };
    const prep = createPrepare(deps);
    prep.start(TARGET);
    await wait(20);
    const s = prep.status.get();
    if (s.state === 'downgraded') {
      expect(s.error?.kind).toBe('rate-limit');
      expect(s.error?.status).toBe(429);
    }
  });

  it("exhaust() flips a downgraded/error state to 'all-exhausted'", async () => {
    const deps: PrepareDeps = {
      budgetMs: 60_000,
      loadEngine: () => Promise.reject(new Error('boom')),
    };
    const prep = createPrepare(deps);
    prep.start(TARGET);
    await wait(20);
    expect(prep.status.get()).toMatchObject({ state: 'downgraded', reason: 'error' });
    prep.exhaust();
    const after = prep.status.get();
    expect(after.state).toBe('downgraded');
    if (after.state === 'downgraded') expect(after.reason).toBe('all-exhausted');
  });

  // These two dispatch a real `unhandledrejection` event, so they exercise the
  // listener that `createPrepare` attaches through dom-glue.
  // Guard: the runtime must expose globalThis.addEventListener and
  // dispatchEvent. Where it does not, dom-glue returns Result.err and the
  // preparation attaches no listener, and the second test cannot pass.
  class EngineError extends Error {}
  const dispatchRejection = (reason: unknown): void => {
    expect(typeof globalThis.addEventListener).toBe('function');
    expect(typeof globalThis.dispatchEvent).toBe('function');
    globalThis.dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason }));
  };

  it('an unhandled rejection of other code does not end the preparation, and the load ends ready', async () => {
    let finish: () => void = () => {};
    const prep = createPrepare({
      budgetMs: 60_000,
      loadEngine: () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
      ownsRejection: (reason) => reason instanceof EngineError,
    });
    prep.start(TARGET);
    await wait(5);
    dispatchRejection(new Error('analytics beacon failed'));
    await wait(20);
    expect(prep.status.get()).toEqual({ state: 'preparing', target: TARGET, progress: 0 });
    finish();
    await wait(5);
    expect(prep.status.get()).toEqual({ state: 'ready', target: TARGET });
  });

  it('an owned unhandled rejection fails the preparation with its classification', async () => {
    const prep = createPrepare({
      budgetMs: 60_000,
      // Never settles: the listener is the only path to a failure.
      loadEngine: () => new Promise<void>(() => {}),
      ownsRejection: (reason) => reason instanceof EngineError,
    });
    prep.start(TARGET);
    await wait(5);
    const cause = new EngineError('Response constructor: cannot create Response larger than 2 GB');
    dispatchRejection(cause);
    await wait(20);
    const s = prep.status.get();
    expect(s.state).toBe('downgraded');
    if (s.state === 'downgraded') {
      expect(s.reason).toBe('error');
      expect(s.error?.cause).toBe(cause);
    }
  });
});
