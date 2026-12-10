import { afterEach, describe, expect, it, setSystemTime } from 'bun:test';
import type { LanguageModelV4CallOptions } from '@ai-sdk/provider';
import {
  type Config,
  createRouter,
  LocalEnginePackageError,
  LocalWorkerHeldError,
  type PrepDeferredEvent,
  type PrepErrorEvent,
  type RegistryEntry,
  type RouterOptions,
  type UpgradeEvent,
} from '../src';
import transformersJsCatalogJson from '../src/adapters/transformers-js-catalog.json';
import webllmCatalogJson from '../src/adapters/webllm-catalog.json';
import type { AvailabilitySnapshot } from '../src/availability';
import { DEFAULT_MIN_LOCAL_QUALITY } from '../src/pipeline/constants';
import { type ModelId, modelIdOrThrow } from '../src/types/branded';
import { anthropicEndpoint } from './helpers/anthropic-endpoint';
import { untilEvent, untilSignal } from './helpers/await-signal';
import { transformersJs, webllm } from './helpers/local-engines';
import { offlineAnthropic } from './helpers/offline-provider';

/**
 * What `current.belowFloor` reads for a webllm model on a router that serves
 * it with no `minLocalQuality` and no `quality` override: its catalog
 * quality against the default floor.
 */
const belowDefaultFloor = (id: string): boolean => {
  const found = webllmCatalogJson.find((e) => e.id === id);
  if (found === undefined) throw new Error(`${id} is not in the webllm catalog`);
  return found.quality < DEFAULT_MIN_LOCAL_QUALITY;
};

/**
 * The options of `createRouter()` and of `control.with()`, seen from outside:
 * which connections switch background preparation off, what a `with()` child
 * keeps and what it replaces, what a pinned model reports, and what a failed
 * preparation leaves behind.
 *
 * Two browser globals are stood in for, as `tests/progressive.test.ts` and
 * `tests/properties-contracts.test.ts` already do: `navigator.connection`
 * (an `EventTarget` with the two fields the router reads) and
 * `sessionStorage` (a map). Each is restored after every test.
 */

const callOptions = (): LanguageModelV4CallOptions => ({
  prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
});

const MIB = 1024 * 1024;

const roomyDevice: AvailabilitySnapshot = {
  device: { hasGPU: true, gpuMaxBuffer: 64_000 * MIB, memoryGB: 64, tabBudgetMB: 64_000 },
  cachedModels: new Set<ModelId>(),
};

const mixed = { providers: { anthropic: offlineAnthropic, local: [webllm] } };

/** A loader that never finishes on its own; it rejects when the router aborts it. */
function hangingLoader(): { readonly loadEngine: NonNullable<RouterOptions['loadEngine']>; aborted: boolean } {
  const state = {
    aborted: false,
    loadEngine: (_id: ModelId, signal: AbortSignal): Promise<void> =>
      new Promise<void>((_resolve, reject) => {
        signal.addEventListener('abort', () => {
          state.aborted = true;
          reject(new DOMException('aborted', 'AbortError'));
        });
      }),
  };
  return state;
}

describe('the connection decides whether a model is prepared in the background', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis.navigator, 'connection');
  afterEach(() => {
    Reflect.deleteProperty(globalThis.navigator, 'connection');
    if (original !== undefined) Object.defineProperty(globalThis.navigator, 'connection', original);
    setSystemTime();
  });

  /** `navigator.connection` with the two fields the router reads and a `change` event. */
  function installConnection(initial: { saveData?: boolean; effectiveType?: string }): {
    set(next: { saveData?: boolean; effectiveType?: string }): void;
  } {
    let state = initial;
    const target = new EventTarget();
    Object.defineProperty(target, 'saveData', { get: () => state.saveData });
    Object.defineProperty(target, 'effectiveType', { get: () => state.effectiveType });
    Object.defineProperty(globalThis.navigator, 'connection', { configurable: true, get: () => target });
    return {
      set(next) {
        state = next;
        target.dispatchEvent(new Event('change'));
      },
    };
  }

  /** Builds a router, asks for the preparation explicitly, and says whether the loader ran. */
  function loaderRuns(prep: RouterOptions['prep']): boolean {
    let calls = 0;
    const r = createRouter(mixed, {
      availability: roomyDevice,
      ...(prep !== undefined && { prep }),
      loadEngine: async () => {
        calls++;
      },
    });
    r.control.warm();
    return calls > 0;
  }

  for (const effectiveType of ['slow-2g', '2g', '3g']) {
    it(`a ${effectiveType} connection switches preparation off, warm() included`, () => {
      installConnection({ effectiveType });
      expect(loaderRuns(undefined)).toBe(false);
    });
  }

  it('a 4g connection, a connection that says nothing, and no connection info all allow it', () => {
    installConnection({ effectiveType: '4g' });
    expect(loaderRuns(undefined)).toBe(true);
    installConnection({ saveData: false });
    expect(loaderRuns(undefined)).toBe(true);
    installConnection({});
    expect(loaderRuns(undefined)).toBe(true);
  });

  it('every form of the prep option respects Data Saver unless it says otherwise', () => {
    installConnection({ saveData: true });
    expect(loaderRuns(undefined)).toBe(false);
    expect(loaderRuns('sequential')).toBe(false);
    expect(loaderRuns('concurrent')).toBe(false);
    expect(loaderRuns({})).toBe(false);
    expect(loaderRuns({ mode: 'concurrent' })).toBe(false);
    expect(loaderRuns({ budgetMs: 1000 })).toBe(false);
    expect(loaderRuns({ respectsConnection: true })).toBe(false);
    expect(loaderRuns({ respectsConnection: false })).toBe(true);
    expect(loaderRuns({ mode: 'concurrent', respectsConnection: false })).toBe(true);
    // 'off' stays off whatever the connection says.
    expect(loaderRuns({ mode: 'off', respectsConnection: false })).toBe(false);
  });

  it('a connection that is slow at construction says why to a listener attached in the same tick, once', async () => {
    installConnection({ saveData: true });
    const best = [...webllmCatalogJson].sort((a, b) => b.quality - a.quality)[0];
    if (best === undefined) throw new Error('webllm catalog empty');
    const r = createRouter(mixed, { availability: roomyDevice, loadEngine: async () => {} });
    const deferred: PrepDeferredEvent[] = [];
    r.control.on('prep-deferred', (e) => deferred.push(e));

    // The event waits one microtask, so the caller holds `control` first.
    expect(deferred).toEqual([]);
    await Promise.resolve();
    expect(deferred).toEqual([{ target: best.id, reason: 'network' }]);

    // Nothing announces it a second time: not warm(), not a call.
    r.control.warm();
    try {
      await r.model.doGenerate(callOptions());
    } catch {
      /* the offline provider rejects the call */
    }
    expect(deferred).toEqual([{ target: best.id, reason: 'network' }]);
  });

  it('a slow connection at construction says nothing when preparation was switched off by the caller', async () => {
    installConnection({ saveData: true });
    const r = createRouter(mixed, { availability: roomyDevice, prep: 'off' });
    const deferred: PrepDeferredEvent[] = [];
    r.control.on('prep-deferred', (e) => deferred.push(e));

    await Promise.resolve();

    expect(deferred).toEqual([]);
  });

  it('a connection that turns slow aborts the download in flight and says why', async () => {
    const connection = installConnection({ effectiveType: '4g' });
    const loader = hangingLoader();
    const r = createRouter(mixed, { availability: roomyDevice, loadEngine: loader.loadEngine });
    const deferred: PrepDeferredEvent[] = [];
    r.control.on('prep-deferred', (e) => deferred.push(e));
    r.control.warm();
    expect(r.control.status.get()).toBe('preparing');

    connection.set({ effectiveType: '3g' });
    await untilSignal(r.control.status, (s) => s === 'ready');

    expect(loader.aborted).toBe(true);
    expect(deferred).toHaveLength(1);
    expect(deferred[0]?.reason).toBe('network');
    expect(deferred[0]?.target.startsWith('webllm/')).toBe(true);
  });

  // A preparation that ends with no error (the connection turned slow) marks
  // no health, so no health change tells the controls to look again. The end
  // of the preparation itself must do it.
  it('a preparation that the connection ends, with no error, still makes the control look again', async () => {
    const t0 = 1_800_000_000_000;
    setSystemTime(new Date(t0));
    const connection = installConnection({ effectiveType: '4g' });
    const endpoint = anthropicEndpoint();
    const loader = hangingLoader();
    const r = createRouter(
      {
        providers: { anthropic: { apiKey: 'sk-test', fetch: endpoint.fetch }, local: [webllm] },
        costCeiling: 'high',
        // Two anthropic models share the best step. The 0.95 gives the scenario one best model.
        quality: (e: RegistryEntry): number | null =>
          e.local ? 0.8 : e.id === 'anthropic/claude-fable-5-2' ? 0.95 : null,
      },
      { availability: roomyDevice, loadEngine: loader.loadEngine },
    );
    const [best, second] = r.control.candidates
      .get()
      .map((c) => c.id)
      .filter((id) => id.startsWith('anthropic/'));
    if (best === undefined || second === undefined) throw new Error('the anthropic catalog needs two entries');

    // The best model fails once. The call settles, and the preparation starts.
    endpoint.failing.add(best.slice(best.indexOf('/') + 1));
    await r.model.doGenerate(callOptions());
    expect(r.control.status.get()).toBe('preparing');
    const child = r.control.with({});
    expect(child.control.current.get().id).toBe(second);
    const upgrades: UpgradeEvent[] = [];
    child.control.on('upgrade', (e) => upgrades.push(e));

    // The cooldown of the best model is over when the connection turns slow.
    setSystemTime(new Date(t0 + 10 * 60_000));
    endpoint.failing.clear();
    connection.set({ effectiveType: '3g' });
    await untilSignal(r.control.status, (s) => s === 'ready');

    expect(loader.aborted).toBe(true);
    expect(upgrades).toEqual([{ from: second, to: best }]);
    expect(child.control.current.get().id).toBe(best);
  });

  it('a connection change that leaves the connection fast does not touch the download', () => {
    const connection = installConnection({ effectiveType: '4g' });
    const loader = hangingLoader();
    const r = createRouter(mixed, { availability: roomyDevice, loadEngine: loader.loadEngine });
    const deferred: PrepDeferredEvent[] = [];
    r.control.on('prep-deferred', (e) => deferred.push(e));
    r.control.warm();

    connection.set({ effectiveType: '4g', saveData: false });

    expect(loader.aborted).toBe(false);
    expect(r.control.status.get()).toBe('preparing');
    expect(deferred).toEqual([]);
  });

  it('a slow connection is ignored when the consumer opted out of the connection check', () => {
    const connection = installConnection({ effectiveType: '4g' });
    const loader = hangingLoader();
    const r = createRouter(mixed, {
      availability: roomyDevice,
      loadEngine: loader.loadEngine,
      prep: { respectsConnection: false },
    });
    const deferred: PrepDeferredEvent[] = [];
    r.control.on('prep-deferred', (e) => deferred.push(e));
    r.control.warm();

    connection.set({ saveData: true });

    expect(loader.aborted).toBe(false);
    expect(r.control.status.get()).toBe('preparing');
    expect(deferred).toEqual([]);
  });

  it('a connection that turns slow when nothing is downloading reports nothing', async () => {
    const connection = installConnection({ effectiveType: '4g' });
    const r = createRouter(mixed, { availability: roomyDevice, loadEngine: async () => {} });
    const deferred: PrepDeferredEvent[] = [];
    r.control.on('prep-deferred', (e) => deferred.push(e));

    // Before any preparation started.
    connection.set({ saveData: true });
    expect(deferred).toEqual([]);

    // After a preparation finished.
    connection.set({ effectiveType: '4g' });
    const upgraded = untilEvent(r.control, 'upgrade');
    r.control.warm();
    await upgraded;
    connection.set({ saveData: true });
    expect(deferred).toEqual([]);
    expect(r.control.status.get()).toBe('ready');
  });
});

describe('control.with(): what a child keeps and what it replaces', () => {
  const cloud: Config = { providers: { anthropic: offlineAnthropic }, costCeiling: 'high' };

  it('a child takes its own quality override, and keeps the parent override when it gives none', () => {
    const plain = createRouter(cloud);
    const ids = plain.control.candidates.get().map((c) => c.id);
    const [top, , third] = ids;
    if (top === undefined || third === undefined) throw new Error('the anthropic catalog needs three entries');
    expect(plain.control.current.get().id).toBe(top);

    // A child override reorders the child only.
    const boosted = plain.control.with({ quality: { [third]: 1 } });
    expect(boosted.control.current.get().id).toBe(third);
    expect(boosted.control.candidates.get()[0]).toEqual({ id: third, score: 1, available: true });
    expect(plain.control.current.get().id).toBe(top);
    expect(plain.control.with({}).control.candidates.get()).toEqual(plain.control.candidates.get());

    // A parent override reaches a child that gives none, and a grandchild.
    const parent = createRouter({ ...cloud, quality: { [third]: 1 } });
    expect(parent.control.current.get().id).toBe(third);
    const child = parent.control.with({});
    expect(child.control.candidates.get()).toEqual(parent.control.candidates.get());
    expect(child.control.with({}).control.current.get().id).toBe(third);

    // A child override replaces the parent override instead of merging with it.
    const replaced = parent.control.with({ quality: { [top]: 0.99 } });
    expect(replaced.control.current.get().id).toBe(top);
    expect(replaced.control.candidates.get().find((c) => c.id === third)?.score).toBe(
      plain.control.candidates.get().find((c) => c.id === third)?.score,
    );
  });

  it('a child can narrow privacy to local, and a local parent stays local in its children', () => {
    const cachedId = modelIdOrThrow(webllmCatalogJson[0]?.id ?? '');
    const availability: AvailabilitySnapshot = { ...roomyDevice, cachedModels: new Set([cachedId]) };
    const any = createRouter(mixed, { availability, prep: 'off' });
    expect(any.control.candidates.get().some((c) => c.id.startsWith('anthropic/'))).toBe(true);

    const local = any.control.with({ privacy: 'local' });
    expect(local.control.candidates.get().length).toBeGreaterThan(0);
    for (const c of local.control.candidates.get()) expect(c.id.startsWith('webllm/')).toBe(true);

    const localParent = createRouter({ ...mixed, privacy: 'local' }, { availability, prep: 'off' });
    for (const c of localParent.control.with({}).control.candidates.get()) {
      expect(c.id.startsWith('webllm/')).toBe(true);
    }
    expect(localParent.control.with({ privacy: 'any' }).control.candidates.get()).toEqual(any.control.candidates.get());
  });

  it('a pin on the best servable model is not degraded; a pin on a model that cannot be served is', () => {
    const r = createRouter(cloud);
    const top = r.control.current.get().id;
    expect(r.control.with({ pin: top }).control.current.get()).toEqual({
      id: top,
      provider: 'anthropic',
      local: false,
      degraded: false,
      belowFloor: false,
    });

    // No GPU, nothing cached: no webllm model can be served, pinned or not.
    const localOnly = createRouter({ providers: { local: [webllm] } }, { prep: 'off' });
    const pin = webllmCatalogJson[0]?.id ?? '';
    expect(localOnly.control.with({ pin }).control.current.get()).toEqual({
      id: pin,
      provider: 'webllm',
      local: true,
      degraded: true,
      belowFloor: belowDefaultFloor(pin),
    });
  });
});

describe('what a failed preparation leaves behind', () => {
  it('every target whose download failed is marked unhealthy, so it is no longer offered as servable', async () => {
    // transformers-js entries are servable without a cache entry once the engine is supported.
    const availability: AvailabilitySnapshot = { ...roomyDevice, transformersJs: true };
    const tried: ModelId[] = [];
    // minLocalQuality: 0 because this test is about health after a failed
    // download. The default floor keeps the small models out of the candidates.
    const r = createRouter(
      { providers: { anthropic: offlineAnthropic, local: [transformersJs] }, minLocalQuality: 0 },
      {
        availability,
        loadEngine: async (id) => {
          tried.push(id);
          throw new Error('download failed');
        },
      },
    );
    const transformersIds = transformersJsCatalogJson.map((e) => e.id);
    const servable = (): string[] =>
      r.control.candidates
        .get()
        .filter((c) => c.available && c.id.startsWith('transformers-js/'))
        .map((c) => c.id);
    expect(servable().sort()).toEqual([...transformersIds].sort());

    const exhausted = untilEvent(r.control, 'prep-error', (e) => e.final);
    r.control.warm();
    await exhausted;

    expect(tried.length).toBe(transformersIds.length);
    expect(servable()).toEqual([]);
    expect(r.control.status.get()).toBe('ready');
    expect(r.control.progress.get()).toBeNull();
  });

  it('the only target fails: nothing is promoted and the degraded current stays degraded', async () => {
    // A GPU buffer that fits the smallest webllm model and no other, and a
    // quality override that makes that model the first choice.
    const smallest = [...webllmCatalogJson].sort((a, b) => (a.vramMB ?? 0) - (b.vramMB ?? 0))[0];
    if (smallest === undefined) throw new Error('webllm catalog empty — edit the catalog by hand');
    const upgrades: UpgradeEvent[] = [];
    const r = createRouter(
      { providers: { local: [webllm] }, quality: { [smallest.id]: 1 } },
      {
        availability: {
          device: { hasGPU: true, gpuMaxBuffer: (smallest.vramMB ?? 0) * MIB, memoryGB: 64, tabBudgetMB: 64_000 },
          cachedModels: new Set(),
        },
        loadEngine: async () => {
          throw new Error('download failed');
        },
      },
    );
    const before = r.control.current.get();
    expect(before).toEqual({ id: smallest.id, provider: 'webllm', local: true, degraded: true, belowFloor: false });
    r.control.on('upgrade', (e) => upgrades.push(e));
    const failed = untilEvent(r.control, 'prep-error');
    r.control.warm();

    expect(await failed).toMatchObject({ id: smallest.id, final: true });
    expect(upgrades).toEqual([]);
    expect(r.control.current.get()).toEqual(before);
    expect(r.control.status.get()).toBe('ready');
  });
});

describe('health survives into the next router of the same browser session', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  afterEach(() => {
    Reflect.deleteProperty(globalThis, 'sessionStorage');
    if (original !== undefined) Object.defineProperty(globalThis, 'sessionStorage', original);
  });

  it('a preparation that its engine refused marks no health, and the engine is reported once', async () => {
    const store = new Map<string, string>();
    Object.defineProperty(globalThis, 'sessionStorage', {
      configurable: true,
      value: {
        getItem: (k: string): string | null => store.get(k) ?? null,
        setItem: (k: string, val: string): void => {
          store.set(k, val);
        },
      },
    });
    // What a preparation meets when the package of the engine is absent. The
    // refusal is for the engine, so every other target of it is refused too.
    const refusal = new LocalEnginePackageError(
      'transformers-js',
      '@browser-ai/transformers-js',
      new Error("Cannot find package '@browser-ai/transformers-js'"),
    );
    const tried: ModelId[] = [];
    const prepErrors: PrepErrorEvent[] = [];
    const r = createRouter(
      { providers: { anthropic: offlineAnthropic, local: [transformersJs] }, minLocalQuality: 0 },
      {
        availability: { ...roomyDevice, transformersJs: true },
        loadEngine: async (id) => {
          tried.push(id);
          throw refusal;
        },
      },
    );
    expect(transformersJsCatalogJson.length).toBeGreaterThan(1);
    const servable = (): string[] =>
      r.control.candidates
        .get()
        .filter((c) => c.available && c.id.startsWith('transformers-js/'))
        .map((c) => c.id);
    const before = servable();
    r.control.on('prep-error', (e) => prepErrors.push(e));
    const exhausted = untilEvent(r.control, 'prep-error', (e) => e.final);
    r.control.warm();
    await exhausted;

    // One load, one event: the other targets of the engine are not started.
    expect(tried).toHaveLength(1);
    expect(prepErrors).toHaveLength(1);
    expect(prepErrors[0]?.error.cause).toBe(refusal);
    expect(prepErrors[0]?.id).toBe(tried[0] as string);
    // Nothing reached the storage that survives a reload, and no model went unhealthy.
    expect(store.size).toBe(0);
    expect(servable()).toEqual(before);
    expect(r.control.status.get()).toBe('ready');
  });

  it('an unusable engine ends its own targets only: the targets of the other engine are still tried', async () => {
    const tried: ModelId[] = [];
    const prepErrors: PrepErrorEvent[] = [];
    const r = createRouter(
      {
        providers: { anthropic: offlineAnthropic, local: [webllm, transformersJs] },
        minLocalQuality: 0,
      },
      {
        availability: { ...roomyDevice, transformersJs: true },
        loadEngine: async (id) => {
          tried.push(id);
          const engine = id.startsWith('webllm/') ? 'webllm' : 'transformers-js';
          throw new LocalEnginePackageError(engine, `@browser-ai/${engine}`, new Error('absent'));
        },
      },
    );
    r.control.on('prep-error', (e) => prepErrors.push(e));
    const exhausted = untilEvent(r.control, 'prep-error', (e) => e.final);
    r.control.warm();
    await exhausted;

    // One load per engine, in the order of the targets, and one event for each.
    expect(tried.map((id) => id.split('/')[0])).toEqual(['webllm', 'transformers-js']);
    expect(prepErrors.map((e) => [e.id, e.final])).toEqual([
      [tried[0] as string, false],
      [tried[1] as string, true],
    ]);
  });

  it('a Worker held by another model ends no engine: every other target is still tried', async () => {
    const tried: ModelId[] = [];
    const r = createRouter(
      { providers: { anthropic: offlineAnthropic, local: [webllm] }, minLocalQuality: 0 },
      {
        availability: roomyDevice,
        loadEngine: async (id) => {
          tried.push(id);
          throw new LocalWorkerHeldError('webllm', 'webllm/holder', id);
        },
      },
    );
    const exhausted = untilEvent(r.control, 'prep-error', (e) => e.final);
    r.control.warm();
    await exhausted;

    expect(webllmCatalogJson.length).toBeGreaterThan(1);
    expect(tried).toHaveLength(webllmCatalogJson.length);
    expect(new Set(tried).size).toBe(tried.length);
  });

  it('a model that failed with an auth error is still unhealthy for a router built afterwards', async () => {
    const store = new Map<string, string>();
    Object.defineProperty(globalThis, 'sessionStorage', {
      configurable: true,
      value: {
        getItem: (k: string): string | null => store.get(k) ?? null,
        setItem: (k: string, val: string): void => {
          store.set(k, val);
        },
      },
    });
    const unauthorized: typeof globalThis.fetch = Object.assign(
      (): Promise<Response> => Promise.resolve(new Response('{}', { status: 401 })),
      { preconnect: (): void => {} },
    );
    const config = { providers: { anthropic: { apiKey: 'sk-revoked', fetch: unauthorized } } };

    const first = createRouter(config);
    const ids = first.control.candidates.get().map((c) => c.id);
    expect(first.control.candidates.get().every((c) => c.available)).toBe(true);
    await Promise.resolve(first.model.doGenerate(callOptions())).catch(() => {});
    const unhealthy = first.control.candidates
      .get()
      .filter((c) => !c.available)
      .map((c) => c.id);
    expect(unhealthy.length).toBeGreaterThan(0);

    const second = createRouter(config);
    expect(
      second.control.candidates
        .get()
        .filter((c) => !c.available)
        .map((c) => c.id),
    ).toEqual(unhealthy);
    expect(second.control.candidates.get().map((c) => c.id)).toEqual(ids);
  });
});
