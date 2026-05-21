import { describe, expect, it } from 'bun:test';
import { allWebllmSuffixes, probeBrowser } from '../src/probes/browser';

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

describe('allWebllmSuffixes', () => {
  // Regression guard. Earlier the default candidate list was a hardcoded
  // three Llama variants, so probeBrowser silently skipped Phi, Qwen,
  // and any future catalog entries — consumers got an incomplete
  // cachedModels set and smartRouter picked a lower tier on first paint.
  it('covers the whole bundled webllm catalog, not just three Llamas', () => {
    const suffixes = allWebllmSuffixes();
    expect(suffixes.length).toBeGreaterThan(3);
  });

  it('strips the `webllm/` prefix so each suffix is what hasModelInCache expects', () => {
    const suffixes = allWebllmSuffixes();
    for (const s of suffixes) {
      expect(s.startsWith('webllm/')).toBe(false);
      expect(s.length).toBeGreaterThan(0);
    }
  });

  it('includes a non-Llama family from the catalog (Phi, Qwen, or similar)', () => {
    const suffixes = allWebllmSuffixes();
    const nonLlama = suffixes.some((s) => !s.toLowerCase().includes('llama'));
    expect(nonLlama).toBe(true);
  });
});
