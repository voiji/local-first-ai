import { describe, expect, it } from 'bun:test';
import { classifyMemoryByUA, classifyTabBudgetMB, NO_DEVICE, probeDevice } from '../src/probes/device';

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
    // The probe races the adapter against `setTimeout`. This test holds that
    // timer and fires it by hand, so no real time passes and machine load
    // cannot move the result. The delay it was given is the one asked for.
    const realSetTimeout = globalThis.setTimeout;
    const delays: number[] = [];
    let fire: () => void = () => {};
    Object.defineProperty(globalThis, 'setTimeout', {
      configurable: true,
      writable: true,
      value: (run: () => void, ms: number): number => {
        delays.push(ms);
        fire = run;
        return 0;
      },
    });
    try {
      const probing = probeDevice({ gpu, timeoutMs: 50 });
      expect(delays).toEqual([50]);
      fire();
      const result = await probing;
      expect(result.hasGPU).toBe(false);
    } finally {
      Object.defineProperty(globalThis, 'setTimeout', { configurable: true, writable: true, value: realSetTimeout });
    }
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

describe('classifyTabBudgetMB', () => {
  const macSafari =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
  const iosSafari =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
  const iPadSafari =
    'Mozilla/5.0 (iPad; CPU OS 12_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/12.0 Mobile/15E148 Safari/604.1';
  const desktopChrome =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
  const iosChrome =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/120.0.0.0 Mobile/15E148 Safari/604.1';
  const desktopEdge =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 Edg/120.0.0.0';

  it('caps Mac Safari at 1500MB even on a 32GB system', () => {
    expect(classifyTabBudgetMB(macSafari, 0, 32)).toBe(1500);
  });

  it('caps iOS Safari at 500MB', () => {
    expect(classifyTabBudgetMB(iosSafari, 5, 8)).toBe(500);
  });

  it('caps iPad Safari at 1000MB', () => {
    expect(classifyTabBudgetMB(iPadSafari, 5, 8)).toBe(1000);
  });

  it('caps iPad-as-Mac (Macintosh UA + touch) at 1000MB', () => {
    expect(classifyTabBudgetMB(macSafari, 5, 16)).toBe(1000);
  });

  it('does not cap desktop Chrome — uses memory-based budget', () => {
    expect(classifyTabBudgetMB(desktopChrome, 0, 16)).toBe(16 * 1024 * 0.5);
  });

  it('does not cap iOS Chrome (CriOS)', () => {
    expect(classifyTabBudgetMB(iosChrome, 5, 4)).toBe(4 * 1024 * 0.5);
  });

  it('does not cap desktop Edge (Edg/)', () => {
    expect(classifyTabBudgetMB(desktopEdge, 0, 16)).toBe(16 * 1024 * 0.5);
  });

  it('uses smaller of memory-based or Safari cap when system RAM is tiny', () => {
    // 1GB system RAM → 512MB memory-based, smaller than Safari Mac cap (1500MB)
    expect(classifyTabBudgetMB(macSafari, 0, 1)).toBe(512);
  });
});
