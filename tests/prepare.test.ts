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

  it("transitions to 'downgraded' with reason 'budget' when load exceeds budget", async () => {
    const prep = createPrepare(hangingDeps(30));
    prep.start(TARGET);
    await wait(80);
    const s = prep.status.get();
    expect(s.state).toBe('downgraded');
    if (s.state === 'downgraded') {
      expect(s.target).toBe(TARGET);
      expect(s.reason).toBe('budget');
    }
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

  it('catches mid-prep unhandledrejection and fails the prep with classification', async () => {
    // Guard: runtime must expose globalThis.addEventListener +
    // dispatchEvent for this test to mean anything. dom-glue returns
    // Result.err on runtimes that don't, and prep silently skips the
    // listener — which would false-green this test as a pass without
    // ever exercising the listener path.
    expect(typeof globalThis.addEventListener).toBe('function');
    expect(typeof globalThis.dispatchEvent).toBe('function');

    const deps: PrepareDeps = {
      budgetMs: 60_000,
      loadEngine() {
        // Never settles — let the listener be the only path to failure.
        return new Promise<void>(() => {});
      },
    };
    const prep = createPrepare(deps);
    prep.start(TARGET);
    await wait(5);
    const ev = Object.assign(new Event('unhandledrejection'), {
      reason: new Error('Response constructor: cannot create Response larger than 2 GB'),
    });
    globalThis.dispatchEvent(ev);
    await wait(20);
    const s = prep.status.get();
    expect(s.state).toBe('downgraded');
    if (s.state === 'downgraded') {
      expect(s.reason).toBe('error');
      expect(s.error?.cause).toBeInstanceOf(Error);
    }
  });
});
