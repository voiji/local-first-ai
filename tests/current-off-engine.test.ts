import { describe, expect, it } from 'bun:test';
import type { AvailabilitySnapshot } from '../src';
import { createRouter } from '../src';
import type { LoadableModel } from '../src/adapters/serial-model';
import { createTransformersJsAdapter } from '../src/adapters/transformers-js';
import type { LocalEngine } from '../src/adapters/types';
import { createWebllmAdapter } from '../src/adapters/webllm';
import { type ModelId, modelIdOrThrow } from '../src/types/branded';
import { anthropicEndpoint } from './helpers/anthropic-endpoint';
import { createFakeClock, type FakeClock } from './helpers/fake-clock';
import { createFakeEngine, type FakeCall, type FakeEngine } from './helpers/fake-engine';
import { call, readAll, stateOf } from './helpers/limits-harness';
import { RESOLVED_TRANSFORMERS_PACKAGE, RESOLVED_WEBLLM_PACKAGES } from './helpers/local-engines';

/**
 * `control.current` leaves a model only when its engine can never serve again
 * in this page (`isOff`): a package that failed its import, a transformers.js
 * engine marked broken, a built-in model reported away. A stall ends when the
 * abandoned call ends, so a stalled model stays `current`, marked `degraded`,
 * and its return is no `upgrade`.
 *
 * Every local engine here is a real adapter around a test model, so the
 * queue, the stall state and the package state are those of the shipped
 * engines. `tests/built-in-goes-away.test.ts` holds the cases of the
 * built-in model.
 */

const MIB = 1024 * 1024;
const STALL_MS = 5_000;
const BIG = modelIdOrThrow('webllm/Qwen3.5-4B-q4f16_1-MLC');
/** A transformers.js model in the cache ranks above the cloud (tier 1). */
const TJS = modelIdOrThrow('transformers-js/onnx-community/Qwen2.5-1.5B-Instruct');
const SONNET = 'anthropic/claude-sonnet-5-5';
const device = { hasGPU: true, gpuMaxBuffer: 64_000 * MIB, memoryGB: 64, tabBudgetMB: 64_000 };
const snapshot = (cached: readonly ModelId[]): AvailabilitySnapshot => ({
  device,
  cachedModels: new Set(cached),
  transformersJs: true,
});

type Router = ReturnType<typeof createRouter>;

/** Test models whose calls `answerAll` answers, one fake engine per build. */
function answerer() {
  const engines: FakeEngine[] = [];
  const answered = new Set<FakeCall>();
  return {
    model(opts: { generateOn?: 'provider' } = {}): LoadableModel {
      const e = createFakeEngine({ loaded: true, ...opts });
      engines.push(e);
      return e.inner;
    },
    answerAll(): void {
      for (const c of engines.flatMap((e) => e.calls)) {
        if (answered.has(c)) continue;
        answered.add(c);
        c.token('t');
        c.finish();
      }
    },
    calls: (): number => engines.reduce((n, e) => n + e.calls.length, 0),
  };
}

/** Answers each call of `engine` after the first, which is the one that stalls. */
function answerAfterFirst(engine: FakeEngine): () => void {
  const answered = new Set<FakeCall>();
  return () => {
    for (const c of engine.calls.slice(1)) {
      if (answered.has(c)) continue;
      answered.add(c);
      c.token('x');
      c.finish();
    }
  };
}

/** Runs one call to its end while the clock moves and `answer` answers the test models. */
async function settleCall(clock: FakeClock, done: Promise<unknown>, answer: () => void): Promise<'ok' | 'failed'> {
  for (let i = 0; i < 30; i++) {
    answer();
    const state = await stateOf(done);
    if (state !== 'pending') return 'ok' in state ? 'ok' : 'failed';
    await clock.advance(1_000);
  }
  return 'failed';
}

const stream = (r: Router, clock: FakeClock, answer: () => void) =>
  settleCall(
    clock,
    Promise.resolve(r.model.doStream(call())).then((s) => readAll(s.stream)),
    answer,
  );

const generate = (r: Router, clock: FakeClock, answer: () => void) =>
  settleCall(clock, Promise.resolve(r.model.doGenerate(call())), answer);

/** Every `upgrade` and every attempt start of a router, from its build on. */
function watch(r: Router) {
  const upgrades: string[] = [];
  const starts: string[] = [];
  r.control.on('upgrade', (e) => upgrades.push(`${e.from} -> ${e.to}`));
  r.control.on('attempt-start', (e) => starts.push(e.id));
  return { upgrades, starts };
}

/** A page with WebLLM and transformers.js and no cloud provider. */
function localRouter(local: readonly LocalEngine[], clock: FakeClock, cached: readonly ModelId[]): Router {
  return createRouter(
    { providers: { local: [...local] }, localStallMs: STALL_MS },
    { availability: snapshot(cached), prep: 'off', internals: { clock } },
  );
}

/** A page with transformers.js and a cloud key. The floor is 0, so the cached model ranks first. */
function cloudRouter(tjs: LocalEngine, clock: FakeClock): Router {
  const endpoint = anthropicEndpoint();
  return createRouter(
    {
      providers: { anthropic: { apiKey: 'sk-test', fetch: endpoint.fetch }, local: [tjs] },
      localStallMs: STALL_MS,
      minLocalQuality: 0,
    },
    { availability: snapshot([TJS]), prep: 'off', internals: { clock } },
  );
}

const entryOf = (engine: LocalEngine, id: ModelId) => {
  const e = engine.catalog.find((x) => x.id === id);
  if (e === undefined) throw new Error(`test setup: ${id} is not in the catalog of ${engine.id}`);
  return e;
};

describe('a stall keeps control.current on the stalled model', () => {
  it('WebLLM: the stalled model stays current, degraded, and its return fires no upgrade', async () => {
    const clock = createFakeClock(1_000);
    const big = createFakeEngine({ loaded: true, generateOn: 'provider' });
    const webllm = createWebllmAdapter(() => big.inner, RESOLVED_WEBLLM_PACKAGES);
    const fallback = answerer();
    const tjs = createTransformersJsAdapter(() => fallback.model(), RESOLVED_TRANSFORMERS_PACKAGE);
    const r = localRouter([webllm, tjs], clock, [BIG]);
    const seen = watch(r);
    expect(r.control.current.get().id).toBe(BIG);

    // The 4B model never answers: the stall limit moves the call to transformers.js.
    expect(await stream(r, clock, fallback.answerAll)).toBe('ok');
    expect([big.calls.length, fallback.calls()]).toEqual([1, 1]);
    expect(webllm.canLoadEntry(entryOf(webllm, BIG), snapshot([BIG]))).toBe(false);
    expect(webllm.isOff(entryOf(webllm, BIG), snapshot([BIG]))).toBe(false);
    expect(r.control.current.get()).toMatchObject({ id: BIG, degraded: true });

    // The abandoned call ends. WebLLM then clears the interrupt with a call of
    // its own in the same turn (`clearedAfterInterrupt`), and the engine can load again.
    const answer = answerAfterFirst(big);
    big.calls[0]?.token('late');
    big.calls[0]?.finish();
    for (let i = 0; i < 5; i++) {
      await clock.advance(10);
      answer();
    }
    expect(big.calls.length).toBe(2);
    expect(webllm.canLoadEntry(entryOf(webllm, BIG), snapshot([BIG]))).toBe(true);
    await clock.advance(10 * 60_000);

    for (let k = 0; k < 3; k++) expect(await stream(r, clock, answer)).toBe('ok');
    expect(seen.starts.slice(-3)).toEqual([BIG, BIG, BIG]);
    expect(r.control.current.get()).toMatchObject({ id: BIG, degraded: false });
    expect(seen.upgrades).toEqual([]);
  });

  it('transformers.js: the stalled model stays current, degraded, and its return fires no upgrade', async () => {
    const clock = createFakeClock(1_000);
    const stalling = createFakeEngine({ loaded: true });
    const tjs = createTransformersJsAdapter(() => stalling.inner, RESOLVED_TRANSFORMERS_PACKAGE);
    const r = cloudRouter(tjs, clock);
    const seen = watch(r);
    expect(r.control.current.get().id).toBe(TJS);

    // The model never answers: the stall limit moves the call to the cloud.
    expect(await generate(r, clock, () => {})).toBe('ok');
    expect(seen.starts).toEqual([TJS, SONNET]);
    expect(tjs.canLoadEntry(entryOf(tjs, TJS), snapshot([TJS]))).toBe(false);
    expect(tjs.isOff(entryOf(tjs, TJS), snapshot([TJS]))).toBe(false);
    expect(r.control.current.get()).toMatchObject({ id: TJS, degraded: true });

    stalling.calls[0]?.token('late');
    stalling.calls[0]?.finish();
    await clock.advance(10);
    expect(tjs.canLoadEntry(entryOf(tjs, TJS), snapshot([TJS]))).toBe(true);
    await clock.advance(10 * 60_000);

    const answer = answerAfterFirst(stalling);
    for (let k = 0; k < 3; k++) expect(await generate(r, clock, answer)).toBe('ok');
    expect(seen.starts.slice(-3)).toEqual([TJS, TJS, TJS]);
    expect(r.control.current.get()).toMatchObject({ id: TJS, degraded: false });
    expect(seen.upgrades).toEqual([]);
  });
});

describe('an engine that can never serve again moves control.current, with no upgrade', () => {
  it('transformers.js marked broken: current moves to the cloud, and later calls fire no upgrade', async () => {
    const clock = createFakeClock(1_000);
    const failing: LoadableModel = {
      ...createFakeEngine({ loaded: false }).inner,
      createSessionWithProgress: () => Promise.reject(new Error('the session failed')),
    };
    const tjs = createTransformersJsAdapter(() => failing, RESOLVED_TRANSFORMERS_PACKAGE);
    const r = cloudRouter(tjs, clock);
    const seen = watch(r);
    expect(r.control.current.get().id).toBe(TJS);

    expect(await generate(r, clock, () => {})).toBe('ok');
    expect(tjs.isOff(entryOf(tjs, TJS), snapshot([TJS]))).toBe(true);
    expect(r.control.current.get()).toMatchObject({ id: SONNET, degraded: false });

    await clock.advance(10 * 60_000);
    for (let k = 0; k < 2; k++) expect(await generate(r, clock, () => {})).toBe('ok');
    expect(seen.starts.filter((id) => id === TJS)).toEqual([TJS]);
    expect(r.control.current.get().id).toBe(SONNET);
    expect(seen.upgrades).toEqual([]);
  });

  it('a refused WebLLM package: current moves to the next model, and later calls fire no upgrade', async () => {
    const clock = createFakeClock(1_000);
    const webllm = createWebllmAdapter(undefined, {
      provider: () => Promise.reject(new Error("Cannot find package '@browser-ai/web-llm'")),
      mlc: RESOLVED_WEBLLM_PACKAGES.mlc,
    });
    const fallback = answerer();
    const tjs = createTransformersJsAdapter(() => fallback.model(), RESOLVED_TRANSFORMERS_PACKAGE);
    const r = localRouter([webllm, tjs], clock, [BIG]);
    const seen = watch(r);
    expect(r.control.current.get().id).toBe(BIG);

    expect(await stream(r, clock, fallback.answerAll)).toBe('ok');
    expect(webllm.isOff(entryOf(webllm, BIG), snapshot([BIG]))).toBe(true);
    const moved = r.control.current.get();
    expect([moved.provider, moved.degraded]).toEqual(['transformers-js', false]);

    await clock.advance(10 * 60_000);
    for (let k = 0; k < 2; k++) expect(await stream(r, clock, fallback.answerAll)).toBe('ok');
    expect(seen.starts.filter((id) => id.startsWith('webllm/'))).toEqual([BIG]);
    expect(r.control.current.get().id).toBe(moved.id);
    expect(seen.upgrades).toEqual([]);
  });
});

const SMALL = modelIdOrThrow('webllm/Qwen3.5-2B-q4f16_1-MLC');
const TJS_SMALL = modelIdOrThrow('transformers-js/onnx-community/SmolLM2-360M-Instruct-ONNX');
/** A Worker that the test models never talk to: the adapters only pass it on and hold it. */
const fakeWorker = (): Worker => ({ postMessage: () => {}, terminate: () => {} }) as unknown as Worker;

/** Test models that are not loaded: `answerAll` ends every load and answers every call. */
function loader() {
  const engines: FakeEngine[] = [];
  const answered = new Set<FakeCall>();
  return {
    model(opts: { generateOn?: 'provider' } = {}): LoadableModel {
      const e = createFakeEngine({ loaded: false, ...opts });
      engines.push(e);
      return e.inner;
    },
    answerAll(): void {
      for (const e of engines) e.finishLoad();
      for (const c of engines.flatMap((e) => e.calls)) {
        if (answered.has(c)) continue;
        answered.add(c);
        c.token('t');
        c.finish();
      }
    },
    loads: (): number => engines.reduce((n, e) => n + e.loads(), 0),
  };
}

/** Moves the clock until `done` is true, or fails the test. */
async function until(clock: FakeClock, done: () => boolean): Promise<void> {
  for (let i = 0; i < 20 && !done(); i++) await clock.advance(10);
  expect(done()).toBe(true);
}

/** A page whose only engine is `engine`, with a Worker for it. */
function workerRouter(engine: LocalEngine, av: AvailabilitySnapshot, clock: FakeClock): Router {
  return createRouter(
    { providers: { local: [engine] }, minLocalQuality: 0 },
    { availability: av, prep: 'off', localWorkers: { [engine.id]: fakeWorker() }, internals: { clock } },
  );
}

/**
 * The first model whose load starts on a Worker holds it, and only a page
 * reload ends a hold whose load succeeded (`createWorkerOwners`). Every other
 * model of the engine is then refused for the page, so `current` leaves it.
 * While the holder still loads, its load can fail and give the Worker back,
 * so the other model is not off yet.
 */
describe('a Worker held by a model whose load succeeded moves control.current to the holder, with no upgrade', () => {
  it('WebLLM: a child pinned to 2B loads it on the Worker, and root current moves from 4B to 2B', async () => {
    const clock = createFakeClock(1_000);
    const models = loader();
    const webllm = createWebllmAdapter(() => models.model({ generateOn: 'provider' }), RESOLVED_WEBLLM_PACKAGES);
    const av: AvailabilitySnapshot = { device, cachedModels: new Set([BIG, SMALL]), transformersJs: false };
    const r = workerRouter(webllm, av, clock);
    const seen = watch(r);
    expect(r.control.current.get().id).toBe(BIG);

    const child = r.control.with({ pin: SMALL });
    const done = Promise.resolve(child.model.doStream(call())).then((s) => readAll(s.stream));
    await until(clock, () => models.loads() === 1);
    // The load of 2B runs on the Worker. It can still fail and give the Worker back.
    expect(webllm.canLoadEntry(entryOf(webllm, BIG), av)).toBe(false);
    expect(webllm.isOff(entryOf(webllm, BIG), av)).toBe(false);

    expect(await settleCall(clock, done, models.answerAll)).toBe('ok');
    expect(r.control.current.get()).toMatchObject({ id: SMALL, degraded: false });
    expect(webllm.isOff(entryOf(webllm, BIG), av)).toBe(true);
    expect(webllm.isOff(entryOf(webllm, SMALL), av)).toBe(false);

    await clock.advance(10 * 60_000);
    for (let k = 0; k < 3; k++) expect(await stream(r, clock, models.answerAll)).toBe('ok');
    expect(seen.starts).toEqual([SMALL, SMALL, SMALL, SMALL]);
    expect(r.control.current.get()).toMatchObject({ id: SMALL, degraded: false });
    expect(seen.upgrades).toEqual([]);
  });

  it('transformers.js: a child pinned to SmolLM2 loads it on the Worker, and root current moves to SmolLM2', async () => {
    const clock = createFakeClock(1_000);
    const models = loader();
    const tjs = createTransformersJsAdapter(() => models.model(), RESOLVED_TRANSFORMERS_PACKAGE);
    const av = snapshot([TJS, TJS_SMALL]);
    const r = workerRouter(tjs, av, clock);
    const seen = watch(r);
    expect(r.control.current.get().id).toBe(TJS);

    const child = r.control.with({ pin: TJS_SMALL });
    const done = Promise.resolve(child.model.doStream(call())).then((s) => readAll(s.stream));
    await until(clock, () => models.loads() === 1);
    expect(tjs.canLoadEntry(entryOf(tjs, TJS), av)).toBe(false);
    expect(tjs.isOff(entryOf(tjs, TJS), av)).toBe(false);

    expect(await settleCall(clock, done, models.answerAll)).toBe('ok');
    expect(r.control.current.get()).toMatchObject({ id: TJS_SMALL, degraded: false });
    expect(tjs.isOff(entryOf(tjs, TJS), av)).toBe(true);
    expect(tjs.isOff(entryOf(tjs, TJS_SMALL), av)).toBe(false);

    await clock.advance(10 * 60_000);
    for (let k = 0; k < 3; k++) expect(await stream(r, clock, models.answerAll)).toBe('ok');
    expect(seen.starts).toEqual([TJS_SMALL, TJS_SMALL, TJS_SMALL, TJS_SMALL]);
    expect(r.control.current.get()).toMatchObject({ id: TJS_SMALL, degraded: false });
    expect(seen.upgrades).toEqual([]);
  });
});

describe('a stall whose call never ends', () => {
  // Pins the behavior as it is: the stalled model stays `current`, marked
  // `degraded`, for the page. Nothing in the page tells a call that ends late
  // from a call that never ends (README, "a stall whose call never ends").
  it('WebLLM: the stalled model stays current and degraded while later calls go to the next model', async () => {
    const clock = createFakeClock(1_000);
    const big = createFakeEngine({ loaded: true, generateOn: 'provider' });
    const webllm = createWebllmAdapter(() => big.inner, RESOLVED_WEBLLM_PACKAGES);
    const fallback = answerer();
    const tjs = createTransformersJsAdapter(() => fallback.model(), RESOLVED_TRANSFORMERS_PACKAGE);
    const r = localRouter([webllm, tjs], clock, [BIG]);
    const seen = watch(r);
    expect(r.control.current.get().id).toBe(BIG);

    expect(await stream(r, clock, fallback.answerAll)).toBe('ok');
    await clock.advance(10 * 60_000);
    for (let k = 0; k < 3; k++) expect(await stream(r, clock, fallback.answerAll)).toBe('ok');

    expect(big.calls.length).toBe(1);
    expect(seen.starts.filter((id) => id === BIG)).toEqual([BIG]);
    expect(seen.starts.filter((id) => id.startsWith('transformers-js/')).length).toBe(4);
    expect(webllm.isOff(entryOf(webllm, BIG), snapshot([BIG]))).toBe(false);
    expect(r.control.current.get()).toMatchObject({ id: BIG, degraded: true });
    expect(seen.upgrades).toEqual([]);
  });
});
