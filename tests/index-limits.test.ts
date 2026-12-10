import { describe, expect, it } from 'bun:test';
import type { LanguageModelV4GenerateResult } from '@ai-sdk/provider';
import {
  type CallSlowEvent,
  type CallStalledEvent,
  type Config,
  type Control,
  type ControlCurrent,
  type ControlSlowModel,
  createRouter,
  DEFAULT_LOCAL_STALL_MS,
  DEFAULT_MIN_LOCAL_TOKENS_PER_SECOND,
  LocalCallSlowError,
  type PrepSlowEvent,
  type RouterOptions,
  type UpgradeEvent,
} from '../src';
import type { BuildContext } from '../src/adapters/types';
import type { AvailabilitySnapshot } from '../src/availability';
import { type ModelId, modelIdOrThrow } from '../src/types/branded';
import { anthropicEndpoint } from './helpers/anthropic-endpoint';
import { untilEvent } from './helpers/await-signal';
import { createFakeClock, type FakeClock, settle } from './helpers/fake-clock';
import { createFakeEngine, type FakeEngine } from './helpers/fake-engine';
import { call, readAll, stateOf } from './helpers/limits-harness';
import { webllm, withBuilder } from './helpers/local-engines';

/**
 * The stall limit and the speed floor, seen from `createRouter()`: the two keys of
 * the configuration, `control.slow`, `control.current`, `control.candidates`
 * and the `upgrade` event.
 *
 * The router is the real one. Three things are not real:
 *
 * - The local engine is a fake (`tests/helpers/fake-engine.ts`), given through
 *   `internals.localBuilders`. The test writes its tokens.
 * - The clock and the timer are a fake clock (`tests/helpers/fake-clock.ts`),
 *   given through `internals.clock`. No real time passes.
 * - The Anthropic endpoint is in memory (`tests/helpers/anthropic-endpoint.ts`).
 *
 * The models are rows of the real catalogs. `tests/call-limits.test.ts` holds
 * the rules of the two limits on `createRoutingModel`. This file holds what
 * `createRouter()` does with them.
 */

const MIB = 1024 * 1024;
const SECOND = 1_000;

/** Two WebLLM models, the better one first, and the smallest one. */
const BIG = modelIdOrThrow('webllm/Qwen3.5-4B-q4f16_1-MLC');
const MID = modelIdOrThrow('webllm/Qwen3.5-2B-q4f16_1-MLC');
const SMALL = modelIdOrThrow('webllm/SmolLM2-360M-Instruct-q4f16_1-MLC');
/** The Anthropic model that ranks first among the cloud models of a router with the default cost ceiling. */
const CLOUD = 'anthropic/claude-sonnet-5-5';

const roomy = { hasGPU: true, gpuMaxBuffer: 64_000 * MIB, memoryGB: 64, tabBudgetMB: 64_000 };
/** A device that loads `SMALL` and no other WebLLM model. */
const tight = { hasGPU: true, gpuMaxBuffer: 400 * MIB, memoryGB: 4 };

interface Rig {
  readonly model: ReturnType<typeof createRouter>['model'];
  readonly control: Control;
  readonly clock: FakeClock;
  /** The fake engine of one local model. The router builds it on the first call that reaches the model. */
  engine(id: ModelId): FakeEngine;
  /** How many calls reached the engine of the model. 0 when the router never built it. */
  callsTo(id: ModelId): number;
  readonly slows: CallSlowEvent[];
  readonly stalls: CallStalledEvent[];
  readonly upgrades: UpgradeEvent[];
  /** The id of every attempt that started, in order. */
  readonly starts: string[];
  /** The build context of every model that the router asked the local builder for, in order. */
  readonly built: { readonly suffix: string; readonly ctx: BuildContext }[];
}

const rig = (
  config: Partial<Config>,
  opts: {
    cached: readonly ModelId[];
    cloud?: boolean;
    device?: AvailabilitySnapshot['device'];
    /** Default `'off'`: no preparation. `undefined` here is the default of `createRouter()`, with its own loader. */
    prep?: RouterOptions['prep'] | 'default';
    localWorkers?: RouterOptions['localWorkers'];
    /**
     * Where a `doGenerate` of the engine runs. Default `'stream'`, where the
     * test writes tokens. `'provider'` is WebLLM: the loader of `createRouter()`
     * calls `doGenerate` of the model, which then reaches `engine.generates`.
     */
    generateOn?: 'stream' | 'provider';
  },
): Rig => {
  const clock = createFakeClock(SECOND);
  const engines = new Map<string, FakeEngine>();
  const endpoint = anthropicEndpoint();
  const built: Rig['built'] = [];
  const prep = opts.prep ?? 'off';
  const r = createRouter(
    {
      providers: {
        ...(opts.cloud !== false && { anthropic: { apiKey: 'sk-test', fetch: endpoint.fetch } }),
        local: [
          withBuilder(webllm, {
            languageModel: (suffix, ctx) => {
              built.push({ suffix, ctx });
              const made =
                engines.get(suffix) ?? createFakeEngine({ id: suffix, generateOn: opts.generateOn ?? 'stream' });
              engines.set(suffix, made);
              return made.model;
            },
          }),
        ],
      },
      ...config,
    },
    {
      availability: { device: opts.device ?? roomy, cachedModels: new Set(opts.cached) },
      ...(prep !== 'default' && { prep }),
      ...(opts.localWorkers !== undefined && { localWorkers: opts.localWorkers }),
      internals: { clock },
    },
  );
  const suffixOf = (id: ModelId): string => id.slice('webllm/'.length);
  const slows: CallSlowEvent[] = [];
  const stalls: CallStalledEvent[] = [];
  const upgrades: UpgradeEvent[] = [];
  const starts: string[] = [];
  r.control.on('call-slow', (e) => slows.push(e));
  r.control.on('call-stalled', (e) => stalls.push(e));
  r.control.on('upgrade', (e) => upgrades.push(e));
  r.control.on('attempt-start', (e) => starts.push(e.id));
  return {
    model: r.model,
    control: r.control,
    clock,
    engine(id) {
      const made = engines.get(suffixOf(id));
      if (made === undefined) throw new Error(`the router has not built the engine of ${id}`);
      return made;
    },
    callsTo: (id) => engines.get(suffixOf(id))?.calls.length ?? 0,
    slows,
    stalls,
    upgrades,
    starts,
    built,
  };
};

/**
 * One window of the speed measure (10 seconds) on one call of an engine: the
 * first token now, then `count` more, one every `everyMs`, then the rest of
 * the window. One token is four characters. The speed that the router reads at
 * the end of the window is `count / 10` tokens per second.
 */
const writeWindow = async (
  clock: FakeClock,
  engine: FakeEngine,
  count: number,
  everyMs: number,
  callIndex = 0,
): Promise<void> => {
  engine.calls[callIndex]?.token('abcd');
  for (let i = 0; i < count; i++) {
    await clock.advance(everyMs);
    engine.calls[callIndex]?.token('abcd');
  }
  await clock.advance(10 * SECOND - count * everyMs);
};

const textOf = (result: LanguageModelV4GenerateResult): string =>
  result.content.map((part) => (part.type === 'text' ? part.text : '')).join('');

const idsOf = (control: Control): string[] => control.candidates.get().map((c) => c.id);

describe('localStallMs of the configuration reaches a local call', () => {
  it('absent: call-stalled fires after 60 seconds of silence and not before, and the cloud answers', async () => {
    const h = rig({}, { cached: [BIG] });
    expect(h.control.current.get().id).toBe(BIG);
    const pending = h.model.doGenerate(call());
    await h.clock.advance(DEFAULT_LOCAL_STALL_MS - 1);
    expect(h.stalls).toEqual([]);
    expect(await stateOf(pending)).toBe('pending');
    await h.clock.advance(1);
    expect(h.stalls).toEqual([{ id: BIG, phase: 'first-token', silentMs: 60_000 }]);
    expect(textOf(await pending)).toBe('answer from claude-sonnet-5-5');
    expect(h.starts).toEqual([BIG, CLOUD]);
    // The stalled model is in a health cooldown, which `control` reads on the
    // clock of the router. `current` keeps its model through a cooldown and
    // says that it does not serve now.
    expect(h.control.current.get()).toEqual({
      id: BIG,
      provider: 'webllm',
      local: true,
      degraded: true,
      belowFloor: false,
    });
    expect(h.control.candidates.get().find((c) => c.id === BIG)?.available).toBe(false);
    // The next call goes to the cloud at once.
    expect(textOf(await h.model.doGenerate(call()))).toBe('answer from claude-sonnet-5-5');
    expect(h.callsTo(BIG)).toBe(1);
    // A stall is not a slow mark.
    expect(h.control.slow.get()).toEqual([]);
  });

  it('5000: call-stalled fires after 5 seconds of silence and not before', async () => {
    const h = rig({ localStallMs: 5_000 }, { cached: [BIG] });
    const pending = h.model.doGenerate(call());
    await h.clock.advance(4_999);
    expect(h.stalls).toEqual([]);
    await h.clock.advance(1);
    expect(h.stalls).toEqual([{ id: BIG, phase: 'first-token', silentMs: 5_000 }]);
    expect(textOf(await pending)).toBe('answer from claude-sonnet-5-5');
  });

  it('0: no silence is a stall, and the local model answers when it wakes up', async () => {
    const h = rig({ localStallMs: 0 }, { cached: [BIG] });
    const pending = h.model.doGenerate(call());
    await h.clock.advance(10 * DEFAULT_LOCAL_STALL_MS);
    expect(h.stalls).toEqual([]);
    expect(await stateOf(pending)).toBe('pending');
    h.engine(BIG).calls[0]?.token('late');
    h.engine(BIG).calls[0]?.finish();
    expect(textOf(await pending)).toBe('late');
    expect(h.starts).toEqual([BIG]);
    expect(h.control.current.get().id).toBe(BIG);
  });

  it('with no other model that can serve, the stall is reported and the call waits for the engine', async () => {
    const h = rig({ localStallMs: 5_000 }, { cached: [SMALL], cloud: false, device: tight });
    const pending = h.model.doGenerate(call());
    await h.clock.advance(5_000);
    expect(h.stalls).toEqual([{ id: SMALL, phase: 'first-token', silentMs: 5_000 }]);
    expect(await stateOf(pending)).toBe('pending');
    h.engine(SMALL).calls[0]?.token('late');
    h.engine(SMALL).calls[0]?.finish();
    expect(textOf(await pending)).toBe('late');
    expect(h.starts).toEqual([SMALL]);
    // The model answered: no cooldown, and `current` says that it serves.
    expect(h.control.current.get().degraded).toBe(false);
  });

  it('a with() child with its own localStallMs stalls at its own limit, and the parent keeps its limit', async () => {
    const h = rig({ localStallMs: 5_000 }, { cached: [BIG] });
    const child = h.control.with({ localStallMs: 2_000 });
    const fromChild = child.model.doGenerate(call());
    await h.clock.advance(1_999);
    expect(h.stalls).toEqual([]);
    await h.clock.advance(1);
    expect(h.stalls).toEqual([{ id: BIG, phase: 'first-token', silentMs: 2_000 }]);
    expect(textOf(await fromChild)).toBe('answer from claude-sonnet-5-5');
  });
});

describe('minLocalTokensPerSecond of the configuration reaches a local call', () => {
  it('absent: the floor is 1 token per second. 0.9 marks the model slow, and 1 does not', async () => {
    expect(DEFAULT_MIN_LOCAL_TOKENS_PER_SECOND).toBe(1);

    const below = rig({}, { cached: [BIG] });
    const moved = below.model.doGenerate(call());
    await settle();
    await writeWindow(below.clock, below.engine(BIG), 9, 1_100);
    expect(below.slows).toEqual([{ id: BIG, tokensPerSecond: 0.9 }]);
    expect(below.control.slow.get()).toEqual([{ id: BIG, tokensPerSecond: 0.9 }]);
    expect(textOf(await moved)).toBe('answer from claude-sonnet-5-5');

    const at = rig({}, { cached: [BIG] });
    const kept = at.model.doGenerate(call());
    await settle();
    await writeWindow(at.clock, at.engine(BIG), 10, 999);
    expect(at.slows).toEqual([]);
    expect(at.control.slow.get()).toEqual([]);
    at.engine(BIG).calls[0]?.finish();
    expect(textOf(await kept)).toBe('abcd'.repeat(11));
  });

  it('2: a model at 1.5 tokens per second is slow, which it is not at the default', async () => {
    const strict = rig({ minLocalTokensPerSecond: 2 }, { cached: [BIG] });
    const moved = strict.model.doGenerate(call());
    await settle();
    await writeWindow(strict.clock, strict.engine(BIG), 15, 600);
    expect(strict.slows).toEqual([{ id: BIG, tokensPerSecond: 1.5 }]);
    expect(strict.control.slow.get()).toEqual([{ id: BIG, tokensPerSecond: 1.5 }]);
    expect(textOf(await moved)).toBe('answer from claude-sonnet-5-5');

    const byDefault = rig({}, { cached: [BIG] });
    void byDefault.model.doGenerate(call());
    await settle();
    await writeWindow(byDefault.clock, byDefault.engine(BIG), 15, 600);
    expect(byDefault.slows).toEqual([]);
    expect(byDefault.control.slow.get()).toEqual([]);
  });

  it('0: no speed is slow. The model keeps the call and its place', async () => {
    const h = rig({ minLocalTokensPerSecond: 0 }, { cached: [BIG] });
    const before = idsOf(h.control);
    const pending = h.model.doGenerate(call());
    await settle();
    await writeWindow(h.clock, h.engine(BIG), 1, 9_000);
    expect(h.slows).toEqual([]);
    expect(h.control.slow.get()).toEqual([]);
    expect(await stateOf(pending)).toBe('pending');
    h.engine(BIG).calls[0]?.finish();
    expect(textOf(await pending)).toBe('abcdabcd');
    expect(h.starts).toEqual([BIG]);
    expect(h.control.current.get().id).toBe(BIG);
    expect(idsOf(h.control)).toEqual(before);
  });
});

describe('control after call-slow', () => {
  it('lists the model with its measured speed, tells the subscribers, and moves current to the next model', async () => {
    const h = rig({}, { cached: [BIG, MID] });
    const before = idsOf(h.control);
    expect(before.slice(0, 3)).toEqual([BIG, MID, CLOUD]);
    expect(h.control.slow.get()).toEqual([]);
    const slowSeen: (readonly ControlSlowModel[])[] = [];
    const currentSeen: ControlCurrent[] = [];
    h.control.slow.subscribe((list) => slowSeen.push(list));
    h.control.current.subscribe((c) => currentSeen.push(c));

    const pending = h.model.doGenerate(call());
    await settle();
    await writeWindow(h.clock, h.engine(BIG), 1, 9_000);

    expect(h.slows).toEqual([{ id: BIG, tokensPerSecond: 0.1 }]);
    expect(h.control.slow.get()).toEqual([{ id: BIG, tokensPerSecond: 0.1 }]);
    expect(slowSeen).toEqual([[{ id: BIG, tokensPerSecond: 0.1 }]]);
    const onMid: ControlCurrent = { id: MID, provider: 'webllm', local: true, degraded: false, belowFloor: false };
    expect(h.control.current.get()).toEqual(onMid);
    expect(currentSeen).toEqual([onMid]);
    // The slow model is the last candidate. The others keep their order.
    expect(idsOf(h.control)).toEqual([...before.filter((id) => id !== BIG), BIG]);
    // Slow is not broken: the model can still serve.
    expect(h.control.candidates.get().at(-1)).toEqual({ id: BIG, score: 0.79, available: true });

    // The call itself moved to the same model.
    expect(h.starts).toEqual([BIG, MID]);
    h.engine(MID).calls[0]?.token('from mid');
    h.engine(MID).calls[0]?.finish();
    expect(textOf(await pending)).toBe('from mid');

    // The next call starts on the model that `current` names.
    const next = h.model.doGenerate(call());
    await settle();
    expect(h.callsTo(BIG)).toBe(1);
    expect(h.callsTo(MID)).toBe(2);
    h.engine(MID).calls[1]?.token('again');
    h.engine(MID).calls[1]?.finish();
    expect(textOf(await next)).toBe('again');
  });

  it('a move that a slow mark causes is no upgrade', async () => {
    const h = rig({}, { cached: [BIG, MID] });
    void h.model.doGenerate(call());
    await settle();
    await writeWindow(h.clock, h.engine(BIG), 1, 9_000);
    expect(h.control.current.get().id).toBe(MID);
    expect(h.upgrades).toEqual([]);
  });

  it('a stream keeps its slow model, and current moves all the same', async () => {
    const h = rig({}, { cached: [BIG, MID] });
    const pending = h.model.doStream(call());
    await settle();
    h.engine(BIG).calls[0]?.token('abcd');
    const { stream } = await pending;
    const parts = readAll(stream);
    await h.clock.advance(9 * SECOND);
    h.engine(BIG).calls[0]?.token('abcd');
    await h.clock.advance(SECOND);

    expect(h.slows).toEqual([{ id: BIG, tokensPerSecond: 0.1 }]);
    expect(h.control.slow.get()).toEqual([{ id: BIG, tokensPerSecond: 0.1 }]);
    expect(h.control.current.get().id).toBe(MID);
    expect(h.upgrades).toEqual([]);
    // The stream did not move: no second attempt, and the rest of the answer is the slow model's.
    expect(h.starts).toEqual([BIG]);
    h.engine(BIG).calls[0]?.token('abcd');
    h.engine(BIG).calls[0]?.finish();
    const text = (await parts).map((p) => (p.type === 'text-delta' ? p.delta : '')).join('');
    expect(text).toBe('abcdabcdabcd');
    expect(h.callsTo(MID)).toBe(0);
  });

  it('a slow local model ranks after an unmarked local model and after the cloud', async () => {
    const h = rig({}, { cached: [BIG, MID] });
    const before = idsOf(h.control);
    void h.model.doGenerate(call());
    await settle();
    await writeWindow(h.clock, h.engine(BIG), 1, 9_000);
    const afterOne = idsOf(h.control);
    expect(afterOne.indexOf(BIG)).toBeGreaterThan(afterOne.indexOf(MID));
    expect(afterOne.indexOf(BIG)).toBeGreaterThan(afterOne.indexOf(CLOUD));
    expect(afterOne.indexOf(BIG)).toBe(afterOne.length - 1);

    // The same call is now on the second local model, which is slow too.
    await writeWindow(h.clock, h.engine(MID), 2, 4_000);
    expect(h.slows).toEqual([
      { id: BIG, tokensPerSecond: 0.1 },
      { id: MID, tokensPerSecond: 0.2 },
    ]);
    expect(h.control.slow.get()).toEqual([
      { id: BIG, tokensPerSecond: 0.1 },
      { id: MID, tokensPerSecond: 0.2 },
    ]);
    // Both slow models are behind every other model, in their own order.
    expect(idsOf(h.control)).toEqual([...before.filter((id) => id !== BIG && id !== MID), BIG, MID]);
    expect(h.control.current.get()).toEqual({
      id: CLOUD,
      provider: 'anthropic',
      local: false,
      degraded: false,
      belowFloor: false,
    });
    expect(h.upgrades).toEqual([]);

    // The next call goes to the cloud first: no engine is asked.
    const next = await h.model.doGenerate(call());
    expect(textOf(next)).toBe('answer from claude-sonnet-5-5');
    expect(h.callsTo(BIG)).toBe(1);
    expect(h.callsTo(MID)).toBe(1);
  });

  it('a slow model that is alone keeps the call, stays current, and serves the next call', async () => {
    const h = rig({}, { cached: [SMALL], cloud: false, device: tight });
    const alone: ControlCurrent = { id: SMALL, provider: 'webllm', local: true, degraded: false, belowFloor: true };
    expect(h.control.current.get()).toEqual(alone);
    const currentSeen: ControlCurrent[] = [];
    h.control.current.subscribe((c) => currentSeen.push(c));

    const pending = h.model.doGenerate(call());
    await settle();
    await writeWindow(h.clock, h.engine(SMALL), 1, 9_000);
    expect(h.slows).toEqual([{ id: SMALL, tokensPerSecond: 0.1 }]);
    expect(h.control.slow.get()).toEqual([{ id: SMALL, tokensPerSecond: 0.1 }]);
    expect(await stateOf(pending)).toBe('pending');
    h.engine(SMALL).calls[0]?.finish();
    expect(textOf(await pending)).toBe('abcdabcd');

    expect(h.control.current.get()).toEqual(alone);
    expect(currentSeen).toEqual([]);
    expect(h.upgrades).toEqual([]);
    expect(h.control.candidates.get().find((c) => c.id === SMALL)?.available).toBe(true);

    const next = h.model.doGenerate(call());
    await settle();
    expect(h.callsTo(SMALL)).toBe(2);
    h.engine(SMALL).calls[1]?.token('still here');
    h.engine(SMALL).calls[1]?.finish();
    expect(textOf(await next)).toBe('still here');
    expect(h.starts).toEqual([SMALL, SMALL]);
  });

  it('the error of the slow attempt names the model, the speed and the floor of the configuration', async () => {
    const h = rig({ minLocalTokensPerSecond: 2 }, { cached: [BIG] });
    const errors: unknown[] = [];
    h.control.on('attempt', (e) => {
      if (!e.ok) errors.push(e.error);
    });
    void h.model.doGenerate(call());
    await settle();
    await writeWindow(h.clock, h.engine(BIG), 15, 600);
    const failure = errors[0];
    expect(failure).toBeInstanceOf(LocalCallSlowError);
    expect(failure instanceof LocalCallSlowError && [failure.model, failure.tokensPerSecond, failure.floor]).toEqual([
      BIG,
      1.5,
      2,
    ]);
  });
});

describe('the upgrade event', () => {
  it('fires when a prepared local model becomes current', async () => {
    const endpoint = anthropicEndpoint();
    const r = createRouter(
      { providers: { anthropic: { apiKey: 'sk-test', fetch: endpoint.fetch }, local: [webllm] } },
      {
        availability: { device: roomy, cachedModels: new Set<ModelId>() },
        loadEngine: async () => {},
        internals: { clock: createFakeClock(SECOND) },
      },
    );
    expect(r.control.current.get().id).toBe(CLOUD);
    const upgrades: UpgradeEvent[] = [];
    const currentSeen: ControlCurrent[] = [];
    r.control.on('upgrade', (e) => upgrades.push(e));
    r.control.current.subscribe((c) => currentSeen.push(c));
    const upgraded = untilEvent(r.control, 'upgrade');
    r.control.warm();
    const { from, to } = await upgraded;
    expect(from).toBe(CLOUD);
    expect(to.startsWith('webllm/')).toBe(true);
    const onLocal: ControlCurrent = { id: to, provider: 'webllm', local: true, degraded: false, belowFloor: false };
    expect(r.control.current.get()).toEqual(onLocal);
    await settle();
    expect(upgrades).toEqual([{ from: CLOUD, to }]);
    // One change of `current`, to a model that serves now.
    expect(currentSeen).toEqual([onLocal]);
  });

  it('the loader of createRouter() prepares the target on its own engine: one generation of one token, then the upgrade', async () => {
    const h = rig({}, { cached: [], prep: 'default', generateOn: 'provider' });
    const prepErrors: unknown[] = [];
    h.control.on('prep-error', (e) => prepErrors.push(e));
    expect(h.control.current.get().id).toBe(CLOUD);
    const statusSeen: ('ready' | 'preparing')[] = [];
    h.control.status.subscribe((s) => statusSeen.push(s));

    h.control.warm();
    await settle();
    // The target is the best WebLLM model that this device loads.
    const target = modelIdOrThrow('webllm/Qwen3.5-9B-q4f16_1-MLC');
    expect(h.built).toEqual([{ suffix: 'Qwen3.5-9B-q4f16_1-MLC', ctx: { hasGPU: true } }]);
    expect(h.engine(target).generates).toHaveLength(1);
    expect(h.engine(target).generates[0]?.options.maxOutputTokens).toBe(1);
    expect(h.control.status.get()).toBe('preparing');
    expect(h.upgrades).toEqual([]);

    h.engine(target).generates[0]?.answer([{ type: 'text', text: 'x' }]);
    await settle();
    expect(prepErrors).toEqual([]);
    expect(h.upgrades).toEqual([{ from: CLOUD, to: target }]);
    expect(h.control.current.get()).toEqual({
      id: target,
      provider: 'webllm',
      local: true,
      degraded: false,
      belowFloor: false,
    });
    expect(statusSeen).toEqual(['preparing', 'ready']);
    expect(h.control.progress.get()).toBeNull();

    // The next call runs on the prepared model.
    const next = h.model.doGenerate(call());
    await settle();
    expect(h.engine(target).generates).toHaveLength(2);
    h.engine(target).generates[1]?.answer([{ type: 'text', text: 'local answer' }]);
    expect(textOf(await next)).toBe('local answer');
  });
});

describe('what the local builder gets from createRouter()', () => {
  // A Worker that does nothing. The router only passes it on.
  const fakeWorker = (): Worker => ({ postMessage: () => {}, terminate: () => {} }) as unknown as Worker;

  it('a call asks for the model by the id without the adapter prefix, with the GPU flag of the device', async () => {
    const h = rig({}, { cached: [BIG] });
    void h.model.doGenerate(call());
    await settle();
    expect(h.built).toEqual([{ suffix: 'Qwen3.5-4B-q4f16_1-MLC', ctx: { hasGPU: true } }]);
  });

  it('localWorkers reaches the builder, for a call and for a preparation', async () => {
    const worker = fakeWorker();
    const h = rig({}, { cached: [BIG], localWorkers: { webllm: worker } });
    void h.model.doGenerate(call());
    await settle();
    expect(h.built).toHaveLength(1);
    expect(h.built[0]?.ctx.workers?.webllm).toBe(worker);

    const prepared = rig({}, { cached: [], prep: 'default', generateOn: 'provider', localWorkers: { webllm: worker } });
    prepared.control.warm();
    await settle();
    expect(prepared.built).toHaveLength(1);
    expect(prepared.built[0]?.ctx.workers?.webllm).toBe(worker);
    // The load goes on. Its budget timer is on the clock of the test, not on the page.
    expect(prepared.clock.pending()).toBe(1);
  });
});

describe('the budget of a preparation runs on the clock of the router', () => {
  it('prep-slow fires when the budget passes on that clock, with the time of that clock', async () => {
    const h = rig({}, { cached: [], prep: { budgetMs: 5_000 }, generateOn: 'provider' });
    const target = modelIdOrThrow('webllm/Qwen3.5-9B-q4f16_1-MLC');
    const slow: PrepSlowEvent[] = [];
    h.control.on('prep-slow', (e) => slow.push(e));
    h.control.warm();
    await h.clock.advance(4_999);
    expect(slow).toEqual([]);
    await h.clock.advance(1);
    expect(slow).toEqual([{ target, elapsedMs: 5_000 }]);
    // The load is not stopped. It ends, and the model is current.
    h.engine(target).generates[0]?.answer([{ type: 'text', text: 'x' }]);
    await settle();
    expect(h.control.current.get().id).toBe(target);
    expect(h.clock.pending()).toBe(0);
  });
});

describe('with() children and the slow marks', () => {
  it('a mark from a call of the parent shows in a child, and moves the current of the child', async () => {
    const h = rig({}, { cached: [BIG, MID] });
    const child = h.control.with({ costPreference: 'free' });
    expect(child.control.current.get().id).toBe(BIG);
    expect(child.control.slow.get()).toEqual([]);
    const childSlowSeen: (readonly ControlSlowModel[])[] = [];
    child.control.slow.subscribe((list) => childSlowSeen.push(list));

    void h.model.doGenerate(call());
    await settle();
    await writeWindow(h.clock, h.engine(BIG), 1, 9_000);

    const marked = [{ id: BIG, tokensPerSecond: 0.1 }];
    expect(h.control.slow.get()).toEqual(marked);
    expect(child.control.slow.get()).toEqual(marked);
    expect(childSlowSeen).toEqual([marked]);
    expect(child.control.current.get().id).toBe(MID);
    expect(idsOf(child.control).at(-1)).toBe(BIG);

    // A child made after the mark starts with it.
    const late = h.control.with({});
    expect(late.control.slow.get()).toEqual(marked);
    expect(late.control.current.get().id).toBe(MID);
    expect(idsOf(late.control).at(-1)).toBe(BIG);

    // The call of the parent moved to the unmarked model, and ends there.
    h.engine(MID).calls[0]?.finish();
    await settle();
    // The next call of the child starts on the unmarked model.
    void child.model.doGenerate(call());
    await settle();
    expect(h.callsTo(BIG)).toBe(1);
    expect(h.callsTo(MID)).toBe(2);
  });

  it('a mark from a call of a child shows in the parent', async () => {
    const h = rig({}, { cached: [BIG, MID] });
    const child = h.control.with({ minLocalTokensPerSecond: 2 });
    void child.model.doGenerate(call());
    await settle();
    await writeWindow(h.clock, h.engine(BIG), 15, 600);
    const marked = [{ id: BIG, tokensPerSecond: 1.5 }];
    expect(child.control.slow.get()).toEqual(marked);
    expect(h.control.slow.get()).toEqual(marked);
    expect(h.control.current.get().id).toBe(MID);
    expect(h.upgrades).toEqual([]);
  });

  it('a child with the floor at 0 marks nothing, and still ranks by the marks of the parent', async () => {
    const h = rig({}, { cached: [BIG, MID] });
    const child = h.control.with({ minLocalTokensPerSecond: 0 });

    const fromChild = child.model.doGenerate(call());
    await settle();
    await writeWindow(h.clock, h.engine(BIG), 1, 9_000);
    expect(h.slows).toEqual([]);
    expect(h.control.slow.get()).toEqual([]);
    expect(child.control.current.get().id).toBe(BIG);
    h.engine(BIG).calls[0]?.finish();
    expect(textOf(await fromChild)).toBe('abcdabcd');

    // The same speed on a call of the parent marks the model for both.
    void h.model.doGenerate(call());
    await settle();
    await writeWindow(h.clock, h.engine(BIG), 1, 9_000, 1);
    expect(child.control.slow.get()).toEqual([{ id: BIG, tokensPerSecond: 0.1 }]);
    expect(child.control.current.get().id).toBe(MID);
  });
});
