import { describe, expect, it } from 'bun:test';
import { NO_DEVICE, probeDevice } from '../src/probes/device';

describe('probeDevice', () => {
  it('returns NO_DEVICE when navigator.gpu is absent (Bun env)', async () => {
    expect(await probeDevice()).toEqual(NO_DEVICE);
  });

  it('returns NO_DEVICE when injected gpu.requestAdapter resolves null', async () => {
    const gpu = { requestAdapter: () => Promise.resolve(null) };
    expect(await probeDevice({ gpu })).toEqual(NO_DEVICE);
  });

  it('returns NO_DEVICE when injected gpu.requestAdapter throws', async () => {
    const gpu = { requestAdapter: () => Promise.reject(new Error('GPU process crashed')) };
    expect(await probeDevice({ gpu })).toEqual(NO_DEVICE);
  });

  it('returns hasGPU=true with gpuMaxBuffer from adapter.limits', async () => {
    const gpu = {
      requestAdapter: () => Promise.resolve({ limits: { maxBufferSize: 2_147_483_648 } }),
    };
    expect(await probeDevice({ gpu })).toEqual({ hasGPU: true, gpuMaxBuffer: 2_147_483_648 });
  });

  it('returns NO_DEVICE when requestAdapter hangs past the timeout (Firefox-quirk guard)', async () => {
    const gpu = { requestAdapter: () => new Promise<never>(() => {}) };
    const start = Date.now();
    const result = await probeDevice({ gpu, timeoutMs: 50 });
    const elapsed = Date.now() - start;
    expect(result).toEqual(NO_DEVICE);
    expect(elapsed).toBeLessThan(200);
  });

  it('returns hasGPU=true with gpuMaxBuffer=0 when adapter.limits getter throws', async () => {
    const adapter = {
      get limits(): { maxBufferSize: number } {
        throw new Error('limits getter unimplemented');
      },
    };
    const gpu = { requestAdapter: () => Promise.resolve(adapter) };
    expect(await probeDevice({ gpu })).toEqual({ hasGPU: true, gpuMaxBuffer: 0 });
  });
});
