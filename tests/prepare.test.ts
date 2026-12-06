import { describe, expect, it } from 'bun:test';
import { createPrepare, type PrepareDeps, type PrepareStatus } from '../src/prepare';
import { type ModelId, modelIdOrThrow } from '../src/types/branded';
import { untilSignal } from './helpers/await-signal';
import { createFakeClock, type FakeClock, settle } from './helpers/fake-clock';

const TARGET = modelIdOrThrow('webllm/Qwen3.5-0.8B-q4f16_1-MLC');

/**
 * No test here waits on real time. The budget timer and the clock of the run
 * come from a fake clock that the test moves by hand, and a test that waits
 * for the run to move waits on the status, never on elapsed time. So machine
 * load cannot change what a test sees.
 */
const clocked = (clock: FakeClock, deps: PrepareDeps): PrepareDeps => ({
  ...deps,
  now: clock.now,
  setTimer: clock.setTimer,
});

/** A preparation whose budget timer a fake clock holds, so that no real timer is left behind. */
const fresh = (deps: PrepareDeps) => createPrepare(clocked(createFakeClock(), deps));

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
      // A step of the load takes no clock time: it only lets other work run.
      await settle();
      onProgress(i / steps);
    }
  },
});

const ready = (prep: ReturnType<typeof createPrepare>) => untilSignal(prep.status, (s) => s.state === 'ready');
const downgraded = (prep: ReturnType<typeof createPrepare>) =>
  untilSignal(prep.status, (s) => s.state === 'downgraded');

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
    const prep = fresh(successDeps());
    expect(prep.status.get()).toEqual({ state: 'idle' });
  });

  it("transitions to 'preparing' with progress 0 on start", async () => {
    const prep = fresh(successDeps());
    prep.start(TARGET);
    expect(prep.status.get()).toEqual({ state: 'preparing', target: TARGET, progress: 0 });
    await ready(prep);
  });

  it("progress callbacks update status incrementally and end on 'ready'", async () => {
    const prep = fresh(successDeps({ progressSteps: 4 }));
    const seen = collectStatuses(prep);
    prep.start(TARGET);
    await ready(prep);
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
    const clock = createFakeClock();
    const prep = createPrepare(
      clocked(clock, {
        budgetMs: 30,
        loadEngine: (_target, signal) => {
          signalSeen = signal;
          return new Promise<void>((resolve) => {
            finish = resolve;
          });
        },
        onSlow: (target, elapsedMs) => slow.push({ target, elapsedMs }),
      }),
    );
    const seen = collectStatuses(prep);
    prep.start(TARGET);
    // One millisecond inside the budget: nothing is reported.
    await clock.advance(29);
    expect(slow).toEqual([]);
    await clock.advance(91);

    // Four budgets later: one report, and the run still loads.
    expect(slow.length).toBe(1);
    expect(slow[0]?.target).toBe(TARGET);
    expect(slow[0]?.elapsedMs).toBe(30);
    expect(signalSeen?.aborted).toBe(false);
    expect(prep.status.get()).toEqual({ state: 'preparing', target: TARGET, progress: 0 });

    finish();
    await ready(prep);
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
    const clock = createFakeClock();
    const slow: number[] = [];
    const prep = createPrepare(
      clocked(clock, {
        budgetMs: 10,
        loadEngine: () =>
          new Promise<void>((_resolve, reject) => {
            fail = reject;
          }),
        onSlow: (_target, elapsedMs) => slow.push(elapsedMs),
      }),
    );
    prep.start(TARGET);
    await clock.advance(40);
    expect(slow).toEqual([10]);
    fail(new Error('out of memory'));
    await downgraded(prep);
    const s = prep.status.get();
    expect(s.state).toBe('downgraded');
    if (s.state === 'downgraded') {
      expect(s.reason).toBe('error');
      expect(s.error?.cause).toBeInstanceOf(Error);
    }
  });

  it('a load that ends inside the budget is never reported as slow', async () => {
    const slow: ModelId[] = [];
    const clock = createFakeClock();
    const prep = createPrepare(
      clocked(clock, { ...successDeps({ budgetMs: 30 }), onSlow: (target) => slow.push(target) }),
    );
    prep.start(TARGET);
    await ready(prep);
    expect(prep.status.get()).toEqual({ state: 'ready', target: TARGET });
    // The load ended with the clock at zero. The budget timer is gone, so even
    // a clock that runs far past the budget reports nothing.
    expect(clock.pending()).toBe(0);
    await clock.advance(100);
    expect(slow).toEqual([]);
  });

  it("transitions to 'downgraded' with reason 'aborted' when abort() is called", async () => {
    const prep = fresh(hangingDeps(60_000));
    prep.start(TARGET);
    await settle();
    prep.abort();
    await downgraded(prep);
    const s = prep.status.get();
    expect(s.state).toBe('downgraded');
    if (s.state === 'downgraded') expect(s.reason).toBe('aborted');
  });

  it("transitions to 'downgraded' with reason 'error' when loadEngine rejects unexpectedly", async () => {
    const deps: PrepareDeps = {
      budgetMs: 60_000,
      loadEngine: () => Promise.reject(new Error('out of memory')),
    };
    const prep = fresh(deps);
    prep.start(TARGET);
    await downgraded(prep);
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
    const prep = fresh(deps);
    prep.start(TARGET);
    prep.start(TARGET);
    prep.start(TARGET);
    await settle();
    expect(calls).toBe(1);
  });

  it('abort() on idle status is a no-op (no throw, no state change)', () => {
    const prep = fresh(successDeps());
    expect(() => prep.abort()).not.toThrow();
    expect(prep.status.get()).toEqual({ state: 'idle' });
  });

  it('downgraded payload carries the classified error on async reject', async () => {
    const deps: PrepareDeps = {
      budgetMs: 60_000,
      loadEngine: () => Promise.reject(new Error('out of memory')),
    };
    const prep = fresh(deps);
    prep.start(TARGET);
    await downgraded(prep);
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
    const prep = fresh(deps);
    prep.start(TARGET);
    await downgraded(prep);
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
    const prep = fresh(deps);
    prep.start(TARGET);
    await downgraded(prep);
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
    const prep = fresh(deps);
    prep.start(TARGET);
    await downgraded(prep);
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
    const prep = fresh({
      budgetMs: 60_000,
      loadEngine: () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
      ownsRejection: (reason) => reason instanceof EngineError,
    });
    prep.start(TARGET);
    await settle();
    dispatchRejection(new Error('analytics beacon failed'));
    await settle();
    expect(prep.status.get()).toEqual({ state: 'preparing', target: TARGET, progress: 0 });
    finish();
    await ready(prep);
    expect(prep.status.get()).toEqual({ state: 'ready', target: TARGET });
  });

  it('an owned unhandled rejection fails the preparation with its classification', async () => {
    const prep = fresh({
      budgetMs: 60_000,
      // Never settles: the listener is the only path to a failure.
      loadEngine: () => new Promise<void>(() => {}),
      ownsRejection: (reason) => reason instanceof EngineError,
    });
    prep.start(TARGET);
    await settle();
    const cause = new EngineError('Response constructor: cannot create Response larger than 2 GB');
    dispatchRejection(cause);
    await downgraded(prep);
    const s = prep.status.get();
    expect(s.state).toBe('downgraded');
    if (s.state === 'downgraded') {
      expect(s.reason).toBe('error');
      expect(s.error?.cause).toBe(cause);
    }
  });
});
