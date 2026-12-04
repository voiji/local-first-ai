import { describe, expect, it } from 'bun:test';
import { allWebllmSuffixes, probeBrowser } from '../src/probes/browser';

describe('probeBrowser', () => {
  it('with no option, reports no GPU, no cached model and no local engine outside a browser', async () => {
    // Bun defines `navigator` (without `gpu`), so the probe runs in full:
    // the default detectors load the engine packages and both answer "no".
    const av = await probeBrowser();
    expect(av.device.hasGPU).toBe(false);
    expect(av.cachedModels.size).toBe(0);
    expect(av.promptApi).toBe(false);
    expect(av.transformersJs).toBe(false);
  });

  it('keeps the two detector answers apart, and awaits an async detector', async () => {
    const onlyPrompt = await probeBrowser({
      detectPromptApi: () => Promise.resolve(true),
      detectTransformersJs: () => false,
    });
    expect([onlyPrompt.promptApi, onlyPrompt.transformersJs]).toEqual([true, false]);
    const onlyTransformers = await probeBrowser({
      detectPromptApi: () => false,
      detectTransformersJs: () => Promise.resolve(true),
    });
    expect([onlyTransformers.promptApi, onlyTransformers.transformersJs]).toEqual([false, true]);
  });

  it('forwards injected detectors and produces a populated snapshot', async () => {
    const av = await probeBrowser({
      detectPromptApi: () => true,
      detectTransformersJs: () => true,
    });
    // The injected detectors replace the two that load the engine packages.
    expect(av.promptApi).toBe(true);
    expect(av.transformersJs).toBe(true);
  });

  it('honours a custom webllmCandidates list', async () => {
    const av = await probeBrowser({
      webllmCandidates: ['custom-model-a', 'custom-model-b'],
      detectPromptApi: () => false,
      detectTransformersJs: () => false,
    });
    // probeBrowser has no seam for the cache probe, and Bun has no
    // IndexedDB, so no candidate is ever reported as cached here. The
    // test asserts that a custom list does not make the call reject.
    expect(av.cachedModels.size).toBe(0);
  });
});

describe('allWebllmSuffixes', () => {
  // Regression guard. Earlier the default candidate list was a hardcoded
  // three Llama variants, so probeBrowser silently skipped Phi, Qwen,
  // and any future catalog entries — consumers got an incomplete
  // cachedModels set and aiRouter picked a lower tier on first paint.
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
