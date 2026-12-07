import { describe, expect, it } from 'bun:test';
import * as v from 'valibot';
import { CatalogJsonSchema, type TransformersDtype } from '../src/adapters/catalog';
import {
  buildTransformersSettings,
  createTransformersJsAdapter,
  type LoadableModel,
  pickTransformersDevice,
  type TransformersSettings,
} from '../src/adapters/transformers-js';
import catalogJson from '../src/adapters/transformers-js-catalog.json';
import type { AvailabilitySnapshot } from '../src/availability';
import type { BrowserEngine } from '../src/probes/device';
import type { RegistryEntry } from '../src/registry';
import type { ModelId } from '../src/types/branded';
import { RESOLVED_TRANSFORMERS_PACKAGE } from './helpers/local-engines';

/**
 * A transformers.js row may state how fast it ran on each device in each browser
 * engine. One function decides the device from those numbers. These tests drive
 * that function, the catalog schema, and the real rows through the adapter.
 */

const SMOL = 'onnx-community/SmolLM2-360M-Instruct-ONNX';
const QWEN = 'onnx-community/Qwen2.5-1.5B-Instruct';

describe('pickTransformersDevice with measured speeds', () => {
  const speeds = { gecko: { webgpu: 0.07, wasm: 0.26 }, chromium: { webgpu: 1.35, wasm: 0.39 } };

  it('with no GPU the answer is wasm, whatever was measured', () => {
    expect(pickTransformersDevice(false, { chromium: { webgpu: 99, wasm: 1 } }, 'chromium')).toBe('wasm');
  });

  it('with a GPU it takes the faster device of this engine', () => {
    expect(pickTransformersDevice(true, speeds, 'gecko')).toBe('wasm');
    expect(pickTransformersDevice(true, speeds, 'chromium')).toBe('webgpu');
  });

  it('a tie stays on webgpu', () => {
    expect(pickTransformersDevice(true, { gecko: { webgpu: 1, wasm: 1 } }, 'gecko')).toBe('webgpu');
  });

  it('a speed for one device only does not change the choice', () => {
    expect(pickTransformersDevice(true, { gecko: { wasm: 5 } }, 'gecko')).toBe('webgpu');
    expect(pickTransformersDevice(true, { gecko: { webgpu: 5 } }, 'gecko')).toBe('webgpu');
  });

  it('with no engine, an engine with no numbers, or webkit, it stays on webgpu', () => {
    expect(pickTransformersDevice(true, speeds)).toBe('webgpu');
    expect(pickTransformersDevice(true, speeds, 'webkit')).toBe('webgpu');
    expect(pickTransformersDevice(true, { chromium: { webgpu: 1, wasm: 2 } }, 'gecko')).toBe('webgpu');
    expect(pickTransformersDevice(true, undefined, 'gecko')).toBe('webgpu');
  });
});

describe('buildTransformersSettings with measured speeds', () => {
  const dtype = { webgpu: 'uint8', wasm: 'q8' } as const;
  const speeds = { gecko: { webgpu: 0.07, wasm: 0.26 } };

  it('the dtype matches the chosen device', () => {
    expect(buildTransformersSettings({ hasGPU: true, browserEngine: 'gecko' }, dtype, speeds)).toEqual({
      device: 'wasm',
      dtype: 'q8',
    });
    expect(buildTransformersSettings({ hasGPU: true, browserEngine: 'chromium' }, dtype, speeds)).toEqual({
      device: 'webgpu',
      dtype: 'uint8',
    });
  });

  it('a context built by hand without an engine behaves as before', () => {
    expect(buildTransformersSettings({ hasGPU: true }, dtype, speeds)).toEqual({ device: 'webgpu', dtype: 'uint8' });
    expect(buildTransformersSettings({ hasGPU: false }, dtype, speeds)).toEqual({ device: 'wasm', dtype: 'q8' });
  });
});

describe('the catalog field measuredTokensPerSecond', () => {
  const row = {
    id: 'transformers-js/org/model',
    quality: 0.3,
    qualitySource: 'published',
    qualityRef: 'ref',
    contextWindow: 1000,
    tools: false,
    vision: false,
    costTier: 'free',
    typicalFirstTokenMs: 100,
  };
  const accepts = (measured: unknown): boolean =>
    v.safeParse(CatalogJsonSchema, [{ ...row, measuredTokensPerSecond: measured }]).success;

  it('accepts speeds for known engines and devices', () => {
    expect(accepts({ gecko: { webgpu: 1, wasm: 2 }, chromium: { wasm: 0.5 } })).toBe(true);
    expect(accepts({})).toBe(true);
  });

  it('refuses an unknown engine key, an unknown device key and a negative speed', () => {
    expect(accepts({ webkit: { webgpu: 1 } })).toBe(false);
    expect(accepts({ gecko: { cpu: 1 } })).toBe(false);
    expect(accepts({ gecko: { webgpu: -1 } })).toBe(false);
    expect(accepts({ gecko: { webgpu: 0 } })).toBe(false);
  });

  it('a row may omit the field', () => {
    expect(v.safeParse(CatalogJsonSchema, [row]).success).toBe(true);
  });

  it('the bundled catalog fills only measured cells', () => {
    const rows = v.parse(CatalogJsonSchema, catalogJson);
    const byId = new Map(rows.map((r) => [r.id, r.measuredTokensPerSecond]));
    expect(byId.get(`transformers-js/${QWEN}`)).toEqual({
      chromium: { webgpu: 1.35, wasm: 0.39 },
      gecko: { webgpu: 0.075, wasm: 0.25 },
    });
    expect(byId.get(`transformers-js/${SMOL}`)).toEqual({
      chromium: { webgpu: 30.4 },
      gecko: { webgpu: 5.6, wasm: 0.51 },
    });
  });
});

/** A snapshot with a GPU on the given engine. Every row of the catalog fits. */
const snapshot = (browserEngine: BrowserEngine | undefined, hasGPU = true): AvailabilitySnapshot => ({
  device: {
    hasGPU,
    gpuMaxBuffer: 4_294_967_292,
    memoryGB: 32,
    tabBudgetMB: 16384,
    ...(browserEngine !== undefined && { browserEngine }),
  },
  cachedModels: new Set<ModelId>(),
  promptApi: false,
  transformersJs: true,
});

function adapterRecording() {
  const seen: { suffix: string; settings: TransformersSettings }[] = [];
  const adapter = createTransformersJsAdapter((suffix, settings) => {
    seen.push({ suffix, settings });
    const model: LoadableModel = {
      specificationVersion: 'v4',
      provider: 'transformers-js',
      modelId: suffix,
      supportedUrls: {},
      availability: () => Promise.resolve('downloadable'),
      createSessionWithProgress: () => Promise.resolve(model),
      doGenerate: () =>
        Promise.resolve({
          content: [{ type: 'text', text: 'ok' }],
          finishReason: { unified: 'stop', raw: undefined },
          usage: {
            inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
            outputTokens: { total: 1, text: 1, reasoning: undefined },
          },
          warnings: [],
        }),
      doStream: () => Promise.reject(new Error('not called')),
    };
    return model;
  }, RESOLVED_TRANSFORMERS_PACKAGE);
  return { adapter, seen };
}

const entryOf = (adapter: ReturnType<typeof createTransformersJsAdapter>, suffix: string): RegistryEntry => {
  const e = adapter.catalog.find((c) => c.id === `transformers-js/${suffix}`);
  if (e === undefined) throw new Error(`no catalog row ${suffix}`);
  return e;
};

describe('the real rows on a snapshot with a GPU', () => {
  const cases: readonly [string, BrowserEngine | undefined, string, 'webgpu' | 'wasm'][] = [
    ['gecko', 'gecko', QWEN, 'wasm'],
    ['gecko', 'gecko', SMOL, 'webgpu'],
    ['chromium', 'chromium', QWEN, 'webgpu'],
    ['chromium', 'chromium', SMOL, 'webgpu'],
    ['webkit', 'webkit', QWEN, 'webgpu'],
    ['no engine', undefined, QWEN, 'webgpu'],
    ['no engine', undefined, SMOL, 'webgpu'],
  ];
  for (const [name, engine, suffix, device] of cases) {
    it(`${name}, ${suffix.split('/')[1]}: ${device}, with its dtype`, () => {
      const { adapter, seen } = adapterRecording();
      adapter.createProvider().languageModel(suffix, {
        hasGPU: true,
        ...(engine !== undefined && { browserEngine: engine }),
      });
      expect(seen).toHaveLength(1);
      expect(seen[0]?.settings.device).toBe(device);
      const dtypes = new Map<string, { webgpu: TransformersDtype; wasm: TransformersDtype }>([
        [QWEN, { webgpu: 'uint8', wasm: 'q8' }],
        [SMOL, { webgpu: 'q4', wasm: 'uint8' }],
      ]);
      expect(seen[0]?.settings.dtype).toBe(dtypes.get(suffix)?.[device]);
    });
  }

  it('with no GPU every row takes wasm on every engine', () => {
    for (const engine of ['gecko', 'chromium', 'webkit', undefined] as const) {
      for (const suffix of [QWEN, SMOL]) {
        const { adapter, seen } = adapterRecording();
        adapter.createProvider().languageModel(suffix, {
          hasGPU: false,
          ...(engine !== undefined && { browserEngine: engine }),
        });
        expect(seen[0]?.settings.device).toBe('wasm');
      }
    }
  });
});

describe('the Worker tenant key follows the same device as the settings', () => {
  const fakeWorker = (): Worker => ({ postMessage: () => {}, terminate: () => {} }) as unknown as Worker;
  it('a Gecko load of Qwen holds the wasm tenant, and only a Gecko snapshot reads it as loadable', async () => {
    const { adapter } = adapterRecording();
    const worker = fakeWorker();
    const model = adapter
      .createProvider()
      .languageModel(QWEN, { hasGPU: true, browserEngine: 'gecko', workers: { 'transformers-js': worker } });
    await model.doGenerate({ prompt: [{ role: 'user', content: [{ type: 'text', text: 'x' }] }] });
    const qwen = entryOf(adapter, QWEN);
    expect(adapter.canLoadEntry(qwen, snapshot('gecko'))).toBe(true);
    expect(adapter.canLoadEntry(qwen, snapshot('chromium'))).toBe(false);
    expect(adapter.canLoadEntry(qwen, snapshot(undefined))).toBe(false);
  });
});
