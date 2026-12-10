import { describe, expect, it } from 'bun:test';
import type { LanguageModelV4CallOptions, LanguageModelV4GenerateResult } from '@ai-sdk/provider';
import { createRouter } from '../src';
import type { LoadableModel } from '../src/adapters/serial-model';
import { createTransformersJsAdapter } from '../src/adapters/transformers-js';
import { createWebllmAdapter } from '../src/adapters/webllm';
import { type AvailabilitySnapshot, canLoad } from '../src/availability';
import { createHealth } from '../src/health';
import { createLoadedModelsRecord, type LoadedModels, PAGE_LOADED_MODELS } from '../src/memory-budget';
import { pickPrepTargets } from '../src/prep-targets';
import type { DeviceCapabilities } from '../src/probes/device';
import type { Registry, RegistryEntry } from '../src/registry';
import { pickCandidates, type RouterDeps } from '../src/router';
import type { ModelId } from '../src/types/branded';
import {
  ALL_ENGINES,
  RESOLVED_TRANSFORMERS_PACKAGE,
  RESOLVED_WEBLLM_PACKAGES,
  transformersJsAdapter,
  webllm,
  webllmAdapter,
} from './helpers/local-engines';

/**
 * Seen in Chrome 158 with no Worker: a preparation loaded Qwen3.5-4B while
 * Qwen3.5-2B stayed loaded, and the page held about 11 GB. The memory gate
 * compared each model with the whole budget. It now subtracts the peak memory
 * of the OTHER models that stay loaded.
 *
 * Peak memory of the rows used here (catalog `peakMemoryMB`):
 *   SmolLM2-360M 1256, Qwen3.5-0.8B 2884, Qwen3.5-2B 5935, Qwen3.5-4B 9534,
 *   transformers.js Qwen2.5-0.5B 1393 and Qwen2.5-1.5B 4529.
 */

const SMOL = 'SmolLM2-360M-Instruct-q4f16_1-MLC';
const Q08 = 'Qwen3.5-0.8B-q4f16_1-MLC';
const Q2 = 'Qwen3.5-2B-q4f16_1-MLC';
const Q4 = 'Qwen3.5-4B-q4f16_1-MLC';

const webllmRow = (suffix: string): RegistryEntry => {
  const row = webllmAdapter.catalog.find((e) => e.id === `webllm/${suffix}`);
  if (row === undefined) throw new Error(`no webllm row ${suffix}`);
  return row;
};
const tjsRowWithPeak = (peak: number): RegistryEntry => {
  const row = transformersJsAdapter.catalog.find((e) => e.peakMemoryMB === peak);
  if (row === undefined) throw new Error(`no transformers.js row with peak ${peak}`);
  return row;
};

const MIB = 1024 * 1024;
/**
 * A budget where 0.8B (2884) fits alone and not beside 2B (5935): a device
 * that reports 16 GB. 8192 - 5935 = 2257 MB is left, which holds SmolLM2
 * (1256). On 12288 MB, 0.8B fits beside 2B, because 6353 MB is left.
 */
const TIGHT_MB = 8192;
/** A device that reports 24 GB: 0.8B fits beside 2B. */
const ROOMY_MB = 12288;
/** A 16 GB Chrome: half of the memory is the budget of the tab. */
const device = (tabBudgetMB: number): DeviceCapabilities => ({
  hasGPU: true,
  gpuMaxBuffer: 64_000 * MIB,
  memoryGB: tabBudgetMB / 512,
  tabBudgetMB,
});
const snapshot = (tabBudgetMB: number, loadedModels?: LoadedModels): AvailabilitySnapshot => ({
  device: device(tabBudgetMB),
  cachedModels: new Set<ModelId>(webllmAdapter.catalog.map((e) => e.id)),
  transformersJs: true,
  ...(loadedModels !== undefined && { loadedModels }),
});

const okResult: LanguageModelV4GenerateResult = {
  content: [{ type: 'text', text: 'ok' }],
  finishReason: { unified: 'stop', raw: 'stop' },
  usage: {
    inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: 1, text: 1, reasoning: undefined },
  },
  warnings: [],
};
const call: LanguageModelV4CallOptions = { prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] };

/** A provider model that loads (or fails to load) on its load step, then answers. */
const fakeModel = (opts: { readonly loadFails?: boolean } = {}): LoadableModel => {
  let loaded = false;
  const model: LoadableModel = {
    specificationVersion: 'v4',
    provider: 'fake',
    modelId: 'fake',
    supportedUrls: {},
    availability: () => Promise.resolve(loaded ? 'available' : 'downloadable'),
    async createSessionWithProgress() {
      if (opts.loadFails === true) throw new Error('the load failed');
      loaded = true;
      return model;
    },
    doGenerate: () => Promise.resolve(okResult),
    doStream: () => Promise.reject(new Error('streaming is not used here')),
  };
  return model;
};
const fakeWorker = (): Worker => ({ postMessage: () => {}, terminate: () => {} }) as unknown as Worker;

/** A WebLLM adapter around fakes, with its own record. Loads `suffix` by one call. */
async function webllmLoad(
  suffixes: readonly string[],
  opts: { readonly worker?: Worker; readonly loadFails?: boolean } = {},
): Promise<LoadedModels> {
  const record = createLoadedModelsRecord();
  const adapter = createWebllmAdapter(() => fakeModel(opts), RESOLVED_WEBLLM_PACKAGES, record);
  const builder = adapter.createProvider();
  for (const suffix of suffixes) {
    const model = builder.languageModel(suffix, {
      hasGPU: true,
      ...(opts.worker !== undefined && { workers: { webllm: opts.worker } }),
    });
    await Promise.resolve(model.doGenerate(call)).catch(() => undefined);
  }
  return record.view;
}

const NO_FLOOR = { privacy: 'any', costCeiling: 'standard', minLocalQuality: 0 } as const;
const webllmById = new Map(webllmAdapter.catalog.map((e) => [e.id, e]));
const prepIds = (av: AvailabilitySnapshot, byId: ReadonlyMap<ModelId, RegistryEntry> = webllmById): string[] =>
  pickPrepTargets(byId, { ...av, cachedModels: new Set() }, NO_FLOOR, (e) => e.quality, ALL_ENGINES).map((e) => e.id);

const registryOf = (entries: readonly RegistryEntry[]): Registry => {
  const byProvider = new Map<RegistryEntry['provider'], RegistryEntry[]>();
  for (const e of entries) byProvider.set(e.provider, [...(byProvider.get(e.provider) ?? []), e]);
  return { byId: new Map(entries.map((e) => [e.id, e])), byProvider };
};
const callIds = (av: AvailabilitySnapshot, entries: readonly RegistryEntry[] = webllmAdapter.catalog): string[] => {
  const deps: RouterDeps = {
    registry: registryOf(entries),
    local: ALL_ENGINES,
    health: createHealth(),
    config: NO_FLOOR,
    availability: av,
    resolveModel: () => {
      throw new Error('no call is made');
    },
    now: () => 0,
  };
  return pickCandidates(deps, call).map((e) => e.id);
};

describe('the adapters record a model when its load starts', () => {
  it('WebLLM with no Worker: the loaded model is in the record, not on a Worker', async () => {
    const loaded = await webllmLoad([Q2]);
    expect([...loaded.entries()]).toEqual([
      [webllmRow(Q2).id, { engine: 'webllm', peakMemoryMB: 5935, onWorker: false }],
    ]);
  });

  it('WebLLM on a Worker: the model is recorded as on a Worker', async () => {
    const loaded = await webllmLoad([Q2], { worker: fakeWorker() });
    expect(loaded.get(webllmRow(Q2).id)?.onWorker).toBe(true);
  });

  it('a WebLLM load that fails leaves the record', async () => {
    const loaded = await webllmLoad([Q2], { loadFails: true });
    expect(loaded.size).toBe(0);
  });

  it('transformers.js records its loaded model too, and a failed load leaves the record', async () => {
    const row = tjsRowWithPeak(4529);
    const suffix = row.id.slice('transformers-js/'.length);
    for (const loadFails of [false, true]) {
      const record = createLoadedModelsRecord();
      const adapter = createTransformersJsAdapter(
        () => fakeModel({ loadFails }),
        RESOLVED_TRANSFORMERS_PACKAGE,
        record,
      );
      const model = adapter.createProvider().languageModel(suffix, { hasGPU: true });
      await Promise.resolve(model.doGenerate(call)).catch(() => undefined);
      expect([...record.view.keys()]).toEqual(loadFails ? [] : [row.id]);
    }
  });
});

describe('with Qwen3.5-2B loaded on an 8192 MB budget (a device that reports 16 GB)', () => {
  it('2B never counts against itself: it still passes its own gate and stays call-eligible', async () => {
    const av = snapshot(8192, await webllmLoad([Q2]));
    expect(canLoad(webllmRow(Q2), av, ALL_ENGINES)).toBe(true);
    expect(callIds(av)).toContain(webllmRow(Q2).id);
  });

  it('4B (9534) is not a preparation target and not call-eligible', async () => {
    const av = snapshot(8192, await webllmLoad([Q2]));
    expect(prepIds(av)).not.toContain(webllmRow(Q4).id);
    expect(callIds(av)).not.toContain(webllmRow(Q4).id);
  });

  it('8192 MB: 0.8B (2884) fits the budget alone, but not the 2257 MB that 2B leaves', async () => {
    const alone = snapshot(TIGHT_MB);
    expect(prepIds(alone)).toContain(webllmRow(Q08).id);
    expect(callIds(alone)).toContain(webllmRow(Q08).id);

    const beside2B = snapshot(TIGHT_MB, await webllmLoad([Q2]));
    expect(prepIds(beside2B)).not.toContain(webllmRow(Q08).id);
    expect(callIds(beside2B)).not.toContain(webllmRow(Q08).id);
  });

  it('SmolLM2 (1256) fits after the subtraction: a target and call-eligible', async () => {
    const av = snapshot(8192, await webllmLoad([Q2]));
    expect(prepIds(av)).toContain(webllmRow(SMOL).id);
    expect(callIds(av)).toContain(webllmRow(SMOL).id);
  });
});

describe('with Qwen3.5-2B loaded on a 12288 MB budget (a device that reports 24 GB)', () => {
  it('0.8B (2884) fits the 6353 MB that 2B leaves', async () => {
    const av = snapshot(ROOMY_MB, await webllmLoad([Q2]));
    expect(prepIds(av)).toContain(webllmRow(Q08).id);
    expect(callIds(av)).toContain(webllmRow(Q08).id);
  });
});

describe('4B beside a loaded 2B, at budgets where only the subtraction decides', () => {
  it('12288 MB: 4B fits alone, not in the 6353 MB that 2B leaves', async () => {
    expect(prepIds(snapshot(12288))).toContain(webllmRow(Q4).id);
    const av = snapshot(12288, await webllmLoad([Q2]));
    expect(prepIds(av)).not.toContain(webllmRow(Q4).id);
    expect(callIds(av)).not.toContain(webllmRow(Q4).id);
  });

  it('16384 MB: 4B fits in the 10449 MB that 2B leaves', async () => {
    const av = snapshot(16384, await webllmLoad([Q2]));
    expect(prepIds(av)).toContain(webllmRow(Q4).id);
    expect(callIds(av)).toContain(webllmRow(Q4).id);
  });
});

describe('what stays loaded and counts', () => {
  it('2B (5935) fits 8192 MB alone, not the 5308 MB that a loaded 0.8B leaves', () => {
    expect(canLoad(webllmRow(Q2), snapshot(8192), ALL_ENGINES)).toBe(true);
    const record = createLoadedModelsRecord();
    record.started(webllmRow(Q08), false);
    expect(canLoad(webllmRow(Q2), snapshot(8192, record.view), ALL_ENGINES)).toBe(false);
  });

  it('2B on a Worker does not count against another WebLLM model: a load there would replace it', async () => {
    const av = snapshot(TIGHT_MB, await webllmLoad([Q2], { worker: fakeWorker() }));
    expect(prepIds(av)).toContain(webllmRow(Q08).id);
    expect(callIds(av)).toContain(webllmRow(Q08).id);
  });

  it('2B on a Worker counts against a transformers.js model: the two engines share the tab', async () => {
    const big = tjsRowWithPeak(4529);
    const small = tjsRowWithPeak(1393);
    const byId = new Map([big, small].map((e) => [e.id, e]));
    expect(prepIds(snapshot(8192), byId)).toContain(big.id);
    const av = snapshot(8192, await webllmLoad([Q2], { worker: fakeWorker() }));
    expect(prepIds(av, byId)).toEqual([small.id]);
    expect(callIds(av, [big, small])).toEqual([small.id]);
  });

  it('a loaded transformers.js model counts against a WebLLM model', () => {
    const record = createLoadedModelsRecord();
    record.started(tjsRowWithPeak(4529), false);
    const av = snapshot(8192, record.view);
    // 8192 - 4529 = 3663, below the 5935 of 2B.
    expect(canLoad(webllmRow(Q2), av, ALL_ENGINES)).toBe(false);
    expect(canLoad(webllmRow(SMOL), av, ALL_ENGINES)).toBe(true);
  });

  it('two loaded models both count', () => {
    const record = createLoadedModelsRecord();
    record.started(webllmRow(SMOL), false);
    record.started(webllmRow(Q08), false);
    // 12288 - 1256 - 2884 = 8148: 2B (5935) fits, 4B (9534) does not.
    const av = snapshot(12288, record.view);
    expect(canLoad(webllmRow(Q2), av, ALL_ENGINES)).toBe(true);
    expect(canLoad(webllmRow(Q4), av, ALL_ENGINES)).toBe(false);
  });

  it('two models that are both loaded do not shut each other out', () => {
    // A load that started without asking the gate again (the start of a
    // preparation, for example) can leave 2B and 0.8B loaded together. Each is
    // over the budget that the other leaves, and refusing either frees nothing.
    // At 8192 MB, 2B leaves 2257 (under 2884) and 0.8B leaves 5308 (under 5935).
    const record = createLoadedModelsRecord();
    record.started(webllmRow(Q2), false);
    record.started(webllmRow(Q08), false);
    const av = snapshot(TIGHT_MB, record.view);
    expect(canLoad(webllmRow(Q2), av, ALL_ENGINES)).toBe(true);
    expect(canLoad(webllmRow(Q08), av, ALL_ENGINES)).toBe(true);
    const ids = callIds(av);
    expect(ids).toContain(webllmRow(Q2).id);
    expect(ids).toContain(webllmRow(Q08).id);
    // A third model still meets both: 8192 - 5935 - 2884 is below zero.
    expect(ids).not.toContain(webllmRow(SMOL).id);
  });

  it('a row with no peak memory is not recorded: nothing known can be subtracted', () => {
    const record = createLoadedModelsRecord();
    const { peakMemoryMB: _drop, ...noPeak } = webllmRow(Q2);
    record.started(noPeak, false);
    expect(record.view.size).toBe(0);
  });
});

describe('the record is kept per load, not per catalog id', () => {
  it('two loads of one model: a failed load removes its own load only, and the model counts once', () => {
    const record = createLoadedModelsRecord();
    record.started(webllmRow(Q2), false);
    const second = record.started(webllmRow(Q2), false);
    // Counted once: 8192 - 5935 = 2257 leaves room for SmolLM2 (1256), not for 0.8B (2884).
    const av = snapshot(TIGHT_MB, record.view);
    expect(canLoad(webllmRow(SMOL), av, ALL_ENGINES)).toBe(true);
    expect(canLoad(webllmRow(Q08), av, ALL_ENGINES)).toBe(false);
    second?.failed();
    expect([...record.view.keys()]).toEqual([webllmRow(Q2).id]);
    expect(canLoad(webllmRow(Q08), snapshot(TIGHT_MB, record.view), ALL_ENGINES)).toBe(false);
  });

  it('a model with a load off a Worker is not on a Worker, whatever its other loads are', () => {
    const record = createLoadedModelsRecord();
    const onWorker = record.started(webllmRow(Q2), true);
    record.started(webllmRow(Q2), false);
    expect(record.view.get(webllmRow(Q2).id)?.onWorker).toBe(false);
    onWorker?.failed();
    expect(record.view.get(webllmRow(Q2).id)?.onWorker).toBe(false);
  });

  it('WebLLM: a failed load of a build for a Worker leaves the loaded build with no Worker in the record', async () => {
    // Router A (no Worker) loads 2B. Router B gives a Worker: `modelFor` makes a
    // new build of 2B, and the engine of the first build stays in the page. The
    // load of the second build fails.
    const record = createLoadedModelsRecord();
    const adapter = createWebllmAdapter(
      (_suffix, ctx) => fakeModel({ loadFails: ctx.workers?.webllm !== undefined }),
      RESOLVED_WEBLLM_PACKAGES,
      record,
    );
    const builder = adapter.createProvider();
    await builder.languageModel(Q2, { hasGPU: true }).doGenerate(call);
    const onWorker = builder.languageModel(Q2, { hasGPU: true, workers: { webllm: fakeWorker() } });
    await expect(Promise.resolve(onWorker.doGenerate(call))).rejects.toThrow(Error);
    expect([...record.view.entries()]).toEqual([
      [webllmRow(Q2).id, { engine: 'webllm', peakMemoryMB: 5935, onWorker: false }],
    ]);
  });
});

describe('createRouter hands the page record to the gate', () => {
  const config = { providers: { local: [webllm] } } as const;
  const availableIds = (r: ReturnType<typeof createRouter>): string[] =>
    r.control.candidates
      .get()
      .filter((c) => c.available)
      .map((c) => c.id);

  it('a model that the page loaded counts against the next router', () => {
    const av = snapshot(TIGHT_MB);
    expect(availableIds(createRouter(config, { availability: av, prep: 'off' }))).toContain(webllmRow(Q08).id);
    const load = PAGE_LOADED_MODELS.started(webllmRow(Q2), false);
    try {
      const ids = availableIds(createRouter(config, { availability: av, prep: 'off' }));
      expect(ids).toContain(webllmRow(Q2).id);
      expect(ids).not.toContain(webllmRow(Q08).id);
    } finally {
      load?.failed();
    }
  });

  it('a snapshot that states its own loaded models is used as given', () => {
    const record = createLoadedModelsRecord();
    record.started(webllmRow(Q2), false);
    const ids = availableIds(createRouter(config, { availability: snapshot(TIGHT_MB, record.view), prep: 'off' }));
    expect(ids).not.toContain(webllmRow(Q08).id);
  });
});

describe('the gate subtracts loaded models from the budget of a device with no tab budget', () => {
  it('half of the system memory, less the loaded models, is the budget', () => {
    // A snapshot made by hand with no `tabBudgetMB`: the budget is half of
    // 16 GB, 8192 MB. With 2B loaded, 8192 - 5935 = 2257 MB is left.
    const record = createLoadedModelsRecord();
    record.started(webllmRow(Q2), false);
    const av: AvailabilitySnapshot = {
      device: { hasGPU: true, gpuMaxBuffer: 64_000 * MIB, memoryGB: 16 },
      cachedModels: new Set<ModelId>(webllmAdapter.catalog.map((e) => e.id)),
      loadedModels: record.view,
    };
    expect(canLoad(webllmRow(SMOL), av, ALL_ENGINES)).toBe(true);
    expect(canLoad(webllmRow(Q08), av, ALL_ENGINES)).toBe(false);
  });
});

describe('a handle whose load already failed', () => {
  it('a second failed() throws nothing and leaves the record empty', () => {
    const record = createLoadedModelsRecord();
    const load = record.started(webllmRow(Q2), false);
    load?.failed();
    expect(() => load?.failed()).not.toThrow();
    expect(record.view.size).toBe(0);
  });

  it('a second failed() removes no later load of the same model', () => {
    const record = createLoadedModelsRecord();
    const first = record.started(webllmRow(Q2), false);
    first?.failed();
    record.started(webllmRow(Q2), false);
    first?.failed();
    expect([...record.view.keys()]).toEqual([webllmRow(Q2).id]);
    expect(canLoad(webllmRow(Q08), snapshot(TIGHT_MB, record.view), ALL_ENGINES)).toBe(false);
  });
});
