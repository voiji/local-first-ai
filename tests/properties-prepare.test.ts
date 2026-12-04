import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import * as fc from 'fast-check';
import { createPrepare, type PrepareDeps, type PrepareStatus } from '../src/prepare';
import { type ModelId, modelIdOrThrow } from '../src/types/branded';

const A = modelIdOrThrow('webllm/Llama-3.2-1B-Instruct-q4f16_1-MLC');
const B = modelIdOrThrow('webllm/Phi-3-mini-4k-instruct-q4f16_1-MLC');

type RejectionHandler = (ev: { reason: unknown }) => void;

/**
 * `createPrepare` takes its budget timer from the `setTimeout` global and
 * attaches its rejection listener through `addEventListener`, with no seam in
 * `PrepareDeps` for either. The tests therefore swap those four globals for
 * recorders (descriptors saved, restored in `afterEach`) and drive the timer
 * and the listener by hand: nothing here waits on real time.
 */
const GLOBAL_NAMES = ['setTimeout', 'clearTimeout', 'addEventListener', 'removeEventListener'] as const;

interface Env {
  /** Pending timers by handle: what `setTimeout` was given. */
  readonly timers: Map<number, { readonly fn: () => void; readonly ms: number }>;
  /** Handles passed to `clearTimeout`, in order. */
  readonly cleared: number[];
  /** Every handle `setTimeout` returned, in order. */
  readonly scheduled: number[];
  /** Every 'unhandledrejection' handler ever attached, in order. */
  readonly added: RejectionHandler[];
  /** Live 'unhandledrejection' handlers. */
  readonly listeners: Set<RejectionHandler>;
  /** Handlers passed to `removeEventListener('unhandledrejection', ...)`, in order. */
  readonly removed: RejectionHandler[];
}

const saved = new Map<string, PropertyDescriptor | undefined>();

function patch(name: string, value: unknown): void {
  if (!saved.has(name)) saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { value, writable: true, configurable: true, enumerable: true });
}

function installEnv(options: { withListeners?: boolean } = {}): Env {
  const env: Env = { timers: new Map(), scheduled: [], cleared: [], added: [], listeners: new Set(), removed: [] };
  let next = 1;
  patch('setTimeout', (fn: () => void, ms: number): number => {
    const handle = next++;
    env.timers.set(handle, { fn, ms });
    env.scheduled.push(handle);
    return handle;
  });
  patch('clearTimeout', (handle: number): void => {
    env.cleared.push(handle);
    env.timers.delete(handle);
  });
  if (options.withListeners === false) {
    patch('addEventListener', undefined);
    patch('removeEventListener', undefined);
  } else {
    patch('addEventListener', (type: string, handler: RejectionHandler): void => {
      if (type !== 'unhandledrejection') return;
      env.added.push(handler);
      env.listeners.add(handler);
    });
    patch('removeEventListener', (type: string, handler: RejectionHandler): void => {
      if (type !== 'unhandledrejection') return;
      env.removed.push(handler);
      env.listeners.delete(handler);
    });
  }
  return env;
}

beforeEach(() => {
  saved.clear();
});

afterEach(() => {
  for (const name of GLOBAL_NAMES) {
    if (!saved.has(name)) continue;
    const descriptor = saved.get(name);
    // No own descriptor before the patch means the name was inherited or absent: remove ours.
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
  saved.clear();
});

interface Call {
  readonly target: ModelId;
  readonly signal: AbortSignal;
  readonly onProgress: (p: number) => void;
  readonly resolve: () => void;
  readonly reject: (err: unknown) => void;
}

/** A loader the test settles by hand. Rejects on abort, like a well-behaved engine. */
function manualLoader(options: { rejectOnAbort?: boolean; budgetMs?: number } = {}): {
  readonly deps: PrepareDeps;
  readonly calls: Call[];
} {
  const calls: Call[] = [];
  const base: PrepareDeps = {
    loadEngine(target, signal, onProgress) {
      return new Promise<void>((resolve, reject) => {
        calls.push({ target, signal, onProgress, resolve, reject });
        if (options.rejectOnAbort !== false) {
          signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }
      });
    },
  };
  const deps: PrepareDeps = options.budgetMs === undefined ? base : { ...base, budgetMs: options.budgetMs };
  return { deps, calls };
}

/** Drain the microtask queue so settled promise chains have run. Waits on no clock. */
async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

function onlyHandler(env: Env): RejectionHandler {
  const [handler] = [...env.listeners];
  if (handler === undefined) throw new Error('no rejection listener attached');
  return handler;
}

function nth<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error(`nothing at ${index}`);
  return item;
}

function callAt(calls: readonly Call[], index: number): Call {
  const call = calls[index];
  if (call === undefined) throw new Error(`no loadEngine call at ${index}`);
  return call;
}

describe('createPrepare: budget timer and listener lifecycle', () => {
  it('schedules the budget timer with deps.budgetMs, defaulting to 60 seconds', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 1_000_000 }), (budgetMs) => {
        const env = installEnv();
        const { deps } = manualLoader({ budgetMs });
        createPrepare(deps).start(A);
        expect([...env.timers.values()].map((t) => t.ms)).toEqual([budgetMs]);
      }),
    );
    const env = installEnv();
    createPrepare(manualLoader().deps).start(A);
    expect([...env.timers.values()].map((t) => t.ms)).toEqual([60_000]);
  });

  it('whatever ends a run clears its timer, detaches its listener and ignores a late timer fire', () => {
    const outcomes = ['resolve', 'reject', 'abort', 'budget', 'sync-throw'] as const;
    const expected = {
      resolve: { state: 'ready', target: A },
      reject: { state: 'downgraded', target: A, reason: 'error' },
      abort: { state: 'downgraded', target: A, reason: 'aborted' },
      budget: { state: 'downgraded', target: A, reason: 'budget' },
      'sync-throw': { state: 'downgraded', target: A, reason: 'error' },
    } as const;
    return fc.assert(
      fc.asyncProperty(fc.constantFrom(...outcomes), async (outcome) => {
        const env = installEnv();
        const { deps, calls } = manualLoader();
        const loader: PrepareDeps = {
          loadEngine(target, signal, onProgress) {
            if (outcome === 'sync-throw') throw new Error('boom');
            return deps.loadEngine(target, signal, onProgress);
          },
        };
        const prep = createPrepare(loader);
        prep.start(A);
        const timerHandle = nth(env.scheduled, 0);
        const handler = nth(env.added, 0);
        if (outcome !== 'sync-throw') expect(env.cleared).toEqual([]);

        if (outcome === 'resolve') callAt(calls, 0).resolve();
        if (outcome === 'reject') callAt(calls, 0).reject(new Error('load failed'));
        if (outcome === 'abort') prep.abort();
        if (outcome === 'budget') [...env.timers.values()][0]?.fn();
        const staleTimer = [...env.timers.values()].map((t) => t.fn);
        await flush();

        expect(prep.status.get()).toMatchObject(expected[outcome]);
        expect(env.cleared).toEqual([timerHandle]);
        expect(env.removed).toEqual([handler]);
        expect(env.listeners.size).toBe(0);

        // A timer that fires after the run ended must neither throw nor change the status.
        const before = prep.status.get();
        for (const fn of staleTimer) fn();
        const lateBudget = [...env.timers.values()];
        for (const t of lateBudget) t.fn();
        await flush();
        expect(prep.status.get()).toBe(before);
      }),
    );
  });

  it('a late timer callback after a finished run does not throw and leaves the status alone', async () => {
    const env = installEnv();
    const { deps, calls } = manualLoader();
    const prep = createPrepare(deps);
    prep.start(A);
    const timer = [...env.timers.values()][0];
    callAt(calls, 0).resolve();
    await flush();
    expect(prep.status.get()).toEqual({ state: 'ready', target: A });
    expect(() => timer?.fn()).not.toThrow();
    expect(prep.status.get()).toEqual({ state: 'ready', target: A });
  });

  it('works where the platform has no unhandledrejection listener surface', async () => {
    installEnv({ withListeners: false });
    const { deps, calls } = manualLoader();
    const prep = createPrepare(deps);
    prep.start(A);
    callAt(calls, 0).resolve();
    await flush();
    expect(prep.status.get()).toEqual({ state: 'ready', target: A });
  });

  it('a synchronous throw from loadEngine clears the timer and detaches the listener', () => {
    const env = installEnv();
    const prep = createPrepare({
      loadEngine() {
        throw new Error('sync boom');
      },
    });
    prep.start(A);
    expect(prep.status.get()).toMatchObject({ state: 'downgraded', target: A, reason: 'error' });
    expect(env.timers.size).toBe(0);
    expect(env.cleared.length).toBe(1);
    expect(env.listeners.size).toBe(0);
    expect(env.removed.length).toBe(1);
  });
});

describe('createPrepare: unhandled rejections', () => {
  it('an unhandled rejection while preparing downgrades with the classified error', () => {
    const env = installEnv();
    const { deps } = manualLoader();
    const prep = createPrepare(deps);
    prep.start(A);
    const cause = new Error('escaped');
    onlyHandler(env)({ reason: cause });
    const s = prep.status.get();
    expect(s).toMatchObject({ state: 'downgraded', target: A, reason: 'error' });
    expect(env.listeners.size).toBe(0);
    expect(env.timers.size).toBe(0);
  });

  it('a stale listener for another target neither downgrades nor tears down the live run', () => {
    const env = installEnv();
    const { deps } = manualLoader();
    const prep = createPrepare(deps);
    prep.start(A);
    const staleHandler = onlyHandler(env);
    prep.abort();
    // A is aborted; the loader rejects on abort and the run ends.
    return flush().then(() => {
      expect(prep.status.get()).toMatchObject({ state: 'downgraded', target: A });
      prep.start(B);
      const liveTimer = [...env.timers.keys()];
      const clearedBefore = env.cleared.length;
      const removedBefore = env.removed.length;
      staleHandler({ reason: new Error('from the old run') });
      expect(prep.status.get()).toEqual({ state: 'preparing', target: B, progress: 0 });
      expect(env.cleared.length).toBe(clearedBefore);
      expect(env.removed.length).toBe(removedBefore);
      expect([...env.timers.keys()]).toEqual(liveTimer);
      expect(env.listeners.size).toBe(1);
    });
  });
});

describe('createPrepare: late results of a finished run', () => {
  it('a second failure after the run already failed keeps the first classification', async () => {
    const env = installEnv();
    const { deps, calls } = manualLoader();
    const prep = createPrepare(deps);
    prep.start(A);
    onlyHandler(env)({ reason: new Error('first') });
    const first = prep.status.get();
    expect(first).toMatchObject({ state: 'downgraded', target: A, reason: 'error' });
    callAt(calls, 0).reject(new Error('second'));
    await flush();
    expect(prep.status.get()).toBe(first);
    // The second cleanup has nothing left to clear.
    expect(env.cleared.length).toBe(1);
    expect(env.removed.length).toBe(1);
  });

  it('a late failure from run A does not overwrite the live run for B', async () => {
    const env = installEnv();
    const { deps, calls } = manualLoader();
    const prep = createPrepare(deps);
    prep.start(A);
    onlyHandler(env)({ reason: new Error('first') });
    prep.start(B);
    callAt(calls, 0).reject(new Error('late A'));
    await flush();
    expect(prep.status.get()).toEqual({ state: 'preparing', target: B, progress: 0 });
  });

  it('a late success from run A does not mark the live run for B ready', async () => {
    const env = installEnv();
    const { deps, calls } = manualLoader();
    const prep = createPrepare(deps);
    prep.start(A);
    onlyHandler(env)({ reason: new Error('first') });
    prep.start(B);
    callAt(calls, 0).resolve();
    await flush();
    expect(prep.status.get()).toEqual({ state: 'preparing', target: B, progress: 0 });
  });

  it('a late success after the same target was downgraded does not turn it ready', async () => {
    const env = installEnv();
    const { deps, calls } = manualLoader();
    const prep = createPrepare(deps);
    prep.start(A);
    onlyHandler(env)({ reason: new Error('first') });
    const downgraded = prep.status.get();
    callAt(calls, 0).resolve();
    await flush();
    expect(prep.status.get()).toBe(downgraded);
  });

  // Same target, two runs. The first run was aborted and ended; its loader settles after the
  // second run started. The second run is a new run and must not inherit the first one's abort.
  for (const late of ['reject', 'resolve'] as const) {
    it(`an aborted run's late ${late} does not end a new run of the same target`, async () => {
      const env = installEnv();
      const { deps, calls } = manualLoader({ rejectOnAbort: false });
      const prep = createPrepare(deps);
      prep.start(A);
      prep.abort();
      onlyHandler(env)({ reason: new DOMException('aborted', 'AbortError') });
      expect(prep.status.get()).toEqual({ state: 'downgraded', target: A, reason: 'aborted' });
      prep.start(A);
      if (late === 'reject') callAt(calls, 0).reject(new DOMException('aborted', 'AbortError'));
      else callAt(calls, 0).resolve();
      await flush();
      expect(prep.status.get()).toEqual({ state: 'preparing', target: A, progress: 0 });
      callAt(calls, 1).resolve();
      await flush();
      expect(prep.status.get()).toEqual({ state: 'ready', target: A });
    });
  }

  it("a loader that ignores abort and resolves still ends 'aborted', not ready", async () => {
    installEnv();
    const { deps, calls } = manualLoader({ rejectOnAbort: false });
    const prep = createPrepare(deps);
    prep.start(A);
    prep.abort();
    callAt(calls, 0).resolve();
    await flush();
    expect(prep.status.get()).toEqual({ state: 'downgraded', target: A, reason: 'aborted' });
  });

  it("a loader that ignores the budget abort and resolves still ends 'budget'", async () => {
    const env = installEnv();
    const { deps, calls } = manualLoader({ rejectOnAbort: false });
    const prep = createPrepare(deps);
    prep.start(A);
    [...env.timers.values()][0]?.fn();
    callAt(calls, 0).resolve();
    await flush();
    expect(prep.status.get()).toEqual({ state: 'downgraded', target: A, reason: 'budget' });
  });

  // A's loader settles after run B started. A's late result must not touch B: B keeps
  // its budget timer, its rejection listener and its abort controller.
  for (const late of ['reject', 'resolve'] as const) {
    it(`a late ${late} from run A leaves run B with its timer, its listener and a working abort()`, async () => {
      const env = installEnv();
      const { deps, calls } = manualLoader();
      const prep = createPrepare(deps);
      prep.start(A);
      onlyHandler(env)({ reason: new Error('first') });
      prep.start(B);
      const clearedBefore = env.cleared.length;
      const removedBefore = env.removed.length;

      if (late === 'reject') callAt(calls, 0).reject(new Error('late A'));
      else callAt(calls, 0).resolve();
      await flush();

      expect(prep.status.get()).toEqual({ state: 'preparing', target: B, progress: 0 });
      expect(env.cleared.length).toBe(clearedBefore);
      expect(env.removed.length).toBe(removedBefore);
      expect(env.listeners.size).toBe(1);

      prep.abort();
      await flush();
      expect(callAt(calls, 1).signal.aborted).toBe(true);
      expect(prep.status.get()).toEqual({ state: 'downgraded', target: B, reason: 'aborted' });
    });
  }
});

describe('createPrepare: progress', () => {
  it('reports the last progress value for any sequence, then ready', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.double({ min: 0, max: 1, noNaN: true }), { minLength: 1, maxLength: 12 }),
        async (steps) => {
          installEnv();
          const { deps, calls } = manualLoader();
          const prep = createPrepare(deps);
          prep.start(A);
          const call = callAt(calls, 0);
          for (const p of steps) call.onProgress(p);
          expect(prep.status.get()).toEqual({ state: 'preparing', target: A, progress: steps[steps.length - 1] ?? 0 });
          call.resolve();
          await flush();
          expect(prep.status.get()).toEqual({ state: 'ready', target: A });
        },
      ),
    );
  });

  it('progress arriving after the run ended does not revive it', async () => {
    installEnv();
    const { deps, calls } = manualLoader();
    const prep = createPrepare(deps);
    prep.start(A);
    const call = callAt(calls, 0);
    call.resolve();
    await flush();
    call.onProgress(0.5);
    expect(prep.status.get()).toEqual({ state: 'ready', target: A });
  });

  it('progress from an earlier run of the SAME target does not touch the new run', () => {
    const env = installEnv();
    const { deps, calls } = manualLoader();
    const prep = createPrepare(deps);
    prep.start(A);
    onlyHandler(env)({ reason: new Error('first run failed') });
    prep.start(A);
    callAt(calls, 0).onProgress(0.9);
    expect(prep.status.get()).toEqual({ state: 'preparing', target: A, progress: 0 });
    callAt(calls, 1).onProgress(0.25);
    expect(prep.status.get()).toEqual({ state: 'preparing', target: A, progress: 0.25 });
  });

  it('progress from run A does not touch the live run for B', () => {
    const env = installEnv();
    const { deps, calls } = manualLoader();
    const prep = createPrepare(deps);
    prep.start(A);
    onlyHandler(env)({ reason: new Error('first') });
    prep.start(B);
    callAt(calls, 0).onProgress(0.9);
    expect(prep.status.get()).toEqual({ state: 'preparing', target: B, progress: 0 });
  });
});

describe('createPrepare: exhaust and abort outside their states', () => {
  it('exhaust() is a no-op while idle, preparing and ready', async () => {
    installEnv();
    const { deps, calls } = manualLoader();
    const prep = createPrepare(deps);
    prep.exhaust();
    expect(prep.status.get()).toEqual({ state: 'idle' });
    prep.start(A);
    prep.exhaust();
    expect(prep.status.get()).toEqual({ state: 'preparing', target: A, progress: 0 });
    callAt(calls, 0).resolve();
    await flush();
    prep.exhaust();
    expect(prep.status.get()).toEqual({ state: 'ready', target: A });
  });

  it("exhaust() marks a downgraded run 'all-exhausted'", () => {
    const env = installEnv();
    const prep = createPrepare(manualLoader().deps);
    prep.start(A);
    onlyHandler(env)({ reason: new Error('x') });
    prep.exhaust();
    expect(prep.status.get()).toEqual({ state: 'downgraded', target: A, reason: 'all-exhausted' });
  });

  it('abort() is a no-op while idle and after ready', async () => {
    installEnv();
    const { deps, calls } = manualLoader();
    const prep = createPrepare(deps);
    prep.abort();
    expect(prep.status.get()).toEqual({ state: 'idle' });
    prep.start(A);
    callAt(calls, 0).resolve();
    await flush();
    prep.abort();
    expect(prep.status.get()).toEqual({ state: 'ready', target: A });
  });
});

describe('createPrepare: statuses seen by subscribers', () => {
  it('a normal run emits preparing then ready, once each', async () => {
    installEnv();
    const { deps, calls } = manualLoader();
    const prep = createPrepare(deps);
    const seen: PrepareStatus[] = [];
    prep.status.subscribe((s) => seen.push(s));
    prep.start(A);
    callAt(calls, 0).resolve();
    await flush();
    expect(seen).toEqual([
      { state: 'preparing', target: A, progress: 0 },
      { state: 'ready', target: A },
    ]);
  });
});
