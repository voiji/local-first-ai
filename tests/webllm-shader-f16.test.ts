import { describe, expect, it } from 'bun:test';
import type { LanguageModelV4CallOptions } from '@ai-sdk/provider';
import { RouterError } from '../src';
import { type AvailabilitySnapshot, canLoad } from '../src/availability';
import { createHealth } from '../src/health';
import { pickPrepTargets } from '../src/prep-targets';
import { type DeviceCapabilities, probeDevice } from '../src/probes/device';
import type { RegistryEntry } from '../src/registry';
import { createRoutingModel } from '../src/router';
import { ALL_ENGINES, webllmAdapter } from './helpers/local-engines';

/**
 * Every WebLLM row is a q4f16 build, and its shaders need the `shader-f16`
 * adapter feature. The probe reads `adapter.features`. An adapter that is known
 * to lack the feature offers no WebLLM model. A `features` that cannot be read
 * is unknown, and unknown does not block.
 */

const MIB = 1024 * 1024;

/** An adapter that passes every limit WebLLM needs, with `features` as given. */
const adapterWithFeatures = (features: unknown) => ({
  requestAdapter: () =>
    Promise.resolve({
      limits: {
        maxBufferSize: 4_000 * MIB,
        maxStorageBuffersPerShaderStage: 10,
        maxComputeWorkgroupStorageSize: 32768,
        maxStorageBufferBindingSize: 128 * MIB,
      },
      features,
    }),
});

describe('probeDevice reads the shader-f16 feature', () => {
  it('a feature set without shader-f16: blocked, with the feature named', async () => {
    const result = await probeDevice({ gpu: adapterWithFeatures(new Set(['subgroups'])) });
    expect(result.hasGPU).toBe(true);
    expect(result.webllmGpuBlocked).toEqual({ feature: 'shader-f16' });
  });

  it('a feature set with shader-f16: not blocked', async () => {
    const result = await probeDevice({ gpu: adapterWithFeatures(new Set(['shader-f16', 'subgroups'])) });
    expect(result.webllmGpuBlocked).toBeUndefined();
  });

  it('features absent: unknown, not blocked', async () => {
    const result = await probeDevice({ gpu: adapterWithFeatures(undefined) });
    expect(result.hasGPU).toBe(true);
    expect(result.webllmGpuBlocked).toBeUndefined();
  });

  it('features that are not set-like: unknown, not blocked', async () => {
    for (const features of ['shader-f16', 42, null, {}, { has: 'no' }, ['subgroups']]) {
      const result = await probeDevice({ gpu: adapterWithFeatures(features) });
      expect(result.webllmGpuBlocked).toBeUndefined();
    }
  });

  it('the features getter throws: unknown, not blocked', async () => {
    const adapter = {
      limits: { maxBufferSize: 4_000 * MIB },
      get features(): unknown {
        throw new Error('features getter unimplemented');
      },
    };
    const result = await probeDevice({ gpu: { requestAdapter: () => Promise.resolve(adapter) } });
    expect(result.hasGPU).toBe(true);
    expect(result.webllmGpuBlocked).toBeUndefined();
  });

  it('has throws: unknown, not blocked', async () => {
    const features = {
      has(): boolean {
        throw new Error('has unimplemented');
      },
    };
    const result = await probeDevice({ gpu: adapterWithFeatures(features) });
    expect(result.webllmGpuBlocked).toBeUndefined();
  });

  it('has answers something other than a boolean: unknown, not blocked', async () => {
    const result = await probeDevice({ gpu: adapterWithFeatures({ has: () => undefined }) });
    expect(result.webllmGpuBlocked).toBeUndefined();
  });

  it('has is called on its own object: a method that reads `this` still answers', async () => {
    // `Set.prototype.has` throws a TypeError when it runs with no receiver, as a
    // host object does. A probe that called it detached would read "unknown".
    class Features {
      readonly #names = new Set(['subgroups']);
      has(name: string): boolean {
        return this.#names.has(name);
      }
    }
    const result = await probeDevice({ gpu: adapterWithFeatures(new Features()) });
    expect(result.webllmGpuBlocked).toEqual({ feature: 'shader-f16' });
  });

  it('a limit below what WebLLM needs is named before the missing feature', async () => {
    const gpu = {
      requestAdapter: () =>
        Promise.resolve({
          limits: { maxBufferSize: 4_000 * MIB, maxStorageBuffersPerShaderStage: 9 },
          features: new Set(),
        }),
    };
    const result = await probeDevice({ gpu });
    expect(result.webllmGpuBlocked).toEqual({ limit: 'maxStorageBuffersPerShaderStage', required: 10, actual: 9 });
  });
});

/** True for an MLC id whose quantization computes in 16-bit floats, such as `q4f16_1`. */
const isF16Build = (id: string): boolean => /-q\d+f16_\d+-MLC(-[\w-]+)?$/.test(id);

describe('the shader-f16 rule holds for every row of the WebLLM catalog', () => {
  it('the predicate tells an f16 build from one that is not', () => {
    expect(isF16Build('webllm/Qwen3.5-2B-q4f16_1-MLC')).toBe(true);
    expect(isF16Build('webllm/Llama-3.2-1B-Instruct-q4f32_1-MLC')).toBe(false);
    expect(isF16Build('webllm/Llama-3.2-1B-Instruct-q0f32-MLC')).toBe(false);
  });

  it('every row is an f16 build', () => {
    expect(webllmAdapter.catalog.length).toBeGreaterThan(0);
    const notF16 = webllmAdapter.catalog.map((e) => e.id).filter((id) => !isF16Build(id));
    if (notF16.length > 0) {
      throw new Error(
        `WebLLM rows that are not f16 builds: ${notF16.join(', ')}. ` +
          'The probe blocks EVERY WebLLM row when the adapter lacks shader-f16, which is wrong for these rows. ' +
          'Make the shader-f16 rule a rule per row (out of scope of ai-router-bo5) before adding them.',
      );
    }
  });
});

const roomy: DeviceCapabilities = { hasGPU: true, gpuMaxBuffer: 64_000 * MIB, memoryGB: 64, tabBudgetMB: 64_000 };
const noF16: DeviceCapabilities = { ...roomy, webllmGpuBlocked: { feature: 'shader-f16' } };
const snapshot = (device: DeviceCapabilities): AvailabilitySnapshot => ({ device, cachedModels: new Set() });

const callOptions = (): LanguageModelV4CallOptions => ({
  prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
});

describe('an adapter without shader-f16 offers no WebLLM model', () => {
  it('canLoad is false for every WebLLM row, and true on the same device with the feature', () => {
    for (const row of webllmAdapter.catalog) {
      expect(canLoad(row, snapshot(noF16), ALL_ENGINES)).toBe(false);
    }
    expect(webllmAdapter.catalog.some((row) => canLoad(row, snapshot(roomy), ALL_ENGINES))).toBe(true);
  });

  it('background preparation picks no target', () => {
    const byId = new Map(webllmAdapter.catalog.map((e) => [e.id, e]));
    const policy = { privacy: 'any', costCeiling: 'standard', minLocalQuality: 0 } as const;
    expect(pickPrepTargets(byId, snapshot(roomy), policy, (e) => e.quality, ALL_ENGINES).length).toBeGreaterThan(0);
    expect(pickPrepTargets(byId, snapshot(noF16), policy, (e) => e.quality, ALL_ENGINES)).toEqual([]);
  });

  it('a call with WebLLM only fails with an error that names the feature', async () => {
    const small: RegistryEntry | undefined = webllmAdapter.catalog[0];
    if (small === undefined) throw new Error('the webllm catalog is empty');
    const resolved: string[] = [];
    const router = createRoutingModel({
      local: ALL_ENGINES,
      registry: { byId: new Map([[small.id, small]]), byProvider: new Map([[small.provider, [small]]]) },
      health: createHealth(),
      config: { privacy: 'any', costCeiling: 'standard', minLocalQuality: 0 },
      availability: snapshot(noF16),
      resolveModel: (e) => {
        resolved.push(e.id);
        throw new Error('no model is resolved on this device');
      },
      now: () => 0,
    });
    let caught: unknown;
    try {
      await router.doGenerate(callOptions());
    } catch (err) {
      caught = err;
    }
    expect(() => {
      throw caught;
    }).toThrow(RouterError);
    expect(caught instanceof Error ? caught.message : '').toBe(
      'local-first-ai: no-eligible-candidates (0 attempts); WebLLM models not offered because the GPU adapter lacks the shader-f16 feature that WebLLM needs',
    );
    expect(resolved).toEqual([]);
  });
});
