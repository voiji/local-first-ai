import { describe, expect, it } from 'bun:test';
import type {
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4GenerateResult,
  LanguageModelV4StreamPart,
} from '@ai-sdk/provider';
import * as publicApi from '../src';
import { createWebllmAdapter } from '../src/adapters/webllm';
import type { AvailabilitySnapshot } from '../src/availability';
import { resolveConfig } from '../src/config';
import { FailedFinishError, InvalidProviderConfigError, LocalCallStalledError, RouterError } from '../src/errors';
import { createEvents, type EventMap } from '../src/events';
import { createHealth, type Health } from '../src/health';
import type { Registry, RegistryEntry } from '../src/registry';
import { createRouter, type RouterConfig } from '../src/router';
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
  readonly clock: FakeClock;
  readonly engine: FakeEngine;
  readonly cloud: { calls: () => number };
  readonly health: Health;
  /** The names of the events the router emitted, in order. */
  readonly order: (keyof EventMap)[];
  readonly starts: EventMap['attempt-start'][];
  readonly attempts: EventMap['attempt'][];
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
  } = {},
): Harness => {
  const clock = createFakeClock(1_000);
  const engine = opts.engine ?? createFakeEngine();
  const cloud = cloudModel();
  const local = opts.local ?? LOCAL;
  const entries = opts.withCloud === false ? [local] : [local, CLOUD];
  const models = new Map<ModelId, LanguageModelV4>([
    [local.id, opts.localModel ?? engine.model],
    [CLOUD.id, cloud.model],
  ]);
  const events = createEvents();
  const order: (keyof EventMap)[] = [];
  const starts: EventMap['attempt-start'][] = [];
  const attempts: EventMap['attempt'][] = [];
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
  record('call-stalled', stalls);
  record('call-slow', slows);
  const health = createHealth();
  const router = createRouter({
    registry: registryOf(entries),
    health,
    config: { privacy: 'any', costCeiling: 'high', minLocalQuality: 0, ...opts.config },
    availability: AVAILABILITY,
    events,
    now: clock.now,
    setTimer: clock.setTimer,
    resolveModel: (e) => {
      const model = models.get(e.id);
      if (model === undefined) throw new Error(`test setup: no model for ${e.id}`);
      return model;
    },
  });
  return {
    router,
    clock,
    engine,
    cloud,
    health,
    order,
    starts,
    attempts,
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

  it('a stream that stalls after the first token ends with the error, and no other candidate is tried', async () => {
    const h = harness();
    const pending = h.router.doStream(call());
    await settle();
    h.engine.calls[0]?.token('a');
    const { stream } = await pending;
    const reader = stream.getReader();
    expect((await reader.read()).value).toEqual({ type: 'text-delta', id: 't', delta: 'a' });
    const next = reader.read();
    await h.clock.advance(MINUTE - 1);
    expect(await stateOf(next)).toBe('pending');
    await h.clock.advance(1);
    const err = errOf(await stateOf(next));
    expect(err).toBeInstanceOf(LocalCallStalledError);
    expect(err instanceof LocalCallStalledError && err.phase).toBe('generation');
    expect(h.stalls).toEqual([{ id: LOCAL.id, phase: 'generation', silentMs: MINUTE }]);
    expect(h.cloud.calls()).toBe(0);
    expect(h.attempts).toEqual([{ id: LOCAL.id, ok: true }]);
    expect(h.health.isHealthy(LOCAL.id, h.clock.now())).toBe(false);
  });

  it('doGenerate: a stall after the first token is a failed attempt, because nothing reached the caller', async () => {
    const h = harness();
    const pending = h.router.doGenerate(call());
    await settle();
    h.engine.calls[0]?.token('a');
    await h.clock.advance(MINUTE);
    const result = await pending;
    expect(result.content).toEqual(CLOUD_ANSWER);
    expect(h.stalls).toEqual([{ id: LOCAL.id, phase: 'generation', silentMs: MINUTE }]);
  });

  it('tokens that keep coming for longer than the limit trip nothing', async () => {
    const h = harness();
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
    const fake = createFakeEngine({ loaded });
    const adapter = createWebllmAdapter(() => fake.inner);
    const model = adapter.createProvider().languageModel('local-a', GPU_CTX);
    const h = harness({ engine: fake, localModel: model });
    return { fake, adapter, model, h };
  };

  it('after a stall the model reads as unavailable, and a call on it rejects at once with the stall', async () => {
    const { adapter, model, h } = adapted();
    expect(adapter.canLoadEntry(LOCAL, AVAILABILITY)).toBe(true);
    const pending = h.router.doGenerate(call());
    await h.clock.advance(MINUTE);
    expect((await pending).content).toEqual(CLOUD_ANSWER);

    expect(adapter.canLoadEntry(LOCAL, AVAILABILITY)).toBe(false);
    expect(adapter.isEntryAvailable(LOCAL, AVAILABILITY)).toBe(false);
    const refused = errOf(await stateOf(model.doStream(call())));
    expect(refused).toBe(h.attempts[0]?.error);
    expect(refused).toBeInstanceOf(LocalCallStalledError);
    // The refused call never reached the engine.
    expect(h.engine.calls).toHaveLength(1);
  });

  it('when the abandoned call settles later, its answer reaches no call, and the model reads as available again', async () => {
    const { adapter, h } = adapted();
    const stalled = h.router.doGenerate(call());
    await h.clock.advance(MINUTE);
    expect((await stalled).content).toEqual(CLOUD_ANSWER);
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
    const next = h.router.doGenerate(call());
    await settle();
    expect(h.engine.calls).toHaveLength(3);
    expect(await stateOf(next)).toBe('pending');
    h.engine.calls[2]?.token('new answer');
    h.engine.calls[2]?.finish();
    expect(okOf(await stateOf(next))).toMatchObject({ content: [{ type: 'text', text: 'new answer' }] });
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
    const pending = h.router.doGenerate(call(stop.signal));
    await settle();
    stop.abort(new StopPressed('stop'));
    expect(errOf(await stateOf(pending))).toBeInstanceOf(StopPressed);
    expect(adapter.canLoadEntry(LOCAL, AVAILABILITY)).toBe(true);
  });

  it('with no other candidate, the error of the next call names the engine that is held', async () => {
    const local = harness({ withCloud: false });
    const first = Promise.resolve(local.router.doGenerate(call()));
    // It rejects while the clock moves, before the test reads it.
    first.catch(() => undefined);
    await local.clock.advance(MINUTE);
    const failure = errOf(await stateOf(first));
    expect(failure).toBeInstanceOf(RouterError);
    expect(failure instanceof RouterError && failure.attempts[0]?.error).toBeInstanceOf(LocalCallStalledError);
    expect(failure instanceof RouterError && failure.stalled).toBeInstanceOf(LocalCallStalledError);
    expect(failure instanceof Error && failure.message).toContain("held by an abandoned call of 'webllm/local-a'");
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
