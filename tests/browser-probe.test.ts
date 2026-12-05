import { describe, expect, it } from 'bun:test';
import { promptApiAdapter, transformersJsAdapter, webllmAdapter } from '../src/adapters';
import { allWebllmSuffixes, type CacheProbedAdapter, probeBrowser } from '../src/probes/browser';
import { type ModelId, modelIdOrThrow } from '../src/types/branded';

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
    // With the default adapters and no IndexedDB in Bun, no candidate is
    // reported as cached. The test asserts that a custom list does not make
    // the call reject. 'the cache answers of the local adapters' below
    // checks which ids a custom list asks about.
    expect(av.cachedModels.size).toBe(0);
  });
});

describe('probeBrowser: the cache answers of the local adapters', () => {
  const noEngines = { detectPromptApi: () => false, detectTransformersJs: () => false };
  const transformersIds = transformersJsAdapter.catalog.map((e) => e.id);
  const webllmIds = webllmAdapter.catalog.map((e) => e.id);
  const cachedTransformers = transformersIds[0];
  const cachedWebllm = webllmIds[1];
  if (cachedTransformers === undefined || cachedWebllm === undefined || transformersIds.length < 2) {
    throw new Error('the local catalogs are too small for this fixture');
  }

  /** An adapter with the real catalog whose cache answer the test decides. It records what it was asked. */
  function fake(
    real: CacheProbedAdapter,
    isCached: (id: ModelId) => Promise<boolean>,
  ): { readonly adapter: CacheProbedAdapter; readonly asked: ModelId[] } {
    const asked: ModelId[] = [];
    return {
      asked,
      adapter: {
        id: real.id,
        builtIn: real.builtIn,
        catalog: real.catalog,
        isCached: (id) => {
          asked.push(id);
          return isCached(id);
        },
      },
    };
  }

  it('a model that its adapter reports as cached is in cachedModels, whichever adapter it is', async () => {
    const webllm = fake(webllmAdapter, async (id) => id === cachedWebllm);
    const transformers = fake(transformersJsAdapter, async (id) => id === cachedTransformers);

    const av = await probeBrowser(noEngines, { localAdapters: [webllm.adapter, transformers.adapter] });

    expect([...av.cachedModels].sort()).toEqual([cachedTransformers, cachedWebllm].sort());
    // Every catalog entry of every adapter was asked about, once.
    expect(webllm.asked).toEqual(webllmIds);
    expect(transformers.asked).toEqual(transformersIds);
  });

  it('an adapter whose isCached rejects reports nothing as cached and leaves the other adapters alone', async () => {
    const webllm = fake(webllmAdapter, async (id) => id === cachedWebllm);
    const transformers = fake(transformersJsAdapter, () => Promise.reject(new Error('Cache API refused')));

    const av = await probeBrowser(noEngines, { localAdapters: [transformers.adapter, webllm.adapter] });

    expect([...av.cachedModels]).toEqual([cachedWebllm]);
    expect(transformers.asked).toEqual(transformersIds);
  });

  it('an adapter whose isCached throws for one model still reports its other cached models', async () => {
    const transformers = fake(transformersJsAdapter, (id) => {
      if (id === cachedTransformers) throw new Error('storage unavailable');
      return Promise.resolve(true);
    });

    const av = await probeBrowser(noEngines, { localAdapters: [transformers.adapter] });

    expect([...av.cachedModels]).toEqual(transformersIds.filter((id) => id !== cachedTransformers));
  });

  it('a built-in adapter is asked nothing, so its models never count as downloaded', async () => {
    // The real prompt-api adapter answers `true` for any id.
    const builtIn = fake(promptApiAdapter, (id) => promptApiAdapter.isCached(id));

    const av = await probeBrowser(noEngines, { localAdapters: [builtIn.adapter] });

    expect(builtIn.adapter.catalog.length).toBeGreaterThan(0);
    expect(builtIn.asked).toEqual([]);
    expect([...av.cachedModels]).toEqual([]);
  });

  it('webllmCandidates replaces the webllm catalog and leaves the other adapters on their own catalog', async () => {
    const webllm = fake(webllmAdapter, async (id) => id === modelIdOrThrow('webllm/custom-model-b'));
    const transformers = fake(transformersJsAdapter, async () => false);

    const av = await probeBrowser(
      { ...noEngines, webllmCandidates: ['custom-model-a', 'custom-model-b'] },
      { localAdapters: [webllm.adapter, transformers.adapter] },
    );

    expect(webllm.asked).toEqual([modelIdOrThrow('webllm/custom-model-a'), modelIdOrThrow('webllm/custom-model-b')]);
    expect(transformers.asked).toEqual(transformersIds);
    expect([...av.cachedModels]).toEqual([modelIdOrThrow('webllm/custom-model-b')]);
  });

  it('the default adapters are the bundled local ones: a browser without storage reports nothing cached', async () => {
    const av = await probeBrowser(noEngines);
    expect([...av.cachedModels]).toEqual([]);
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

describe('probeBrowser with its default detectors', () => {
  it('with no detector from the caller, each engine is asked through its own adapter', async () => {
    const asked: string[] = [];
    const supported = (real: CacheProbedAdapter, answer: boolean): CacheProbedAdapter => ({
      id: real.id,
      builtIn: real.builtIn,
      catalog: [],
      isCached: () => Promise.resolve(false),
      isSupported: () => {
        asked.push(real.id);
        return answer;
      },
    });

    const av = await probeBrowser(
      {},
      { localAdapters: [supported(transformersJsAdapter, true), supported(promptApiAdapter, false)] },
    );
    expect([av.transformersJs, av.promptApi]).toEqual([true, false]);

    const other = await probeBrowser(
      {},
      { localAdapters: [supported(transformersJsAdapter, false), supported(promptApiAdapter, true)] },
    );
    expect([other.transformersJs, other.promptApi]).toEqual([false, true]);
    expect(asked.sort()).toEqual(['prompt-api', 'prompt-api', 'transformers-js', 'transformers-js']);

    // An adapter that is not in the list cannot serve, so its engine reads as not supported.
    const none = await probeBrowser({}, { localAdapters: [] });
    expect([none.transformersJs, none.promptApi]).toEqual([false, false]);
  });
});
