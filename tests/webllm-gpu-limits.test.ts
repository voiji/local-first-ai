import { describe, expect, it } from 'bun:test';
import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4GenerateResult } from '@ai-sdk/provider';
import { RouterError } from '../src';
import { type AvailabilitySnapshot, canLoad } from '../src/availability';
import { createHealth } from '../src/health';
import { pickPrepTargets } from '../src/prep-targets';
import { type DeviceCapabilities, probeDevice, WEBLLM_GPU_REQUIREMENTS } from '../src/probes/device';
import type { Registry, RegistryEntry } from '../src/registry';
import { createRoutingModel, pickCandidates, type RouterDeps } from '../src/router';
import { ALL_ENGINES, webllmAdapter } from './helpers/local-engines';
import { entry } from './helpers/registry-entry';

/**
 * WebLLM refuses to start on a WebGPU adapter below the limits that its
 * runtime states. The probe reads those limits. An adapter known to be below
 * one of them offers no WebLLM model. A limit that cannot be read is unknown,
 * and unknown does not block.
 */

const MIB = 1024 * 1024;

const adapterWith = (limits: Record<string, number | undefined>) => ({
  requestAdapter: () => Promise.resolve({ limits: { maxBufferSize: 4_000 * MIB, ...limits } }),
});

describe('probeDevice reads the limits that WebLLM needs', () => {
  it('9 storage buffers per stage: blocked, with the exact numbers', async () => {
    const result = await probeDevice({
      gpu: adapterWith({ maxStorageBuffersPerShaderStage: 9, maxComputeWorkgroupStorageSize: 32768 }),
    });
    expect(result.hasGPU).toBe(true);
    expect(result.webllmGpuBlocked).toEqual({ limit: 'maxStorageBuffersPerShaderStage', required: 10, actual: 9 });
  });

  it('10 storage buffers and 32768 workgroup storage: not blocked', async () => {
    const result = await probeDevice({
      gpu: adapterWith({
        maxStorageBuffersPerShaderStage: 10,
        maxComputeWorkgroupStorageSize: 32768,
        maxStorageBufferBindingSize: 128 * MIB,
      }),
    });
    expect(result.webllmGpuBlocked).toBeUndefined();
  });

  it('workgroup storage below 32768: blocked', async () => {
    const result = await probeDevice({
      gpu: adapterWith({ maxStorageBuffersPerShaderStage: 10, maxComputeWorkgroupStorageSize: 16384 }),
    });
    expect(result.webllmGpuBlocked).toEqual({
      limit: 'maxComputeWorkgroupStorageSize',
      required: 32768,
      actual: 16384,
    });
  });

  it('binding size below 128 MB: blocked', async () => {
    const result = await probeDevice({
      gpu: adapterWith({
        maxStorageBuffersPerShaderStage: 10,
        maxComputeWorkgroupStorageSize: 32768,
        maxStorageBufferBindingSize: 128 * MIB - 1,
      }),
    });
    expect(result.webllmGpuBlocked).toEqual({
      limit: 'maxStorageBufferBindingSize',
      required: 128 * MIB,
      actual: 128 * MIB - 1,
    });
  });

  it('limits absent: unknown, not blocked', async () => {
    const result = await probeDevice({ gpu: adapterWith({}) });
    expect(result.hasGPU).toBe(true);
    expect(result.webllmGpuBlocked).toBeUndefined();
  });

  it('a limit that is unknown does not hide one that is known', async () => {
    const result = await probeDevice({ gpu: adapterWith({ maxStorageBuffersPerShaderStage: 9 }) });
    expect(result.webllmGpuBlocked).toMatchObject({ limit: 'maxStorageBuffersPerShaderStage' });
  });

  it('the limits getter throws: unknown, not blocked', async () => {
    const adapter = {
      get limits(): { maxBufferSize: number } {
        throw new Error('limits getter unimplemented');
      },
    };
    const result = await probeDevice({ gpu: { requestAdapter: () => Promise.resolve(adapter) } });
    expect(result.hasGPU).toBe(true);
    expect(result.webllmGpuBlocked).toBeUndefined();
  });

  it('one limit getter throws: that limit is unknown, the others still count', async () => {
    const limits = {
      maxBufferSize: 4_000 * MIB,
      get maxStorageBuffersPerShaderStage(): number {
        throw new Error('not implemented');
      },
      maxComputeWorkgroupStorageSize: 100,
    };
    const result = await probeDevice({ gpu: { requestAdapter: () => Promise.resolve({ limits }) } });
    expect(result.webllmGpuBlocked).toMatchObject({ limit: 'maxComputeWorkgroupStorageSize' });
  });

  it('names the requirements in one place', () => {
    expect(WEBLLM_GPU_REQUIREMENTS.maxStorageBuffersPerShaderStage).toBe(10);
    expect(WEBLLM_GPU_REQUIREMENTS.maxComputeWorkgroupStorageSize).toBe(32768);
    expect(WEBLLM_GPU_REQUIREMENTS.maxStorageBufferBindingSize).toBe(128 * MIB);
  });
});

const roomy: DeviceCapabilities = { hasGPU: true, gpuMaxBuffer: 64_000 * MIB, memoryGB: 64, tabBudgetMB: 64_000 };
const blocked: DeviceCapabilities = {
  ...roomy,
  webllmGpuBlocked: { limit: 'maxStorageBuffersPerShaderStage', required: 10, actual: 9 },
};
const snapshot = (device: DeviceCapabilities): AvailabilitySnapshot => ({ device, cachedModels: new Set() });

const small = webllmAdapter.catalog[0];
if (small === undefined) throw new Error('the webllm catalog is empty');

describe('a blocked adapter offers no WebLLM model', () => {
  it('canLoad is false for every WebLLM row, and true on the same device when not blocked', () => {
    for (const row of webllmAdapter.catalog) {
      expect(canLoad(row, snapshot(blocked), ALL_ENGINES)).toBe(false);
    }
    expect(webllmAdapter.catalog.some((row) => canLoad(row, snapshot(roomy), ALL_ENGINES))).toBe(true);
  });

  it('background preparation picks no target', () => {
    const byId = new Map(webllmAdapter.catalog.map((e) => [e.id, e]));
    const policy = { privacy: 'any', costCeiling: 'standard', minLocalQuality: 0 } as const;
    expect(pickPrepTargets(byId, snapshot(roomy), policy, (e) => e.quality, ALL_ENGINES).length).toBeGreaterThan(0);
    expect(pickPrepTargets(byId, snapshot(blocked), policy, (e) => e.quality, ALL_ENGINES)).toEqual([]);
  });
});

const callOptions = (): LanguageModelV4CallOptions => ({
  prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
});

const okResult = (text: string): LanguageModelV4GenerateResult => ({
  content: [{ type: 'text', text }],
  finishReason: { unified: 'stop', raw: undefined },
  usage: {
    inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: 1, text: 1, reasoning: undefined },
  },
  warnings: [],
});

const fakeModel = (impl: () => Promise<LanguageModelV4GenerateResult>): LanguageModelV4 => ({
  specificationVersion: 'v4',
  provider: 'fake',
  modelId: 'fake',
  supportedUrls: {},
  doGenerate: impl,
  doStream: () => Promise.reject(new Error('streaming is not used here')),
});

const buildRegistry = (entries: readonly RegistryEntry[]): Registry => {
  const byId = new Map(entries.map((e) => [e.id, e]));
  const byProvider = new Map<RegistryEntry['provider'], RegistryEntry[]>();
  for (const e of entries) {
    const list = byProvider.get(e.provider) ?? [];
    list.push(e);
    byProvider.set(e.provider, list);
  }
  return { byId, byProvider };
};

describe('the router with a blocked adapter', () => {
  const cloud = entry('anthropic/c');
  const resolved: string[] = [];
  const deps = (entries: readonly RegistryEntry[], overrides: Partial<RouterDeps> = {}): RouterDeps => ({
    registry: buildRegistry(entries),
    local: ALL_ENGINES,
    health: createHealth(),
    config: { privacy: 'any', costCeiling: 'standard', minLocalQuality: 0 },
    availability: snapshot(blocked),
    resolveModel: (e) => {
      resolved.push(e.id);
      return fakeModel(() => Promise.resolve(okResult(`from ${e.id}`)));
    },
    now: () => 0,
    ...overrides,
  });

  it('with WebLLM only, the call fails with an error that names the limit, the required and the actual value', async () => {
    resolved.length = 0;
    const router = createRoutingModel(deps([small]));
    let caught: unknown;
    try {
      await router.doGenerate(callOptions());
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(RouterError);
    expect(() => {
      throw caught;
    }).toThrow(RouterError);
    expect(caught instanceof RouterError && caught.reason).toBe('no-eligible-candidates');
    const message = caught instanceof Error ? caught.message : '';
    expect(message).toBe(
      'local-first-ai: no-eligible-candidates (0 attempts); WebLLM models not offered because the GPU adapter reports maxStorageBuffersPerShaderStage 9, below the 10 that WebLLM needs',
    );
    expect(resolved).toEqual([]);
  });

  it('the same router on an unblocked adapter attempts the WebLLM model', async () => {
    resolved.length = 0;
    const router = createRoutingModel(deps([small], { availability: snapshot(roomy) }));
    await router.doGenerate(callOptions());
    expect(resolved).toEqual([small.id]);
  });

  it('with a cloud provider too, the cloud answers and no WebLLM model is tried or listed', async () => {
    resolved.length = 0;
    const d = deps([small, cloud]);
    expect(pickCandidates(d, callOptions()).map((e) => e.id)).toEqual([cloud.id]);
    const result = await createRoutingModel(d).doGenerate(callOptions());
    expect(result.content).toEqual([{ type: 'text', text: `from ${cloud.id}` }]);
    expect(resolved).toEqual([cloud.id]);
  });

  it('a cloud failure names the blocked limit as well', async () => {
    const d = deps([small, cloud], {
      resolveModel: () => fakeModel(() => Promise.reject(new Error('the cloud is down'))),
    });
    let message = '';
    try {
      await createRoutingModel(d).doGenerate(callOptions());
    } catch (err) {
      message = err instanceof Error ? err.message : '';
    }
    expect(message).toContain('all-exhausted (1 attempts)');
    expect(message).toContain('maxStorageBuffersPerShaderStage');
  });

  it('a call that no WebLLM model can serve does not blame the adapter', async () => {
    // Every WebLLM row lacks vision, so policy drops it for an image call. The adapter is not the cause.
    const d = deps([small, cloud], {
      resolveModel: () => fakeModel(() => Promise.reject(new Error('the cloud is down'))),
    });
    const imageCall: LanguageModelV4CallOptions = {
      prompt: [
        {
          role: 'user',
          content: [
            { type: 'file', mediaType: 'image/png', data: { type: 'data', data: new Uint8Array([137, 80, 78, 71]) } },
          ],
        },
      ],
    };
    let message = 'not thrown';
    try {
      await createRoutingModel(d).doGenerate(imageCall);
    } catch (err) {
      message = err instanceof Error ? err.message : '';
    }
    expect(message).toContain('local-first-ai: ');
    expect(message).not.toContain('GPU adapter');
  });

  it('a router with no WebLLM model in its registry does not mention the limit', async () => {
    const d = deps([cloud], {
      resolveModel: () => fakeModel(() => Promise.reject(new Error('the cloud is down'))),
    });
    let message = '';
    try {
      await createRoutingModel(d).doGenerate(callOptions());
    } catch (err) {
      message = err instanceof Error ? err.message : '';
    }
    expect(message).toBe('local-first-ai: all-exhausted (1 attempts)');
  });
});
