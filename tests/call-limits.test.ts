import { describe, expect, it } from 'bun:test';
import type {
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4GenerateResult,
  LanguageModelV4StreamPart,
} from '@ai-sdk/provider';
import * as publicApi from '../src';
import { createTransformersJsAdapter } from '../src/adapters/transformers-js';
import { createWebllmAdapter } from '../src/adapters/webllm';
import type { AvailabilitySnapshot } from '../src/availability';
import { resolveConfig } from '../src/config';
import {
  FailedFinishError,
  InvalidProviderConfigError,
  LocalCallSlowError,
  LocalCallStalledError,
  LocalEngineHeldError,
  RouterError,
} from '../src/errors';
import { createEvents, type EventMap } from '../src/events';
import { createHealth, createSlowMarks, type Health, type SlowMarks } from '../src/health';
import { moveOf, slowLast } from '../src/pipeline/ranking';
import { warmUpLoader } from '../src/prep-trigger';
import type { Registry, RegistryEntry } from '../src/registry';
import {
  createRouter,
  estimateTokens,
  LOCAL_SPEED_MIN_TOKENS,
  type RouterConfig,
  type RouterDeps,
  routerFailure,
} from '../src/router';
import { resultOfParts } from '../src/streaming';
import type { ModelId } from '../src/types/branded';
import { createFakeClock, type FakeClock, settle } from './helpers/fake-clock';
import { createFakeEngine, type FakeEngine } from './helpers/fake-engine';
import { entry } from './helpers/registry-entry';

/** A WebLLM entry that is in the cache, so it ranks before the cloud. */
const LOCAL = entry('webllm/local-a', { provider: 'webllm', local: true, quality: 0.6, costTier: 'free' });
const CLOUD = entry('anthropic/cloud-a', { quality: 0.9 });

const AVAILABILITY: AvailabilitySnapshot = {
  device: { hasGPU: true, gpuMaxBuffer: 8_000_000_000, memoryGB: 16 },
  cachedModels: new Set([LOCAL.id]),
};

const registryOf = (entries: readonly RegistryEntry[]): Registry => {
  const byId = new Map(entries.map((e) => [e.id, e]));
  const byProvider = new Map<RegistryEntry['provider'], RegistryEntry[]>();
  for (const e of entries) byProvider.set(e.provider, [...(byProvider.get(e.provider) ?? []), e]);
  return { byId, byProvider };
};

const cloudResult = (text: string): LanguageModelV4GenerateResult => ({
  content: [{ type: 'text', text }],
  finishReason: { unified: 'stop', raw: undefined },
  usage: {
    inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: 1, text: 1, reasoning: undefined },
  },
  warnings: [],
});

/** A cloud model that answers at once, and counts its calls. */
const cloudModel = (): { model: LanguageModelV4; calls: () => number } => {
  let calls = 0;
  const model: LanguageModelV4 = {
    specificationVersion: 'v4',
    provider: 'fake-cloud',
    modelId: 'cloud',
    supportedUrls: {},
    doGenerate: async () => {
      calls++;
      return cloudResult('from the cloud');
    },
    doStream: async () => {
      calls++;
      return {
        stream: new ReadableStream<LanguageModelV4StreamPart>({
          start(c) {
            c.enqueue({ type: 'text-delta', id: 'c', delta: 'from the cloud' });
            c.enqueue({
              type: 'finish',
              finishReason: { unified: 'stop', raw: undefined },
              usage: cloudResult('').usage,
            });
            c.close();
          },
        }),
      };
    },
  };
  return { model, calls: () => calls };
};

interface Harness {
  readonly router: LanguageModelV4;
  /** What the router was made from, for a direct call of a router function. */
  readonly deps: RouterDeps;
  readonly clock: FakeClock;
  readonly engine: FakeEngine;
  readonly cloud: { calls: () => number };
  readonly health: Health;
  readonly slow: SlowMarks;
  /** The names of the events the router emitted, in order. */
  readonly order: (keyof EventMap)[];
  readonly starts: EventMap['attempt-start'][];
  readonly attempts: EventMap['attempt'][];
  readonly aborts: EventMap['attempt-aborted'][];
  readonly stalls: EventMap['call-stalled'][];
  readonly slows: EventMap['call-slow'][];
}

const harness = (
  opts: {
    withCloud?: boolean;
    engine?: FakeEngine;
    config?: Partial<RouterConfig>;
    local?: RegistryEntry;
    /** The model the router gets for the local entry. Default: the model of the fake engine. */
    localModel?: LanguageModelV4;
    /** The model the router gets for the cloud entry. Default: one that answers at once. */
    cloudModel?: LanguageModelV4;
    slow?: SlowMarks;
    availability?: AvailabilitySnapshot;
    /** More models, after the local one in the registry. */
    more?: readonly { readonly entry: RegistryEntry; readonly model: LanguageModelV4 }[];
  } = {},
): Harness => {
  const clock = createFakeClock(1_000);
  const engine = opts.engine ?? createFakeEngine();
  const cloud = cloudModel();
  const local = opts.local ?? LOCAL;
  const more = opts.more ?? [];
  const entries = [local, ...more.map((m) => m.entry), ...(opts.withCloud === false ? [] : [CLOUD])];
  const models = new Map<ModelId, LanguageModelV4>([
    [local.id, opts.localModel ?? engine.model],
    [CLOUD.id, opts.cloudModel ?? cloud.model],
    ...more.map((m): [ModelId, LanguageModelV4] => [m.entry.id, m.model]),
  ]);
  const events = createEvents();
  const order: (keyof EventMap)[] = [];
  const starts: EventMap['attempt-start'][] = [];
  const attempts: EventMap['attempt'][] = [];
  const aborts: EventMap['attempt-aborted'][] = [];
  const stalls: EventMap['call-stalled'][] = [];
  const slows: EventMap['call-slow'][] = [];
  const record = <E extends keyof EventMap>(event: E, into: EventMap[E][]): void => {
    events.on(event, (payload) => {
      order.push(event);
      into.push(payload);
    });
  };
  record('attempt-start', starts);
  record('attempt', attempts);
  record('attempt-aborted', aborts);
  record('call-stalled', stalls);
  record('call-slow', slows);
  const health = createHealth();
  const slow = opts.slow ?? createSlowMarks();
  const deps: RouterDeps = {
    registry: registryOf(entries),
    health,
    slow,
    config: { privacy: 'any', costCeiling: 'high', minLocalQuality: 0, ...opts.config },
    availability: opts.availability ?? AVAILABILITY,
    events,
    now: clock.now,
    setTimer: clock.setTimer,
    resolveModel: (e) => {
      const model = models.get(e.id);
      if (model === undefined) throw new Error(`test setup: no model for ${e.id}`);
      return model;
    },
  };
  const router = createRouter(deps);
  return {
    router,
    deps,
    clock,
    engine,
    cloud,
    health,
    slow,
    order,
    starts,
    attempts,
    aborts,
    stalls,
    slows,
  };
};

const call = (abortSignal?: AbortSignal): LanguageModelV4CallOptions => ({
  prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
  ...(abortSignal !== undefined && { abortSignal }),
});

/** What a promise settled with, or `'pending'`. Never waits for it. */
type Settled = 'pending' | { ok: unknown } | { err: unknown };
const stateOf = async (p: PromiseLike<unknown>): Promise<Settled> => {
  let state: Settled = 'pending';
  Promise.resolve(p).then(
    (ok) => {
      state = { ok };
    },
    (err: unknown) => {
      state = { err };
    },
  );
  await settle();
  return state;
};

const readAll = async (stream: ReadableStream<LanguageModelV4StreamPart>): Promise<LanguageModelV4StreamPart[]> => {
  const reader = stream.getReader();
  const parts: LanguageModelV4StreamPart[] = [];
  for (;;) {
    const next = await reader.read();
    if (next.done) return parts;
    parts.push(next.value);
  }
};

class StopPressed extends Error {}

describe('step A: an attempt is visible when it starts, and an abort always wins', () => {
  it('emits attempt-start with the model id before the engine settles', async () => {
    const h = harness();
    const pending = h.router.doGenerate(call());
    await settle();
    expect(h.engine.calls).toHaveLength(1);
    expect(h.order).toEqual(['attempt-start']);
    expect(h.starts).toEqual([{ id: LOCAL.id }]);
    expect(await stateOf(pending)).toBe('pending');
    h.engine.calls[0]?.token('hello');
    h.engine.calls[0]?.finish();
    const result = await pending;
    expect(result.content).toEqual([{ type: 'text', text: 'hello' }]);
    expect(h.order).toEqual(['attempt-start', 'attempt']);
  });

  it('emits attempt-start for every candidate of a stream, the cloud included', async () => {
    const h = harness();
    const pending = h.router.doStream(call());
    await settle();
    h.engine.calls[0]?.fail(new Error('engine broke'));
    const { stream } = await pending;
    await readAll(stream);
    expect(h.starts).toEqual([{ id: LOCAL.id }, { id: CLOUD.id }]);
  });

  it('doGenerate: a caller abort during a generation that never settles rejects at once, and no other candidate is tried', async () => {
    const h = harness();
    const stop = new AbortController();
    const pending = h.router.doGenerate(call(stop.signal));
    await settle();
    expect(h.engine.calls).toHaveLength(1);
    const reason = new StopPressed('stop');
    stop.abort(reason);
    expect(await stateOf(pending)).toEqual({ err: reason });
    expect(h.cloud.calls()).toBe(0);
    // The abort closes the attempt with its own event, and with no `attempt` event.
    expect(h.order).toEqual(['attempt-start', 'attempt-aborted']);
    expect(h.aborts).toEqual([{ id: LOCAL.id, reason }]);
    expect(h.attempts).toEqual([]);
    expect(h.health.isHealthy(LOCAL.id, h.clock.now())).toBe(true);
    expect(h.clock.pending()).toBe(0);
  });

  it('doStream: a caller abort before the first token rejects at once, and no other candidate is tried', async () => {
    const h = harness();
    const stop = new AbortController();
    const pending = h.router.doStream(call(stop.signal));
    await settle();
    const reason = new StopPressed('stop');
    stop.abort(reason);
    expect(await stateOf(pending)).toEqual({ err: reason });
    expect(h.cloud.calls()).toBe(0);
    expect(h.order).toEqual(['attempt-start', 'attempt-aborted']);
    expect(h.aborts).toEqual([{ id: LOCAL.id, reason }]);
  });

  it('doStream: a caller abort after the first token ends the stream at once with the abort reason', async () => {
    const h = harness();
    const stop = new AbortController();
    const pending = h.router.doStream(call(stop.signal));
    await settle();
    h.engine.calls[0]?.token('a');
    const { stream } = await pending;
    const reader = stream.getReader();
    expect((await reader.read()).value).toEqual({ type: 'text-delta', id: 't', delta: 'a' });
    const next = reader.read();
    const reason = new StopPressed('stop');
    stop.abort(reason);
    expect(await stateOf(next)).toEqual({ err: reason });
    expect(h.cloud.calls()).toBe(0);
  });

  it('a caller abort during a load that never ends rejects at once', async () => {
    const h = harness({ engine: createFakeEngine({ loaded: false }) });
    const stop = new AbortController();
    const pending = h.router.doGenerate(call(stop.signal));
    await settle();
    expect(h.engine.loads()).toBe(1);
    const reason = new StopPressed('stop');
    stop.abort(reason);
    expect(await stateOf(pending)).toEqual({ err: reason });
  });

  it('a caller abort while the call waits in the queue rejects at once', async () => {
    const h = harness();
    const first = h.router.doStream(call());
    await settle();
    const stop = new AbortController();
    const second = h.router.doGenerate(call(stop.signal));
    await settle();
    expect(h.engine.calls).toHaveLength(1);
    const reason = new StopPressed('stop');
    stop.abort(reason);
    expect(await stateOf(second)).toEqual({ err: reason });
    expect(await stateOf(first)).toBe('pending');
  });
});

describe('step A: doGenerate on a local engine runs on the stream of the engine', () => {
  const usage = cloudResult('').usage;

  it('gives the caller one result at the end, built from the parts', async () => {
    const h = harness();
    const pending = h.router.doGenerate(call());
    await settle();
    const c = h.engine.calls[0];
    c?.part({ type: 'stream-start', warnings: [{ type: 'other', message: 'w' }] });
    c?.part({ type: 'text-start', id: 't' });
    c?.token('Hel');
    c?.token('lo');
    expect(await stateOf(pending)).toBe('pending');
    c?.part({ type: 'text-end', id: 't' });
    c?.finish();
    const result = await pending;
    expect(result.content).toEqual([{ type: 'text', text: 'Hello' }]);
    expect(result.finishReason).toEqual({ unified: 'stop', raw: 'stop' });
    expect(result.warnings).toEqual([{ type: 'other', message: 'w' }]);
    expect(h.attempts).toEqual([{ id: LOCAL.id, ok: true }]);
    expect(h.cloud.calls()).toBe(0);
  });

  it('a stream that fails after its first token is a failed attempt, and the next candidate answers', async () => {
    const h = harness();
    const pending = h.router.doGenerate(call());
    await settle();
    h.engine.calls[0]?.token('partial');
    const broke = new Error('engine broke');
    h.engine.calls[0]?.fail(broke);
    const result = await pending;
    expect(result.content).toEqual([{ type: 'text', text: 'from the cloud' }]);
    expect(h.attempts).toEqual([
      { id: LOCAL.id, ok: false, error: broke },
      { id: CLOUD.id, ok: true },
    ]);
  });

  it('a failed finish after tokens is a failed attempt that carries the dropped result', async () => {
    const h = harness({ withCloud: false });
    const pending = h.router.doGenerate(call());
    await settle();
    h.engine.calls[0]?.token('partial');
    h.engine.calls[0]?.part({ type: 'finish', finishReason: { unified: 'error', raw: 'boom' }, usage });
    h.engine.calls[0]?.close();
    const state = await stateOf(pending);
    const err = state !== 'pending' && 'err' in state ? state.err : undefined;
    expect(err).toBeInstanceOf(RouterError);
    const cause = err instanceof RouterError ? err.attempts[0]?.error : undefined;
    expect(cause).toBeInstanceOf(FailedFinishError);
    expect(cause instanceof FailedFinishError && cause.result?.content).toEqual([{ type: 'text', text: 'partial' }]);
  });

  it('resultOfParts keeps the order of the blocks and the whole parts, and drops tool input deltas', () => {
    const result = resultOfParts({ request: { body: 'b' }, response: { headers: { a: '1' } } }, [
      { type: 'response-metadata', id: 'r1', modelId: 'm' },
      { type: 'reasoning-start', id: 'r' },
      { type: 'reasoning-delta', id: 'r', delta: 'think' },
      { type: 'reasoning-end', id: 'r' },
      { type: 'text-start', id: 'a' },
      { type: 'text-delta', id: 'a', delta: 'one' },
      { type: 'tool-input-start', id: 'c1', toolName: 'f' },
      { type: 'tool-input-delta', id: 'c1', delta: '{}' },
      { type: 'tool-input-end', id: 'c1' },
      { type: 'tool-call', toolCallId: 'c1', toolName: 'f', input: '{}' },
      { type: 'text-delta', id: 'a', delta: ' two' },
      { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool-calls' }, usage },
    ]);
    expect(result).toEqual({
      content: [
        { type: 'reasoning', text: 'think' },
        { type: 'text', text: 'one two' },
        { type: 'tool-call', toolCallId: 'c1', toolName: 'f', input: '{}' },
      ],
      finishReason: { unified: 'tool-calls', raw: 'tool-calls' },
      usage,
      warnings: [],
      request: { body: 'b' },
      response: { id: 'r1', modelId: 'm', headers: { a: '1' } },
    });
    // The usage of the finish part is passed on as it is, not rebuilt.
    expect(result?.usage).toBe(usage);
  });

  it('resultOfParts gives nothing for a stream with no finish part', () => {
    expect(resultOfParts({}, [{ type: 'text-delta', id: 'a', delta: 'x' }])).toBeUndefined();
  });
});

/** The error a settled promise rejected with, or `undefined`. */
const errOf = (state: Settled): unknown => (state !== 'pending' && 'err' in state ? state.err : undefined);
const okOf = (state: Settled): unknown => (state !== 'pending' && 'ok' in state ? state.ok : undefined);

const CLOUD_ANSWER: LanguageModelV4GenerateResult['content'] = [{ type: 'text', text: 'from the cloud' }];
const MINUTE = 60_000;

describe('step B: the stall limit', () => {
  it('load: a load that never ends fails the attempt after the limit, and the next candidate answers', async () => {
    const h = harness({ engine: createFakeEngine({ loaded: false }) });
    const pending = h.router.doGenerate(call());
    await h.clock.advance(MINUTE - 1);
    expect(await stateOf(pending)).toBe('pending');
    expect(h.stalls).toEqual([]);
    await h.clock.advance(1);
    const result = await pending;
    expect(result.content).toEqual(CLOUD_ANSWER);
    expect(h.stalls).toEqual([{ id: LOCAL.id, phase: 'load', silentMs: MINUTE }]);
    expect(h.order).toEqual(['attempt-start', 'call-stalled', 'attempt', 'attempt-start', 'attempt']);
    const failure = h.attempts[0]?.error;
    expect(failure).toBeInstanceOf(LocalCallStalledError);
    expect(failure instanceof LocalCallStalledError && [failure.model, failure.phase, failure.silentMs]).toEqual([
      LOCAL.id,
      'load',
      MINUTE,
    ]);
    expect(failure instanceof Error && failure.message).toContain("'webllm/local-a' gave no sign of life for 60 s");
    expect(failure instanceof Error && failure.message).toContain('during the load');
    expect(h.health.isHealthy(LOCAL.id, h.clock.now())).toBe(false);
    expect(h.clock.pending()).toBe(0);
  });

  it('first token: a loaded engine that writes nothing fails the attempt after the limit', async () => {
    const h = harness();
    const pending = h.router.doStream(call());
    await h.clock.advance(MINUTE);
    const { stream } = await pending;
    const parts = await readAll(stream);
    expect(parts[0]).toEqual({ type: 'text-delta', id: 'c', delta: 'from the cloud' });
    expect(h.stalls).toEqual([{ id: LOCAL.id, phase: 'first-token', silentMs: MINUTE }]);
    expect(h.attempts[0]?.error).toBeInstanceOf(LocalCallStalledError);
  });

  it('queue: a call that waits behind a silent engine fails after the limit, and the next candidate answers', async () => {
    const h = harness();
    // A call that is not the router's, as a preparation makes one. It never ends.
    void h.engine.model.doStream(call());
    await settle();
    const pending = h.router.doGenerate(call());
    await h.clock.advance(MINUTE);
    const result = await pending;
    expect(result.content).toEqual(CLOUD_ANSWER);
    expect(h.stalls).toEqual([{ id: LOCAL.id, phase: 'queue', silentMs: MINUTE }]);
    expect(h.engine.calls).toHaveLength(1);
  });

  it('a load that reports progress every 30 s for 5 minutes does not trip a 60 s limit', async () => {
    const h = harness({ engine: createFakeEngine({ loaded: false }) });
    const pending = h.router.doGenerate(call());
    await settle();
    for (let i = 1; i <= 10; i++) {
      await h.clock.advance(30_000);
      h.engine.progress(i / 11);
    }
    expect(h.stalls).toEqual([]);
    expect(await stateOf(pending)).toBe('pending');
    h.engine.finishLoad();
    await h.clock.advance(30_000);
    h.engine.calls[0]?.token('local answer');
    h.engine.calls[0]?.finish();
    const result = await pending;
    expect(result.content).toEqual([{ type: 'text', text: 'local answer' }]);
    expect(h.cloud.calls()).toBe(0);
  });

  it('a call that waits behind a long load that reports progress does not stall', async () => {
    const h = harness({ engine: createFakeEngine({ loaded: false }) });
    // The holder of the turn is a preparation: a call that is not the router's.
    void h.engine.model.doStream(call());
    await settle();
    const pending = h.router.doGenerate(call());
    for (let i = 1; i <= 6; i++) {
      await h.clock.advance(30_000);
      h.engine.progress(i / 7);
    }
    expect(h.stalls).toEqual([]);
    expect(await stateOf(pending)).toBe('pending');
    expect(h.cloud.calls()).toBe(0);
  });

  it('a stall of the timer is not an abort: an engine that answers the abort with an AbortError still fails over', async () => {
    const h = harness();
    const pending = h.router.doGenerate(call());
    await settle();
    const first = h.engine.calls[0];
    first?.options.abortSignal?.addEventListener('abort', () => {
      first.fail(new DOMException('interrupted', 'AbortError'));
    });
    await h.clock.advance(MINUTE);
    const result = await pending;
    expect(result.content).toEqual(CLOUD_ANSWER);
    expect(h.attempts[0]?.error).toBeInstanceOf(LocalCallStalledError);
    expect(new LocalCallStalledError('m', 'load', 1).name).toBe('LocalCallStalledError');
  });

  it('doGenerate: a stall after the first token is a failed attempt, because nothing reached the caller', async () => {
    // The speed floor is off: it would leave this attempt first, 10 seconds after the token.
    const h = harness({ config: { minLocalTokensPerSecond: 0 } });
    const pending = h.router.doGenerate(call());
    await settle();
    h.engine.calls[0]?.token('a');
    await h.clock.advance(MINUTE);
    const result = await pending;
    expect(result.content).toEqual(CLOUD_ANSWER);
    expect(h.stalls).toEqual([{ id: LOCAL.id, phase: 'generation', silentMs: MINUTE }]);
  });

  it('tokens that keep coming for longer than the limit trip nothing', async () => {
    // One token every 5 seconds is below the default speed floor, which is not the subject here.
    const h = harness({ config: { minLocalTokensPerSecond: 0 } });
    const pending = h.router.doGenerate(call());
    await settle();
    for (let i = 0; i < 30; i++) {
      h.engine.calls[0]?.token('x');
      await h.clock.advance(5_000);
    }
    h.engine.calls[0]?.finish();
    const result = await pending;
    expect(result.content).toEqual([{ type: 'text', text: 'x'.repeat(30) }]);
    expect(h.stalls).toEqual([]);
  });

  it('a consumer that stops reading a finished stream for longer than the limit trips nothing', async () => {
    const h = harness();
    const pending = h.router.doStream(call());
    await settle();
    h.engine.calls[0]?.token('a');
    h.engine.calls[0]?.token('b');
    h.engine.calls[0]?.finish();
    const { stream } = await pending;
    await h.clock.advance(5 * MINUTE);
    const parts = await readAll(stream);
    expect(parts.map((p) => p.type)).toEqual(['text-delta', 'text-delta', 'finish']);
    expect(h.stalls).toEqual([]);
    expect(h.clock.pending()).toBe(0);
  });

  it('localStallMs sets the limit, and 0 turns it off', async () => {
    const short = harness({ config: { localStallMs: 5_000 } });
    const first = short.router.doGenerate(call());
    await short.clock.advance(5_000);
    expect((await first).content).toEqual(CLOUD_ANSWER);
    expect(short.stalls).toEqual([{ id: LOCAL.id, phase: 'first-token', silentMs: 5_000 }]);

    const off = harness({ config: { localStallMs: 0 } });
    const second = off.router.doGenerate(call());
    await off.clock.advance(60 * MINUTE);
    expect(await stateOf(second)).toBe('pending');
    expect(off.stalls).toEqual([]);
  });

  it('a cloud model has no stall limit', async () => {
    const h = harness();
    const never: LanguageModelV4 = {
      specificationVersion: 'v4',
      provider: 'fake-cloud',
      modelId: 'never',
      supportedUrls: {},
      doGenerate: () => new Promise(() => undefined),
      doStream: () => new Promise(() => undefined),
    };
    const router = createRouter({
      registry: registryOf([CLOUD]),
      health: createHealth(),
      config: { privacy: 'any', costCeiling: 'high' },
      now: h.clock.now,
      setTimer: h.clock.setTimer,
      resolveModel: () => never,
    });
    const pending = router.doGenerate(call());
    await h.clock.advance(60 * MINUTE);
    expect(await stateOf(pending)).toBe('pending');
    expect(h.clock.pending()).toBe(0);
  });
});

describe('step B: the engine of an abandoned call', () => {
  const GPU_CTX = { hasGPU: true };

  /** The WebLLM adapter around a fake provider model, with its own queue and state. */
  const adapted = (loaded = true) => {
    const fake = createFakeEngine({ loaded, generateOn: 'provider' });
    const adapter = createWebllmAdapter(() => fake.inner);
    const model = adapter.createProvider().languageModel('local-a', GPU_CTX);
    const h = harness({ engine: fake, localModel: model });
    return { fake, adapter, model, h };
  };

  /**
   * The answer of a stream call through the router, as content. On WebLLM a
   * `doGenerate` runs on the provider's own `doGenerate`, which shows no token.
   * So a stall after the load shows on a stream call only.
   */
  const streamed = async (h: Harness, signal?: AbortSignal): Promise<LanguageModelV4GenerateResult['content']> => {
    const { stream } = await h.router.doStream(call(signal));
    const text = (await readAll(stream)).map((part) => (part.type === 'text-delta' ? part.delta : '')).join('');
    return [{ type: 'text', text }];
  };

  it('after a stall the model reads as unavailable, and a call on it rejects at once with the stall', async () => {
    const { adapter, model, h } = adapted();
    expect(adapter.canLoadEntry(LOCAL, AVAILABILITY)).toBe(true);
    const pending = streamed(h);
    await h.clock.advance(MINUTE);
    expect(await pending).toEqual(CLOUD_ANSWER);

    expect(adapter.canLoadEntry(LOCAL, AVAILABILITY)).toBe(false);
    expect(adapter.isEntryAvailable(LOCAL, AVAILABILITY)).toBe(false);
    const refused = errOf(await stateOf(model.doStream(call())));
    expect(refused).toBeInstanceOf(LocalEngineHeldError);
    expect(refused).toBeInstanceOf(LocalCallStalledError);
    const held: unknown = refused instanceof LocalEngineHeldError ? refused.stall : undefined;
    expect(held).toBe(h.attempts[0]?.error);
    // The refused call never reached the engine.
    expect(h.engine.calls).toHaveLength(1);
  });

  it('when the abandoned call settles later, its answer reaches no call, and the model reads as available again', async () => {
    const { adapter, h } = adapted();
    const stalled = streamed(h);
    await h.clock.advance(MINUTE);
    expect(await stalled).toEqual(CLOUD_ANSWER);
    expect(adapter.canLoadEntry(LOCAL, AVAILABILITY)).toBe(false);

    // The engine wakes up and writes the answer of the call that was left.
    h.engine.calls[0]?.token('late answer');
    h.engine.calls[0]?.finish();
    await settle();
    // WebLLM clears its interrupt flag with a stream of one token, inside the
    // same turn (`clearedAfterInterrupt`). The engine is held until that ends.
    expect(h.engine.calls).toHaveLength(2);
    expect(h.engine.calls[1]?.options.maxOutputTokens).toBe(1);
    expect(adapter.canLoadEntry(LOCAL, AVAILABILITY)).toBe(false);
    h.engine.calls[1]?.finish();
    await settle();
    expect(adapter.canLoadEntry(LOCAL, AVAILABILITY)).toBe(true);

    // The health cooldown of the stall is over, so the router asks the model again.
    await h.clock.advance(MINUTE);
    const next = streamed(h);
    await settle();
    expect(h.engine.calls).toHaveLength(3);
    expect(await stateOf(next)).toBe('pending');
    h.engine.calls[2]?.token('new answer');
    h.engine.calls[2]?.finish();
    expect(okOf(await stateOf(next))).toEqual([{ type: 'text', text: 'new answer' }]);
  });

  it('a stall during a load leaves the load running, and the call does not reach the engine when the load ends', async () => {
    const { adapter, h } = adapted(false);
    const pending = h.router.doGenerate(call());
    await h.clock.advance(MINUTE);
    expect((await pending).content).toEqual(CLOUD_ANSWER);
    expect(adapter.canLoadEntry(LOCAL, AVAILABILITY)).toBe(false);
    h.engine.finishLoad();
    await settle();
    expect(h.engine.calls).toHaveLength(0);
    expect(adapter.canLoadEntry(LOCAL, AVAILABILITY)).toBe(true);
  });

  it('a call that stalls in the queue marks the engine, and the mark ends with the call that held the turn', async () => {
    const { adapter, model, h } = adapted();
    void model.doStream(call());
    await settle();
    const pending = h.router.doGenerate(call());
    await h.clock.advance(MINUTE);
    expect((await pending).content).toEqual(CLOUD_ANSWER);
    expect(adapter.canLoadEntry(LOCAL, AVAILABILITY)).toBe(false);
    h.engine.calls[0]?.finish();
    await settle();
    expect(adapter.canLoadEntry(LOCAL, AVAILABILITY)).toBe(true);
    expect(h.engine.calls).toHaveLength(1);
  });

  it('a caller abort alone does not mark the engine', async () => {
    const { adapter, h } = adapted();
    const stop = new AbortController();
    const pending = streamed(h, stop.signal);
    await settle();
    stop.abort(new StopPressed('stop'));
    expect(errOf(await stateOf(pending))).toBeInstanceOf(StopPressed);
    expect(adapter.canLoadEntry(LOCAL, AVAILABILITY)).toBe(true);
  });

  it('a call that arrives at a held engine and has another candidate is refused at once, and no health is marked for it', async () => {
    const h = harness();
    await Promise.all([h.router.doGenerate(call()), h.clock.advance(MINUTE)]);
    // The cooldown of the stall itself ends. The engine is still held.
    await h.clock.advance(MINUTE);
    expect(h.health.isHealthy(LOCAL.id, h.clock.now())).toBe(true);
    h.attempts.length = 0;
    expect((await h.router.doGenerate(call())).content).toEqual(CLOUD_ANSWER);
    expect(h.attempts.map((a) => a.id)).toEqual([LOCAL.id, CLOUD.id]);
    expect(h.attempts[0]?.error).toBeInstanceOf(LocalEngineHeldError);
    // The model never ran for this call: a refusal, not a failure.
    expect(h.health.isHealthy(LOCAL.id, h.clock.now())).toBe(true);
    expect(h.engine.calls).toHaveLength(1);
  });

  it('a pinned call that arrives at a held engine waits behind the call that was left, reports, and answers', async () => {
    const h = harness();
    await Promise.all([h.router.doGenerate(call()), h.clock.advance(MINUTE)]);
    h.stalls.length = 0;
    h.attempts.length = 0;
    const pinned = createRouter({ ...h.deps, config: { ...h.deps.config, pin: LOCAL.id } });
    const pending = pinned.doGenerate(call());
    await h.clock.advance(MINUTE);
    expect(await stateOf(pending)).toBe('pending');
    expect(h.stalls).toEqual([{ id: LOCAL.id, phase: 'queue', silentMs: MINUTE }]);
    expect(h.engine.calls).toHaveLength(1);
    // The call that was left ends. The engine is free, and the pinned call runs.
    h.engine.calls[0]?.close();
    await settle();
    expect(h.engine.calls).toHaveLength(2);
    h.engine.calls[1]?.token('pinned');
    h.engine.calls[1]?.finish();
    expect((await pending).content).toEqual([{ type: 'text', text: 'pinned' }]);
    expect(h.attempts).toEqual([{ id: LOCAL.id, ok: true }]);
    expect(h.clock.pending()).toBe(0);
  });

  // This harness asks the adapters of the page, which hold nothing, so the
  // local model is still offered here. In production the adapter does not offer
  // a model of a held engine, so only the pinned case above runs there.
  it('a call whose other candidate is in a cooldown waits at a held engine too', async () => {
    const h = harness();
    await Promise.all([h.router.doGenerate(call()), h.clock.advance(MINUTE)]);
    await h.clock.advance(MINUTE);
    h.attempts.length = 0;
    h.health.mark(CLOUD.id, 'network', h.clock.now());
    const pending = h.router.doGenerate(call());
    await settle();
    expect(await stateOf(pending)).toBe('pending');
    h.engine.calls[0]?.close();
    await settle();
    h.engine.calls[1]?.token('waited');
    h.engine.calls[1]?.finish();
    expect((await pending).content).toEqual([{ type: 'text', text: 'waited' }]);
    expect(h.attempts).toEqual([{ id: LOCAL.id, ok: true }]);
  });

  it('the warm-up call of a preparation is refused at a held engine, and runs once the engine is free', async () => {
    const { model, h } = adapted();
    const stalled = streamed(h);
    await h.clock.advance(MINUTE);
    await stalled;
    const fractions: number[] = [];
    const load = warmUpLoader(() => model);
    const refused = errOf(await stateOf(load(LOCAL.id, new AbortController().signal, (f) => fractions.push(f))));
    expect(refused).toBeInstanceOf(LocalEngineHeldError);
    // Nothing tries the load again by itself. A new start of the preparation does.
    h.engine.calls[0]?.finish();
    await settle();
    h.engine.calls[1]?.finish();
    await settle();
    const again = load(LOCAL.id, new AbortController().signal, (f) => fractions.push(f));
    await settle();
    expect(h.engine.generates).toHaveLength(1);
    h.engine.generates[0]?.answer([{ type: 'text', text: '.' }]);
    await again;
    expect(fractions.at(-1)).toBe(1);
  });

  it('a call that finds no candidate while the engine is held fails with an error that says so', async () => {
    const { h } = adapted();
    const pending = streamed(h);
    await h.clock.advance(MINUTE);
    await pending;
    // The pool of the next call is empty when the adapter of the page holds
    // the mark. `routerFailure` builds the error of that call.
    const none = routerFailure(h.deps, call(), []);
    expect(none.reason).toBe('no-eligible-candidates');
    expect(h.attempts[0]?.error).toBe(none.stalled);
    expect(none.stalled).toBeInstanceOf(LocalCallStalledError);
    expect(none.message).toBe(
      "ai-router: no-eligible-candidates (0 attempts); a call on local model 'webllm/local-a' stalled and its engine is still held by a call that has not ended, so the models of that engine are not offered until it ends",
    );
    // With the engine free again, the error has no such ending.
    h.engine.calls[0]?.finish();
    await settle();
    h.engine.calls[1]?.finish();
    await settle();
    expect(routerFailure(h.deps, call(), []).message).toBe('ai-router: no-eligible-candidates (0 attempts)');
  });

  it('transformers.js: after a stall the model reads as unavailable, and as available again when the call ends', async () => {
    const TJS = entry('transformers-js/local-t', {
      provider: 'transformers-js',
      local: true,
      quality: 0.6,
      costTier: 'free',
    });
    const av: AvailabilitySnapshot = { ...AVAILABILITY, cachedModels: new Set([TJS.id]), transformersJs: true };
    const fake = createFakeEngine();
    const adapter = createTransformersJsAdapter(() => fake.inner);
    const model = adapter.createProvider().languageModel('local-t', GPU_CTX);
    const h = harness({ engine: fake, local: TJS, localModel: model, availability: av });
    expect(adapter.canLoadEntry(TJS, av)).toBe(true);

    const pending = h.router.doGenerate(call());
    await h.clock.advance(MINUTE);
    expect((await pending).content).toEqual(CLOUD_ANSWER);
    expect(h.stalls).toEqual([{ id: TJS.id, phase: 'first-token', silentMs: MINUTE }]);
    expect(adapter.canLoadEntry(TJS, av)).toBe(false);
    expect(adapter.isEntryAvailable(TJS, av)).toBe(false);
    expect(errOf(await stateOf(model.doGenerate(call())))).toBeInstanceOf(LocalCallStalledError);
    expect(fake.calls).toHaveLength(1);

    // The engine wakes up. The late answer has no reader, and the engine is free.
    fake.calls[0]?.token('late answer');
    fake.calls[0]?.finish();
    await settle();
    expect(adapter.canLoadEntry(TJS, av)).toBe(true);
    expect(fake.calls).toHaveLength(1);
  });
});

describe('step B: the configuration key and the public names', () => {
  const CLOUD_ONLY = { providers: { anthropic: 'sk-ant-test' } };

  it('localStallMs is kept as written, and the default is one minute', () => {
    expect(resolveConfig({ ...CLOUD_ONLY, localStallMs: 5_000 }).localStallMs).toBe(5_000);
    expect(resolveConfig({ ...CLOUD_ONLY, localStallMs: 0 }).localStallMs).toBe(0);
    expect(resolveConfig(CLOUD_ONLY).localStallMs).toBeUndefined();
    expect(publicApi.DEFAULT_LOCAL_STALL_MS).toBe(60_000);
  });

  it('localStallMs below 0, or not finite, is refused', () => {
    expect(() => resolveConfig({ ...CLOUD_ONLY, localStallMs: -1 })).toThrow(InvalidProviderConfigError);
    expect(() => resolveConfig({ ...CLOUD_ONLY, localStallMs: Number.POSITIVE_INFINITY })).toThrow(
      InvalidProviderConfigError,
    );
  });

  it('a with() child takes the key, and the package exports the error class', () => {
    const { control } = publicApi.aiRouter({ ...CLOUD_ONLY, localStallMs: 5_000 });
    expect(() => control.with({ localStallMs: -5 })).toThrow(InvalidProviderConfigError);
    expect(() => control.with({ localStallMs: 1_000 })).not.toThrow();
    expect(publicApi.LocalCallStalledError).toBe(LocalCallStalledError);
  });
});

describe('step C: the speed floor', () => {
  /** One token of four characters now, then `count` more, one every `everyMs`. */
  const write = async (h: Harness, count: number, everyMs: number, callIndex = 0): Promise<void> => {
    h.engine.calls[callIndex]?.token('abcd');
    for (let i = 0; i < count; i++) {
      await h.clock.advance(everyMs);
      h.engine.calls[callIndex]?.token('abcd');
    }
  };

  it('doGenerate at 0.1 tokens per second with a cloud candidate: after the window the cloud answers', async () => {
    const h = harness();
    const pending = h.router.doGenerate(call());
    await settle();
    await write(h, 1, 9_000);
    expect(await stateOf(pending)).toBe('pending');
    expect(h.slows).toEqual([]);
    await h.clock.advance(1_000);
    const result = await pending;
    expect(result.content).toEqual(CLOUD_ANSWER);
    expect(h.slows).toEqual([{ id: LOCAL.id, tokensPerSecond: 0.1 }]);
    expect(h.slow.speedOf(LOCAL.id)).toBe(0.1);
    const failure = h.attempts[0]?.error;
    expect(failure).toBeInstanceOf(LocalCallSlowError);
    expect(failure instanceof LocalCallSlowError && [failure.model, failure.tokensPerSecond, failure.floor]).toEqual([
      LOCAL.id,
      0.1,
      1,
    ]);
    // Slow is not broken: no cooldown.
    expect(h.health.isHealthy(LOCAL.id, h.clock.now())).toBe(true);
    // The engine was told to stop.
    expect(h.engine.calls[0]?.options.abortSignal?.aborted).toBe(true);
    expect(h.stalls).toEqual([]);
    expect(h.clock.pending()).toBe(0);
  });

  it('doGenerate at 0.1 tokens per second with no other candidate: the call finishes, with the event and the mark', async () => {
    const h = harness({ withCloud: false });
    const pending = h.router.doGenerate(call());
    await settle();
    await write(h, 3, 9_000);
    expect(h.slows).toEqual([{ id: LOCAL.id, tokensPerSecond: 0.1 }]);
    expect(h.slow.speedOf(LOCAL.id)).toBe(0.1);
    expect(await stateOf(pending)).toBe('pending');
    h.engine.calls[0]?.finish();
    const result = await pending;
    expect(result.content).toEqual([{ type: 'text', text: 'abcd'.repeat(4) }]);
    expect(h.attempts).toEqual([{ id: LOCAL.id, ok: true }]);
  });

  it('doStream at 0.1 tokens per second: the stream goes on to its end, with one event and the mark', async () => {
    const h = harness();
    const pending = h.router.doStream(call());
    await settle();
    h.engine.calls[0]?.token('abcd');
    const { stream } = await pending;
    const all = readAll(stream);
    await h.clock.advance(9_000);
    h.engine.calls[0]?.token('abcd');
    await h.clock.advance(9_000);
    h.engine.calls[0]?.token('abcd');
    h.engine.calls[0]?.finish();
    const parts = await all;
    expect(parts.filter((p) => p.type === 'text-delta')).toHaveLength(3);
    expect(h.slows).toEqual([{ id: LOCAL.id, tokensPerSecond: 0.1 }]);
    expect(h.slow.speedOf(LOCAL.id)).toBe(0.1);
    expect(h.cloud.calls()).toBe(0);
  });

  it('a fast answer shorter than the window trips nothing', async () => {
    const h = harness();
    const pending = h.router.doGenerate(call());
    await settle();
    await write(h, 4, 200);
    h.engine.calls[0]?.finish();
    await pending;
    await h.clock.advance(30_000);
    expect(h.slows).toEqual([]);
    expect(h.slow.all().size).toBe(0);
    expect(h.clock.pending()).toBe(0);
  });

  it('a short fast stream that the consumer has not read when the window ends trips nothing', async () => {
    const h = harness();
    const pending = h.router.doStream(call());
    await settle();
    await write(h, 2, 100);
    h.engine.calls[0]?.finish();
    const { stream } = await pending;
    await h.clock.advance(30_000);
    expect(h.slows).toEqual([]);
    expect(await readAll(stream)).toHaveLength(4);
  });

  it('a slow reader of a fast stream does not make the model slow', async () => {
    const h = harness();
    const pending = h.router.doStream(call());
    await settle();
    await write(h, 40, 250);
    const { stream } = await pending;
    const reader = stream.getReader();
    await reader.read();
    await h.clock.advance(30_000);
    expect(h.slows).toEqual([]);
    reader.releaseLock();
  });

  it('a model at the floor is not slow, and one just below it is', async () => {
    const at = harness({ withCloud: false });
    void at.router.doGenerate(call());
    await settle();
    await write(at, 10, 999);
    await at.clock.advance(1_000);
    expect(at.slows).toEqual([]);

    const below = harness({ withCloud: false });
    void below.router.doGenerate(call());
    await settle();
    await write(below, 9, 1_100);
    await below.clock.advance(100);
    expect(below.slows).toEqual([{ id: LOCAL.id, tokensPerSecond: 0.9 }]);
  });

  it('minLocalTokensPerSecond sets the floor, and 0 turns it off', async () => {
    const high = harness({ withCloud: false, config: { minLocalTokensPerSecond: 5 } });
    void high.router.doGenerate(call());
    await settle();
    await write(high, 20, 400);
    await high.clock.advance(2_000);
    expect(high.slows).toEqual([{ id: LOCAL.id, tokensPerSecond: 2 }]);

    const off = harness({ config: { minLocalTokensPerSecond: 0 } });
    void off.router.doGenerate(call());
    await settle();
    await write(off, 2, 9_000);
    expect(off.slows).toEqual([]);
    expect(off.cloud.calls()).toBe(0);
  });

  it('a model marked slow ranks after a model that is not, and serves when it is alone', async () => {
    const slow = createSlowMarks();
    slow.mark(LOCAL.id, 0.1);
    const h = harness({ slow });
    const result = await h.router.doGenerate(call());
    expect(result.content).toEqual(CLOUD_ANSWER);
    expect(h.starts).toEqual([{ id: CLOUD.id }]);
    expect(h.engine.calls).toHaveLength(0);

    const alone = harness({ slow, withCloud: false });
    const pending = alone.router.doGenerate(call());
    await settle();
    alone.engine.calls[0]?.token('still here');
    alone.engine.calls[0]?.finish();
    expect((await pending).content).toEqual([{ type: 'text', text: 'still here' }]);
  });

  it('a slow model that is tried after a failed cloud model runs to its end: no candidate is left to move to', async () => {
    const slow = createSlowMarks();
    slow.mark(LOCAL.id, 0.1);
    const down: LanguageModelV4 = {
      specificationVersion: 'v4',
      provider: 'fake-cloud',
      modelId: 'down',
      supportedUrls: {},
      doGenerate: () => Promise.reject(new Error('cloud is down')),
      doStream: () => Promise.reject(new Error('cloud is down')),
    };
    const h = harness({ slow, cloudModel: down });
    const pending = h.router.doGenerate(call());
    await settle();
    await write(h, 2, 9_000);
    h.engine.calls[0]?.finish();
    expect((await pending).content).toEqual([{ type: 'text', text: 'abcd'.repeat(3) }]);
    expect(h.slows).toEqual([{ id: LOCAL.id, tokensPerSecond: 0.1 }]);
  });

  it('slowLast keeps the order inside each group', () => {
    const a = entry('anthropic/a');
    const b = entry('anthropic/b');
    const c = entry('anthropic/c');
    const d = entry('anthropic/d');
    expect(slowLast([a, b, c, d], (e) => e === a || e === c).map((e) => e.id)).toEqual([b.id, d.id, a.id, c.id]);
    expect(slowLast([a, b], () => true).map((e) => e.id)).toEqual([a.id, b.id]);
  });

  it('the configuration key, the default and the public names', () => {
    const cloudOnly = { providers: { anthropic: 'sk-ant-test' } };
    expect(resolveConfig({ ...cloudOnly, minLocalTokensPerSecond: 3 }).minLocalTokensPerSecond).toBe(3);
    expect(() => resolveConfig({ ...cloudOnly, minLocalTokensPerSecond: -1 })).toThrow(InvalidProviderConfigError);
    expect(publicApi.DEFAULT_MIN_LOCAL_TOKENS_PER_SECOND).toBe(1);
    expect(publicApi.LocalCallSlowError).toBe(LocalCallSlowError);
    const { control } = publicApi.aiRouter({ ...cloudOnly, minLocalTokensPerSecond: 3 });
    expect(control.slow.get()).toEqual([]);
    expect(() => control.with({ minLocalTokensPerSecond: -2 })).toThrow(InvalidProviderConfigError);
  });
});

describe('review round one', () => {
  const TOOLS: LanguageModelV4CallOptions['tools'] = [
    { type: 'function', name: 'lookup', inputSchema: { type: 'object', properties: {} } },
  ];
  const withTools = (abortSignal?: AbortSignal): LanguageModelV4CallOptions => ({ ...call(abortSignal), tools: TOOLS });

  it('the speed is an estimate from the text length, whatever the size of the stream parts', async () => {
    // Forty characters in one part: ten tokens in ten seconds, which is the floor.
    const words = harness({ withCloud: false });
    void words.router.doGenerate(call());
    await settle();
    words.engine.calls[0]?.token('first ');
    await words.clock.advance(5_000);
    words.engine.calls[0]?.token('x'.repeat(40));
    await words.clock.advance(5_000);
    expect(words.slows).toEqual([]);

    // Ten parts of one character: 2.5 tokens in ten seconds.
    const letters = harness({ withCloud: false });
    void letters.router.doGenerate(call());
    await settle();
    letters.engine.calls[0]?.token('first ');
    for (let i = 0; i < 10; i++) {
      await letters.clock.advance(900);
      letters.engine.calls[0]?.token('x');
    }
    await letters.clock.advance(1_000);
    expect(letters.slows).toEqual([{ id: LOCAL.id, tokensPerSecond: 0.25 }]);
  });

  it('the speed is over the time that really passed since the first token', async () => {
    const h = harness({ withCloud: false });
    void h.router.doGenerate(call());
    await settle();
    h.engine.calls[0]?.token('first ');
    h.engine.calls[0]?.token('x'.repeat(24));
    await settle();
    // The timer of the window runs two seconds late.
    await h.clock.sleep(12_000);
    expect(h.slows).toEqual([{ id: LOCAL.id, tokensPerSecond: 0.5 }]);
  });

  it('a device that slept through the speed window is not measured', async () => {
    const h = harness();
    const pending = h.router.doGenerate(call());
    await settle();
    h.engine.calls[0]?.token('first ');
    await settle();
    await h.clock.sleep(600_000);
    expect(h.slows).toEqual([]);
    expect(h.slow.all().size).toBe(0);
    h.engine.calls[0]?.finish();
    expect((await pending).content).toEqual([{ type: 'text', text: 'first ' }]);
  });

  it('a slow doGenerate goes on to its end when the later candidate went into a cooldown', async () => {
    const h = harness();
    const pending = h.router.doGenerate(call());
    await settle();
    // The cloud was healthy when the call began. It fails for another call now.
    h.health.mark(CLOUD.id, 'network', h.clock.now());
    h.engine.calls[0]?.token('abcd');
    await h.clock.advance(5_000);
    h.engine.calls[0]?.token('abcd');
    await h.clock.advance(5_000);
    expect(h.slows).toEqual([{ id: LOCAL.id, tokensPerSecond: 0.1 }]);
    expect(await stateOf(pending)).toBe('pending');
    h.engine.calls[0]?.token('abcd');
    h.engine.calls[0]?.finish();
    expect((await pending).content).toEqual([{ type: 'text', text: 'abcdabcdabcd' }]);
    expect(h.cloud.calls()).toBe(0);
    expect(h.attempts).toEqual([{ id: LOCAL.id, ok: true }]);
  });

  it('doGenerate with tools uses the doGenerate of the provider, and its result comes back whole', async () => {
    const h = harness();
    const pending = h.router.doGenerate(withTools());
    await settle();
    expect(h.engine.calls).toHaveLength(0);
    expect(h.engine.generates).toHaveLength(1);
    expect(h.engine.generates[0]?.options.tools).toEqual(TOOLS);
    // A generation gives no sign of life here, so no limit applies to it.
    await h.clock.advance(300_000);
    expect(h.stalls).toEqual([]);
    expect(h.slows).toEqual([]);
    expect(await stateOf(pending)).toBe('pending');
    const content: LanguageModelV4GenerateResult['content'] = [
      { type: 'text', text: 'text before, ' },
      { type: 'tool-call', toolCallId: 'c1', toolName: 'lookup', input: '{}' },
      { type: 'text', text: 'and text after the tool call' },
    ];
    h.engine.generates[0]?.answer(content);
    expect((await pending).content).toEqual(content);
    expect(h.attempts).toEqual([{ id: LOCAL.id, ok: true }]);
    expect(h.cloud.calls()).toBe(0);
    expect(h.clock.pending()).toBe(0);
  });

  it('doGenerate with tools: the stall limit covers the load, and a caller abort wins at once', async () => {
    const stalled = harness({ engine: createFakeEngine({ loaded: false }) });
    const pending = stalled.router.doGenerate(withTools());
    await settle();
    expect(stalled.engine.loads()).toBe(1);
    await stalled.clock.advance(60_000);
    expect((await pending).content).toEqual(CLOUD_ANSWER);
    expect(stalled.stalls).toEqual([{ id: LOCAL.id, phase: 'load', silentMs: 60_000 }]);

    const h = harness();
    const stop = new AbortController();
    const aborted = h.router.doGenerate(withTools(stop.signal));
    await settle();
    expect(h.engine.generates).toHaveLength(1);
    const reason = new StopPressed('stop');
    stop.abort(reason);
    expect(await stateOf(aborted)).toEqual({ err: reason });
    expect(h.cloud.calls()).toBe(0);
    expect(h.clock.pending()).toBe(0);
  });

  it('a caller abort of a cloud attempt closes it with attempt-aborted too', async () => {
    const hang = (o: LanguageModelV4CallOptions): Promise<never> =>
      new Promise((_resolve, reject) => o.abortSignal?.addEventListener('abort', () => reject(o.abortSignal?.reason)));
    const hangs: LanguageModelV4 = {
      specificationVersion: 'v4',
      provider: 'fake-cloud',
      modelId: 'hangs',
      supportedUrls: {},
      doGenerate: hang,
      doStream: hang,
    };
    const reason = new StopPressed('stop');
    const runs: ((router: LanguageModelV4, o: LanguageModelV4CallOptions) => PromiseLike<unknown>)[] = [
      (router, o) => router.doGenerate(o),
      (router, o) => router.doStream(o),
    ];
    for (const run of runs) {
      const stop = new AbortController();
      const slow = createSlowMarks();
      slow.mark(LOCAL.id, 0.1);
      const h = harness({ slow, cloudModel: hangs });
      const pending = run(h.router, call(stop.signal));
      await settle();
      stop.abort(reason);
      expect(await stateOf(pending)).toEqual({ err: reason });
      expect(h.order).toEqual(['attempt-start', 'attempt-aborted']);
      expect(h.aborts).toEqual([{ id: CLOUD.id, reason }]);
    }
  });

  it('doGenerate with no tools: an answer with no text has an empty text part, as the provider gives it', async () => {
    const h = harness();
    const pending = h.router.doGenerate(call());
    await settle();
    h.engine.calls[0]?.finish();
    expect((await pending).content).toEqual([{ type: 'text', text: '' }]);
  });

  it('a stall timer that fires late, after a sleep of the device, starts the count again once', async () => {
    const h = harness({ engine: createFakeEngine({ loaded: false }) });
    const pending = h.router.doGenerate(call());
    await settle();
    await h.clock.advance(30_000);
    await h.clock.sleep(600_000);
    expect(h.stalls).toEqual([]);
    expect(await stateOf(pending)).toBe('pending');
    // The engine is still silent a whole limit after the device woke up.
    await h.clock.advance(59_999);
    expect(h.stalls).toEqual([]);
    await h.clock.advance(1);
    expect(h.stalls).toEqual([{ id: LOCAL.id, phase: 'load', silentMs: 60_000 }]);
    expect((await pending).content).toEqual(CLOUD_ANSWER);
  });

  it('a second sleep with no sign of life in between does not hold the stall back again', async () => {
    const h = harness({ engine: createFakeEngine({ loaded: false }) });
    const pending = h.router.doGenerate(call());
    await settle();
    await h.clock.sleep(600_000);
    expect(h.stalls).toEqual([]);
    await h.clock.sleep(600_000);
    expect(h.stalls).toEqual([{ id: LOCAL.id, phase: 'load', silentMs: 600_000 }]);
    expect((await pending).content).toEqual(CLOUD_ANSWER);
  });

  it('a provider stream that fails after the commit ends the call on the engine: the error reaches the reader and the turn is free', async () => {
    const h = harness({ withCloud: false });
    const { stream } = await (async () => {
      const pending = h.router.doStream(call());
      await settle();
      h.engine.calls[0]?.token('one');
      return pending;
    })();
    const signs: string[] = [];
    h.engine.queue.onAlive((sign) => signs.push(sign.kind));
    const broke = new Error('the engine broke in the middle');
    h.engine.calls[0]?.fail(broke);
    expect(await stateOf(readAll(stream))).toEqual({ err: broke });
    // The tap reports the end of the call itself. Without it the call reads as running.
    expect(signs).toEqual(['end']);
    expect(h.clock.pending()).toBe(0);
    // The turn on the engine is free: the next call reaches the provider.
    const next = h.router.doGenerate(call());
    await settle();
    expect(h.engine.calls).toHaveLength(2);
    h.engine.calls[1]?.token('two');
    h.engine.calls[1]?.finish();
    expect((await next).content).toEqual([{ type: 'text', text: 'two' }]);
  });
});

describe('review round one: the move of control.current', () => {
  const slowIs =
    (...slow: readonly RegistryEntry[]) =>
    (e: RegistryEntry) =>
      slow.includes(e);

  it('a target that ranks first with no slow mark is an upgrade', () => {
    expect(moveOf([LOCAL, CLOUD], LOCAL, slowIs())).toBe('upgrade');
  });

  it('a target that ranks first only because the other model is marked slow is a move, not an upgrade', () => {
    expect(moveOf([LOCAL, CLOUD], CLOUD, slowIs(LOCAL))).toBe('move');
  });

  it('a target that does not rank first stays out, and so does a target that is marked slow itself', () => {
    expect(moveOf([LOCAL, CLOUD], CLOUD, slowIs())).toBe('stay');
    expect(moveOf([LOCAL, CLOUD], LOCAL, slowIs(LOCAL))).toBe('stay');
    expect(moveOf([LOCAL, CLOUD], LOCAL, slowIs(LOCAL, CLOUD))).toBe('upgrade');
  });
});

describe('the owner rule: a stall moves on when another model can serve, and otherwise waits and reports', () => {
  const MINUTE = 60_000;

  it('local only: an engine that is silent for five minutes and then answers gives the answer, with an event each minute', async () => {
    const h = harness({ withCloud: false });
    const pending = h.router.doGenerate(call());
    await settle();
    await h.clock.advance(5 * MINUTE - 1_000);
    expect(await stateOf(pending)).toBe('pending');
    expect(h.stalls).toEqual([
      { id: LOCAL.id, phase: 'first-token', silentMs: MINUTE },
      { id: LOCAL.id, phase: 'first-token', silentMs: 2 * MINUTE },
      { id: LOCAL.id, phase: 'first-token', silentMs: 3 * MINUTE },
      { id: LOCAL.id, phase: 'first-token', silentMs: 4 * MINUTE },
    ]);
    // The call is the live call of the engine: not left, not aborted, no mark.
    expect(h.engine.calls[0]?.options.abortSignal?.aborted).toBe(false);
    expect(h.engine.queue.stalled()).toBeNull();
    expect(h.health.isHealthy(LOCAL.id, h.clock.now())).toBe(true);
    h.engine.calls[0]?.token('here at last');
    h.engine.calls[0]?.finish();
    expect((await pending).content).toEqual([{ type: 'text', text: 'here at last' }]);
    expect(h.attempts).toEqual([{ id: LOCAL.id, ok: true }]);
    expect(h.slows).toEqual([]);
    expect(h.slow.all().size).toBe(0);
    expect(h.clock.pending()).toBe(0);
    await h.clock.advance(10 * MINUTE);
    expect(h.stalls).toHaveLength(4);
  });

  it('the mirror: with a healthy cloud candidate the same silence fails over at one minute', async () => {
    const h = harness();
    const pending = h.router.doGenerate(call());
    await settle();
    await h.clock.advance(MINUTE);
    expect((await pending).content).toEqual(CLOUD_ANSWER);
    expect(h.stalls).toEqual([{ id: LOCAL.id, phase: 'first-token', silentMs: MINUTE }]);
    expect(h.attempts[0]?.error).toBeInstanceOf(LocalCallStalledError);
    expect(h.engine.queue.stalled()).toBeInstanceOf(LocalCallStalledError);
  });

  it('a later candidate in a cooldown cannot serve: the call waits, and does not fail over', async () => {
    const h = harness();
    const pending = h.router.doGenerate(call());
    await settle();
    // The cloud fails for another call, 45 seconds in. Its cooldown is 30 seconds.
    await h.clock.advance(45_000);
    h.health.mark(CLOUD.id, 'network', h.clock.now());
    expect(h.health.isHealthy(CLOUD.id, h.clock.now() + 15_000)).toBe(false);
    await h.clock.advance(15_000);
    expect(h.stalls).toEqual([{ id: LOCAL.id, phase: 'first-token', silentMs: MINUTE }]);
    expect(await stateOf(pending)).toBe('pending');
    expect(h.cloud.calls()).toBe(0);
    h.engine.calls[0]?.token('local');
    h.engine.calls[0]?.finish();
    expect((await pending).content).toEqual([{ type: 'text', text: 'local' }]);
    expect(h.clock.pending()).toBe(0);
  });

  it('a later model of the same engine cannot serve a stalled engine: the call waits', async () => {
    const engine = createFakeEngine();
    const sibling = createFakeEngine({ queue: engine.queue, id: 'sibling' });
    const LOCAL_B = entry('webllm/local-b', { provider: 'webllm', local: true, quality: 0.55, costTier: 'free' });
    const h = harness({
      withCloud: false,
      engine,
      more: [{ entry: LOCAL_B, model: sibling.model }],
      availability: { ...AVAILABILITY, cachedModels: new Set([LOCAL.id, LOCAL_B.id]) },
    });
    const pending = h.router.doGenerate(call());
    await settle();
    expect(h.starts).toEqual([{ id: LOCAL.id }]);
    await h.clock.advance(2 * MINUTE);
    expect(h.stalls).toHaveLength(2);
    expect(await stateOf(pending)).toBe('pending');
    engine.calls[0]?.token('same engine');
    engine.calls[0]?.finish();
    expect((await pending).content).toEqual([{ type: 'text', text: 'same engine' }]);
    expect(h.starts).toEqual([{ id: LOCAL.id }]);
  });

  it('local only: a load and a queue that go silent wait too, and a sign of life starts the count again', async () => {
    const h = harness({ withCloud: false, engine: createFakeEngine({ loaded: false }) });
    const first = h.router.doGenerate(call());
    const second = h.router.doGenerate(call());
    await settle();
    await h.clock.advance(50_000);
    h.engine.progress(0.5);
    await h.clock.advance(50_000);
    expect(h.stalls).toEqual([]);
    await h.clock.advance(10_000);
    expect(h.stalls).toEqual([
      { id: LOCAL.id, phase: 'load', silentMs: MINUTE },
      { id: LOCAL.id, phase: 'queue', silentMs: MINUTE },
    ]);
    h.engine.finishLoad();
    await settle();
    h.engine.calls[0]?.token('one');
    h.engine.calls[0]?.finish();
    expect((await first).content).toEqual([{ type: 'text', text: 'one' }]);
    await settle();
    h.engine.calls[1]?.token('two');
    h.engine.calls[1]?.finish();
    expect((await second).content).toEqual([{ type: 'text', text: 'two' }]);
    expect(h.clock.pending()).toBe(0);
  });

  it('a caller abort wins at once while the call waits on, and no event follows it', async () => {
    const h = harness({ withCloud: false });
    const stop = new AbortController();
    const pending = h.router.doGenerate(call(stop.signal));
    await settle();
    await h.clock.advance(2 * MINUTE);
    expect(h.stalls).toHaveLength(2);
    const reason = new StopPressed('cancel');
    stop.abort(reason);
    expect(await stateOf(pending)).toEqual({ err: reason });
    expect(h.clock.pending()).toBe(0);
    await h.clock.advance(5 * MINUTE);
    expect(h.stalls).toHaveLength(2);
    expect(h.aborts).toEqual([{ id: LOCAL.id, reason }]);
  });

  it('doStream, local only, before the first token: the call waits, and the stream comes when the engine wakes up', async () => {
    const h = harness({ withCloud: false });
    const pending = h.router.doStream(call());
    await settle();
    await h.clock.advance(MINUTE);
    expect(h.stalls).toEqual([{ id: LOCAL.id, phase: 'first-token', silentMs: MINUTE }]);
    expect(await stateOf(pending)).toBe('pending');
    h.engine.calls[0]?.token('awake');
    h.engine.calls[0]?.finish();
    const parts = await readAll((await pending).stream);
    expect(parts.filter((p) => p.type === 'text-delta')).toHaveLength(1);
    expect(h.clock.pending()).toBe(0);
  });

  it('silence right after the first token is a stall and not a slow model: the call recovers with no slow mark', async () => {
    const h = harness({ withCloud: false });
    const pending = h.router.doGenerate(call());
    await settle();
    h.engine.calls[0]?.token('one');
    await h.clock.advance(2 * MINUTE);
    expect(h.stalls).toHaveLength(2);
    expect(h.slows).toEqual([]);
    h.engine.calls[0]?.token(' two');
    h.engine.calls[0]?.finish();
    expect((await pending).content).toEqual([{ type: 'text', text: 'one two' }]);
    expect(h.slow.all().size).toBe(0);
    expect(h.attempts).toEqual([{ id: LOCAL.id, ok: true }]);
    expect(h.clock.pending()).toBe(0);
  });

  it('a call that stalls after its first token and then writes fast is not slow: the measure starts again at the next output', async () => {
    const h = harness({ withCloud: false });
    const pending = h.router.doGenerate(call());
    await settle();
    h.engine.calls[0]?.token('one');
    await h.clock.advance(2 * MINUTE);
    expect(h.stalls).toHaveLength(2);
    // Fast text for 15 seconds: 40 characters each second, which is 10 tokens.
    for (let i = 0; i < 15; i++) {
      h.engine.calls[0]?.token('abcdefghij'.repeat(4));
      await h.clock.advance(1_000);
    }
    expect(h.slows).toEqual([]);
    expect(h.slow.all().size).toBe(0);
    h.engine.calls[0]?.finish();
    await pending;
    expect(h.attempts).toEqual([{ id: LOCAL.id, ok: true }]);
    expect(h.clock.pending()).toBe(0);
  });

  it('a call that is slow after a stall is still slow: the new measure runs over its own window', async () => {
    const h = harness({ withCloud: false });
    void h.router.doGenerate(call());
    await settle();
    h.engine.calls[0]?.token('one');
    await h.clock.advance(MINUTE);
    expect(h.stalls).toHaveLength(1);
    // Nine tokens in the window of ten seconds, below the floor of one.
    for (let i = 0; i < 12; i++) {
      h.engine.calls[0]?.token('abcd');
      await h.clock.advance(1_000);
    }
    expect(h.slows).toHaveLength(1);
    expect(h.slows[0]?.tokensPerSecond).toBeLessThan(2);
    expect(h.slows[0]?.tokensPerSecond).toBeGreaterThan(0.5);
  });

  it('a call that waits moves on at the next limit if a model can serve by then', async () => {
    const h = harness();
    const pending = h.router.doGenerate(call());
    await settle();
    await h.clock.advance(45_000);
    h.health.mark(CLOUD.id, 'network', h.clock.now());
    await h.clock.advance(15_000);
    expect(await stateOf(pending)).toBe('pending');
    // The cooldown of the cloud ends before the second limit.
    await h.clock.advance(MINUTE);
    expect((await pending).content).toEqual(CLOUD_ANSWER);
    expect(h.stalls.map((s) => s.silentMs)).toEqual([MINUTE, 2 * MINUTE]);
    expect(h.attempts[0]?.error).toBeInstanceOf(LocalCallStalledError);
  });

  it('a stream that goes silent after its first token does not end with an error: it reports and waits, cloud or no cloud', async () => {
    const h = harness();
    const pending = h.router.doStream(call());
    await settle();
    h.engine.calls[0]?.token('one');
    const { stream } = await pending;
    const all = readAll(stream);
    await h.clock.advance(2 * MINUTE);
    expect(h.stalls).toEqual([
      { id: LOCAL.id, phase: 'generation', silentMs: MINUTE },
      { id: LOCAL.id, phase: 'generation', silentMs: 2 * MINUTE },
    ]);
    expect(await stateOf(all)).toBe('pending');
    expect(h.slows).toEqual([]);
    expect(h.health.isHealthy(LOCAL.id, h.clock.now())).toBe(true);
    expect(h.engine.queue.stalled()).toBeNull();
    h.engine.calls[0]?.token('two');
    h.engine.calls[0]?.finish();
    const parts = await all;
    expect(parts.filter((p) => p.type === 'text-delta')).toHaveLength(2);
    expect(h.cloud.calls()).toBe(0);
    expect(h.clock.pending()).toBe(0);
  });
});

describe('review round three', () => {
  const SECOND = 1_000;
  const usageOf = (input: number, output: number): LanguageModelV4GenerateResult['usage'] => ({
    inputTokens: { total: input, noCache: undefined, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: output, text: undefined, reasoning: undefined },
  });
  const TEXT: LanguageModelV4GenerateResult['content'] = [{ type: 'text', text: 'from the engine' }];
  /** An engine whose `doGenerate` runs on the provider's own `doGenerate`, as WebLLM does. */
  const opaque = (opts: { loaded?: boolean } = {}): FakeEngine => createFakeEngine({ ...opts, generateOn: 'provider' });

  describe('A: an engine whose stream drops the usage keeps its own doGenerate', () => {
    it('the result of the provider comes back untouched: usage, raw finish reason, content', async () => {
      const h = harness({ engine: opaque() });
      const pending = h.router.doGenerate(call());
      await settle();
      expect(h.engine.calls).toHaveLength(0);
      expect(h.engine.generates).toHaveLength(1);
      const usage = usageOf(42, 7);
      const finishReason: LanguageModelV4GenerateResult['finishReason'] = { unified: 'length', raw: 'length' };
      h.engine.generates[0]?.answer(TEXT, { usage, finishReason });
      const result = await pending;
      expect(result.usage).toBe(usage);
      expect(result.finishReason).toBe(finishReason);
      expect(result.content).toBe(TEXT);
      expect(h.attempts).toEqual([{ id: LOCAL.id, ok: true }]);
      expect(h.clock.pending()).toBe(0);
    });

    it('the WebLLM adapter: doGenerate gives the usage, the raw finish reason and the empty text part of the provider', async () => {
      const fake = opaque();
      const adapter = createWebllmAdapter(() => fake.inner);
      const model = adapter.createProvider().languageModel('local-a', { hasGPU: true });
      const h = harness({ engine: fake, localModel: model });
      const pending = h.router.doGenerate(call());
      await settle();
      expect(fake.calls).toHaveLength(0);
      expect(fake.generates).toHaveLength(1);
      const usage = usageOf(42, 7);
      const finishReason: LanguageModelV4GenerateResult['finishReason'] = { unified: 'length', raw: 'length' };
      const empty: LanguageModelV4GenerateResult['content'] = [{ type: 'text', text: '' }];
      fake.generates[0]?.answer(empty, { usage, finishReason });
      const result = await pending;
      expect(result.usage).toBe(usage);
      expect(result.finishReason).toBe(finishReason);
      expect(result.content).toEqual([{ type: 'text', text: '' }]);
    });

    it('the transformers.js adapter keeps doGenerate on the stream of the engine', async () => {
      const fake = createFakeEngine();
      const adapter = createTransformersJsAdapter(() => fake.inner);
      const local = entry('transformers-js/local-t', {
        provider: 'transformers-js',
        local: true,
        quality: 0.6,
        costTier: 'free',
      });
      const model = adapter.createProvider().languageModel('local-t', { hasGPU: true });
      const h = harness({
        engine: fake,
        local,
        localModel: model,
        availability: { ...AVAILABILITY, cachedModels: new Set([local.id]), transformersJs: true },
      });
      const pending = h.router.doGenerate(call());
      await settle();
      expect(fake.generates).toHaveLength(0);
      expect(fake.calls).toHaveLength(1);
      fake.calls[0]?.token('streamed');
      fake.calls[0]?.finish();
      expect((await pending).content).toEqual([{ type: 'text', text: 'streamed' }]);
    });

    it('no stall and no failover during a generation that shows no token', async () => {
      const h = harness({ engine: opaque() });
      const pending = h.router.doGenerate(call());
      await settle();
      await h.clock.advance(5 * 60 * SECOND);
      expect(h.stalls).toEqual([]);
      expect(await stateOf(pending)).toBe('pending');
      h.engine.generates[0]?.answer(TEXT);
      expect((await pending).content).toBe(TEXT);
      expect(h.cloud.calls()).toBe(0);
    });

    it('the stall limit still covers the load of such an engine', async () => {
      const h = harness({ engine: opaque({ loaded: false }) });
      const pending = h.router.doGenerate(call());
      await settle();
      await h.clock.advance(60 * SECOND);
      expect((await pending).content).toEqual(CLOUD_ANSWER);
      expect(h.stalls).toEqual([{ id: LOCAL.id, phase: 'load', silentMs: 60 * SECOND }]);
    });

    it('the speed is measured after the call, from the usage: the call is never left, and the model is marked for later calls', async () => {
      const h = harness({ engine: opaque() });
      const pending = h.router.doGenerate(call());
      await settle();
      // Round four: 100 tokens, because an answer under 64 tokens is not measured.
      await h.clock.advance(200 * SECOND);
      expect(h.slows).toEqual([]);
      h.engine.generates[0]?.answer(TEXT, { usage: usageOf(42, 100) });
      expect((await pending).content).toBe(TEXT);
      expect(h.slows).toEqual([{ id: LOCAL.id, tokensPerSecond: 0.5 }]);
      expect(h.slow.speedOf(LOCAL.id)).toBe(0.5);
      expect(h.attempts).toEqual([{ id: LOCAL.id, ok: true }]);
      expect(h.health.isHealthy(LOCAL.id, h.clock.now())).toBe(true);
      // A later call asks the cloud first.
      expect((await h.router.doGenerate(call())).content).toEqual(CLOUD_ANSWER);
    });

    it('after the call: a fast answer, a short answer and an answer with no usage mark nothing', async () => {
      const run = async (seconds: number, usage: LanguageModelV4GenerateResult['usage']): Promise<Harness> => {
        const h = harness({ engine: opaque() });
        const pending = h.router.doGenerate(call());
        await settle();
        await h.clock.advance(seconds * SECOND);
        h.engine.generates[0]?.answer(TEXT, { usage });
        await pending;
        return h;
      };
      expect((await run(20, usageOf(42, 100))).slows).toEqual([]);
      // Shorter than the window: not measured, as on the stream path.
      expect((await run(5, usageOf(42, 1))).slows).toEqual([]);
      const unknown: LanguageModelV4GenerateResult['usage'] = {
        inputTokens: { total: undefined, noCache: undefined, cacheRead: undefined, cacheWrite: undefined },
        outputTokens: { total: undefined, text: undefined, reasoning: undefined },
      };
      expect((await run(20, unknown)).slows).toEqual([]);
    });

    it('the time of the load is not generation time', async () => {
      const h = harness({ engine: opaque({ loaded: false }) });
      const pending = h.router.doGenerate(call());
      await settle();
      for (let i = 1; i <= 4; i++) {
        await h.clock.advance(30 * SECOND);
        h.engine.progress(i / 5);
      }
      h.engine.finishLoad();
      await settle();
      await h.clock.advance(20 * SECOND);
      h.engine.generates[0]?.answer(TEXT, { usage: usageOf(42, 40) });
      await pending;
      // 40 tokens in 20 seconds of generation, not in 140 seconds.
      expect(h.slows).toEqual([]);
    });
  });

  it('B: local only, a Worker, two models: the slow model is not left for a model that the Worker refuses', async () => {
    const fakes = new Map([
      ['a', createFakeEngine({ loaded: false, id: 'a' })],
      ['b', createFakeEngine({ loaded: false, id: 'b' })],
    ]);
    const adapter = createTransformersJsAdapter((suffix) => {
      const fake = fakes.get(suffix);
      if (fake === undefined) throw new Error(`test setup: no fake for ${suffix}`);
      return fake.inner;
    });
    const worker = { postMessage: () => {}, terminate: () => {} } as unknown as Worker;
    const ctx = { hasGPU: true, workers: { 'transformers-js': worker } };
    const A = entry('transformers-js/a', { provider: 'transformers-js', local: true, quality: 0.6, costTier: 'free' });
    const B = entry('transformers-js/b', { provider: 'transformers-js', local: true, quality: 0.55, costTier: 'free' });
    const av: AvailabilitySnapshot = { ...AVAILABILITY, cachedModels: new Set([A.id, B.id]), transformersJs: true };
    const provider = adapter.createProvider();
    const a = fakes.get('a');
    const h = harness({
      withCloud: false,
      local: A,
      localModel: provider.languageModel('a', ctx),
      more: [{ entry: B, model: provider.languageModel('b', ctx) }],
      availability: av,
    });
    const serves = (e: RegistryEntry, at: AvailabilitySnapshot): boolean =>
      adapter.isEntryAvailable(e, at) || adapter.canLoadEntry(e, at);
    const router = createRouter({ ...h.deps, canServe: serves });

    const pending = router.doGenerate(call());
    await settle();
    // A loads on the Worker, so the Worker is A's for the page.
    a?.finishLoad();
    await settle();
    expect(adapter.canLoadEntry(B, av)).toBe(false);
    a?.calls[0]?.token('abcd');
    await h.clock.advance(5 * SECOND);
    a?.calls[0]?.token('abcd');
    await h.clock.advance(5 * SECOND);
    // A is below the floor, and it is still the only model that can answer.
    expect(h.slows).toEqual([{ id: A.id, tokensPerSecond: 0.1 }]);
    expect(await stateOf(pending)).toBe('pending');
    expect(h.starts).toEqual([{ id: A.id }]);
    a?.calls[0]?.finish();
    expect((await pending).content).toEqual([{ type: 'text', text: 'abcdabcd' }]);
    expect(h.attempts).toEqual([{ id: A.id, ok: true }]);
  });

  it('C: a call that waits in the queue behind a generation that shows no token is not stalled', async () => {
    const h = harness({ engine: opaque() });
    const first = h.router.doGenerate(call());
    const second = h.router.doGenerate(call());
    await settle();
    expect(h.engine.generates).toHaveLength(1);
    await h.clock.advance(180 * SECOND);
    expect(h.stalls).toEqual([]);
    expect(await stateOf(second)).toBe('pending');
    h.engine.generates[0]?.answer(TEXT);
    expect((await first).content).toBe(TEXT);
    await settle();
    expect(h.engine.generates).toHaveLength(2);
    h.engine.generates[1]?.answer(TEXT);
    expect((await second).content).toBe(TEXT);
    expect(h.cloud.calls()).toBe(0);
    expect(h.engine.queue.stalled()).toBeNull();
    expect(h.health.isHealthy(LOCAL.id, h.clock.now())).toBe(true);
    expect(h.attempts).toEqual([
      { id: LOCAL.id, ok: true },
      { id: LOCAL.id, ok: true },
    ]);
    expect(h.clock.pending()).toBe(0);
  });

  it('D: one token every 13 seconds is marked slow and left for the cloud at the second window', async () => {
    const h = harness();
    const pending = h.router.doGenerate(call());
    await settle();
    h.engine.calls[0]?.token('abcd');
    await h.clock.advance(10 * SECOND);
    // The first window holds no text after the first output: asked again.
    expect(h.slows).toEqual([]);
    expect(await stateOf(pending)).toBe('pending');
    await h.clock.advance(3 * SECOND);
    h.engine.calls[0]?.token('abcd');
    await h.clock.advance(7 * SECOND);
    expect((await pending).content).toEqual(CLOUD_ANSWER);
    expect(h.slows).toEqual([{ id: LOCAL.id, tokensPerSecond: 0.05 }]);
    expect(h.attempts[0]?.error).toBeInstanceOf(LocalCallSlowError);
    expect(h.stalls).toEqual([]);
    expect(h.clock.pending()).toBe(0);
  });

  it('E: Chinese, Japanese and Korean characters count as one token each', async () => {
    expect(estimateTokens('abcdefgh')).toBe(2);
    expect(estimateTokens('こんにちは')).toBe(5);
    expect(estimateTokens('漢字 한글 カタカナ')).toBe(8.5);
    expect(estimateTokens('')).toBe(0);

    // A Japanese stream at 1.5 tokens per second: three characters every two seconds.
    const h = harness({ withCloud: false });
    void h.router.doGenerate(call());
    await settle();
    h.engine.calls[0]?.token('はい、');
    for (let i = 0; i < 5; i++) {
      await h.clock.advance(2 * SECOND);
      h.engine.calls[0]?.token('こんに');
    }
    await h.clock.advance(5 * SECOND);
    expect(h.slows).toEqual([]);
  });

  it('H: two local models of one engine: the slow one is left, and the other answers when the engine is free', async () => {
    const engine = createFakeEngine();
    const sibling = createFakeEngine({ queue: engine.queue, id: 'sibling' });
    const LOCAL_B = entry('webllm/local-b', { provider: 'webllm', local: true, quality: 0.55, costTier: 'free' });
    const h = harness({
      withCloud: false,
      engine,
      more: [{ entry: LOCAL_B, model: sibling.model }],
      availability: { ...AVAILABILITY, cachedModels: new Set([LOCAL.id, LOCAL_B.id]) },
    });
    const pending = h.router.doGenerate(call());
    await settle();
    engine.calls[0]?.token('abcd');
    await h.clock.advance(5 * SECOND);
    engine.calls[0]?.token('abcd');
    await h.clock.advance(5 * SECOND);
    expect(h.slows).toEqual([{ id: LOCAL.id, tokensPerSecond: 0.1 }]);
    expect(h.starts).toEqual([{ id: LOCAL.id }, { id: LOCAL_B.id }]);
    // The engine still runs the call that was left. The other model waits for it.
    expect(sibling.calls).toHaveLength(0);
    expect(engine.calls[0]?.options.abortSignal?.aborted).toBe(true);
    engine.calls[0]?.close();
    await settle();
    expect(sibling.calls).toHaveLength(1);
    sibling.calls[0]?.token('from the other model');
    sibling.calls[0]?.finish();
    expect((await pending).content).toEqual([{ type: 'text', text: 'from the other model' }]);
    expect(h.attempts.map((a) => a.ok)).toEqual([false, true]);
    expect(h.attempts[0]?.error).toBeInstanceOf(LocalCallSlowError);
  });
});

describe('review round four', () => {
  const SECOND = 1_000;
  const usageOf = (output: number): LanguageModelV4GenerateResult['usage'] => ({
    inputTokens: { total: 4000, noCache: undefined, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: output, text: undefined, reasoning: undefined },
  });
  const TEXT: LanguageModelV4GenerateResult['content'] = [{ type: 'text', text: 'from the engine' }];
  const opaque = (): FakeEngine => createFakeEngine({ generateOn: 'provider' });
  const afterCall = async (seconds: number, output: number): Promise<Harness> => {
    const h = harness({ engine: opaque() });
    const pending = h.router.doGenerate(call());
    await settle();
    await h.clock.advance(seconds * SECOND);
    h.engine.generates[0]?.answer(TEXT, { usage: usageOf(output) });
    await pending;
    return h;
  };

  it('1: a long prompt with a short answer is not measured: 20 seconds and 12 tokens mark nothing', async () => {
    const h = await afterCall(20, 12);
    expect(h.slows).toEqual([]);
    expect(h.slow.all().size).toBe(0);
  });

  it('1: an answer of 64 tokens is long enough to measure, and one of 63 is not', async () => {
    expect(LOCAL_SPEED_MIN_TOKENS).toBe(64);
    const marked = await afterCall(200, 64);
    expect(marked.slows).toEqual([{ id: LOCAL.id, tokensPerSecond: 0.32 }]);
    expect(marked.slow.speedOf(LOCAL.id)).toBe(0.32);
    expect((await afterCall(200, 63)).slows).toEqual([]);
  });

  it('2: behind a generation that shows no token and never ends, a queued call moves to the cloud at the bound', async () => {
    const h = harness({ engine: opaque() });
    // The first call holds the turn and never ends.
    void h.router.doGenerate(call());
    const second = h.router.doGenerate(call());
    await settle();
    expect(h.engine.generates).toHaveLength(1);
    await h.clock.advance(5 * MINUTE - SECOND);
    expect(h.stalls).toEqual([]);
    expect(await stateOf(second)).toBe('pending');
    await h.clock.advance(SECOND);
    expect((await second).content).toEqual(CLOUD_ANSWER);
    expect(h.stalls).toEqual([{ id: LOCAL.id, phase: 'queue', silentMs: 5 * MINUTE }]);
  });

  it('2: local only, the queued call reports at the bound and waits, and answers when the engine is free', async () => {
    const h = harness({ engine: opaque(), withCloud: false });
    const first = h.router.doGenerate(call());
    const second = h.router.doGenerate(call());
    await settle();
    await h.clock.advance(5 * MINUTE - SECOND);
    expect(h.stalls).toEqual([]);
    await h.clock.advance(SECOND + MINUTE);
    expect(h.stalls).toEqual([
      { id: LOCAL.id, phase: 'queue', silentMs: 5 * MINUTE },
      { id: LOCAL.id, phase: 'queue', silentMs: 6 * MINUTE },
    ]);
    expect(await stateOf(second)).toBe('pending');
    h.engine.generates[0]?.answer(TEXT);
    await first;
    await settle();
    h.engine.generates[1]?.answer(TEXT);
    expect((await second).content).toBe(TEXT);
  });

  it('2: the bound counts the generation, not the wait: a call that arrives late reports after one stall limit of its own', async () => {
    const h = harness({ engine: opaque() });
    // The first call holds the turn and never ends.
    void h.router.doGenerate(call());
    await settle();
    await h.clock.advance(4 * MINUTE + 30 * SECOND);
    const late = h.router.doGenerate(call());
    await settle();
    await h.clock.advance(MINUTE - SECOND);
    expect(h.stalls).toEqual([]);
    expect(await stateOf(late)).toBe('pending');
    await h.clock.advance(SECOND);
    expect((await late).content).toEqual(CLOUD_ANSWER);
    expect(h.stalls).toEqual([{ id: LOCAL.id, phase: 'queue', silentMs: MINUTE }]);
  });

  it('2: the bound starts again with each generation: a call behind two healthy generations is not stalled', async () => {
    const h = harness({ engine: opaque() });
    const first = h.router.doGenerate(call());
    const second = h.router.doGenerate(call());
    const third = h.router.doGenerate(call());
    await settle();
    await h.clock.advance(4 * MINUTE);
    h.engine.generates[0]?.answer(TEXT);
    await first;
    await settle();
    await h.clock.advance(4 * MINUTE);
    expect(h.stalls).toEqual([]);
    h.engine.generates[1]?.answer(TEXT);
    await second;
    await settle();
    h.engine.generates[2]?.answer(TEXT);
    expect((await third).content).toBe(TEXT);
    expect(h.cloud.calls()).toBe(0);
  });

  it('3: the speed is decided once per call: a slow call that then stalls and writes on gives one call-slow', async () => {
    const h = harness({ withCloud: false });
    const pending = h.router.doGenerate(call());
    await settle();
    h.engine.calls[0]?.token('one');
    h.engine.calls[0]?.token('abcd');
    await settle();
    await h.clock.advance(10 * SECOND);
    expect(h.slows).toHaveLength(1);
    await h.clock.advance(MINUTE);
    expect(h.stalls).toHaveLength(1);
    for (let i = 0; i < 12; i++) {
      h.engine.calls[0]?.token('abcd');
      await settle();
      await h.clock.advance(SECOND);
    }
    expect(h.slows).toHaveLength(1);
    h.engine.calls[0]?.finish();
    await pending;
    expect(h.clock.pending()).toBe(0);
  });

  it('3: after a silence as long as the stall limit, no speed timer waits, and the next output starts one', async () => {
    const h = harness({ withCloud: false });
    const pending = h.router.doGenerate(call());
    await settle();
    h.engine.calls[0]?.token('one');
    await h.clock.advance(30 * SECOND);
    // The stall timer and the speed timer.
    expect(h.clock.pending()).toBe(2);
    await h.clock.advance(90 * SECOND);
    // The stall rule owns the call: only its timer waits.
    expect(h.clock.pending()).toBe(1);
    h.engine.calls[0]?.token(' two');
    await settle();
    expect(h.clock.pending()).toBe(2);
    h.engine.calls[0]?.finish();
    await pending;
    expect(h.slows).toEqual([]);
    expect(h.clock.pending()).toBe(0);
  });

  it('3: a stream that nobody waits for stops its speed timer after the stall limit too', async () => {
    const h = harness({ withCloud: false });
    const { stream } = await (async () => {
      const pending = h.router.doStream(call());
      await settle();
      h.engine.calls[0]?.token('one');
      await settle();
      return pending;
    })();
    await h.clock.advance(2 * MINUTE);
    expect(h.clock.pending()).toBe(0);
    h.engine.calls[0]?.token(' two');
    await settle();
    expect(h.clock.pending()).toBe(1);
    h.engine.calls[0]?.finish();
    await readAll(stream);
    expect(h.clock.pending()).toBe(0);
  });
});
