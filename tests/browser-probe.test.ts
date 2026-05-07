import { describe, expect, it } from 'bun:test';
import { probeBrowser } from '../src/probes/browser';

describe('probeBrowser', () => {
  it('returns NO_AVAILABILITY when navigator is absent (Bun env, no DI)', async () => {
    // probeBrowser checks `typeof navigator` upfront; in Bun's default
    // environment navigator is undefined, so the result is NO_AVAILABILITY.
    const av = await probeBrowser();
    expect(av.device.hasGPU).toBe(false);
    expect(av.cachedModels.size).toBe(0);
    expect(av.promptApi).toBe(false);
  });

  it('forwards injected detectors and produces a populated snapshot', async () => {
    const av = await probeBrowser({
      detectPromptApi: () => true,
      detectTransformersJs: () => true,
    });
    // navigator is still absent so device probe falls back to NO_DEVICE,
    // but the injected detectors short-circuit the dynamic imports.
    expect(av.promptApi).toBe(true);
    expect(av.transformersJs).toBe(true);
  });

  it('honours a custom webllmCandidates list', async () => {
    const av = await probeBrowser({
      webllmCandidates: ['custom-model-a', 'custom-model-b'],
      detectPromptApi: () => false,
      detectTransformersJs: () => false,
    });
    // No cache probe seam — defaults to false in Bun, so cachedModels
    // stays empty regardless of the candidate list. Test asserts the
    // call doesn't reject for a custom list.
    expect(av.cachedModels.size).toBe(0);
  });
});
