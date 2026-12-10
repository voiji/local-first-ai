import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import * as fc from 'fast-check';
import {
  type CrossTab,
  createBrowserCrossTab,
  createMemoryCrossTabHub,
  NO_CROSS_TAB,
  withCrossTab,
} from '../src/cross-tab';

// ---------------------------------------------------------------------------
// Fakes for the two browser globals src/cross-tab.ts reaches through dom-glue.
// ---------------------------------------------------------------------------

type Listener = (e: { data: unknown }) => void;

class FakeChannel {
  readonly posted: unknown[] = [];
  private readonly listeners = new Map<string, Set<Listener>>();
  constructor(readonly name: string) {}
  postMessage(message: unknown): void {
    this.posted.push(message);
  }
  addEventListener(type: string, listener: Listener): void {
    const set = this.listeners.get(type) ?? new Set<Listener>();
    set.add(listener);
    this.listeners.set(type, set);
  }
  removeEventListener(type: string, listener: Listener): void {
    this.listeners.get(type)?.delete(listener);
  }
  close(): void {}
  /** What a browser does when a sibling tab posts: fire 'message' listeners only. */
  receive(data: unknown): void {
    for (const l of this.listeners.get('message') ?? []) l({ data });
  }
  listenerCount(): number {
    return this.listeners.get('message')?.size ?? 0;
  }
}

interface LockCall {
  readonly name: string;
}

const savedBC = Object.getOwnPropertyDescriptor(globalThis, 'BroadcastChannel');
const savedLocks = Object.getOwnPropertyDescriptor(globalThis.navigator, 'locks');

let made: FakeChannel[] = [];
let lockCalls: LockCall[] = [];

function installBroadcast(): void {
  made = [];
  class Ctor extends FakeChannel {
    constructor(name: string) {
      super(name);
      made.push(this);
    }
  }
  Object.defineProperty(globalThis, 'BroadcastChannel', { configurable: true, writable: true, value: Ctor });
}

function removeBroadcast(): void {
  Object.defineProperty(globalThis, 'BroadcastChannel', { configurable: true, writable: true, value: undefined });
}

function installLocks(): void {
  lockCalls = [];
  const manager = {
    request<T>(name: string, callback: () => Promise<T>): Promise<T> {
      lockCalls.push({ name });
      return callback();
    },
  };
  Object.defineProperty(globalThis.navigator, 'locks', { configurable: true, value: manager });
}

function restore(target: typeof globalThis | Navigator, key: string, saved: PropertyDescriptor | undefined): void {
  if (saved) Object.defineProperty(target, key, saved);
  else Reflect.deleteProperty(target, key);
}

beforeEach(() => {
  made = [];
  lockCalls = [];
});

afterEach(() => {
  restore(globalThis, 'BroadcastChannel', savedBC);
  restore(globalThis.navigator, 'locks', savedLocks);
});

const channelNamed = (name: string): FakeChannel[] => made.filter((c) => c.name === name);

// ---------------------------------------------------------------------------
// createBrowserCrossTab
// ---------------------------------------------------------------------------

describe('createBrowserCrossTab with both browser globals present', () => {
  it('is a real CrossTab, not the single-instance fallback', () => {
    installLocks();
    installBroadcast();
    expect(createBrowserCrossTab()).not.toBe(NO_CROSS_TAB);
  });

  it('falls back to NO_CROSS_TAB when only the lock manager exists', () => {
    installLocks();
    removeBroadcast();
    expect(createBrowserCrossTab()).toBe(NO_CROSS_TAB);
  });

  it('falls back to NO_CROSS_TAB when only BroadcastChannel exists', () => {
    installBroadcast();
    Object.defineProperty(globalThis.navigator, 'locks', { configurable: true, value: undefined });
    expect(createBrowserCrossTab()).toBe(NO_CROSS_TAB);
  });

  it('withLock hands the name and callback to navigator.locks and returns its result', async () => {
    installLocks();
    installBroadcast();
    const ct = createBrowserCrossTab();
    const out = await ct.withLock('the-lock', async () => 42);
    expect(out).toBe(42);
    expect(lockCalls).toEqual([{ name: 'the-lock' }]);
  });

  it('publish posts the message on a channel of that name, reusing one channel per name', () => {
    installLocks();
    installBroadcast();
    const ct = createBrowserCrossTab();
    ct.publish('alpha', { n: 1 });
    ct.publish('alpha', { n: 2 });
    ct.publish('beta', { n: 3 });
    expect(channelNamed('alpha')).toHaveLength(1);
    expect(channelNamed('beta')).toHaveLength(1);
    expect(channelNamed('alpha')[0]?.posted).toEqual([{ n: 1 }, { n: 2 }]);
    expect(channelNamed('beta')[0]?.posted).toEqual([{ n: 3 }]);
  });

  it('subscribe and publish on one name share the same channel; subscribing twice opens one', () => {
    installLocks();
    installBroadcast();
    const ct = createBrowserCrossTab();
    ct.subscribe('alpha', () => {});
    ct.subscribe('alpha', () => {});
    ct.publish('alpha', 1);
    expect(made).toHaveLength(1);
  });

  it('subscribe delivers message data to the handler', () => {
    installLocks();
    installBroadcast();
    const ct = createBrowserCrossTab();
    const got: unknown[] = [];
    ct.subscribe('alpha', (m) => got.push(m));
    channelNamed('alpha')[0]?.receive({ hello: 'world' });
    expect(got).toEqual([{ hello: 'world' }]);
  });

  it('a throwing handler is swallowed and later deliveries still arrive', () => {
    installLocks();
    installBroadcast();
    const ct = createBrowserCrossTab();
    const got: unknown[] = [];
    ct.subscribe('alpha', () => {
      throw new Error('bad subscriber');
    });
    ct.subscribe('alpha', (m) => got.push(m));
    const ch = channelNamed('alpha')[0];
    expect(() => ch?.receive(1)).not.toThrow();
    expect(() => ch?.receive(2)).not.toThrow();
    expect(got).toEqual([1, 2]);
  });

  it('the returned unsubscribe detaches exactly that handler', () => {
    installLocks();
    installBroadcast();
    const ct = createBrowserCrossTab();
    const a: unknown[] = [];
    const b: unknown[] = [];
    const offA = ct.subscribe('alpha', (m) => a.push(m));
    ct.subscribe('alpha', (m) => b.push(m));
    const ch = channelNamed('alpha')[0];
    expect(ch?.listenerCount()).toBe(2);
    ch?.receive('x');
    offA();
    expect(ch?.listenerCount()).toBe(1);
    ch?.receive('y');
    expect(a).toEqual(['x']);
    expect(b).toEqual(['x', 'y']);
  });
});

// ---------------------------------------------------------------------------
// withCrossTab
// ---------------------------------------------------------------------------

interface Spy {
  readonly crossTab: CrossTab;
  readonly lockNames: string[];
  readonly subscribed: string[];
  readonly published: Array<{ channel: string; message: unknown }>;
  readonly activeSubs: () => number;
  readonly deliver: (msg: unknown) => void;
}

function spyCrossTab(): Spy {
  const lockNames: string[] = [];
  const subscribed: string[] = [];
  const published: Array<{ channel: string; message: unknown }> = [];
  const handlers = new Set<(msg: unknown) => void>();
  const crossTab: CrossTab = {
    withLock: (name, fn) => {
      lockNames.push(name);
      return fn();
    },
    publish: (channel, message) => {
      published.push({ channel, message });
    },
    subscribe: (channel, handler) => {
      subscribed.push(channel);
      handlers.add(handler);
      return () => {
        handlers.delete(handler);
      };
    },
  };
  return {
    crossTab,
    lockNames,
    subscribed,
    published,
    activeSubs: () => handlers.size,
    deliver: (msg) => {
      for (const h of handlers) h(msg);
    },
  };
}

const signal = new AbortController().signal;

describe('withCrossTab', () => {
  it('locks and subscribes on the target-derived name, and publishes to the same channel', async () => {
    const spy = spyCrossTab();
    await withCrossTab(spy.crossTab, async (_t, _s, onProgress) => onProgress(0.25))('m1', signal, () => {});
    expect(spy.lockNames).toEqual(['local-first-ai:prep:m1']);
    expect(spy.subscribed).toEqual(['local-first-ai:prep:m1']);
    expect(spy.published).toEqual([{ channel: 'local-first-ai:prep:m1', message: { p: 0.25 } }]);
  });

  it('different targets use different lock names', async () => {
    const spy = spyCrossTab();
    const run = withCrossTab(spy.crossTab, async () => {});
    await run('m1', signal, () => {});
    await run('m2', signal, () => {});
    expect(spy.lockNames[0]).not.toBe(spy.lockNames[1]);
  });

  it('inner progress reaches the caller callback and is published', async () => {
    const spy = spyCrossTab();
    const seen: number[] = [];
    await withCrossTab(spy.crossTab, async (_t, _s, onProgress) => {
      onProgress(0.1);
      onProgress(0.9);
    })('m1', signal, (p) => seen.push(p));
    expect(seen).toEqual([0.1, 0.9]);
    expect(spy.published.map((m) => m.message)).toEqual([{ p: 0.1 }, { p: 0.9 }]);
  });

  it('for every progress fraction a follower hears, the caller callback receives it unchanged', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.double({ min: 0, max: 1, noNaN: true }),
        fc.dictionary(fc.string(), fc.integer()),
        async (p, extra) => {
          const spy = spyCrossTab();
          const seen: number[] = [];
          await withCrossTab(spy.crossTab, async () => {
            spy.deliver({ ...extra, p });
          })('m1', signal, (x) => seen.push(x));
          expect(seen).toHaveLength(1);
          expect(Object.is(seen[0], p)).toBe(true);
        },
      ),
    );
  });

  it('for every message that is not a progress message, the caller callback hears nothing', async () => {
    const notProgress = fc.oneof(
      fc.string(),
      fc.integer(),
      fc.constant(null),
      fc.constant(undefined),
      fc.record({ q: fc.integer() }),
      fc.record({ p: fc.string() }),
      fc.constant({}),
      fc.array(fc.integer()),
    );
    await fc.assert(
      fc.asyncProperty(notProgress, async (msg) => {
        const spy = spyCrossTab();
        const seen: unknown[] = [];
        await withCrossTab(spy.crossTab, async () => {
          spy.deliver(msg);
        })('m1', signal, (x) => seen.push(x));
        expect(seen).toEqual([]);
      }),
    );
  });

  it('unsubscribes after a successful run', async () => {
    const spy = spyCrossTab();
    await withCrossTab(spy.crossTab, async () => {})('m1', signal, () => {});
    expect(spy.activeSubs()).toBe(0);
  });

  it('unsubscribes when the inner loader throws, and the error propagates', async () => {
    const spy = spyCrossTab();
    const failure = new Error('inner failed');
    const run = withCrossTab(spy.crossTab, async () => {
      expect(spy.activeSubs()).toBe(1);
      throw failure;
    })('m1', signal, () => {});
    await expect(run).rejects.toBe(failure);
    expect(spy.activeSubs()).toBe(0);
  });

  it('a follower that waits for the lock hears the progress of the tab that holds it', async () => {
    const hub = createMemoryCrossTabHub();
    const seen: number[] = [];
    let report: (p: number) => void = () => {};
    let release: () => void = () => {};
    const gate = new Promise<void>((res) => {
      release = res;
    });
    // The leader starts first, takes the lock and holds it at the gate.
    const leader = withCrossTab(hub.newTab(), async (_t, _s, onProgress) => {
      report = onProgress;
      await gate;
    })('m1', signal, () => {});
    for (let i = 0; i < 10; i++) await Promise.resolve();
    // The follower subscribes, then waits for the lock.
    const follower = withCrossTab(hub.newTab(), async () => {})('m1', signal, (p) => seen.push(p));
    for (let i = 0; i < 10; i++) await Promise.resolve();
    report(0.5);
    expect(seen).toEqual([0.5]);
    release();
    await Promise.all([leader, follower]);
  });
});

// ---------------------------------------------------------------------------
// createMemoryCrossTabHub
// ---------------------------------------------------------------------------

const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

describe('createMemoryCrossTabHub', () => {
  it('a lock request made while an earlier waiter is running still waits for it', async () => {
    const tab = createMemoryCrossTabHub().newTab();
    const order: string[] = [];
    const gate = (): { promise: Promise<void>; open: () => void } => {
      let open!: () => void;
      const promise = new Promise<void>((res) => {
        open = res;
      });
      return { promise, open };
    };
    const aGate = gate();
    const bGate = gate();
    const bStarted = gate();

    const a = tab.withLock('k', async () => {
      order.push('a:start');
      await aGate.promise;
      order.push('a:end');
    });
    const b = tab.withLock('k', async () => {
      order.push('b:start');
      bStarted.open();
      await bGate.promise;
      order.push('b:end');
    });
    await flush();
    expect(order).toEqual(['a:start']);

    aGate.open();
    await a;
    await bStarted.promise;
    // B holds the lock now. A third request must queue behind B, not slip past.
    const c = tab.withLock('k', async () => {
      order.push('c:start');
    });
    await flush();
    expect(order).toEqual(['a:start', 'a:end', 'b:start']);

    bGate.open();
    await Promise.all([b, c]);
    expect(order).toEqual(['a:start', 'a:end', 'b:start', 'b:end', 'c:start']);
  });

  it('for any number of racing requests, they run strictly one after another in request order', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 8 }), async (n) => {
        const hub = createMemoryCrossTabHub();
        const tabs = Array.from({ length: n }, () => hub.newTab());
        const log: string[] = [];
        await Promise.all(
          tabs.map((tab, i) =>
            tab.withLock('k', async () => {
              log.push(`start${i}`);
              await flush();
              log.push(`end${i}`);
            }),
          ),
        );
        const expected = tabs.flatMap((_t, i) => [`start${i}`, `end${i}`]);
        expect(log).toEqual(expected);
      }),
    );
  });

  it('publishing on a channel nobody subscribed to does not throw', () => {
    const tab = createMemoryCrossTabHub().newTab();
    expect(() => tab.publish('nobody-home', { x: 1 })).not.toThrow();
  });

  it('a throwing subscriber does not stop delivery to the others', () => {
    const hub = createMemoryCrossTabHub();
    const sender = hub.newTab();
    const bad = hub.newTab();
    const good = hub.newTab();
    const got: unknown[] = [];
    bad.subscribe('c', () => {
      throw new Error('bad');
    });
    good.subscribe('c', (m) => got.push(m));
    expect(() => sender.publish('c', 7)).not.toThrow();
    expect(got).toEqual([7]);
  });
});
