/**
 * The transformers.js adapter: the engine goes unusable after a failed load, and
 * each entry names its build per device.
 *
 * `@huggingface/transformers` 4.2.0 chains session creation on one promise with no
 * catch. After one failed session every later session in the page rejects with the
 * first error, whatever the model. The provider package reports a failed download
 * and a failed session as the same plain error. So ANY load failure that is not an
 * abort marks the engine unusable until the page reloads.
 *
 * Every test builds a fresh adapter (`createTransformersJsAdapter`) around a fake
 * provider model, so the mark of one test cannot reach another and the real
 * adapter is never marked.
 */

import { describe, expect, it } from 'bun:test';
import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4GenerateResult } from '@ai-sdk/provider';
import * as v from 'valibot';
import { CatalogJsonSchema } from '../src/adapters/catalog';
import {
  buildTransformersSettings,
  createTransformersJsAdapter,
  type LoadableModel,
} from '../src/adapters/transformers-js';
import transformersJsCatalogJson from '../src/adapters/transformers-js-catalog.json';
import type { AvailabilitySnapshot } from '../src/availability';
import { transformersJs as transformersJsAdapter } from '../src/engines/transformers-js';
import { LocalEnginePackageError, LocalEngineUnusableError, LocalWorkerHeldError } from '../src/errors';
import { type AttemptEvent, createEvents } from '../src/events';
import { createHealth } from '../src/health';
import type { Registry, RegistryEntry } from '../src/registry';
import { createRoutingModel } from '../src/router';
import type { ModelId } from '../src/types/branded';
import { ALL_ENGINES, RESOLVED_TRANSFORMERS_PACKAGE } from './helpers/local-engines';
import { entry as cloudEntry } from './helpers/registry-entry';

const okResult = (text: string): LanguageModelV4GenerateResult => ({
  content: [{ type: 'text', text }],
  finishReason: { unified: 'stop', raw: undefined },
  usage: {
    inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: 1, text: 1, reasoning: undefined },
  },
  warnings: [],
});

const callOptions = (abortSignal?: AbortSignal): LanguageModelV4CallOptions => ({
  prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
  ...(abortSignal !== undefined && { abortSignal }),
});

const outcome = (p: PromiseLike<unknown>): Promise<{ ok: true; value: unknown } | { ok: false; reason: unknown }> =>
  Promise.resolve(p).then(
    (value: unknown) => ({ ok: true as const, value }),
    (reason: unknown) => ({ ok: false as const, reason }),
  );

interface FakeBehaviour {
  /** What the load step does. Default: it succeeds. */
  readonly load?: () => Promise<void>;
  /** What a generation does once the model has loaded. Default: it answers with the model id. */
  readonly generate?: (options: LanguageModelV4CallOptions) => Promise<LanguageModelV4GenerateResult>;
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(reason: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => {};
  let reject: (reason: unknown) => void = () => {};
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** One turn of the event loop: every promise reaction queued so far has run. */
const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
const turns = async (count: number): Promise<void> => {
  for (let i = 0; i < count; i += 1) await turn();
};

/** A provider model: the load step and the two calls, each counted. */
function fakeProviderModel(id: string, behaviour: FakeBehaviour = {}) {
  const counts = { loads: 0, generates: 0, streams: 0 };
  let loaded = false;
  const model: LoadableModel = {
    specificationVersion: 'v4',
    provider: 'transformers-js',
    modelId: id,
    supportedUrls: {},
    availability: () => Promise.resolve(loaded ? 'available' : 'downloadable'),
    async createSessionWithProgress() {
      counts.loads += 1;
      await (behaviour.load ?? (() => Promise.resolve()))();
      loaded = true;
      return model;
    },
    doGenerate(options) {
      counts.generates += 1;
      return (behaviour.generate ?? (() => Promise.resolve(okResult(id))))(options);
    },
    doStream() {
      counts.streams += 1;
      return Promise.resolve({ stream: new ReadableStream({ start: (c) => c.close() }) });
    },
  };
  return { model, counts };
}

/** A fresh adapter whose provider hands out the given fakes by model id. */
function adapterWith(fakes: Readonly<Record<string, ReturnType<typeof fakeProviderModel>>>) {
  const settingsSeen: { suffix: string; settings: unknown }[] = [];
  const adapter = createTransformersJsAdapter((suffix, settings) => {
    settingsSeen.push({ suffix, settings });
    const fake = fakes[suffix];
    if (fake === undefined) throw new Error(`no fake for ${suffix}`);
    return fake.model;
  }, RESOLVED_TRANSFORMERS_PACKAGE);
  const builder = adapter.createProvider();
  return {
    adapter,
    settingsSeen,
    model: (suffix: string, hasGPU = false, worker?: Worker): LanguageModelV4 =>
      builder.languageModel(suffix, {
        hasGPU,
        ...(worker !== undefined && { workers: { 'transformers-js': worker } }),
      }),
  };
}

const sessionFailure = () => new Error('Failed to initialize TransformersJS model: protobuf parsing failed');

describe('transformers-js: a failed load makes the engine unusable for the page', () => {
  it('the failing call gets the load error itself', async () => {
    const failure = sessionFailure();
    const { model } = adapterWith({ 'org/a': fakeProviderModel('org/a', { load: () => Promise.reject(failure) }) });
    expect(await outcome(model('org/a').doGenerate(callOptions()))).toEqual({ ok: false, reason: failure });
  });

  for (const path of ['doGenerate', 'doStream'] as const) {
    it(`${path}: after one failed load, another model fails at once and the provider is not asked`, async () => {
      const failure = sessionFailure();
      const a = fakeProviderModel('org/a', { load: () => Promise.reject(failure) });
      const b = fakeProviderModel('org/b');
      const { model } = adapterWith({ 'org/a': a, 'org/b': b });

      await outcome(model('org/a')[path](callOptions()));
      const second = await outcome(model('org/b')[path](callOptions()));

      expect(second.ok).toBe(false);
      if (second.ok) return;
      expect(second.reason).toBeInstanceOf(LocalEngineUnusableError);
      if (!(second.reason instanceof LocalEngineUnusableError)) return;
      expect(second.reason.engine).toBe('transformers-js');
      expect(second.reason.cause).toBe(failure);
      expect(second.reason.name).toBe('LocalEngineUnusableError');
      expect(b.counts).toEqual({ loads: 0, generates: 0, streams: 0 });

      // The model that failed is not loaded again either.
      const again = await outcome(model('org/a')[path](callOptions()));
      expect(again.ok).toBe(false);
      if (again.ok) return;
      expect(again.reason).toBeInstanceOf(LocalEngineUnusableError);
      expect(a.counts).toEqual({ loads: 1, generates: 0, streams: 0 });
    });
  }

  it('a model that loaded earlier is refused too, and the first failure stays the cause', async () => {
    const first = sessionFailure();
    const loadedBefore = fakeProviderModel('org/loaded');
    const a = fakeProviderModel('org/a', { load: () => Promise.reject(first) });
    const c = fakeProviderModel('org/c', { load: () => Promise.reject(new Error('a later failure')) });
    const { model } = adapterWith({ 'org/loaded': loadedBefore, 'org/a': a, 'org/c': c });

    expect(await model('org/loaded').doGenerate(callOptions())).toEqual(okResult('org/loaded'));
    await outcome(model('org/a').doGenerate(callOptions()));
    await outcome(model('org/c').doGenerate(callOptions()));

    const refused = await outcome(model('org/loaded').doGenerate(callOptions()));
    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.reason).toBeInstanceOf(LocalEngineUnusableError);
    if (!(refused.reason instanceof LocalEngineUnusableError)) return;
    expect(refused.reason.cause).toBe(first);
    expect(loadedBefore.counts).toEqual({ loads: 1, generates: 1, streams: 0 });
    expect(c.counts.loads).toBe(0);
  });

  it('an abort during the load does not mark the engine', async () => {
    const a = fakeProviderModel('org/a', {
      load: () => Promise.reject(new DOMException('The operation was aborted.', 'AbortError')),
    });
    const b = fakeProviderModel('org/b');
    const { model, adapter } = adapterWith({ 'org/a': a, 'org/b': b });

    const first = await outcome(model('org/a').doGenerate(callOptions()));
    expect(first.ok).toBe(false);
    if (first.ok) return;
    expect(first.reason).toBeInstanceOf(DOMException);

    expect(await model('org/b').doGenerate(callOptions())).toEqual(okResult('org/b'));
    expect(b.counts).toEqual({ loads: 1, generates: 1, streams: 0 });
    expect(adapter.canLoadEntry(smallEntry, usable)).toBe(true);
  });

  it('a load that fails for real marks the engine even when the caller has aborted meanwhile', async () => {
    // The load takes no signal, so it cannot fail BECAUSE of the abort. The session
    // chain is broken whatever the caller did. The caller left first, so it gets its
    // own reason. The next call gets the load failure as the cause.
    const failure = sessionFailure();
    const caller = new AbortController();
    const left = new Error('caller left');
    const a = fakeProviderModel('org/a', {
      load: () => {
        caller.abort(left);
        return Promise.reject(failure);
      },
    });
    const b = fakeProviderModel('org/b');
    const { model } = adapterWith({ 'org/a': a, 'org/b': b });

    expect(await outcome(model('org/a').doGenerate(callOptions(caller.signal)))).toEqual({
      ok: false,
      reason: left,
    });
    const second = await outcome(model('org/b').doGenerate(callOptions()));
    expect(second.ok).toBe(false);
    if (second.ok) return;
    expect(second.reason).toBeInstanceOf(LocalEngineUnusableError);
    if (!(second.reason instanceof LocalEngineUnusableError)) return;
    expect(second.reason.cause).toBe(failure);
  });

  for (const path of ['doGenerate', 'doStream'] as const) {
    it(`${path}: a call whose signal aborts during the load rejects at once, and the load keeps the turn until it ends`, async () => {
      const caller = new AbortController();
      const reason = new Error('caller left during the load');
      const load = deferred<void>();
      const a = fakeProviderModel('org/a', { load: () => load.promise });
      const b = fakeProviderModel('org/b');
      const { model, adapter } = adapterWith({ 'org/a': a, 'org/b': b });

      const first = outcome(model('org/a')[path](callOptions(caller.signal)));
      await turns(3);
      expect(a.counts).toEqual({ loads: 1, generates: 0, streams: 0 });

      caller.abort(reason);
      // The load has not ended, and the caller has its answer.
      expect(await first).toEqual({ ok: false, reason });

      // The load still holds the turn: no second load of this model, and no load of
      // another model, starts while it runs.
      const again = outcome(model('org/a').doGenerate(callOptions()));
      const other = outcome(model('org/b').doGenerate(callOptions()));
      await turns(5);
      expect(a.counts).toEqual({ loads: 1, generates: 0, streams: 0 });
      expect(b.counts).toEqual({ loads: 0, generates: 0, streams: 0 });

      load.resolve();
      // The load itself completed, so the next call generates with no second load.
      expect(await again).toEqual({ ok: true, value: okResult('org/a') });
      expect(await other).toEqual({ ok: true, value: okResult('org/b') });
      // The aborted call generated nothing.
      expect(a.counts).toEqual({ loads: 1, generates: 1, streams: 0 });
      // An abort is not a load failure.
      expect(adapter.canLoadEntry(smallEntry, usable)).toBe(true);
    });
  }

  it('an abort during the load never marks the engine, whatever the reason is', async () => {
    for (const reason of [
      new Error('a plain error'),
      new DOMException('aborted', 'AbortError'),
      'a string',
      undefined,
    ]) {
      const caller = new AbortController();
      const load = deferred<void>();
      const a = fakeProviderModel('org/a', { load: () => load.promise });
      const { model, adapter } = adapterWith({ 'org/a': a });

      const first = outcome(model('org/a').doGenerate(callOptions(caller.signal)));
      await turns(3);
      caller.abort(reason);
      expect(await first).toEqual({ ok: false, reason: caller.signal.reason });
      load.resolve();
      await turns(3);

      expect(adapter.canLoadEntry(smallEntry, usable)).toBe(true);
      expect(await model('org/a').doGenerate(callOptions())).toEqual(okResult('org/a'));
    }
  });

  it('a load that fails after its caller has left marks the engine, and its failure is not left unhandled', async () => {
    const caller = new AbortController();
    const reason = new Error('caller left during the load');
    const failure = sessionFailure();
    const load = deferred<void>();
    const a = fakeProviderModel('org/a', { load: () => load.promise });
    const b = fakeProviderModel('org/b');
    const { model, adapter } = adapterWith({ 'org/a': a, 'org/b': b });

    const first = outcome(model('org/a').doGenerate(callOptions(caller.signal)));
    await turns(3);
    caller.abort(reason);
    expect(await first).toEqual({ ok: false, reason });
    expect(adapter.canLoadEntry(smallEntry, usable)).toBe(true);

    // The caller has its answer, so nobody waits for the load any more. bun fails
    // a test in which a rejection is left unhandled, so the turns after the
    // failure are the check.
    load.reject(failure);
    await turns(5);

    expect(adapter.canLoadEntry(smallEntry, usable)).toBe(false);
    const second = await outcome(model('org/b').doGenerate(callOptions()));
    expect(second.ok).toBe(false);
    if (second.ok) return;
    expect(second.reason).toBeInstanceOf(LocalEngineUnusableError);
    if (!(second.reason instanceof LocalEngineUnusableError)) return;
    expect(second.reason.cause).toBe(failure);
    expect(b.counts).toEqual({ loads: 0, generates: 0, streams: 0 });
  });

  it('a call whose signal aborts before the load begins starts no load', async () => {
    const caller = new AbortController();
    const reason = new Error('caller left before the load');
    const a = fakeProviderModel('org/a');
    const { model } = adapterWith({ 'org/a': a });

    // The call has the turn and asks the model whether it has loaded. The abort
    // comes before that answer.
    const first = outcome(model('org/a').doGenerate(callOptions(caller.signal)));
    caller.abort(reason);
    expect(await first).toEqual({ ok: false, reason });
    await turns(3);
    expect(a.counts).toEqual({ loads: 0, generates: 0, streams: 0 });
  });

  for (const path of ['doGenerate', 'doStream'] as const) {
    it(`${path}: a call that aborts before the loaded model is asked never reaches it`, async () => {
      const a = fakeProviderModel('org/a');
      const { model, adapter } = adapterWith({ 'org/a': a });
      await model('org/a').doGenerate(callOptions());
      expect(a.counts).toEqual({ loads: 1, generates: 1, streams: 0 });
      // One turn, so the first call has given its turn back and the next call
      // gets the turn on arrival. A call that still waits is refused by the queue.
      await turn();

      // The call has the turn. The abort comes before the model is asked. The
      // provider does not look at a signal that aborted before the generation
      // began, so without the check it generates in full for a caller that left.
      const caller = new AbortController();
      const reason = new Error('caller left');
      const call = outcome(model('org/a')[path](callOptions(caller.signal)));
      caller.abort(reason);

      expect(await call).toEqual({ ok: false, reason });
      expect(a.counts).toEqual({ loads: 1, generates: 1, streams: 0 });
      expect(adapter.canLoadEntry(smallEntry, usable)).toBe(true);
      // The turn is free again.
      expect(await model('org/a').doGenerate(callOptions())).toEqual(okResult('org/a'));
    });
  }

  it('a generation failure after a successful load does not mark the engine', async () => {
    const boom = new Error('generation failed');
    let fail = true;
    const a = fakeProviderModel('org/a', {
      generate: () => {
        if (!fail) return Promise.resolve(okResult('org/a'));
        fail = false;
        return Promise.reject(boom);
      },
    });
    const b = fakeProviderModel('org/b');
    const { model, adapter } = adapterWith({ 'org/a': a, 'org/b': b });

    expect(await outcome(model('org/a').doGenerate(callOptions()))).toEqual({ ok: false, reason: boom });
    expect(await model('org/b').doGenerate(callOptions())).toEqual(okResult('org/b'));
    expect(await model('org/a').doGenerate(callOptions())).toEqual(okResult('org/a'));
    // One load for two calls: a model that has loaded is not loaded again.
    expect(a.counts).toEqual({ loads: 1, generates: 2, streams: 0 });
    expect(adapter.canLoadEntry(smallEntry, usable)).toBe(true);
  });

  it('two calls at once on a model that has not loaded share one load', async () => {
    const a = fakeProviderModel('org/a');
    const { model } = adapterWith({ 'org/a': a });
    const both = await Promise.all([
      model('org/a').doGenerate(callOptions()),
      model('org/a').doGenerate(callOptions()),
    ]);
    expect(both).toEqual([okResult('org/a'), okResult('org/a')]);
    expect(a.counts).toEqual({ loads: 1, generates: 2, streams: 0 });
  });

  it('a fresh adapter starts usable: the mark is state of one adapter, as it is state of one page', async () => {
    const failing = () => fakeProviderModel('org/a', { load: () => Promise.reject(sessionFailure()) });
    const marked = adapterWith({ 'org/a': failing(), 'org/b': fakeProviderModel('org/b') });
    await outcome(marked.model('org/a').doGenerate(callOptions()));
    expect((await outcome(marked.model('org/b').doGenerate(callOptions()))).ok).toBe(false);

    const fresh = adapterWith({ 'org/b': fakeProviderModel('org/b') });
    expect(await fresh.model('org/b').doGenerate(callOptions())).toEqual(okResult('org/b'));
    expect(fresh.adapter.canLoadEntry(smallEntry, usable)).toBe(true);
  });
});

/** A device every transformers.js entry fits on. */
const usable: AvailabilitySnapshot = {
  device: { hasGPU: false, gpuMaxBuffer: 0, memoryGB: 32, tabBudgetMB: 16384 },
  cachedModels: new Set<ModelId>(),
  promptApi: false,
  transformersJs: true,
};

function catalogEntry(index: number): RegistryEntry {
  const e = transformersJsAdapter.catalog[index];
  if (e === undefined) throw new Error(`the transformers-js catalog has no entry ${index}`);
  return e;
}
const smallEntry = catalogEntry(0);

describe('transformers-js: every model of the engine shares one queue', () => {
  // One Worker serves every transformers.js model, and the worker handler of the
  // provider package has one stopping criteria and one current model for the
  // Worker. So the calls of ALL models of the engine run one at a time.
  it('a call on one model does not start, or load, until the call on another model has ended', async () => {
    const holding = deferred<LanguageModelV4GenerateResult>();
    const a = fakeProviderModel('org/a', { generate: () => holding.promise });
    const b = fakeProviderModel('org/b');
    const { model } = adapterWith({ 'org/a': a, 'org/b': b });

    const first = model('org/a').doGenerate(callOptions());
    const second = model('org/b').doGenerate(callOptions());
    await turns(5);
    expect(a.counts).toEqual({ loads: 1, generates: 1, streams: 0 });
    expect(b.counts).toEqual({ loads: 0, generates: 0, streams: 0 });

    holding.resolve(okResult('org/a'));
    expect(await first).toEqual(okResult('org/a'));
    expect(await second).toEqual(okResult('org/b'));
    expect(b.counts).toEqual({ loads: 1, generates: 1, streams: 0 });
  });

  it('the same model on another device waits too', async () => {
    const holding = deferred<LanguageModelV4GenerateResult>();
    let calls = 0;
    const a = fakeProviderModel('org/a', {
      generate: () => {
        calls += 1;
        return calls === 1 ? holding.promise : Promise.resolve(okResult('org/a'));
      },
    });
    const { model } = adapterWith({ 'org/a': a });

    const first = model('org/a', true).doGenerate(callOptions());
    const second = model('org/a', false).doGenerate(callOptions());
    await turns(5);
    expect(a.counts.generates).toBe(1);
    holding.resolve(okResult('org/a'));
    await Promise.all([first, second]);
    expect(a.counts.generates).toBe(2);
  });

  it('an abort of the call on one model does not reach the call on another', async () => {
    const running = new AbortController();
    const reason = new Error('stop a');
    const seenByB: (AbortSignal | undefined)[] = [];
    // A provider model whose generation rejects when its own signal aborts.
    const a = fakeProviderModel('org/a', {
      generate: (options) =>
        new Promise((_resolve, reject) => {
          options.abortSignal?.addEventListener('abort', () => reject(options.abortSignal?.reason));
        }),
    });
    const b = fakeProviderModel('org/b', {
      generate: (options) => {
        seenByB.push(options.abortSignal);
        return Promise.resolve(okResult('org/b'));
      },
    });
    const { model } = adapterWith({ 'org/a': a, 'org/b': b });
    const own = new AbortController();

    const first = outcome(model('org/a').doGenerate(callOptions(running.signal)));
    const second = model('org/b').doGenerate(callOptions(own.signal));
    await turns(5);
    // The second model has seen nothing yet, so the abort has nothing of it to cut.
    expect(b.counts).toEqual({ loads: 0, generates: 0, streams: 0 });

    running.abort(reason);
    expect(await first).toEqual({ ok: false, reason });
    expect(await second).toEqual(okResult('org/b'));
    expect(seenByB).toEqual([own.signal]);
    expect(own.signal.aborted).toBe(false);
  });
});

describe('transformers-js: a Worker from the caller runs one model', () => {
  // The worker handler of the provider package holds ONE model. After a second
  // model loaded on the Worker, a call on the first model ran the second and
  // returned its text with no error (seen in Chrome, see the lane report).
  const SMALL = 'onnx-community/SmolLM2-360M-Instruct-ONNX';
  const NEXT = 'onnx-community/Qwen2.5-1.5B-Instruct';
  const fakeWorker = (): Worker => ({ postMessage: () => {}, terminate: () => {} }) as unknown as Worker;
  const entryOf = (suffix: string): RegistryEntry => {
    const found = transformersJsAdapter.catalog.find((e) => e.id === `transformers-js/${suffix}`);
    if (found === undefined) throw new Error(`no catalog entry for ${suffix}`);
    return found;
  };

  it('while the first model holds the Worker, every other model reads as not available', async () => {
    const { adapter, model } = adapterWith({ [SMALL]: fakeProviderModel(SMALL), [NEXT]: fakeProviderModel(NEXT) });
    const worker = fakeWorker();
    const available = () => adapter.catalog.map((e) => [e.id, adapter.canLoadEntry(e, usable)]);
    expect(available()).toEqual(adapter.catalog.map((e) => [e.id, true]));

    expect(await model(SMALL, false, worker).doGenerate(callOptions())).toEqual(okResult(SMALL));

    expect(available()).toEqual(adapter.catalog.map((e) => [e.id, e.id === entryOf(SMALL).id]));
    expect(adapter.isEntryAvailable(entryOf(SMALL), usable)).toBe(true);
    expect(adapter.isEntryAvailable(entryOf(NEXT), usable)).toBe(false);
  });

  for (const path of ['doGenerate', 'doStream'] as const) {
    it(`${path}: an attempt on a second model fails at once, and its provider is not asked`, async () => {
      const first = fakeProviderModel(SMALL);
      const second = fakeProviderModel(NEXT);
      const { model } = adapterWith({ [SMALL]: first, [NEXT]: second });
      const worker = fakeWorker();
      await model(SMALL, false, worker).doGenerate(callOptions());

      const refused = await outcome(model(NEXT, false, worker)[path](callOptions()));

      expect(refused.ok).toBe(false);
      if (refused.ok) return;
      expect(refused.reason).toBeInstanceOf(LocalWorkerHeldError);
      if (!(refused.reason instanceof LocalWorkerHeldError)) return;
      expect(refused.reason.engine).toBe('transformers-js');
      expect(refused.reason.heldBy).toBe(`transformers-js/${SMALL}`);
      expect(refused.reason.model).toBe(`transformers-js/${NEXT}`);
      expect(refused.reason.message).toContain(`held by model 'transformers-js/${SMALL}' until the page reloads`);
      expect(second.counts).toEqual({ loads: 0, generates: 0, streams: 0 });

      // The first model still answers, with its own text.
      expect(await model(SMALL, false, worker).doGenerate(callOptions())).toEqual(okResult(SMALL));
      expect(first.counts.loads).toBe(1);
    });
  }

  it('the attempt is refused on arrival, while the call of the first model still runs', async () => {
    const holding = deferred<LanguageModelV4GenerateResult>();
    const first = fakeProviderModel(SMALL, { generate: () => holding.promise });
    const second = fakeProviderModel(NEXT);
    const { model } = adapterWith({ [SMALL]: first, [NEXT]: second });
    const worker = fakeWorker();

    const running = model(SMALL, false, worker).doGenerate(callOptions());
    await turns(5);
    const refused = await outcome(model(NEXT, false, worker).doGenerate(callOptions()));
    expect(refused.ok === false && refused.reason instanceof LocalWorkerHeldError).toBe(true);

    holding.resolve(okResult(SMALL));
    expect(await running).toEqual(okResult(SMALL));
    expect(second.counts.loads).toBe(0);
  });

  it('two first calls at once: the model whose load starts first holds the Worker, the other loads nothing', async () => {
    const first = fakeProviderModel(SMALL);
    const second = fakeProviderModel(NEXT);
    const { model } = adapterWith({ [SMALL]: first, [NEXT]: second });
    const worker = fakeWorker();

    // Neither model holds the Worker when both calls arrive, so both wait their turn.
    const [a, b] = await Promise.all([
      outcome(model(SMALL, false, worker).doGenerate(callOptions())),
      outcome(model(NEXT, false, worker).doGenerate(callOptions())),
    ]);

    expect(a).toEqual({ ok: true, value: okResult(SMALL) });
    expect(b.ok === false && b.reason instanceof LocalWorkerHeldError).toBe(true);
    expect(second.counts).toEqual({ loads: 0, generates: 0, streams: 0 });
  });

  it('the same model on the other device kind is a second load, so it is refused too', async () => {
    const fake = fakeProviderModel(SMALL);
    const { model } = adapterWith({ [SMALL]: fake });
    const worker = fakeWorker();
    await model(SMALL, true, worker).doGenerate(callOptions());

    const refused = await outcome(model(SMALL, false, worker).doGenerate(callOptions()));
    expect(refused.ok === false && refused.reason instanceof LocalWorkerHeldError).toBe(true);
    expect(fake.counts.loads).toBe(1);
  });

  it('a call that aborts before its load starts does not take the Worker', async () => {
    const first = fakeProviderModel(SMALL);
    const second = fakeProviderModel(NEXT);
    const { adapter, model } = adapterWith({ [SMALL]: first, [NEXT]: second });
    const worker = fakeWorker();

    const reason = new Error('left before the load');
    expect(await outcome(model(SMALL, false, worker).doGenerate(callOptions(AbortSignal.abort(reason))))).toEqual({
      ok: false,
      reason,
    });
    expect(first.counts.loads).toBe(0);
    expect(adapter.canLoadEntry(entryOf(NEXT), usable)).toBe(true);
    expect(await model(NEXT, false, worker).doGenerate(callOptions())).toEqual(okResult(NEXT));
  });

  it('an owner whose caller aborts during the load keeps the Worker', async () => {
    const load = deferred<void>();
    const first = fakeProviderModel(SMALL, { load: () => load.promise });
    const second = fakeProviderModel(NEXT);
    const { adapter, model } = adapterWith({ [SMALL]: first, [NEXT]: second });
    const worker = fakeWorker();
    const caller = new AbortController();
    const reason = new Error('caller left during the load');

    const call = outcome(model(SMALL, false, worker).doGenerate(callOptions(caller.signal)));
    await turns(3);
    caller.abort(reason);
    expect(await call).toEqual({ ok: false, reason });

    // The load still runs on the Worker, so the Worker is still held.
    const during = await outcome(model(NEXT, false, worker).doGenerate(callOptions()));
    expect(during.ok === false && during.reason instanceof LocalWorkerHeldError).toBe(true);
    expect(adapter.canLoadEntry(entryOf(SMALL), usable)).toBe(true);
    expect(adapter.canLoadEntry(entryOf(NEXT), usable)).toBe(false);

    load.resolve();
    await turns(5);
    const after = await outcome(model(NEXT, false, worker).doGenerate(callOptions()));
    expect(after.ok === false && after.reason instanceof LocalWorkerHeldError).toBe(true);
    expect(await model(SMALL, false, worker).doGenerate(callOptions())).toEqual(okResult(SMALL));
    expect(first.counts).toEqual({ loads: 1, generates: 1, streams: 0 });
    expect(second.counts).toEqual({ loads: 0, generates: 0, streams: 0 });
  });

  it('a load on the Worker that rejects with an abort error of its own keeps the Worker for the page', async () => {
    // The engine marks nothing for an abort error, and it never gives a
    // Worker back. So the other model is off for the page, and the holder is not.
    const load = deferred<void>();
    const first = fakeProviderModel(SMALL, { load: () => load.promise });
    const second = fakeProviderModel(NEXT);
    const { adapter, model } = adapterWith({ [SMALL]: first, [NEXT]: second });
    const worker = fakeWorker();

    const call = outcome(model(SMALL, false, worker).doGenerate(callOptions()));
    await turns(3);
    expect(adapter.isOff(entryOf(NEXT), usable)).toBe(false);
    load.reject(new DOMException('The operation was aborted.', 'AbortError'));
    expect((await call).ok).toBe(false);

    expect(adapter.isOff(entryOf(NEXT), usable)).toBe(true);
    expect(adapter.isOff(entryOf(SMALL), usable)).toBe(false);
    const refused = await outcome(model(NEXT, false, worker).doGenerate(callOptions()));
    expect(refused.ok === false && refused.reason instanceof LocalWorkerHeldError).toBe(true);
  });

  it('a failed load on the Worker turns the engine off, as it does with no Worker', async () => {
    const failure = sessionFailure();
    const first = fakeProviderModel(SMALL, { load: () => Promise.reject(failure) });
    const second = fakeProviderModel(NEXT);
    const { model } = adapterWith({ [SMALL]: first, [NEXT]: second });
    const worker = fakeWorker();

    expect(await outcome(model(SMALL, false, worker).doGenerate(callOptions()))).toEqual({
      ok: false,
      reason: failure,
    });
    const refused = await outcome(model(NEXT, false, worker).doGenerate(callOptions()));
    expect(refused.ok === false && refused.reason instanceof LocalEngineUnusableError).toBe(true);
    expect(second.counts.loads).toBe(0);
  });

  describe('availability and a direct attempt agree, whatever Worker the router that asks has', () => {
    // `canLoadEntry` gets no Worker: it answers for the page. So the attempt
    // follows the same page rule. Once a Worker of the engine holds a model, the
    // engine runs that model only, on every Worker and with none.
    const succeeded = async (call: PromiseLike<unknown>): Promise<boolean> => (await outcome(call)).ok;

    it('the holder serves and reads as loadable, every other model is refused and reads as not loadable', async () => {
      for (const name of ['no Worker', 'another Worker', 'the same Worker'] as const) {
        const first = fakeProviderModel(SMALL);
        const second = fakeProviderModel(NEXT);
        const { adapter, model } = adapterWith({ [SMALL]: first, [NEXT]: second });
        const held = fakeWorker();
        await model(SMALL, false, held).doGenerate(callOptions());
        const worker = name === 'no Worker' ? undefined : name === 'another Worker' ? fakeWorker() : held;

        const other = await outcome(model(NEXT, false, worker).doGenerate(callOptions()));
        expect([name, adapter.canLoadEntry(entryOf(NEXT), usable)]).toEqual([name, other.ok]);
        // The load of the holder succeeded, so only a page reload ends the hold.
        // The other model is off for the page. The holder is not.
        expect([name, adapter.isOff(entryOf(NEXT), usable)]).toEqual([name, true]);
        expect([name, adapter.isOff(entryOf(SMALL), usable)]).toEqual([name, false]);
        expect([name, other.ok === false && other.reason instanceof LocalWorkerHeldError]).toEqual([name, true]);
        expect(second.counts).toEqual({ loads: 0, generates: 0, streams: 0 });

        const holder = await succeeded(model(SMALL, false, worker).doGenerate(callOptions()));
        expect([name, adapter.canLoadEntry(entryOf(SMALL), usable)]).toEqual([name, holder]);
        expect([name, holder]).toEqual([name, true]);
      }
    });

    it('the build of the holder for the other device kind is refused and reads as not loadable', async () => {
      const fake = fakeProviderModel(SMALL);
      const { adapter, model } = adapterWith({ [SMALL]: fake });
      const held = fakeWorker();
      await model(SMALL, true, held).doGenerate(callOptions());
      const onGpu: AvailabilitySnapshot = { ...usable, device: { ...usable.device, hasGPU: true } };

      // `usable` has no GPU: the entry would load its WASM build, a second load.
      for (const worker of [undefined, fakeWorker(), held]) {
        expect(adapter.canLoadEntry(entryOf(SMALL), usable)).toBe(false);
        expect(await succeeded(model(SMALL, false, worker).doGenerate(callOptions()))).toBe(false);
        expect(adapter.canLoadEntry(entryOf(SMALL), onGpu)).toBe(true);
        expect(await succeeded(model(SMALL, true, worker).doGenerate(callOptions()))).toBe(true);
      }
    });

    it('a model that loaded with no Worker is refused once a Worker of the engine holds another model', async () => {
      // The limit of the page rule, pinned: the model that loaded first on the
      // main thread loses, and it reads as not loadable too.
      const first = fakeProviderModel(SMALL);
      const second = fakeProviderModel(NEXT);
      const { adapter, model } = adapterWith({ [SMALL]: first, [NEXT]: second });
      expect(await model(NEXT).doGenerate(callOptions())).toEqual(okResult(NEXT));

      expect(await model(SMALL, false, fakeWorker()).doGenerate(callOptions())).toEqual(okResult(SMALL));

      expect(adapter.canLoadEntry(entryOf(NEXT), usable)).toBe(false);
      const refused = await outcome(model(NEXT).doGenerate(callOptions()));
      expect(refused.ok === false && refused.reason instanceof LocalWorkerHeldError).toBe(true);
      expect(second.counts).toEqual({ loads: 1, generates: 1, streams: 0 });
    });
  });

  it('with no Worker nothing changes: two models both load and answer, and both stay available', async () => {
    const first = fakeProviderModel(SMALL);
    const second = fakeProviderModel(NEXT);
    const { adapter, model } = adapterWith({ [SMALL]: first, [NEXT]: second });

    expect(await model(SMALL).doGenerate(callOptions())).toEqual(okResult(SMALL));
    expect(await model(NEXT).doGenerate(callOptions())).toEqual(okResult(NEXT));
    expect(await model(SMALL).doGenerate(callOptions())).toEqual(okResult(SMALL));

    expect(first.counts.loads).toBe(1);
    expect(second.counts.loads).toBe(1);
    expect(adapter.catalog.map((e) => adapter.canLoadEntry(e, usable))).toEqual(adapter.catalog.map(() => true));
  });
});

describe('transformers-js: an unusable engine reads as not available', () => {
  const asBrowser = async <T>(run: () => Promise<T>): Promise<T> => {
    Object.defineProperty(globalThis, 'window', { value: globalThis, configurable: true });
    try {
      return await run();
    } finally {
      Reflect.deleteProperty(globalThis, 'window');
    }
  };

  it('isSupported, canLoadEntry and isEntryAvailable all turn false, for every entry', async () => {
    const failure = sessionFailure();
    const a = fakeProviderModel('org/a', { load: () => Promise.reject(failure) });
    const { adapter, model } = adapterWith({ 'org/a': a });

    expect(await asBrowser(() => Promise.resolve(adapter.isSupported()))).toBe(true);
    expect(adapter.catalog.map((e) => adapter.isOff(e, usable))).toEqual(adapter.catalog.map(() => false));
    expect(adapter.catalog.map((e) => adapter.canLoadEntry(e, usable))).toEqual(adapter.catalog.map(() => true));
    expect(adapter.catalog.map((e) => adapter.isEntryAvailable(e, usable))).toEqual(adapter.catalog.map(() => true));

    // The session failure of the test model is what marks the engine: the load
    // ran once, and the call got that failure, not a refused package.
    const call = await outcome(model('org/a').doGenerate(callOptions()));
    expect(a.counts.loads).toBe(1);
    expect(call.ok ? null : call.reason).toBe(failure);
    expect(call.ok ? null : call.reason).not.toBeInstanceOf(LocalEnginePackageError);

    expect(await asBrowser(() => Promise.resolve(adapter.isSupported()))).toBe(false);
    // The engine stays off for the page: no state of its own ends this.
    expect(adapter.catalog.map((e) => adapter.isOff(e, usable))).toEqual(adapter.catalog.map(() => true));
    expect(adapter.catalog.map((e) => adapter.canLoadEntry(e, usable))).toEqual(adapter.catalog.map(() => false));
    expect(adapter.catalog.map((e) => adapter.isEntryAvailable(e, usable))).toEqual(adapter.catalog.map(() => false));
  });
});

describe('transformers-js: the router moves on from an unusable engine', () => {
  it('after the first load fails, the second entry is refused with no load and the next provider serves', async () => {
    const first = catalogEntry(1);
    const second = catalogEntry(0);
    expect(first.quality).toBeGreaterThan(second.quality);
    const cloud = cloudEntry('anthropic/served-instead', { quality: 0.01 });
    const suffix = (e: RegistryEntry): string => e.id.slice('transformers-js/'.length);

    const failure = sessionFailure();
    const failing = fakeProviderModel(suffix(first), { load: () => Promise.reject(failure) });
    const neverLoaded = fakeProviderModel(suffix(second));
    const { model } = adapterWith({ [suffix(first)]: failing, [suffix(second)]: neverLoaded });
    const served = okResult('from the cloud');
    const cloudModel: LanguageModelV4 = {
      specificationVersion: 'v4',
      provider: 'anthropic',
      modelId: 'served-instead',
      supportedUrls: {},
      doGenerate: () => Promise.resolve(served),
      doStream: () => Promise.reject(new Error('streaming not exercised here')),
    };

    const entries = [first, second, cloud];
    const registry: Registry = {
      byId: new Map(entries.map((e) => [e.id, e])),
      byProvider: new Map([
        ['transformers-js', [first, second]],
        ['anthropic', [cloud]],
      ]),
    };
    const events = createEvents();
    const attempts: AttemptEvent[] = [];
    events.on('attempt', (e) => attempts.push(e));
    const router = createRoutingModel({
      local: ALL_ENGINES,
      registry,
      health: createHealth(),
      // Both local models are cached and the device has a GPU, so they rank before
      // the cloud model (see `tierOf` in `src/pipeline/ranking.ts`).
      availability: {
        ...usable,
        device: { ...usable.device, hasGPU: true, gpuMaxBuffer: 4294967292 },
        cachedModels: new Set<ModelId>([first.id, second.id]),
      },
      events,
      // This test is about an engine that fails, not about the floor. With the
      // default floor both local models (quality 0.26 and 0.147) are held back
      // while a cloud model is eligible, and neither is tried. Zero turns it off.
      config: { privacy: 'any', costCeiling: 'high', minLocalQuality: 0 },
      resolveModel: (e) => (e.provider === 'transformers-js' ? model(suffix(e)) : cloudModel),
      now: () => 0,
    });

    expect(await router.doGenerate(callOptions())).toEqual(served);
    expect(attempts.map((e) => [e.id, e.ok])).toEqual([
      [first.id, false],
      [second.id, false],
      [cloud.id, true],
    ]);
    expect(failing.counts).toEqual({ loads: 1, generates: 0, streams: 0 });
    expect(neverLoaded.counts).toEqual({ loads: 0, generates: 0, streams: 0 });
  });
});

describe('transformers-js: each entry names its build per device', () => {
  const validRow = {
    id: 'transformers-js/org/model',
    quality: 0.2,
    qualitySource: 'estimated',
    contextWindow: 8192,
    tools: false,
    vision: false,
    costTier: 'free',
    typicalFirstTokenMs: 250,
    sizeMB: 260,
  };

  it('the settings carry the dtype of the device kind', () => {
    const dtype = { webgpu: 'q4f16', wasm: 'q8' } as const;
    expect(buildTransformersSettings({ hasGPU: true }, dtype)).toEqual({ device: 'webgpu', dtype: 'q4f16' });
    expect(buildTransformersSettings({ hasGPU: false }, dtype)).toEqual({ device: 'wasm', dtype: 'q8' });
  });

  it('no dtype in the entry means none is sent', () => {
    expect(buildTransformersSettings({ hasGPU: true })).toEqual({ device: 'webgpu' });
    expect(buildTransformersSettings({ hasGPU: false })).toEqual({ device: 'wasm' });
    expect(Object.keys(buildTransformersSettings({ hasGPU: false }))).toEqual(['device']);
  });

  it('the adapter sends each catalog entry its own dtype for the device, and none for a model outside the catalog', () => {
    const rows = transformersJsCatalogJson.map((row) => ({
      suffix: row.id.slice('transformers-js/'.length),
      dtype: v.parse(CatalogJsonSchema, [row])[0]?.dtype,
    }));
    const fakes = Object.fromEntries(
      [...rows.map((r) => r.suffix), 'org/not-in-catalog'].map((s) => [s, fakeProviderModel(s)]),
    );
    const { model, settingsSeen } = adapterWith(fakes);

    for (const row of rows) {
      model(row.suffix, true);
      model(row.suffix, false);
    }
    model('org/not-in-catalog', true);
    model('org/not-in-catalog', false);

    expect(settingsSeen).toEqual([
      ...rows.flatMap((r) => [
        { suffix: r.suffix, settings: { device: 'webgpu', ...(r.dtype && { dtype: r.dtype.webgpu }) } },
        { suffix: r.suffix, settings: { device: 'wasm', ...(r.dtype && { dtype: r.dtype.wasm }) } },
      ]),
      { suffix: 'org/not-in-catalog', settings: { device: 'webgpu' } },
      { suffix: 'org/not-in-catalog', settings: { device: 'wasm' } },
    ]);
  });

  it('Phi-4-mini is not in the catalog: it cannot create a session, and its failure turns the engine off', () => {
    expect(
      transformersJsCatalogJson.map((row) => row.id).filter((id) => id.includes('Phi-4-mini-instruct-ONNX-GQA')),
    ).toEqual([]);
    expect(transformersJsAdapter.catalog).toHaveLength(2);
  });

  it('every catalog entry names, per device kind, the build that gave right answers in Chrome', () => {
    // Each pair is the first build that passed the three questions of fact in
    // Chrome on that device kind (see "The dtype search" in the lane report).
    // `q4f16` gives wrong text on a GPU for both models.
    expect(transformersJsCatalogJson.map((row) => [row.id, row.dtype])).toEqual([
      ['transformers-js/onnx-community/SmolLM2-360M-Instruct-ONNX', { webgpu: 'q4', wasm: 'uint8' }],
      ['transformers-js/onnx-community/Qwen2.5-1.5B-Instruct', { webgpu: 'uint8', wasm: 'q8' }],
    ]);
  });

  it('the memory fields of every entry describe the larger of its two builds', () => {
    // The rule of `scripts/local-memory-rule.ts`, applied to the bytes of the
    // larger build: sizeMB = round(bytes / 2^20), vramMB = round(sizeMB * 1.1),
    // peakMemoryMB = sizeMB + round(sizeMB * 1.8) + round(kvBytesPerCtxToken * 4096 / 2^20) + 200.
    const largerBuildBytes = [386_495_938, 1_578_954_395];
    expect(transformersJsCatalogJson.map((row) => [row.sizeMB, row.vramMB, row.peakMemoryMB])).toEqual(
      transformersJsCatalogJson.map((row, i) => {
        const sizeMB = Math.round((largerBuildBytes[i] ?? 0) / 1024 / 1024);
        const kvCacheMB = Math.round((row.kvBytesPerCtxToken * 4096) / 1024 / 1024);
        return [sizeMB, Math.round(sizeMB * 1.1), sizeMB + Math.round(sizeMB * 1.8) + kvCacheMB + 200];
      }),
    );
    expect(transformersJsCatalogJson.map((row) => [row.vramMB, row.peakMemoryMB])).toEqual([
      [406, 1393],
      [1657, 4529],
    ]);
  });

  it('the schema keeps a valid dtype pair and rejects any other shape', () => {
    const parse = (dtype: unknown) => v.safeParse(CatalogJsonSchema, [{ ...validRow, dtype }]);
    const good = parse({ webgpu: 'q4f16', wasm: 'q8' });
    expect(good.success).toBe(true);
    if (good.success) expect(good.output[0]?.dtype).toEqual({ webgpu: 'q4f16', wasm: 'q8' });
    expect(v.safeParse(CatalogJsonSchema, [validRow]).success).toBe(true);

    expect(parse('q8').success).toBe(false);
    expect(parse({ webgpu: 'q4f16' }).success).toBe(false);
    expect(parse({ wasm: 'q8' }).success).toBe(false);
    expect(parse({ webgpu: 'q4f16', wasm: 8 }).success).toBe(false);
    expect(parse({ webgpu: 'q4f16', wasm: 'not-a-dtype' }).success).toBe(false);
    expect(parse({ webgpu: 'auto', wasm: 'q8' }).success).toBe(false);
    expect(parse(null).success).toBe(false);
  });
});
