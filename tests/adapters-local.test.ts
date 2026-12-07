import { describe, expect, it } from 'bun:test';
import { prebuiltAppConfig } from '@mlc-ai/web-llm';
import * as fc from 'fast-check';
import transformersJsCatalogJson from '../src/adapters/transformers-js-catalog.json';
import { buildWebllmSettings } from '../src/adapters/webllm';
import webllmCatalogJson from '../src/adapters/webllm-catalog.json';
import type { AvailabilitySnapshot } from '../src/availability';
import { promptApi as promptApiAdapter } from '../src/engines/prompt-api';
import { transformersJs as transformersJsAdapter } from '../src/engines/transformers-js';
import { webllm as webllmAdapter } from '../src/engines/webllm';
import type { RegistryEntry } from '../src/registry';
import { modelIdOrThrow } from '../src/types/branded';

/**
 * The parts of the three local adapters that do not need a browser: the gates
 * that decide whether an entry can load on a device, the catalog-derived
 * lookups, the settings handed to the engine, and the model objects the
 * builders return. Loading a model, the Cache API and IndexedDB lookups, and
 * the browser-support detection are browser-only and are not tested here.
 */

const MIB = 1024 * 1024;

const webllmEntry = (vramMB: number | null): RegistryEntry => ({
  id: modelIdOrThrow('webllm/some-model'),
  provider: 'webllm',
  local: true,
  quality: 0.5,
  qualitySource: 'estimated',
  capabilitySource: 'provider',
  capabilities: { tools: false, vision: false, audio: false, json: true, contextWindow: 4096 },
  costTier: 'free',
  frontier: false,
  typicalFirstTokenMs: 100,
  sizeMB: 100,
  vramMB,
  builtIn: false,
});

const device = (hasGPU: boolean, gpuMaxBuffer: number): AvailabilitySnapshot => ({
  device: { hasGPU, gpuMaxBuffer },
  cachedModels: new Set(),
});

describe('webllm adapter: can an entry load on this device', () => {
  it('needs a GPU, whatever the buffer size', () => {
    expect(webllmAdapter.canLoadEntry(webllmEntry(100), device(false, 64_000 * MIB))).toBe(false);
    expect(webllmAdapter.canLoadEntry(webllmEntry(null), device(false, 64_000 * MIB))).toBe(false);
  });

  it('loads when the largest GPU buffer is at least the VRAM need, to the byte', () => {
    expect(webllmAdapter.canLoadEntry(webllmEntry(100), device(true, 100 * MIB))).toBe(true);
    expect(webllmAdapter.canLoadEntry(webllmEntry(100), device(true, 100 * MIB - 1))).toBe(false);
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 16_000 }), fc.integer({ min: 0, max: 32_000 * MIB }), (vramMB, buffer) => {
        expect(webllmAdapter.canLoadEntry(webllmEntry(vramMB), device(true, buffer))).toBe(buffer >= vramMB * MIB);
      }),
    );
  });

  it('an entry with no stated VRAM need loads on any GPU', () => {
    expect(webllmAdapter.canLoadEntry(webllmEntry(null), device(true, 0))).toBe(true);
  });

  it('is servable only when it can load AND is in the cache', () => {
    const entry = webllmEntry(100);
    const cached = new Set([entry.id]);
    expect(webllmAdapter.isEntryAvailable(entry, { ...device(true, 100 * MIB), cachedModels: cached })).toBe(true);
    expect(webllmAdapter.isEntryAvailable(entry, device(true, 100 * MIB))).toBe(false);
    expect(webllmAdapter.isEntryAvailable(entry, { ...device(true, 100 * MIB - 1), cachedModels: cached })).toBe(false);
    expect(webllmAdapter.isEntryAvailable(entry, { ...device(false, 100 * MIB), cachedModels: cached })).toBe(false);
  });
});

describe('webllm adapter: engine settings', () => {
  const row = webllmCatalogJson[0];
  if (row === undefined) throw new Error('webllm catalog empty — edit the catalog by hand');
  const mlcId = row.id.slice('webllm/'.length);

  it('a catalog model gets an app config that sets the context window of that model only', () => {
    const settings = buildWebllmSettings({ hasGPU: true }, { mlcSuffix: mlcId, prebuilt: prebuiltAppConfig });
    const appConfig = settings?.engineConfig?.appConfig;
    if (appConfig === undefined) throw new Error('expected an app config for a catalog model');
    expect(Object.keys(settings ?? {})).toEqual(['engineConfig']);

    // Everything except the model list is the prebuilt config.
    expect({ ...appConfig, model_list: [] }).toEqual({ ...prebuiltAppConfig, model_list: [] });
    expect(appConfig.model_list).toHaveLength(prebuiltAppConfig.model_list.length);
    const prebuiltById = new Map(prebuiltAppConfig.model_list.map((r) => [r.model_id, r]));
    for (const record of appConfig.model_list) {
      const prebuilt = prebuiltById.get(record.model_id);
      if (prebuilt === undefined) throw new Error(`${record.model_id} is not in the prebuilt list`);
      if (record.model_id === mlcId) {
        expect(record).toEqual({
          ...prebuilt,
          overrides: { ...prebuilt.overrides, context_window_size: row.contextWindow },
        });
      } else {
        expect(record).toBe(prebuilt);
      }
    }
  });

  it('every catalog model is in the prebuilt list, so its override lands on a real record', () => {
    const prebuiltIds = new Set(prebuiltAppConfig.model_list.map((r) => r.model_id));
    for (const entry of webllmCatalogJson) {
      const id = entry.id.slice('webllm/'.length);
      expect(prebuiltIds.has(id)).toBe(true);
      const record = buildWebllmSettings(
        { hasGPU: true },
        { mlcSuffix: id, prebuilt: prebuiltAppConfig },
      )?.engineConfig?.appConfig?.model_list.find((r) => r.model_id === id);
      expect(record?.overrides?.context_window_size).toBe(entry.contextWindow);
    }
  });

  it('a model outside the catalog gets no app config', () => {
    expect(
      buildWebllmSettings({ hasGPU: true }, { mlcSuffix: 'not-a-catalog-model', prebuilt: prebuiltAppConfig }),
    ).toBeUndefined();
    expect(buildWebllmSettings({ hasGPU: true }, { mlcSuffix: row.id, prebuilt: prebuiltAppConfig })).toBeUndefined();
    expect(buildWebllmSettings({ hasGPU: true })).toBeUndefined();
  });
});

describe('local adapters: base model lookup', () => {
  it('webllm maps each catalog id to the upstream repository of its model family', () => {
    const owners: Readonly<Record<string, string>> = {
      SmolLM2: 'HuggingFaceTB',
      Llama: 'meta-llama',
      Qwen2: 'Qwen',
      Qwen3: 'Qwen',
      Phi: 'microsoft',
    };
    for (const entry of webllmAdapter.catalog) {
      const mlcId = entry.id.slice('webllm/'.length);
      const family = Object.keys(owners).find((prefix) => mlcId.startsWith(prefix));
      if (family === undefined) continue;
      const base = webllmAdapter.baseModelIdFor(entry.id);
      // The quantization suffix (`-q4f16_1-MLC`) is not part of the upstream name.
      expect(base).toBe(`${owners[family]}/${mlcId.replace(/-q\df\d+_\d+-MLC$/, '')}`);
      expect(base).not.toContain('-MLC');
    }
    expect(webllmAdapter.catalog.some((e) => webllmAdapter.baseModelIdFor(e.id) !== null)).toBe(true);
  });

  it('webllm knows the Qwen3.5 ids, and gives every catalog row the base model the row states', () => {
    expect(webllmAdapter.baseModelIdFor(modelIdOrThrow('webllm/Qwen3.5-2B-q4f16_1-MLC'))).toBe('Qwen/Qwen3.5-2B');
    expect(webllmCatalogJson.length).toBeGreaterThan(0);
    for (const row of webllmCatalogJson) {
      expect({ id: row.id, base: webllmAdapter.baseModelIdFor(modelIdOrThrow(row.id)) }).toEqual({
        id: row.id,
        base: row.baseModelId,
      });
    }
  });

  it('transformers-js returns the baseModelId the catalog row states', () => {
    expect(transformersJsCatalogJson.length).toBeGreaterThan(0);
    for (const row of transformersJsCatalogJson) {
      expect(transformersJsAdapter.baseModelIdFor(modelIdOrThrow(row.id))).toBe(row.baseModelId);
    }
  });

  it('an id outside the catalog has no base model; prompt-api has none at all', () => {
    expect(webllmAdapter.baseModelIdFor(modelIdOrThrow('webllm/not-a-catalog-model'))).toBeNull();
    expect(transformersJsAdapter.baseModelIdFor(modelIdOrThrow('transformers-js/not/a-model'))).toBeNull();
    expect(promptApiAdapter.baseModelIdFor(modelIdOrThrow('prompt-api/text'))).toBeNull();
  });
});

describe('local adapters: identity and builders', () => {
  it('each adapter states what it is', () => {
    expect([webllmAdapter.kind, transformersJsAdapter.kind, promptApiAdapter.kind]).toEqual([
      'local',
      'local',
      'local',
    ]);
    // Only the Prompt API ships with the browser; the other two download a model.
    expect([webllmAdapter.builtIn, transformersJsAdapter.builtIn, promptApiAdapter.builtIn]).toEqual([
      false,
      false,
      true,
    ]);
  });

  it('the prompt-api catalog is one free built-in text model with no tools, vision or JSON mode', () => {
    expect(promptApiAdapter.catalog).toHaveLength(1);
    const entry = promptApiAdapter.catalog[0];
    expect(entry?.id).toBe(modelIdOrThrow('prompt-api/text'));
    expect(entry?.local).toBe(true);
    expect(entry?.builtIn).toBe(true);
    expect(entry?.costTier).toBe('free');
    expect(entry?.capabilitySource).toBe('provider');
    expect(entry?.capabilities).toEqual({
      tools: false,
      vision: false,
      audio: false,
      json: false,
      contextWindow: 4000,
    });
  });

  it('the prompt-api model needs no download, so it always counts as cached', async () => {
    expect(await promptApiAdapter.isCached(modelIdOrThrow('prompt-api/text'))).toBe(true);
  });

  it('outside a browser no local engine is supported and nothing is cached', async () => {
    expect(await promptApiAdapter.isSupported()).toBe(false);
    expect(await transformersJsAdapter.isSupported()).toBe(false);
    expect(await webllmAdapter.isSupported()).toBe(false);
    expect(await webllmAdapter.isCached(modelIdOrThrow('webllm/some-model'))).toBe(false);
    expect(await transformersJsAdapter.isCached(modelIdOrThrow('transformers-js/some/model'))).toBe(false);
    // The first call imports the engine packages: about 1 s of CPU on a quiet
    // machine. Nothing waits on real time, so the limit is wide.
  }, 60_000);

  it('each builder returns a v4 model for the suffix it was asked for', () => {
    const prompt = promptApiAdapter.createProvider().languageModel('text', { hasGPU: false });
    expect(prompt.specificationVersion).toBe('v4');
    expect(prompt.modelId).toBe('text');

    for (const hasGPU of [false, true]) {
      const tjs = transformersJsAdapter.createProvider().languageModel('org/some-model', { hasGPU });
      expect(tjs.specificationVersion).toBe('v4');
      expect(tjs.modelId).toBe('org/some-model');

      const row = webllmCatalogJson[0];
      for (const suffix of ['not-a-catalog-model', row?.id.slice('webllm/'.length) ?? '']) {
        const webllm = webllmAdapter.createProvider().languageModel(suffix, { hasGPU });
        expect(webllm.specificationVersion).toBe('v4');
        expect(webllm.modelId).toBe(suffix);
      }
    }
  });

  it('the prompt-api builder refuses any model other than `text`', () => {
    const builder = promptApiAdapter.createProvider();
    expect(() => builder.languageModel('other', { hasGPU: false })).toThrow(Error);
    expect(() => builder.languageModel('', { hasGPU: false })).toThrow(Error);
  });
});
