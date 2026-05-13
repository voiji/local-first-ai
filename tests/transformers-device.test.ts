import { describe, expect, test } from 'bun:test';
import { buildTransformersSettings, pickTransformersDevice } from '../src/adapters/transformers-js';
import { buildWebllmSettings } from '../src/adapters/webllm';

/**
 * Regression: @browser-ai/transformers-js's resolveDevice returns 'cpu'
 * when navigator.gpu is absent (Android Kiwi, Firefox without WebGPU,
 * etc.). transformers.js 3.x rejects 'cpu' in browser → throws
 * `Unsupported device "cpu". Should be one of: wasm`. Smart-llm
 * overrides per-model via the device setting; resolveDevice's first
 * branch honors any non-'auto' value.
 */
describe('transformers-js device override', () => {
  test('pickTransformersDevice maps hasGPU=false → wasm', () => {
    expect(pickTransformersDevice(false)).toBe('wasm');
  });

  test('pickTransformersDevice maps hasGPU=true → webgpu', () => {
    expect(pickTransformersDevice(true)).toBe('webgpu');
  });

  test('buildTransformersSettings injects device for no-WebGPU', () => {
    expect(buildTransformersSettings({ hasGPU: false })).toEqual({ device: 'wasm' });
  });

  test('buildTransformersSettings injects device for WebGPU', () => {
    expect(buildTransformersSettings({ hasGPU: true })).toEqual({ device: 'webgpu' });
  });

  test('buildTransformersSettings forwards transformers-js worker when present', () => {
    const fakeWorker = { postMessage: () => {}, terminate: () => {} } as unknown as Worker;
    expect(buildTransformersSettings({ hasGPU: false, workers: { 'transformers-js': fakeWorker } })).toEqual({
      device: 'wasm',
      worker: fakeWorker,
    });
  });

  test("buildTransformersSettings ignores other adapters' workers", () => {
    const wrongWorker = { postMessage: () => {}, terminate: () => {} } as unknown as Worker;
    expect(buildTransformersSettings({ hasGPU: false, workers: { webllm: wrongWorker } })).toEqual({
      device: 'wasm',
    });
  });

  test('buildTransformersSettings omits worker key when no workers map provided', () => {
    expect(buildTransformersSettings({ hasGPU: false })).toEqual({ device: 'wasm' });
  });
});

describe('webllm worker forwarding', () => {
  test('buildWebllmSettings forwards webllm worker when present', () => {
    const fakeWorker = { postMessage: () => {}, terminate: () => {} } as unknown as Worker;
    expect(buildWebllmSettings({ hasGPU: true, workers: { webllm: fakeWorker } })).toEqual({
      worker: fakeWorker,
    });
  });

  test('buildWebllmSettings returns undefined when no webllm worker present', () => {
    expect(buildWebllmSettings({ hasGPU: true })).toBeUndefined();
  });

  test('buildWebllmSettings ignores transformers-js worker', () => {
    const wrongWorker = { postMessage: () => {}, terminate: () => {} } as unknown as Worker;
    expect(buildWebllmSettings({ hasGPU: true, workers: { 'transformers-js': wrongWorker } })).toBeUndefined();
  });
});
