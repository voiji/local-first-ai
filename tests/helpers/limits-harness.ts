import type {
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4GenerateResult,
  LanguageModelV4StreamPart,
} from '@ai-sdk/provider';
import type { AvailabilitySnapshot } from '../../src/availability';
import { createEvents, type EventMap } from '../../src/events';
import { createHealth, createSlowMarks, type Health, type SlowMarks } from '../../src/health';
import type { Registry, RegistryEntry } from '../../src/registry';
import { createRoutingModel, type RouterConfig, type RouterDeps } from '../../src/router';
import type { ModelId } from '../../src/types/branded';
import { createFakeClock, type FakeClock, settle } from './fake-clock';
import { createFakeEngine, type FakeEngine } from './fake-engine';
import { ALL_ENGINES } from './local-engines';
import { entry } from './registry-entry';

/**
 * The router of the call limit tests: one local model on a fake engine, one
 * cloud model, a clock that the test moves, and every event in a list.
 */

/** A WebLLM entry that is in the cache, so it ranks before the cloud. */
export const LOCAL = entry('webllm/local-a', { provider: 'webllm', local: true, quality: 0.6, costTier: 'free' });
export const CLOUD = entry('anthropic/cloud-a', { quality: 0.9 });

export const AVAILABILITY: AvailabilitySnapshot = {
  device: { hasGPU: true, gpuMaxBuffer: 8_000_000_000, memoryGB: 16 },
  cachedModels: new Set([LOCAL.id]),
};

export const registryOf = (entries: readonly RegistryEntry[]): Registry => {
  const byId = new Map(entries.map((e) => [e.id, e]));
  const byProvider = new Map<RegistryEntry['provider'], RegistryEntry[]>();
  for (const e of entries) byProvider.set(e.provider, [...(byProvider.get(e.provider) ?? []), e]);
  return { byId, byProvider };
};

export const cloudResult = (text: string): LanguageModelV4GenerateResult => ({
  content: [{ type: 'text', text }],
  finishReason: { unified: 'stop', raw: undefined },
  usage: {
    inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: 1, text: 1, reasoning: undefined },
  },
  warnings: [],
});

/** A cloud model that answers at once, and counts its calls. */
export const cloudModel = (): { model: LanguageModelV4; calls: () => number } => {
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

export interface Harness {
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

export const harness = (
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
    /** `false`: the router gets no event emitter and no slow marks, as `RouterDeps` allows. */
    listeners?: boolean;
    /** The time on the clock when the test starts. Default 1000. */
    startAt?: number;
    /** `false`: the router gets no timer, so it uses the `setTimeout` of the page. */
    timer?: boolean;
  } = {},
): Harness => {
  const clock = createFakeClock(opts.startAt ?? 1_000);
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
    local: ALL_ENGINES,
    health,
    ...(opts.listeners !== false && { slow, events }),
    config: { privacy: 'any', costCeiling: 'high', minLocalQuality: 0, ...opts.config },
    availability: opts.availability ?? AVAILABILITY,
    now: clock.now,
    ...(opts.timer !== false && { setTimer: clock.setTimer }),
    resolveModel: (e) => {
      const model = models.get(e.id);
      if (model === undefined) throw new Error(`test setup: no model for ${e.id}`);
      return model;
    },
  };
  const router = createRoutingModel(deps);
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

export const call = (abortSignal?: AbortSignal): LanguageModelV4CallOptions => ({
  prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
  ...(abortSignal !== undefined && { abortSignal }),
});

/** What a promise settled with, or `'pending'`. Never waits for it. */
export type Settled = 'pending' | { ok: unknown } | { err: unknown };
export const stateOf = async (p: PromiseLike<unknown>): Promise<Settled> => {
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

export const readAll = async (
  stream: ReadableStream<LanguageModelV4StreamPart>,
): Promise<LanguageModelV4StreamPart[]> => {
  const reader = stream.getReader();
  const parts: LanguageModelV4StreamPart[] = [];
  for (;;) {
    const next = await reader.read();
    if (next.done) return parts;
    parts.push(next.value);
  }
};

export class StopPressed extends Error {}
