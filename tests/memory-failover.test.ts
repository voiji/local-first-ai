import { describe, expect, it } from 'bun:test';
import type {
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4GenerateResult,
  LanguageModelV4StreamResult,
} from '@ai-sdk/provider';
import type { LoadableModel } from '../src/adapters/serial-model';
import { createWebllmAdapter } from '../src/adapters/webllm';
import type { AvailabilitySnapshot } from '../src/availability';
import { LocalMemoryBudgetError, RouterError } from '../src/errors';
import { type AttemptEvent, createEvents } from '../src/events';
import { createHealth } from '../src/health';
import { createLoadedModelsRecord } from '../src/memory-budget';
import type { Registry, RegistryEntry } from '../src/registry';
import { createRoutingModel } from '../src/router';
import type { ModelId } from '../src/types/branded';
import { ALL_ENGINES, RESOLVED_WEBLLM_PACKAGES, webllmAdapter } from './helpers/local-engines';

/**
 * Review finding F1 (row ai-router-05f). `pickCandidates` gates every
 * candidate of a call when the call begins, before any load. In an 8192 MB tab
 * with nothing loaded, Qwen3.5-2B (5935 MB) and Qwen3.5-0.8B (2884 MB) both
 * pass. 2B ranks first, loads, and then its generation fails. 2B stays in the
 * page. Without a second check the call went on to load 0.8B beside it, and
 * the page held 8819 MB. The router now asks the gate again before each
 * candidate after the first, and refuses 0.8B as a refusal: no load, no health
 * mark, and the refusal is in the attempts of the exhausted error.
 *
 * The finding was seen at 8192 MB (a device that reports 16 GB). The 2B row
 * holds its load spike (5935 MB), so 8192 MB is again the case where 0.8B does
 * not fit beside 2B. 12288 MB keeps the case where it does.
 */

const Q08 = 'Qwen3.5-0.8B-q4f16_1-MLC';
const Q2 = 'Qwen3.5-2B-q4f16_1-MLC';

const webllmRow = (suffix: string): RegistryEntry => {
  const row = webllmAdapter.catalog.find((e) => e.id === `webllm/${suffix}`);
  if (row === undefined) throw new Error(`no webllm row ${suffix}`);
  return row;
};

const MIB = 1024 * 1024;
/** 8192 - 5935 = 2257 MB is left beside 2B, under the 2884 MB of 0.8B. */
const TIGHT_MB = 8192;
/** 12288 - 5935 = 6353 MB is left beside 2B, which holds the 2884 MB of 0.8B. */
const ROOMY_MB = 12288;
const call: LanguageModelV4CallOptions = { prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] };
const okResult: LanguageModelV4GenerateResult = {
  content: [{ type: 'text', text: 'ok' }],
  finishReason: { unified: 'stop', raw: 'stop' },
  usage: {
    inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: 1, text: 1, reasoning: undefined },
  },
  warnings: [],
};

/** A provider model whose load succeeds. Its generation fails when `generationFails`. */
const fakeModel = (generationFails: boolean, loads: string[], suffix: string): LoadableModel => {
  let loaded = false;
  const fail = (): Promise<never> => Promise.reject(new Error(`the generation of ${suffix} failed`));
  const model: LoadableModel = {
    specificationVersion: 'v4',
    provider: 'fake',
    modelId: suffix,
    supportedUrls: {},
    availability: () => Promise.resolve(loaded ? 'available' : 'downloadable'),
    async createSessionWithProgress() {
      loads.push(suffix);
      loaded = true;
      return model;
    },
    doGenerate: () => (generationFails ? fail() : Promise.resolve(okResult)),
    doStream: (): PromiseLike<LanguageModelV4StreamResult> =>
      generationFails
        ? fail()
        : Promise.resolve({
            stream: new ReadableStream({
              start(controller) {
                controller.enqueue({ type: 'text-start', id: '1' });
                controller.enqueue({ type: 'text-delta', id: '1', delta: 'ok' });
                controller.enqueue({ type: 'text-end', id: '1' });
                controller.enqueue({ type: 'finish', finishReason: okResult.finishReason, usage: okResult.usage });
                controller.close();
              },
            }),
          }),
  };
  return model;
};

/** A router over 2B and 0.8B, both cached, with 2B's generation failing. */
function setup(tabBudgetMB: number, pin?: ModelId) {
  const loads: string[] = [];
  const record = createLoadedModelsRecord();
  const adapter = createWebllmAdapter(
    (suffix) => fakeModel(suffix === Q2, loads, suffix),
    RESOLVED_WEBLLM_PACKAGES,
    record,
  );
  const builder = adapter.createProvider();
  const entries = [webllmRow(Q2), webllmRow(Q08)];
  const registry: Registry = {
    byId: new Map(entries.map((e) => [e.id, e])),
    byProvider: new Map([['webllm', entries]]),
  };
  const availability: AvailabilitySnapshot = {
    device: { hasGPU: true, gpuMaxBuffer: 64_000 * MIB, memoryGB: tabBudgetMB / 512, tabBudgetMB },
    cachedModels: new Set<ModelId>(entries.map((e) => e.id)),
    loadedModels: record.view,
  };
  const health = createHealth();
  const router: LanguageModelV4 = createRoutingModel({
    local: ALL_ENGINES,
    registry,
    health,
    config: { privacy: 'any', costCeiling: 'standard', minLocalQuality: 0, ...(pin !== undefined && { pin }) },
    availability,
    resolveModel: (entry) => builder.languageModel(entry.id.slice('webllm/'.length), { hasGPU: true }),
    now: () => 0,
  });
  return { router, loads, record, health };
}

async function routerErrorOf(run: () => PromiseLike<unknown>): Promise<RouterError> {
  try {
    await run();
  } catch (err) {
    if (err instanceof RouterError) return err;
    throw err;
  }
  throw new Error('the call did not fail');
}

for (const path of ['doGenerate', 'doStream'] as const) {
  describe(`${path}: failover asks the memory gate again before the next local candidate`, () => {
    it('8192 MB: 2B loads and fails, and 0.8B is refused, not loaded and not marked', async () => {
      const { router, loads, record, health } = setup(TIGHT_MB);
      const err = await routerErrorOf(() => router[path](call));
      expect(err.reason).toBe('all-exhausted');
      expect(err.attempts.map((a) => a.candidate)).toEqual([webllmRow(Q2).id, webllmRow(Q08).id]);
      expect(err.attempts[1]?.error).toBeInstanceOf(LocalMemoryBudgetError);
      expect(err.detail).toContain(webllmRow(Q08).id);
      expect(loads).toEqual([Q2]);
      expect([...record.view.keys()]).toEqual([webllmRow(Q2).id]);
      // A refusal marks no health; the generation failure of 2B does.
      expect(health.isHealthy(webllmRow(Q08).id, 0)).toBe(true);
      expect(health.isHealthy(webllmRow(Q2).id, 0)).toBe(false);
    });

    it('12288 MB: 0.8B fits beside 2B (8819 MB), so it loads and answers', async () => {
      const { router, loads } = setup(ROOMY_MB);
      await router[path](call);
      expect(loads).toEqual([Q2, Q08]);
    });
  });
}

describe('the first candidate is not asked again', () => {
  it('a pinned call has no gate: pinned 0.8B loads beside a loaded 2B at 8192 MB', async () => {
    const { router, loads, record } = setup(TIGHT_MB, webllmRow(Q08).id);
    record.started(webllmRow(Q2), false);
    await router.doGenerate(call);
    expect(loads).toEqual([Q08]);
  });
});

/** `setup(TIGHT_MB)` with an event emitter on the router: the attempt events it emits. */
function setupObserved() {
  const loads: string[] = [];
  const record = createLoadedModelsRecord();
  const adapter = createWebllmAdapter(
    (suffix) => fakeModel(suffix === Q2, loads, suffix),
    RESOLVED_WEBLLM_PACKAGES,
    record,
  );
  const builder = adapter.createProvider();
  const entries = [webllmRow(Q2), webllmRow(Q08)];
  const events = createEvents();
  const attempts: AttemptEvent[] = [];
  events.on('attempt', (e) => attempts.push(e));
  const router: LanguageModelV4 = createRoutingModel({
    local: ALL_ENGINES,
    registry: { byId: new Map(entries.map((e) => [e.id, e])), byProvider: new Map([['webllm', entries]]) },
    health: createHealth(),
    config: { privacy: 'any', costCeiling: 'standard', minLocalQuality: 0 },
    availability: {
      device: { hasGPU: true, gpuMaxBuffer: 64_000 * MIB, memoryGB: TIGHT_MB / 512, tabBudgetMB: TIGHT_MB },
      cachedModels: new Set<ModelId>(entries.map((e) => e.id)),
      loadedModels: record.view,
    },
    resolveModel: (entry) => builder.languageModel(entry.id.slice('webllm/'.length), { hasGPU: true }),
    now: () => 0,
    events,
  });
  return { router, attempts };
}

for (const path of ['doGenerate', 'doStream'] as const) {
  describe(`${path}: what the refusal tells the caller`, () => {
    it('the refused candidate closes with a failed attempt event that carries the refusal', async () => {
      const { router, attempts } = setupObserved();
      await routerErrorOf(() => router[path](call));
      expect(attempts.map((a) => [a.id, a.ok])).toEqual([
        [webllmRow(Q2).id, false],
        [webllmRow(Q08).id, false],
      ]);
      expect(attempts[1]?.error).toBeInstanceOf(LocalMemoryBudgetError);
    });

    it('the refusal names the model and says why it was not tried', async () => {
      const { router } = setupObserved();
      const refusal = (await routerErrorOf(() => router[path](call))).attempts[1]?.error;
      if (!(refusal instanceof LocalMemoryBudgetError)) throw new Error('the second attempt is not the refusal');
      expect(refusal.name).toBe('LocalMemoryBudgetError');
      expect(refusal.model).toBe(webllmRow(Q08).id);
      expect(refusal.peakMemoryMB).toBe(2884);
      expect(refusal.message).toContain(`'${webllmRow(Q08).id}' was not tried`);
      expect(refusal.message).toContain('too little memory');
    });
  });
}
