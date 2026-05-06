import { describe, expect, it } from 'bun:test';
import { createBrowserCrossTab, createMemoryCrossTabHub, NO_CROSS_TAB, withCrossTab } from '../src/cross-tab';

const wait = (ms: number) => new Promise<void>((res) => setTimeout(res, ms));

describe('NO_CROSS_TAB (single-instance fallback)', () => {
  it('withLock executes fn directly without any contention', async () => {
    let ran = false;
    const out = await NO_CROSS_TAB.withLock('any', async () => {
      ran = true;
      return 'result';
    });
    expect(ran).toBe(true);
    expect(out).toBe('result');
  });

  it('publish/subscribe are no-ops (no echo, no error)', () => {
    let received = 0;
    const off = NO_CROSS_TAB.subscribe('chan', () => {
      received++;
    });
    NO_CROSS_TAB.publish('chan', { hi: true });
    off();
    expect(received).toBe(0);
  });
});

describe('createBrowserCrossTab', () => {
  it('returns NO_CROSS_TAB-equivalent behaviour when navigator.locks is missing (Bun env)', async () => {
    const ct = createBrowserCrossTab();
    let ran = false;
    await ct.withLock('any', async () => {
      ran = true;
    });
    expect(ran).toBe(true);
  });
});

describe('createMemoryCrossTabHub', () => {
  it('newTab() returns a CrossTab; multiple tabs share lock state', async () => {
    const hub = createMemoryCrossTabHub();
    const tabA = hub.newTab();
    const tabB = hub.newTab();

    let aDone = false;
    let bDone = false;
    const aPromise = tabA.withLock('shared', async () => {
      await wait(20);
      aDone = true;
    });
    const bPromise = tabB.withLock('shared', async () => {
      // Should run only after A releases.
      expect(aDone).toBe(true);
      bDone = true;
    });
    await Promise.all([aPromise, bPromise]);
    expect(bDone).toBe(true);
  });

  it('publish reaches other tabs but does not echo to sender', () => {
    const hub = createMemoryCrossTabHub();
    const tabA = hub.newTab();
    const tabB = hub.newTab();
    let aReceived = 0;
    let bReceived = 0;
    tabA.subscribe('chan', () => {
      aReceived++;
    });
    tabB.subscribe('chan', () => {
      bReceived++;
    });
    tabA.publish('chan', { msg: 1 });
    expect(aReceived).toBe(0);
    expect(bReceived).toBe(1);
  });

  it('unsubscribe stops further deliveries to that handler', () => {
    const hub = createMemoryCrossTabHub();
    const tabA = hub.newTab();
    const tabB = hub.newTab();
    let received = 0;
    const off = tabB.subscribe('chan', () => {
      received++;
    });
    tabA.publish('chan', { msg: 1 });
    off();
    tabA.publish('chan', { msg: 2 });
    expect(received).toBe(1);
  });

  it('three tabs racing on the same lock: exactly one runs at a time', async () => {
    const hub = createMemoryCrossTabHub();
    const t1 = hub.newTab();
    const t2 = hub.newTab();
    const t3 = hub.newTab();
    let active = 0;
    let maxConcurrent = 0;
    const work = (tab: ReturnType<typeof hub.newTab>) =>
      tab.withLock('only-one', async () => {
        active++;
        maxConcurrent = Math.max(maxConcurrent, active);
        await wait(10);
        active--;
      });
    await Promise.all([work(t1), work(t2), work(t3)]);
    expect(maxConcurrent).toBe(1);
  });

  it('lock released even when fn throws', async () => {
    const hub = createMemoryCrossTabHub();
    const tabA = hub.newTab();
    const tabB = hub.newTab();
    let bRan = false;
    const aPromise = tabA.withLock('shared', async () => {
      await wait(10);
      throw new Error('boom');
    });
    const bPromise = tabB.withLock('shared', async () => {
      bRan = true;
    });
    await aPromise.catch(() => {});
    await bPromise;
    expect(bRan).toBe(true);
  });
});

describe('withCrossTab', () => {
  const TARGET = 'webllm/Llama-3.2-1B-Instruct-q4f16_1-MLC';

  /** Stub inner loader that simulates WebLLM's cache-aware engine.reload. */
  const makeSharedInner = () => {
    const cached = new Set<string>();
    let downloadCount = 0;
    const inner = async (target: string, _signal: AbortSignal, onProgress: (p: number) => void) => {
      if (cached.has(target)) {
        onProgress(1);
        return;
      }
      downloadCount++;
      onProgress(0.5);
      await wait(20);
      onProgress(1);
      cached.add(target);
    };
    return { inner, downloads: () => downloadCount };
  };

  it('two tabs: leader downloads, follower receives progress without re-downloading', async () => {
    const hub = createMemoryCrossTabHub();
    const tabA = hub.newTab();
    const tabB = hub.newTab();
    const { inner, downloads } = makeSharedInner();

    const aProgress: number[] = [];
    const bProgress: number[] = [];

    const aPromise = withCrossTab(tabA, inner)(TARGET, new AbortController().signal, (p) => aProgress.push(p));
    const bPromise = withCrossTab(tabB, inner)(TARGET, new AbortController().signal, (p) => bProgress.push(p));

    await Promise.all([aPromise, bPromise]);

    expect(downloads()).toBe(1);
    expect(aProgress).toContain(1);
    expect(bProgress).toContain(1);
    // Follower mirrored leader's mid-progress broadcast (0.5)
    expect(bProgress).toContain(0.5);
  });

  it('three tabs racing on the same target: exactly one downloads', async () => {
    const hub = createMemoryCrossTabHub();
    const tabs = [hub.newTab(), hub.newTab(), hub.newTab()];
    const { inner, downloads } = makeSharedInner();

    await Promise.all(tabs.map((tab) => withCrossTab(tab, inner)(TARGET, new AbortController().signal, () => {})));

    expect(downloads()).toBe(1);
  });

  it('NO_CROSS_TAB single-instance: inner runs every time (no cross-tab elision)', async () => {
    const { inner, downloads } = makeSharedInner();
    await withCrossTab(NO_CROSS_TAB, inner)(TARGET, new AbortController().signal, () => {});
    await withCrossTab(NO_CROSS_TAB, inner)(TARGET, new AbortController().signal, () => {});
    // Second call hits the inner's own cache check → still 1 download.
    expect(downloads()).toBe(1);
  });

  it('inner loader error propagates and lock releases for the next caller', async () => {
    const hub = createMemoryCrossTabHub();
    const tabA = hub.newTab();
    const tabB = hub.newTab();
    let aThrew = false;
    let bRan = false;

    const aPromise = withCrossTab(tabA, async () => {
      await wait(10);
      throw new Error('out of memory');
    })(TARGET, new AbortController().signal, () => {});

    const bPromise = withCrossTab(tabB, async () => {
      bRan = true;
    })(TARGET, new AbortController().signal, () => {});

    try {
      await aPromise;
    } catch {
      aThrew = true;
    }
    await bPromise;

    expect(aThrew).toBe(true);
    expect(bRan).toBe(true);
  });
});
