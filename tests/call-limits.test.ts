import { describe, expect, it } from 'bun:test';
import type {
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4GenerateResult,
  LanguageModelV4StreamPart,
} from '@ai-sdk/provider';
import type { AvailabilitySnapshot } from '../src/availability';
import { FailedFinishError, RouterError } from '../src/errors';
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
  opts: { withCloud?: boolean; engine?: FakeEngine; config?: Partial<RouterConfig>; local?: RegistryEntry } = {},
): Harness => {
  const clock = createFakeClock(1_000);
  const engine = opts.engine ?? createFakeEngine();
  const cloud = cloudModel();
  const local = opts.local ?? LOCAL;
  const entries = opts.withCloud === false ? [local] : [local, CLOUD];
  const models = new Map<ModelId, LanguageModelV4>([
    [local.id, engine.model],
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
