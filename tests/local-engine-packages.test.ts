/**
 * The local engine packages are optional peers, imported when an engine is
 * first needed.
 *
 * What is held here:
 *   - an engine whose package fails its import says so by name
 *     (`LocalEnginePackageError`), on `doGenerate` and on `doStream`;
 *   - the import runs once for the page, whatever asks and however often;
 *   - a probe that meets the failure refuses nothing, and the first refused
 *     call takes the engine out of the candidates;
 *   - with the packages there, the lazy model is the provider's model.
 *
 * No module is mocked. An adapter takes the function that imports its package,
 * and a test passes one that rejects, as `import()` of an absent package does.
 */

import { describe, expect, it } from 'bun:test';
import type { LanguageModelV4CallOptions, LanguageModelV4GenerateResult } from '@ai-sdk/provider';
import { createBrowserAI } from '@browser-ai/core';
import { createTransformersJS } from '@browser-ai/transformers-js';
import { createWebLLM } from '@browser-ai/web-llm';
import { createPromptApiAdapter, promptApiAdapter } from '../src/adapters/prompt-api';
import { createEnginePackage, type LoadableModel, lazyModel } from '../src/adapters/serial-model';
import { createTransformersJsAdapter, transformersJsAdapter } from '../src/adapters/transformers-js';
import type { LocalAdapter } from '../src/adapters/types';
import { createWebllmAdapter, webllmAdapter } from '../src/adapters/webllm';
import type { AvailabilitySnapshot } from '../src/availability';
import { isLocalRefusal, LocalEnginePackageError, LocalEngineUnusableError } from '../src/errors';

const call = (): LanguageModelV4CallOptions => ({
  prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
});

/** What `import()` of a package that is not installed rejects with. */
const notFound = (name: string): Error => new Error(`Cannot find package '${name}'`);

/** An importer that counts its runs and rejects every one. */
function absent<M>(name: string): { readonly importer: () => Promise<M>; runs(): number; readonly cause: Error } {
  let runs = 0;
  const cause = notFound(name);
  return {
    importer: () => {
      runs += 1;
      return Promise.reject(cause);
    },
    runs: () => runs,
    cause,
  };
}

/** The reason a promise rejected with. Fails when it resolved. */
async function rejection(promise: PromiseLike<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (reason) {
    return reason;
  }
  throw new Error('the promise resolved');
}

/** A device that every local engine can load on. */
const capable: AvailabilitySnapshot = {
  device: { hasGPU: true, gpuMaxBuffer: 2 ** 40, memoryGB: 64 },
  cachedModels: new Set(),
  promptApi: true,
  transformersJs: true,
};

describe('createEnginePackage', () => {
  it('imports once, and gives the module to every caller', async () => {
    let runs = 0;
    const module = { answer: 42 };
    const pkg = createEnginePackage('webllm', 'some-package', () => {
      runs += 1;
      return Promise.resolve(module);
    });

    expect(runs).toBe(0);
    const [a, b, c] = await Promise.all([pkg.load(), pkg.peek(), pkg.load()]);
    expect([a, b, c]).toEqual([module, module, module]);
    expect(a).toBe(module);
    expect(runs).toBe(1);
    expect(pkg.refused()).toBe(false);
    expect(() => pkg.assertImported()).not.toThrow();
  });

  it('a failed import rejects `load` with the named error, which carries the cause', async () => {
    const { importer, cause } = absent<object>('@mlc-ai/web-llm');
    const pkg = createEnginePackage('webllm', '@mlc-ai/web-llm', importer);

    const reason = await rejection(pkg.load());

    expect(reason).toBeInstanceOf(LocalEnginePackageError);
    expect(reason).toBeInstanceOf(LocalEngineUnusableError);
    if (!(reason instanceof LocalEnginePackageError)) return;
    expect(reason.name).toBe('LocalEnginePackageError');
    expect(reason.engine).toBe('webllm');
    expect(reason.packageName).toBe('@mlc-ai/web-llm');
    expect(reason.cause).toBe(cause);
    expect(reason.message).toBe(
      "ai-router: local engine 'webllm' cannot run, because the import of its package '@mlc-ai/web-llm' failed. Install '@mlc-ai/web-llm' to use this engine",
    );
    expect(isLocalRefusal(reason)).toBe(true);
  });

  it('a failed import is not tried again, by `load`, `peek` or `assertImported`', async () => {
    const { importer, runs } = absent<object>('@mlc-ai/web-llm');
    const pkg = createEnginePackage('webllm', '@mlc-ai/web-llm', importer);

    const first = await rejection(pkg.load());
    const second = await rejection(pkg.load());
    expect(await pkg.peek()).toBeNull();
    expect(() => pkg.assertImported()).toThrow(LocalEnginePackageError);
    await rejection(Promise.all([pkg.load(), pkg.load()]));

    expect(runs()).toBe(1);
    // One error for the page: every refusal is the same object.
    expect(second).toBe(first);
  });

  it('a probe that meets the failure refuses nothing; the first call does', async () => {
    const { importer, runs } = absent<object>('@mlc-ai/web-llm');
    const pkg = createEnginePackage('webllm', '@mlc-ai/web-llm', importer);

    // Before the import has been tried there is nothing to refuse.
    expect(() => pkg.assertImported()).not.toThrow();
    expect(pkg.refused()).toBe(false);

    expect(await pkg.peek()).toBeNull();
    expect(await pkg.peek()).toBeNull();
    expect(pkg.refused()).toBe(false);

    // The failure is known now, so the check that runs on arrival of a call throws.
    expect(() => pkg.assertImported()).toThrow(LocalEnginePackageError);
    expect(pkg.refused()).toBe(true);
    expect(runs()).toBe(1);
  });

  it('an importer that throws is a failed import too', async () => {
    const cause = new Error('thrown, not rejected');
    const pkg = createEnginePackage<object>('prompt-api', '@browser-ai/core', () => {
      throw cause;
    });

    const reason = await rejection(pkg.load());
    expect(reason).toBeInstanceOf(LocalEnginePackageError);
    if (reason instanceof LocalEnginePackageError) expect(reason.cause).toBe(cause);
  });

  it('a failed import that nobody waits for is not an unhandled rejection', async () => {
    const { importer } = absent<object>('@mlc-ai/web-llm');
    const pkg = createEnginePackage('webllm', '@mlc-ai/web-llm', importer);
    // The promise is dropped. bun fails the run on an unhandled rejection.
    void pkg.peek();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(await pkg.peek()).toBeNull();
  });

  it('the real import of an installed engine package resolves', async () => {
    const pkg = createEnginePackage('webllm', '@mlc-ai/web-llm', () => import('@mlc-ai/web-llm'));
    const mod = await pkg.load();
    expect(mod.prebuiltAppConfig.model_list.length).toBeGreaterThan(0);
    expect(pkg.refused()).toBe(false);
  });
});

describe('lazyModel', () => {
  const result: LanguageModelV4GenerateResult = {
    content: [{ type: 'text', text: 'from the provider model' }],
    finishReason: { unified: 'stop', raw: undefined },
    usage: {
      inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
      outputTokens: { total: 1, text: 1, reasoning: undefined },
    },
    warnings: [],
  };

  function providerModel(): { readonly model: LoadableModel; readonly fractions: number[] } {
    const fractions: number[] = [];
    const model: LoadableModel = {
      specificationVersion: 'v4',
      provider: 'fake',
      modelId: 'fake-model',
      supportedUrls: {},
      availability: () => Promise.resolve('available'),
      async createSessionWithProgress(onDownloadProgress) {
        onDownloadProgress?.(0.5);
        return model;
      },
      doGenerate: () => Promise.resolve(result),
      doStream: () => Promise.resolve({ stream: new ReadableStream() }),
    };
    return { model, fractions };
  }

  it('says who it is before anything is built', () => {
    let builds = 0;
    const lazy = lazyModel({ provider: 'web-llm', modelId: 'some-model', supportedUrls: {} }, () => {
      builds += 1;
      return Promise.resolve(providerModel().model);
    });

    expect(lazy.specificationVersion).toBe('v4');
    expect(lazy.provider).toBe('web-llm');
    expect(lazy.modelId).toBe('some-model');
    expect(lazy.supportedUrls).toEqual({});
    expect(builds).toBe(0);
  });

  it('builds once for every method and every call, and serves from that model', async () => {
    let builds = 0;
    const { model, fractions } = providerModel();
    const lazy = lazyModel({ provider: 'fake', modelId: 'fake-model', supportedUrls: {} }, async () => {
      builds += 1;
      await Promise.resolve();
      return model;
    });

    const [availability, generated] = await Promise.all([lazy.availability(), lazy.doGenerate(call())]);
    expect(availability).toBe('available');
    expect(generated).toBe(result);
    expect(await lazy.createSessionWithProgress((fraction) => fractions.push(fraction))).toBe(model);
    expect(fractions).toEqual([0.5]);
    expect((await lazy.doStream(call())).stream).toBeInstanceOf(ReadableStream);
    expect(builds).toBe(1);
  });

  it('every method rejects with the reason the build rejected with', async () => {
    const reason = new LocalEnginePackageError('webllm', '@mlc-ai/web-llm', notFound('@mlc-ai/web-llm'));
    let builds = 0;
    const lazy = lazyModel({ provider: 'web-llm', modelId: 'm', supportedUrls: {} }, () => {
      builds += 1;
      return Promise.reject(reason);
    });

    expect(await rejection(lazy.availability())).toBe(reason);
    expect(await rejection(lazy.createSessionWithProgress())).toBe(reason);
    expect(await rejection(lazy.doGenerate(call()))).toBe(reason);
    expect(await rejection(lazy.doStream(call()))).toBe(reason);
    expect(builds).toBe(1);
  });
});

/**
 * One row per package that an engine can lack. `adapter` is a fresh adapter
 * whose import of that package rejects.
 */
interface AbsentCase {
  readonly title: string;
  readonly engine: string;
  readonly packageName: string;
  make(): { readonly adapter: LocalAdapter; runs(): number; readonly cause: Error };
}

const absentCases: readonly AbsentCase[] = [
  {
    title: 'webllm without @browser-ai/web-llm',
    engine: 'webllm',
    packageName: '@browser-ai/web-llm',
    make() {
      const missing = absent<never>('@browser-ai/web-llm');
      const adapter = createWebllmAdapter(undefined, {
        provider: missing.importer,
        mlc: () => import('@mlc-ai/web-llm'),
      });
      return { adapter, runs: missing.runs, cause: missing.cause };
    },
  },
  {
    title: 'webllm without @mlc-ai/web-llm',
    engine: 'webllm',
    packageName: '@mlc-ai/web-llm',
    make() {
      const missing = absent<never>('@mlc-ai/web-llm');
      const adapter = createWebllmAdapter(undefined, {
        provider: () => import('@browser-ai/web-llm'),
        mlc: missing.importer,
      });
      return { adapter, runs: missing.runs, cause: missing.cause };
    },
  },
  {
    title: 'transformers-js without @browser-ai/transformers-js',
    engine: 'transformers-js',
    packageName: '@browser-ai/transformers-js',
    make() {
      const missing = absent<never>('@browser-ai/transformers-js');
      return {
        adapter: createTransformersJsAdapter(undefined, missing.importer),
        runs: missing.runs,
        cause: missing.cause,
      };
    },
  },
  {
    title: 'prompt-api without @browser-ai/core',
    engine: 'prompt-api',
    packageName: '@browser-ai/core',
    make() {
      const missing = absent<never>('@browser-ai/core');
      return { adapter: createPromptApiAdapter(missing.importer), runs: missing.runs, cause: missing.cause };
    },
  },
];

for (const testCase of absentCases) {
  describe(`${testCase.title}`, () => {
    const setup = () => {
      const { adapter, runs, cause } = testCase.make();
      const entry = adapter.catalog[0];
      if (entry === undefined) throw new Error('the catalog is empty');
      const suffix = entry.id.slice(adapter.id.length + 1);
      const model = () => adapter.createProvider().languageModel(suffix, { hasGPU: true });
      return { adapter, runs, cause, entry, model };
    };

    it('building the adapter and a model imports nothing', () => {
      const { adapter, runs, entry, model } = setup();
      model();
      expect(runs()).toBe(0);
      expect(adapter.canLoadEntry(entry, capable)).toBe(true);
    });

    for (const path of ['doGenerate', 'doStream'] as const) {
      it(`${path} rejects with the named error for this package`, async () => {
        const { cause, model } = setup();

        const reason = await rejection(model()[path](call()));

        expect(reason).toBeInstanceOf(LocalEnginePackageError);
        if (!(reason instanceof LocalEnginePackageError)) return;
        expect(reason.engine).toBe(testCase.engine);
        expect(reason.packageName).toBe(testCase.packageName);
        expect(reason.cause).toBe(cause);
        expect(isLocalRefusal(reason)).toBe(true);
      });
    }

    it('the import runs once, however many calls and models ask', async () => {
      const { runs, model } = setup();

      const first = await rejection(model().doGenerate(call()));
      const second = await rejection(model().doGenerate(call()));
      const third = await rejection(model().doStream(call()));
      const both = await Promise.all([rejection(model().doGenerate(call())), rejection(model().doStream(call()))]);

      expect(runs()).toBe(1);
      for (const reason of [second, third, ...both]) expect(reason).toBe(first);
    });

    it('the engine is a candidate until a call was refused, and not after', async () => {
      const { adapter, entry, model } = setup();
      expect(adapter.canLoadEntry(entry, capable)).toBe(true);

      await rejection(model().doGenerate(call()));

      expect(adapter.canLoadEntry(entry, capable)).toBe(false);
      expect(adapter.isEntryAvailable(entry, { ...capable, cachedModels: new Set([entry.id]) })).toBe(false);
      for (const other of adapter.catalog) expect(adapter.canLoadEntry(other, capable)).toBe(false);
    });
  });
}

describe('a probe of an engine whose package is absent', () => {
  it('transformers-js: `isSupported` answers false, imports once, and refuses nothing', async () => {
    const missing = absent<never>('@browser-ai/transformers-js');
    const adapter = createTransformersJsAdapter(undefined, missing.importer);
    const entry = adapter.catalog[0];
    if (entry === undefined) throw new Error('the catalog is empty');

    expect(await adapter.isSupported()).toBe(false);
    expect(await adapter.isSupported()).toBe(false);

    // bun has a `navigator`, so the probe reached the import.
    expect(missing.runs()).toBe(1);
    expect(adapter.canLoadEntry(entry, capable)).toBe(true);
  });

  it('prompt-api: `isSupported` answers false, imports once, and refuses nothing', async () => {
    const missing = absent<never>('@browser-ai/core');
    const adapter = createPromptApiAdapter(missing.importer);
    const entry = adapter.catalog[0];
    if (entry === undefined) throw new Error('the catalog is empty');

    expect(await adapter.isSupported()).toBe(false);
    expect(await adapter.isSupported()).toBe(false);

    expect(missing.runs()).toBe(1);
    expect(adapter.canLoadEntry(entry, capable)).toBe(true);
  });

  it('after the probe, the first call is still refused by name, with no second import', async () => {
    const missing = absent<never>('@browser-ai/transformers-js');
    const adapter = createTransformersJsAdapter(undefined, missing.importer);
    const entry = adapter.catalog[0];
    if (entry === undefined) throw new Error('the catalog is empty');
    await adapter.isSupported();

    const model = adapter.createProvider().languageModel(entry.id.slice('transformers-js/'.length), { hasGPU: true });
    expect(await rejection(model.doGenerate(call()))).toBeInstanceOf(LocalEnginePackageError);

    expect(missing.runs()).toBe(1);
    expect(adapter.canLoadEntry(entry, capable)).toBe(false);
    expect(await adapter.isSupported()).toBe(false);
  });
});

/**
 * A lazy model answers `provider`, `specificationVersion` and `supportedUrls`
 * from constants in this library, before its package has loaded. These pins
 * hold each constant equal to what the provider's own model says. An upgrade
 * of a provider package that changes one fails here.
 */
describe('a lazy model says what the model of its provider package says', () => {
  const identity = (model: { specificationVersion: unknown; provider: unknown; supportedUrls: unknown }) => ({
    specificationVersion: model.specificationVersion,
    provider: model.provider,
    supportedUrls: model.supportedUrls,
  });

  it('webllm', () => {
    const real = createWebLLM().languageModel('some-model');
    const lazy = webllmAdapter.createProvider().languageModel('some-model', { hasGPU: true });
    expect(identity(lazy)).toEqual(identity(real));
    expect(lazy.modelId).toBe(real.modelId);
  });

  it('transformers-js', () => {
    const real = createTransformersJS().languageModel('org/some-model', { device: 'wasm' });
    const lazy = transformersJsAdapter.createProvider().languageModel('org/some-model', { hasGPU: false });
    expect(identity(lazy)).toEqual(identity(real));
    expect(lazy.modelId).toBe(real.modelId);
  });

  it('prompt-api', () => {
    const real = createBrowserAI().languageModel('text');
    const lazy = promptApiAdapter.createProvider().languageModel('text', { hasGPU: false });
    expect(identity(lazy)).toEqual(identity(real));
    expect(lazy.modelId).toBe(real.modelId);
  });
});
