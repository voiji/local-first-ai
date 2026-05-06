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
});
