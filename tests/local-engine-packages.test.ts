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
import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4GenerateResult } from '@ai-sdk/provider';
import { createBrowserAI } from '@browser-ai/core';
import { createTransformersJS } from '@browser-ai/transformers-js';
import { createWebLLM } from '@browser-ai/web-llm';
import { createPromptApiAdapter } from '../src/adapters/prompt-api';
import { createEnginePackage, type LoadableModel, lazyModel } from '../src/adapters/serial-model';
import { createTransformersJsAdapter } from '../src/adapters/transformers-js';
import type { LocalAdapter } from '../src/adapters/types';
import { createWebllmAdapter } from '../src/adapters/webllm';
import type { AvailabilitySnapshot } from '../src/availability';
import { promptApi as promptApiAdapter } from '../src/engines/prompt-api';
import { transformersJs as transformersJsAdapter } from '../src/engines/transformers-js';
import { webllm as webllmAdapter } from '../src/engines/webllm';
import { isLocalRefusal, LocalEnginePackageError, LocalEngineUnusableError } from '../src/errors';
import { type AttemptEvent, createEvents } from '../src/events';
import { createHealth, type SerializedHealth } from '../src/health';
import { probeBrowser } from '../src/probes/browser';
import type { Registry, RegistryEntry } from '../src/registry';
import { createRoutingModel } from '../src/router';
import { settle } from './helpers/fake-clock';
import { ALL_ENGINES } from './helpers/local-engines';
import { entry as cloudEntry } from './helpers/registry-entry';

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
      "local-first-ai: local engine 'webllm' cannot run, because the import of its package '@mlc-ai/web-llm' failed. Install '@mlc-ai/web-llm' to use this engine",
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
    await settle();
    expect(await pkg.peek()).toBeNull();
  });

  it('the real import of an installed engine package resolves', async () => {
    const pkg = createEnginePackage('webllm', '@mlc-ai/web-llm', () => import('@mlc-ai/web-llm'));
    const mod = await pkg.load();
    expect(mod.prebuiltAppConfig.model_list.length).toBeGreaterThan(0);
    expect(pkg.refused()).toBe(false);
    // The first import of the engine package parses a large module: about 1 s
    // of CPU on a quiet machine. Nothing waits on real time, so the limit is wide.
  }, 60_000);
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
      expect(adapter.isOff(entry, capable)).toBe(false);

      await rejection(model().doGenerate(call()));

      // A refused package stays refused for the page (`createEnginePackage`).
      expect(adapter.isOff(entry, capable)).toBe(true);
      expect(adapter.canLoadEntry(entry, capable)).toBe(false);
      expect(adapter.isEntryAvailable(entry, { ...capable, cachedModels: new Set([entry.id]) })).toBe(false);
      for (const other of adapter.catalog) expect(adapter.canLoadEntry(other, capable)).toBe(false);
    });
  });
}

/** Runs `body` in a page whose Prompt API global reports the model `available`, and takes it away after. */
async function withPromptApiGlobal<T>(body: () => Promise<T>): Promise<T> {
  const LanguageModel = { availability: () => Promise.resolve('available') };
  Object.defineProperty(globalThis, 'LanguageModel', { configurable: true, value: LanguageModel });
  try {
    return await body();
  } finally {
    Reflect.deleteProperty(globalThis, 'LanguageModel');
  }
}

describe('webllm names the package that is absent', () => {
  it('with both packages absent it names `@mlc-ai/web-llm`, and the provider package is not imported', async () => {
    // `@browser-ai/web-llm` imports `@mlc-ai/web-llm` itself. So in an install
    // that lacks only the engine package, the import of both fails.
    const mlc = absent<never>('@mlc-ai/web-llm');
    const provider = absent<never>('@mlc-ai/web-llm');
    const adapter = createWebllmAdapter(undefined, { provider: provider.importer, mlc: mlc.importer });

    const reason = await rejection(
      adapter.createProvider().languageModel('some-model', { hasGPU: true }).doGenerate(call()),
    );

    expect(reason).toBeInstanceOf(LocalEnginePackageError);
    if (!(reason instanceof LocalEnginePackageError)) return;
    expect(reason.packageName).toBe('@mlc-ai/web-llm');
    expect(reason.cause).toBe(mlc.cause);
    expect(mlc.runs()).toBe(1);
    expect(provider.runs()).toBe(0);
  });
});

describe('a probe of an engine whose package is absent', () => {
  it('transformers-js: `isSupported` reads the browser, imports once, and refuses nothing', async () => {
    const missing = absent<never>('@browser-ai/transformers-js');
    const adapter = createTransformersJsAdapter(undefined, missing.importer);
    const entry = adapter.catalog[0];
    if (entry === undefined) throw new Error('the catalog is empty');

    // A failed import is not an answer about the browser. bun has a
    // `navigator` and WebAssembly, which is what the engine needs.
    expect(await adapter.isSupported()).toBe(true);
    expect(await adapter.isSupported()).toBe(true);

    expect(missing.runs()).toBe(1);
    expect(adapter.canLoadEntry(entry, capable)).toBe(true);
  });

  it('prompt-api: `isSupported` reads the global of the browser and imports nothing', async () => {
    const missing = absent<never>('@browser-ai/core');
    const adapter = createPromptApiAdapter(missing.importer);
    const entry = adapter.catalog[0];
    if (entry === undefined) throw new Error('the catalog is empty');

    expect(await adapter.isSupported()).toBe(false);
    expect(await withPromptApiGlobal(() => Promise.resolve(adapter.isSupported()))).toBe(true);

    expect(missing.runs()).toBe(0);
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
 * The whole path, for each engine: `probeBrowser({ local: [engine] })` with
 * its default detectors, over an engine whose package is absent, then a
 * router with the snapshot that the probe gave.
 *
 * bun has no WebGPU, so the device of the snapshot is replaced for WebLLM.
 * Everything else in the snapshot is what the probe answered.
 */
describe('with the default probe, an absent package reaches the caller as a named error', () => {
  const served: LanguageModelV4GenerateResult = {
    content: [{ type: 'text', text: 'from the cloud' }],
    finishReason: { unified: 'stop', raw: undefined },
    usage: {
      inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
      outputTokens: { total: 1, text: 1, reasoning: undefined },
    },
    warnings: [],
  };
  const cloudModel: LanguageModelV4 = {
    specificationVersion: 'v4',
    provider: 'fake',
    modelId: 'cloud',
    supportedUrls: {},
    doGenerate: () => Promise.resolve(served),
    doStream: () => Promise.reject(new Error('not used')),
  };

  for (const testCase of absentCases) {
    it(`${testCase.title}`, async () => {
      const { adapter, runs } = testCase.make();
      const local = adapter.catalog[0];
      if (local === undefined) throw new Error('the catalog is empty');

      const probed = await withPromptApiGlobal(() => probeBrowser({ local: [adapter] }));
      const availability: AvailabilitySnapshot = { ...probed, device: capable.device };

      // The probe did not take the engine out: it is still a candidate.
      if (testCase.engine === 'transformers-js') expect(probed.transformersJs).toBe(true);
      if (testCase.engine === 'prompt-api') expect(probed.promptApi).toBe(true);
      expect(adapter.canLoadEntry(local, availability)).toBe(true);

      // The local model ranks first, and one cloud model stands behind it.
      const first: RegistryEntry = { ...local, quality: 1 };
      const cloud = cloudEntry('anthropic/next', { quality: 0.5 });
      const registry: Registry = {
        byId: new Map([first, cloud].map((e) => [e.id, e])),
        byProvider: new Map([
          [first.provider, [first]],
          ['anthropic', [cloud]],
        ]),
      };
      const written: SerializedHealth[] = [];
      const health = createHealth({ storage: { read: () => null, write: (state) => written.push(state) } });
      const events = createEvents();
      const attempts: AttemptEvent[] = [];
      events.on('attempt', (e) => attempts.push(e));
      const suffix = local.id.slice(adapter.id.length + 1);
      const router = createRoutingModel({
        local: ALL_ENGINES,
        registry,
        health,
        events,
        availability: { ...availability, cachedModels: new Set([first.id]) },
        config: { privacy: 'any', costCeiling: 'high', minLocalQuality: 0 },
        resolveModel: (e) =>
          e.id === first.id ? adapter.createProvider().languageModel(suffix, { hasGPU: true }) : cloudModel,
        now: () => 0,
      });

      expect(await router.doGenerate(call())).toEqual(served);

      // The caller's event surface carries the named error, once.
      expect(attempts.map((e) => [e.id, e.ok])).toEqual([
        [first.id, false],
        [cloud.id, true],
      ]);
      const reported = attempts[0];
      if (reported === undefined || reported.ok) throw new Error('the first attempt did not fail');
      expect(reported.error).toBeInstanceOf(LocalEnginePackageError);
      if (reported.error instanceof LocalEnginePackageError) {
        expect(reported.error.packageName).toBe(testCase.packageName);
      }
      // No health was marked, and the engine is out of the candidates.
      expect(written).toEqual([]);
      expect(adapter.canLoadEntry(local, availability)).toBe(false);
      // The probe and the call ran one import between them, or none before the call.
      expect(runs()).toBe(1);
    });
  }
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
