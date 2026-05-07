import { describe, expect, it } from 'bun:test';
import { classifyMemoryByUA, NO_DEVICE, probeDevice } from '../src/probes/device';

describe('probeDevice', () => {
  it('returns hasGPU=false when navigator.gpu is absent (Bun env)', async () => {
    const result = await probeDevice();
    expect(result.hasGPU).toBe(false);
    expect(result.gpuMaxBuffer).toBe(0);
  });

  it('returns hasGPU=false when injected gpu.requestAdapter resolves null', async () => {
    const gpu = { requestAdapter: () => Promise.resolve(null) };
    const result = await probeDevice({ gpu });
    expect(result.hasGPU).toBe(false);
    expect(result.gpuMaxBuffer).toBe(0);
  });

  it('returns hasGPU=false when injected gpu.requestAdapter throws', async () => {
    const gpu = { requestAdapter: () => Promise.reject(new Error('GPU process crashed')) };
    const result = await probeDevice({ gpu });
    expect(result.hasGPU).toBe(false);
  });

  it('returns hasGPU=true with gpuMaxBuffer from adapter.limits', async () => {
    const gpu = {
      requestAdapter: () => Promise.resolve({ limits: { maxBufferSize: 2_147_483_648 } }),
    };
    const result = await probeDevice({ gpu });
    expect(result.hasGPU).toBe(true);
    expect(result.gpuMaxBuffer).toBe(2_147_483_648);
  });

  it('returns hasGPU=false when requestAdapter hangs past the timeout (Firefox-quirk guard)', async () => {
    const gpu = { requestAdapter: () => new Promise<never>(() => {}) };
    const start = Date.now();
    const result = await probeDevice({ gpu, timeoutMs: 50 });
    const elapsed = Date.now() - start;
    expect(result.hasGPU).toBe(false);
    expect(elapsed).toBeLessThan(200);
  });

  it('returns hasGPU=true with gpuMaxBuffer=0 when adapter.limits getter throws', async () => {
    const adapter = {
      get limits(): { maxBufferSize: number } {
        throw new Error('limits getter unimplemented');
      },
    };
    const gpu = { requestAdapter: () => Promise.resolve(adapter) };
    const result = await probeDevice({ gpu });
    expect(result.hasGPU).toBe(true);
    expect(result.gpuMaxBuffer).toBe(0);
  });

  it('exposes NO_DEVICE constant for default-state composition', () => {
    expect(NO_DEVICE).toEqual({ hasGPU: false, gpuMaxBuffer: 0 });
  });
});

describe('classifyMemoryByUA', () => {
  it('returns 4 for mobile Chrome (Mobile in UA)', () => {
    const ua =
      'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';
    expect(classifyMemoryByUA(ua, 5)).toBe(4);
  });

  it('returns 4 for iPad Safari 12 (iPad in UA)', () => {
    const ua =
      'Mozilla/5.0 (iPad; CPU OS 12_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/12.0 Mobile/15E148 Safari/604.1';
    expect(classifyMemoryByUA(ua, 5)).toBe(4);
  });

  it('returns 4 for iPad Safari 13+ (Macintosh UA + touch)', () => {
    const ua =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
    expect(classifyMemoryByUA(ua, 5)).toBe(4);
  });

  it('returns 8 for desktop Safari (Macintosh UA, no touch)', () => {
    const ua =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
    expect(classifyMemoryByUA(ua, 0)).toBe(8);
  });

  it('returns 8 for desktop Firefox', () => {
    const ua = 'Mozilla/5.0 (X11; Linux x86_64; rv:120.0) Gecko/20100101 Firefox/120.0';
    expect(classifyMemoryByUA(ua, 0)).toBe(8);
  });

  it('returns 8 for desktop Chrome on Windows', () => {
    const ua =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
    expect(classifyMemoryByUA(ua, 0)).toBe(8);
  });
});
