import { describe, expect, it } from 'bun:test';
import type { LanguageModelV4CallOptions, LanguageModelV4GenerateResult } from '@ai-sdk/provider';
import { aiRouter, type PrepDeferredEvent } from '../src';
import type { LoadableModel } from '../src/adapters/serial-model';
import { createWebllmAdapter } from '../src/adapters/webllm';
import { createLoadedModelsRecord } from '../src/memory-budget';
import { type ModelId, modelIdOrThrow } from '../src/types/branded';
import { RESOLVED_WEBLLM_PACKAGES, webllm, withBuilder } from './helpers/local-engines';

/**
 * Review finding F2 (row ai-router-05f), the path of the Chrome 158
 * observation. The preparation target is chosen when the router is built. The
 * first call then loads a cached model, and the preparation starts after that
 * call. With no second check the target loaded beside the model of the call.
 * The start now asks the memory gate again with the live record. A target that
 * no longer fits is not loaded, and `'prep-deferred'` fires with
 * `reason: 'memory'`.
 *
 * What this does NOT close: the gate lets 4B (9534 MB) load beside 2B
 * (4324 MB) whenever the budget is at least their sum, 13858 MB, because the
 * budget then says that both fit. The Chrome 158 run forced a very large budget
 * (row ai-router-05f), so that run would load the pair again. Only a budget
 * below 13858 MB prevents it.
 *
 * Every case: a local-only WebLLM router, 2B cached, nothing loaded. The first
 * call loads 2B and answers. Sequential preparation starts when it settles.
 */

const Q2 = 'Qwen3.5-2B-q4f16_1-MLC';
const Q4 = 'Qwen3.5-4B-q4f16_1-MLC';
const id = (suffix: string): ModelId => modelIdOrThrow(`webllm/${suffix}`);

const MIB = 1024 * 1024;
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

const fakeModel = (suffix: string, loads: string[]): LoadableModel => {
  let loaded = false;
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
    doGenerate: () => Promise.resolve(okResult),
    doStream: () => Promise.reject(new Error('streaming is not used here')),
  };
  return model;
};

async function firstCallThenPrep(tabBudgetMB: number) {
  const loads: string[] = [];
  const record = createLoadedModelsRecord();
  const adapter = createWebllmAdapter((suffix) => fakeModel(suffix, loads), RESOLVED_WEBLLM_PACKAGES, record);
  const { model, control } = aiRouter(
    { providers: { local: [withBuilder(webllm, adapter.createProvider())] } },
    {
      availability: {
        device: { hasGPU: true, gpuMaxBuffer: 64_000 * MIB, memoryGB: tabBudgetMB / 512, tabBudgetMB },
        cachedModels: new Set([id(Q2)]),
        loadedModels: record.view,
      },
      prep: { mode: 'sequential', respectsConnection: false },
    },
  );
  const deferred: PrepDeferredEvent[] = [];
  control.on('prep-deferred', (e) => deferred.push(e));
  await model.doGenerate(call);
  // Let a preparation that did start finish its load.
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  return { loads, deferred: deferred.filter((e) => e.reason !== 'sequential') };
}

describe('the start of a preparation asks the memory gate with the loaded models', () => {
  it('6144 MB: 0.8B (0.30) ranks below the cached 2B (0.55), so it is no target, and nothing more loads', async () => {
    // Before targets had to win, 0.8B was the target here, and the start gate
    // deferred it for memory (it does not fit the 1820 MB that 2B leaves). No
    // model that ranks above 2B fits 6144 MB, so no preparation starts at all.
    const { loads, deferred } = await firstCallThenPrep(6144);
    expect(loads).toEqual([Q2]);
    expect(deferred).toEqual([]);
  });

  it('12288 MB: the target 4B (9534) does not fit the 7964 MB that 2B leaves, and is not loaded', async () => {
    const { loads, deferred } = await firstCallThenPrep(12288);
    expect(loads).toEqual([Q2]);
    expect(deferred).toEqual([{ target: id(Q4), reason: 'memory' }]);
  });

  it('13857 MB: one MB below the sum of the pair, 4B is still not loaded', async () => {
    const { loads, deferred } = await firstCallThenPrep(13857);
    expect(loads).toEqual([Q2]);
    expect(deferred).toEqual([{ target: id(Q4), reason: 'memory' }]);
  });

  it('13858 MB, the sum of the pair: 4B fits beside 2B and loads, as the budget allows', async () => {
    const { loads, deferred } = await firstCallThenPrep(13858);
    expect(loads).toEqual([Q2, Q4]);
    expect(deferred).toEqual([]);
  });
});
