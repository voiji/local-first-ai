import { describe, expect, it } from 'bun:test';
import type {
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4GenerateResult,
  LanguageModelV4Prompt,
} from '@ai-sdk/provider';
import { APICallError } from '@ai-sdk/provider';
import * as fc from 'fast-check';
import type { AvailabilitySnapshot } from '../src/availability';
import { type ErrorClass, RouterError } from '../src/errors';
import {
  type AttemptEvent,
  type CapabilityMismatchEvent,
  createEvents,
  type EventEmitter,
  type PrepDeferredEvent,
} from '../src/events';
import { createHealth, type Health, type MarkOptions } from '../src/health';
import { pickPrepTargets } from '../src/prep-targets';
import { wrapWithPrepTrigger } from '../src/prep-trigger';
import type { Prepare, PrepareStatus } from '../src/prepare';
import type { Registry, RegistryEntry } from '../src/registry';
import { createRoutingModel, pickCandidates, type RouterConfig, type RouterDeps } from '../src/router';
import { createSignal } from '../src/signal';
import { type ModelId, modelIdOrThrow } from '../src/types/branded';
import { ALL_ENGINES } from './helpers/local-engines';
import { entry } from './helpers/registry-entry';

/**
 * Tests aimed at the mutants that survived the Stryker run over router.ts,
 * events.ts, prep-trigger.ts, prep-targets.ts and signal.ts. Boundary inputs
 * are built from plain numbers, never left to chance.
 */

const MIB = 1_048_576;

// ---------------------------------------------------------------- shared fakes

const buildRegistry = (entries: readonly RegistryEntry[]): Registry => {
  const byId = new Map(entries.map((e) => [e.id, e]));
  const byProvider = new Map<RegistryEntry['provider'], RegistryEntry[]>();
  for (const e of entries) {
    const list = byProvider.get(e.provider) ?? [];
    list.push(e);
    byProvider.set(e.provider, list);
  }
  return { byId, byProvider };
};

const okResult = (text: string): LanguageModelV4GenerateResult => ({
  content: [{ type: 'text', text }],
  finishReason: { unified: 'stop', raw: undefined },
  usage: {
    inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: 1, text: 1, reasoning: undefined },
  },
  warnings: [],
});

const textOf = (r: LanguageModelV4GenerateResult): string | null => {
  const part = r.content[0];
  return part?.type === 'text' ? part.text : null;
};

const fakeModel = (impl: () => Promise<LanguageModelV4GenerateResult>): LanguageModelV4 => ({
  specificationVersion: 'v4',
  provider: 'fake',
  modelId: 'fake',
  supportedUrls: {},
  doGenerate: impl,
  doStream: () => Promise.reject(new Error('streaming not used here')),
});

const apiCallError = (statusCode: number, responseHeaders?: Record<string, string>): APICallError =>
  new APICallError({
    message: 'simulated',
    url: 'https://x',
    requestBodyValues: {},
    statusCode,
    ...(responseHeaders !== undefined && { responseHeaders }),
    isRetryable: true,
  });

interface DepsInput {
  readonly entries: readonly RegistryEntry[];
  readonly models?: ReadonlyMap<ModelId, LanguageModelV4>;
  readonly health?: Health;
  readonly config?: RouterConfig;
  readonly availability?: AvailabilitySnapshot;
  readonly events?: EventEmitter;
  readonly now?: () => number;
}

const mkDeps = (input: DepsInput): RouterDeps => ({
  local: ALL_ENGINES,
  registry: buildRegistry(input.entries),
  health: input.health ?? createHealth(),
  config: input.config ?? { privacy: 'any', costCeiling: 'high' },
  ...(input.availability !== undefined && { availability: input.availability }),
  ...(input.events !== undefined && { events: input.events }),
  now: input.now ?? (() => 0),
  resolveModel: (e) => {
    const m = input.models?.get(e.id);
    if (!m) throw new Error(`test setup: no fake model for ${e.id}`);
    return m;
  },
});

const callOptions = (): LanguageModelV4CallOptions => ({
  prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
});

const rejection = async (p: PromiseLike<unknown>): Promise<unknown> => {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error('expected the promise to reject');
};

const idsOf = (entries: readonly RegistryEntry[]): string[] => entries.map((e) => e.id);

// ---------------------------------------------------------------------- events

describe('events: capability-mismatch', () => {
  it('delivers the payload to capability-mismatch subscribers only', () => {
    fc.assert(
      fc.property(
        fc.record({
          tools: fc.boolean(),
          json: fc.boolean(),
          vision: fc.boolean(),
          longContext: fc.boolean(),
        }),
        fc.array(fc.tuple(fc.string({ minLength: 1 }), fc.constantFrom('privacy', 'frontier', 'tools', 'json')), {
          maxLength: 5,
        }),
        (caps, reasons) => {
          const events = createEvents();
          const mismatches: CapabilityMismatchEvent[] = [];
          let otherFired = 0;
          events.on('capability-mismatch', (e) => mismatches.push(e));
          events.on('upgrade', () => {
            otherFired += 1;
          });
          events.on('attempt', () => {
            otherFired += 1;
          });
          const payload: CapabilityMismatchEvent = { caps, droppedReasons: new Map(reasons) };
          events.emitCapabilityMismatch(payload);
          expect(mismatches).toHaveLength(1);
          expect(mismatches[0]).toBe(payload);
          expect(otherFired).toBe(0);
        },
      ),
    );
  });
});

// ---------------------------------------------------------------- prep-targets

describe('pickPrepTargets', () => {
  const bigDevice = { hasGPU: true, gpuMaxBuffer: 8_000_000_000, memoryGB: 64 } as const;
  const availabilityOf = (
    device: AvailabilitySnapshot['device'],
    cached: readonly RegistryEntry[] = [],
  ): AvailabilitySnapshot => ({
    device,
    cachedModels: new Set(cached.map((e) => e.id)),
    promptApi: false,
    transformersJs: false,
  });
  const localEntry = (id: string, overrides: Partial<RegistryEntry> = {}): RegistryEntry =>
    entry(id, { provider: 'webllm', local: true, sizeMB: 800, vramMB: 900, ...overrides });
  const byIdOf = (entries: readonly RegistryEntry[]): Map<ModelId, RegistryEntry> =>
    new Map(entries.map((e) => [e.id, e]));
  // These properties are about the device gates. The floor is off, so the
  // policy argument of pickPrepTargets drops nothing.
  const prepTargets = (
    byId: ReadonlyMap<ModelId, RegistryEntry>,
    availability: AvailabilitySnapshot,
  ): readonly RegistryEntry[] =>
    pickPrepTargets(
      byId,
      availability,
      { privacy: 'any', costCeiling: 'standard', minLocalQuality: 0 },
      (e) => e.quality,
      ALL_ENGINES,
    );

  it('a device without a GPU yields no targets, however good the entries are', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 20_000_000_000 }),
        fc.array(fc.double({ min: 0, max: 1, noNaN: true }), { minLength: 1, maxLength: 5 }),
        (gpuMaxBuffer, qualities) => {
          const entries = qualities.map((q, i) => localEntry(`webllm/m${i}`, { quality: q }));
          const out = prepTargets(byIdOf(entries), availabilityOf({ hasGPU: false, gpuMaxBuffer, memoryGB: 64 }));
          expect(out).toEqual([]);
        },
      ),
    );
    // And the same entries do qualify once a GPU is present.
    const entries = [localEntry('webllm/a'), localEntry('webllm/b')];
    expect(prepTargets(byIdOf(entries), availabilityOf(bigDevice))).toHaveLength(2);
  });

  it('keeps only local, non-built-in, uncached entries that fit the memory budget and the GPU buffer', () => {
    const good = localEntry('webllm/good', { quality: 0.4 });
    const cloud = entry('anthropic/cloud', { quality: 0.99 });
    const builtIn = localEntry('prompt-api/gemini-nano', {
      provider: 'prompt-api',
      builtIn: true,
      quality: 0.98,
    });
    // Below `good`: a target must rank above the cached model that answers now
    // (`outranksNow`). So `cached` is left out for being cached, not for its rank.
    const cached = localEntry('webllm/cached', { quality: 0.3 });
    const tooBig = localEntry('webllm/too-big-for-ram', { quality: 0.96, peakMemoryMB: 40_000 });
    const tooWide = localEntry('webllm/too-big-for-gpu', { quality: 0.95, vramMB: 20_000 });
    const pool = [cloud, builtIn, cached, tooBig, tooWide, good];
    const out = prepTargets(byIdOf(pool), availabilityOf(bigDevice, [cached]));
    expect(idsOf(out)).toEqual([good.id]);
  });

  it('an entry that would rank below the cached model that answers now is no target', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0, max: 1, noNaN: true }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        (cachedQuality, targetQuality) => {
          const cached = localEntry('webllm/cached', { quality: cachedQuality });
          const target = localEntry('webllm/target', { quality: targetQuality });
          const out = prepTargets(byIdOf([cached, target]), availabilityOf(bigDevice, [cached]));
          // Both are tier 1 once cached, so the score decides. A tie keeps the
          // registry order, and `cached` comes first.
          expect(idsOf(out)).toEqual(targetQuality > cachedQuality ? [target.id] : []);
        },
      ),
    );
  });

  it('a local built-in entry is never a target even when everything else qualifies', () => {
    const builtIn = localEntry('prompt-api/gemini-nano', { provider: 'prompt-api', builtIn: true });
    expect(prepTargets(byIdOf([builtIn]), availabilityOf(bigDevice))).toEqual([]);
  });

  it('the GPU buffer boundary is inclusive: an entry fits at exactly vramMB MiB and not one byte less', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 8000 }), fc.integer({ min: -3, max: 3 }), (vramMB, delta) => {
        const e = localEntry('webllm/edge', { vramMB });
        const device = { hasGPU: true, gpuMaxBuffer: vramMB * MIB + delta, memoryGB: 64 };
        const chosen = prepTargets(byIdOf([e]), availabilityOf(device)).length === 1;
        expect(chosen).toBe(delta >= 0);
      }),
    );
  });

  it('an entry with no vramMB needs no GPU buffer at all', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 1_000_000_000 }), (gpuMaxBuffer) => {
        const e = localEntry('webllm/no-vram', { vramMB: null });
        const device = { hasGPU: true, gpuMaxBuffer, memoryGB: 64 };
        expect(idsOf(prepTargets(byIdOf([e]), availabilityOf(device)))).toEqual([e.id]);
      }),
    );
  });

  it('targets come out best quality first and nothing is lost', () => {
    fc.assert(
      fc.property(fc.array(fc.double({ min: 0, max: 1, noNaN: true }), { minLength: 0, maxLength: 8 }), (qualities) => {
        const entries = qualities.map((q, i) => localEntry(`webllm/m${i}`, { quality: q }));
        const out = prepTargets(byIdOf(entries), availabilityOf(bigDevice));
        expect(out).toHaveLength(entries.length);
        expect(new Set(idsOf(out))).toEqual(new Set(idsOf(entries)));
        for (let i = 1; i < out.length; i++) {
          expect(out[i - 1]?.quality).toBeGreaterThanOrEqual(out[i]?.quality ?? 0);
        }
      }),
    );
  });
});

// ----------------------------------------------------------------- prep-trigger

describe('wrapWithPrepTrigger', () => {
  const TARGET = entry('webllm/test-model', { provider: 'webllm', local: true, sizeMB: 800, vramMB: 900 });

  const makePrepare = (): { prepare: Prepare; started: ModelId[] } => {
    const started: ModelId[] = [];
    return {
      started,
      prepare: {
        start: (target) => {
          started.push(target);
        },
        exhaust: () => {},
        abort: () => {},
        status: createSignal<PrepareStatus>({ state: 'idle' }),
      },
    };
  };

  const closedStream = (): ReadableStream<never> =>
    new ReadableStream<never>({
      start(controller) {
        controller.close();
      },
    });

  const makeBase = (generate: () => Promise<LanguageModelV4GenerateResult>): LanguageModelV4 => ({
    specificationVersion: 'v4',
    provider: 'fake',
    modelId: 'fake',
    supportedUrls: {},
    doGenerate: generate,
    doStream: () => Promise.resolve({ stream: closedStream() }),
  });

  const deferredLog = (): { events: EventEmitter; log: PrepDeferredEvent[] } => {
    const events = createEvents();
    const log: PrepDeferredEvent[] = [];
    events.on('prep-deferred', (e) => log.push(e));
    return { events, log };
  };

  it('sequential: the first doGenerate announces prep-deferred before the call settles, and prep waits for it', async () => {
    const { events, log } = deferredLog();
    const { prepare, started } = makePrepare();
    let release: (r: LanguageModelV4GenerateResult) => void = () => {};
    const pending = new Promise<LanguageModelV4GenerateResult>((resolve) => {
      release = resolve;
    });
    const wrapped = wrapWithPrepTrigger(
      makeBase(() => pending),
      prepare,
      TARGET,
      'sequential',
      events,
    );
    const call = wrapped.doGenerate(callOptions());
    expect(log).toEqual([{ target: TARGET.id, reason: 'sequential' }]);
    expect(started).toEqual([]);
    release(okResult('done'));
    await call;
    expect(started).toEqual([TARGET.id]);
  });

  it('sequential: the first doStream announces prep-deferred before the stream is read', async () => {
    const { events, log } = deferredLog();
    const { prepare, started } = makePrepare();
    const wrapped = wrapWithPrepTrigger(
      makeBase(() => Promise.reject(new Error('unused'))),
      prepare,
      TARGET,
      'sequential',
      events,
    );
    const result = await wrapped.doStream(callOptions());
    expect(log).toEqual([{ target: TARGET.id, reason: 'sequential' }]);
    expect(started).toEqual([]);
    await result.stream.cancel();
  });

  it('sequential: any run of calls announces once and starts prep once', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.constantFrom('generate', 'stream', 'failing-generate'), { minLength: 1, maxLength: 6 }),
        async (calls) => {
          const { events, log } = deferredLog();
          const { prepare, started } = makePrepare();
          const base: LanguageModelV4 = {
            ...makeBase(() => Promise.resolve(okResult('ok'))),
          };
          const failing: LanguageModelV4 = { ...base, doGenerate: () => Promise.reject(new Error('boom')) };
          const wrapped = wrapWithPrepTrigger(base, prepare, TARGET, 'sequential', events);
          const wrappedFailing = wrapWithPrepTrigger(failing, prepare, TARGET, 'sequential', events);
          for (const kind of calls) {
            if (kind === 'generate') await wrapped.doGenerate(callOptions());
            else if (kind === 'stream') await (await wrapped.doStream(callOptions())).stream.cancel();
            else await rejection(wrappedFailing.doGenerate(callOptions()));
          }
          // wrapped and wrappedFailing are separate wrappers sharing one emitter and one prepare:
          // each announces exactly once, and prep starts exactly once per wrapper that was used.
          const used = new Set(calls.map((c) => (c === 'failing-generate' ? 'f' : 'w')));
          expect(log).toHaveLength(used.size);
          expect(started).toHaveLength(used.size);
        },
      ),
    );
  });

  it('concurrent: never announces prep-deferred, starts prep at once, and hands back the base stream result untouched', async () => {
    const { events, log } = deferredLog();
    const { prepare, started } = makePrepare();
    const streamResult = { stream: closedStream() };
    const base: LanguageModelV4 = {
      ...makeBase(() => Promise.resolve(okResult('ok'))),
      doStream: () => Promise.resolve(streamResult),
    };
    const wrapped = wrapWithPrepTrigger(base, prepare, TARGET, 'concurrent', events);
    const pending = wrapped.doStream(callOptions());
    expect(started).toEqual([TARGET.id]);
    expect(await pending).toBe(streamResult);
    await wrapped.doGenerate(callOptions());
    expect(started).toEqual([TARGET.id]);
    expect(log).toEqual([]);
  });
});

// ---------------------------------------------------------------------- router

describe('createRoutingModel: identity', () => {
  it('names its provider local-first-ai', () => {
    const r = createRoutingModel(mkDeps({ entries: [entry('anthropic/x')] }));
    expect(r.provider).toBe('local-first-ai');
  });
});

describe('router: no eligible candidates', () => {
  const missing = modelIdOrThrow('anthropic/missing');

  it('a pin that names no registry entry gives no candidates and an empty attempt list', async () => {
    const a = entry('anthropic/a');
    const deps = mkDeps({ entries: [a], config: { privacy: 'any', costCeiling: 'high', pin: missing } });
    expect(pickCandidates(deps, callOptions())).toEqual([]);
    const e = await rejection(createRoutingModel(deps).doGenerate(callOptions()));
    expect(e).toBeInstanceOf(RouterError);
    if (e instanceof RouterError) {
      expect(e.reason).toBe('no-eligible-candidates');
      expect(e.attempts).toEqual([]);
    }
  });

  it('a pin that names an entry gives exactly that entry', () => {
    const a = entry('anthropic/a');
    const b = entry('anthropic/b');
    const deps = mkDeps({ entries: [a, b], config: { privacy: 'any', costCeiling: 'high', pin: b.id } });
    expect(idsOf(pickCandidates(deps, callOptions()))).toEqual([b.id]);
  });

  const mismatchLog = (): { events: EventEmitter; log: CapabilityMismatchEvent[] } => {
    const events = createEvents();
    const log: CapabilityMismatchEvent[] = [];
    events.on('capability-mismatch', (e) => log.push(e));
    return { events, log };
  };

  it('with no pin, a drop is reported per entry; with a pin, nothing is diagnosed', async () => {
    const cloud = entry('anthropic/a');
    const local = { privacy: 'local', costCeiling: 'high' } as const;

    const unpinned = mismatchLog();
    const e1 = await rejection(
      createRoutingModel(mkDeps({ entries: [cloud], config: local, events: unpinned.events })).doGenerate(
        callOptions(),
      ),
    );
    expect(e1).toBeInstanceOf(RouterError);
    expect(unpinned.log).toHaveLength(1);
    expect(unpinned.log[0]?.droppedReasons.get(cloud.id)).toBe('privacy');

    const pinned = mismatchLog();
    const e2 = await rejection(
      createRoutingModel(
        mkDeps({ entries: [cloud], config: { ...local, pin: missing }, events: pinned.events }),
      ).doGenerate(callOptions()),
    );
    expect(e2).toBeInstanceOf(RouterError);
    expect(pinned.log).toEqual([]);
  });

  it('when no entry was dropped by eligibility, no capability-mismatch is reported', async () => {
    // Empty registry, and a registry whose every entry is eligible but unhealthy.
    const empty = mismatchLog();
    const e1 = await rejection(
      createRoutingModel(mkDeps({ entries: [], events: empty.events })).doGenerate(callOptions()),
    );
    expect(e1).toBeInstanceOf(RouterError);
    expect(empty.log).toEqual([]);

    const a = entry('anthropic/a');
    const health = createHealth();
    health.mark(a.id, 'auth', 0);
    const sick = mismatchLog();
    const e2 = await rejection(
      createRoutingModel(mkDeps({ entries: [a], health, events: sick.events })).doGenerate(callOptions()),
    );
    expect(e2).toBeInstanceOf(RouterError);
    if (e2 instanceof RouterError) expect(e2.reason).toBe('no-eligible-candidates');
    expect(sick.log).toEqual([]);
  });
});

describe('router: attempt events', () => {
  it('reports each failed attempt with its error, then the success, in order', async () => {
    const a = entry('anthropic/a', { quality: 0.9 });
    const b = entry('anthropic/b', { quality: 0.5 });
    const boom = apiCallError(503);
    const models = new Map<ModelId, LanguageModelV4>([
      [a.id, fakeModel(() => Promise.reject(boom))],
      [b.id, fakeModel(() => Promise.resolve(okResult('from-b')))],
    ]);
    const events = createEvents();
    const log: AttemptEvent[] = [];
    events.on('attempt', (e) => log.push(e));
    const r = createRoutingModel(mkDeps({ entries: [a, b], models, events }));
    expect(textOf(await r.doGenerate(callOptions()))).toBe('from-b');
    expect(log).toHaveLength(2);
    expect(log[0]?.id).toBe(a.id);
    expect(log[0]?.ok).toBe(false);
    expect(log[0]?.error).toBe(boom);
    expect(log[1]).toEqual({ id: b.id, ok: true });
  });
});

describe('router: what counts as an abort', () => {
  // The rule (docs/DESIGN.md, "Concurrency and abort"): an error is an abort when the caller's
  // own abortSignal is aborted, whatever the error, or when the error is named AbortError
  // (DOMException or plain Error). Anything else is a candidate failure, a DOMException
  // TimeoutError with the caller's signal not aborted included.
  const failures = [() => new DOMException('offline', 'NetworkError')];

  it('a DOMException that is not an abort moves on to the next candidate', async () => {
    for (const make of failures) {
      const a = entry('anthropic/a', { quality: 0.9 });
      const b = entry('anthropic/b', { quality: 0.5 });
      const models = new Map<ModelId, LanguageModelV4>([
        [a.id, fakeModel(() => Promise.reject(make()))],
        [b.id, fakeModel(() => Promise.resolve(okResult('from-b')))],
      ]);
      const r = createRoutingModel(mkDeps({ entries: [a, b], models }));
      expect(textOf(await r.doGenerate(callOptions()))).toBe('from-b');
    }
  });

  it('a DOMException TimeoutError with no aborted caller signal is a candidate failure: next candidate runs', async () => {
    const a = entry('anthropic/a', { quality: 0.9 });
    const b = entry('anthropic/b', { quality: 0.5 });
    const models = new Map<ModelId, LanguageModelV4>([
      [a.id, fakeModel(() => Promise.reject(new DOMException('slow', 'TimeoutError')))],
      [b.id, fakeModel(() => Promise.resolve(okResult('from-b')))],
    ]);
    const r = createRoutingModel(mkDeps({ entries: [a, b], models }));
    expect(textOf(await r.doGenerate(callOptions()))).toBe('from-b');
  });

  it('a plain Error named AbortError is rethrown as is and later candidates are never tried', async () => {
    const a = entry('anthropic/a', { quality: 0.9 });
    const b = entry('anthropic/b', { quality: 0.5 });
    const plain = Object.assign(new Error('x'), { name: 'AbortError' });
    let bCalls = 0;
    const models = new Map<ModelId, LanguageModelV4>([
      [a.id, fakeModel(() => Promise.reject(plain))],
      [
        b.id,
        fakeModel(() => {
          bCalls += 1;
          return Promise.resolve(okResult('from-b'));
        }),
      ],
    ]);
    const e = await rejection(createRoutingModel(mkDeps({ entries: [a, b], models })).doGenerate(callOptions()));
    expect(e).toBe(plain);
    expect(bCalls).toBe(0);
  });

  it('a real AbortError is rethrown as is and later candidates are never tried', async () => {
    const a = entry('anthropic/a', { quality: 0.9 });
    const b = entry('anthropic/b', { quality: 0.5 });
    const abort = new DOMException('aborted', 'AbortError');
    let bCalls = 0;
    const models = new Map<ModelId, LanguageModelV4>([
      [a.id, fakeModel(() => Promise.reject(abort))],
      [
        b.id,
        fakeModel(() => {
          bCalls += 1;
          return Promise.resolve(okResult('from-b'));
        }),
      ],
    ]);
    const e = await rejection(createRoutingModel(mkDeps({ entries: [a, b], models })).doGenerate(callOptions()));
    expect(e).toBe(abort);
    expect(bCalls).toBe(0);
  });
});

describe('router: what a failed attempt records', () => {
  const recordingHealth = () => {
    const inner = createHealth();
    const calls: Array<readonly [ModelId, ErrorClass, number, MarkOptions | undefined]> = [];
    const health: Health = {
      ...inner,
      mark(id, kind, now, opts) {
        calls.push([id, kind, now, opts]);
        inner.mark(id, kind, now, opts);
      },
    };
    return { health, calls };
  };

  it('marks the failed candidate once, with the class and the clock reading', async () => {
    const a = entry('anthropic/a', { quality: 0.9 });
    const b = entry('anthropic/b', { quality: 0.5 });
    const models = new Map<ModelId, LanguageModelV4>([
      [a.id, fakeModel(() => Promise.reject(apiCallError(503)))],
      [b.id, fakeModel(() => Promise.resolve(okResult('b')))],
    ]);
    const { health, calls } = recordingHealth();
    await createRoutingModel(mkDeps({ entries: [a, b], models, health, now: () => 42 })).doGenerate(callOptions());
    expect(calls.map(([id, kind, now]) => [id, kind, now])).toEqual([[a.id, 'network', 42]]);
  });

  it('passes the Retry-After in milliseconds as the mark options', async () => {
    const a = entry('anthropic/a', { quality: 0.9 });
    const b = entry('anthropic/b', { quality: 0.5 });
    const models = new Map<ModelId, LanguageModelV4>([
      [a.id, fakeModel(() => Promise.reject(apiCallError(429, { 'retry-after': '600' })))],
      [b.id, fakeModel(() => Promise.resolve(okResult('b')))],
    ]);
    const { health, calls } = recordingHealth();
    await createRoutingModel(mkDeps({ entries: [a, b], models, health, now: () => 7 })).doGenerate(callOptions());
    expect(calls).toEqual([[a.id, 'rate-limit', 7, { retryAfterMs: 600_000 }]]);
  });

  it('durationMs of each attempt is exactly the clock time that attempt took', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.nat(1_000_000),
        fc.array(fc.nat(1_000_000), { minLength: 1, maxLength: 4 }),
        async (startAt, durations) => {
          let clock = startAt;
          const entries = durations.map((_, i) => entry(`anthropic/m${i}`, { quality: 0.9 - i * 0.1 }));
          const models = new Map<ModelId, LanguageModelV4>(
            entries.map((e, i) => [
              e.id,
              fakeModel(() => {
                clock += durations[i] ?? 0;
                return Promise.reject(apiCallError(503));
              }),
            ]),
          );
          const router = createRoutingModel(mkDeps({ entries, models, now: () => clock }));
          const e = await rejection(router.doGenerate(callOptions()));
          expect(e).toBeInstanceOf(RouterError);
          if (e instanceof RouterError) {
            expect(e.reason).toBe('all-exhausted');
            expect(e.attempts.map((a) => a.durationMs)).toEqual(durations);
          }
        },
      ),
    );
  });
});

describe('router: doGenerate returns the first candidate that neither throws nor has a failed finish', () => {
  // The failing reasons are written out here, not read from the source.
  const FAILED = new Set(['error', 'interrupted']);
  const unified = fc.constantFrom(
    'stop' as const,
    'length' as const,
    'content-filter' as const,
    'tool-calls' as const,
    'error' as const,
    'interrupted' as const,
    'other' as const,
  );
  const outcome = fc.oneof(
    fc.record({ kind: fc.constant('throw' as const), status: fc.constantFrom(429, 500, 503) }),
    fc.record({
      kind: fc.constant('result' as const),
      unified,
      raw: fc.option(fc.constantFrom('server_error', 'eof', ''), { nil: undefined }),
      hasContent: fc.boolean(),
    }),
  );

  it('holds for any list of candidate outcomes', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(outcome, { minLength: 1, maxLength: 5 }), async (outcomes) => {
        const entries = outcomes.map((_, i) => entry(`anthropic/m${i}`, { quality: 0.9 - i * 0.1 }));
        const calls: number[] = [];
        const results = outcomes.map((o, i) =>
          o.kind === 'result'
            ? {
                ...okResult(`from-${i}`),
                content: o.hasContent ? okResult(`from-${i}`).content : [],
                finishReason: { unified: o.unified, raw: o.raw },
              }
            : null,
        );
        const models = new Map<ModelId, LanguageModelV4>(
          entries.map((e, i) => [
            e.id,
            fakeModel(() => {
              calls.push(i);
              const o = outcomes[i];
              const result = results[i];
              if (o === undefined || o.kind === 'throw' || result === null || result === undefined) {
                return Promise.reject(apiCallError(o?.kind === 'throw' ? o.status : 500));
              }
              return Promise.resolve(result);
            }),
          ]),
        );
        const health = createHealth();
        const events = createEvents();
        const log: AttemptEvent[] = [];
        events.on('attempt', (e) => log.push(e));
        const router = createRoutingModel(mkDeps({ entries, models, health, events }));

        const winner = outcomes.findIndex((o) => o.kind === 'result' && !FAILED.has(o.unified));
        const tried = winner === -1 ? outcomes.length : winner + 1;
        const failedCount = winner === -1 ? outcomes.length : winner;

        if (winner === -1) {
          const e = await rejection(router.doGenerate(callOptions()));
          expect(e).toBeInstanceOf(RouterError);
          if (e instanceof RouterError) {
            expect(e.reason).toBe('all-exhausted');
            expect(e.attempts.map((a) => a.candidate)).toEqual(idsOf(entries));
          }
        } else {
          const got = await router.doGenerate(callOptions());
          expect(got).toBe(results[winner] ?? okResult('never'));
        }
        expect(calls).toEqual(Array.from({ length: tried }, (_, i) => i));
        expect(entries.map((e) => health.isHealthy(e.id, 0))).toEqual(entries.map((_, i) => i >= failedCount));
        expect(log.map((e) => [e.id, e.ok])).toEqual(
          entries.slice(0, tried).map((e, i): [string, boolean] => [e.id, i >= failedCount]),
        );
      }),
    );
  });
});

describe('pickCandidates: available beats loadable', () => {
  const device = { hasGPU: true, gpuMaxBuffer: 4_000_000_000, memoryGB: 16 } as const;
  const webllm = (id: string, overrides: Partial<RegistryEntry> = {}): RegistryEntry =>
    entry(id, { provider: 'webllm', local: true, sizeMB: 800, vramMB: 900, ...overrides });
  const availabilityWith = (cached: readonly RegistryEntry[]): AvailabilitySnapshot => ({
    device,
    cachedModels: new Set(cached.map((e) => e.id)),
    transformersJs: false,
    promptApi: false,
  });

  it('when any cached entry can serve, no uncached entry is offered; when none can, every loadable one is', () => {
    fc.assert(
      fc.property(
        fc.array(fc.record({ quality: fc.double({ min: 0, max: 1, noNaN: true }), cached: fc.boolean() }), {
          minLength: 1,
          maxLength: 6,
        }),
        (specs) => {
          const entries = specs.map((s, i) => webllm(`webllm/m${i}`, { quality: s.quality }));
          const cached = entries.filter((_, i) => specs[i]?.cached === true);
          const deps = mkDeps({ entries, availability: availabilityWith(cached) });
          const got = idsOf(pickCandidates(deps, callOptions())).sort();
          const want = idsOf(cached.length > 0 ? cached : entries).sort();
          expect(got).toEqual(want);
        },
      ),
    );
  });

  it('the loadable fallback drops entries that are unhealthy, too wide for the GPU, or too big for memory', () => {
    // All uncached, so nothing is available now and the fallback decides. The three bad ones
    // outrank the good one on quality, so a missing filter would put them first.
    const good = webllm('webllm/good', { quality: 0.2 });
    const sick = webllm('webllm/sick', { quality: 0.9 });
    const tooWide = webllm('webllm/too-wide', { quality: 0.8, vramMB: 5000 });
    const tooBig = webllm('webllm/too-big', { quality: 0.7, peakMemoryMB: 100_000 });
    const health = createHealth();
    health.mark(sick.id, 'auth', 0);
    const deps = mkDeps({
      entries: [good, sick, tooWide, tooBig],
      health,
      availability: availabilityWith([]),
    });
    expect(idsOf(pickCandidates(deps, callOptions()))).toEqual([good.id]);
  });
});

describe('pickCandidates: the request-size estimate counts system text too', () => {
  // A cached webllm entry with a declared peak but no kv figure is dropped once the
  // estimated request passes 2 x 4096 tokens: ceil(chars / 4) + maxOutputTokens.
  // With maxOutputTokens 0 the boundary sits at 32768 characters.
  const BOUNDARY_CHARS = 32_768;
  const local = entry('webllm/Llama-3.2-3B-Instruct-q4f16_1-MLC', {
    provider: 'webllm',
    local: true,
    sizeMB: 1500,
    vramMB: 1700,
    peakMemoryMB: 2200,
    capabilities: { tools: false, vision: false, audio: false, json: true, contextWindow: 32_000 },
  });
  const cloud = entry('anthropic/sonnet');
  const availability: AvailabilitySnapshot = {
    device: { hasGPU: true, gpuMaxBuffer: 8_000_000_000, memoryGB: 16 },
    cachedModels: new Set([local.id]),
  };
  const deps = mkDeps({ entries: [local, cloud], availability });
  const keepsLocal = (prompt: LanguageModelV4Prompt): boolean =>
    idsOf(pickCandidates(deps, { prompt, maxOutputTokens: 0 })).includes(local.id);

  it('the local entry survives up to the boundary and is dropped one character past it, whichever role the text is in', () => {
    fc.assert(
      fc.property(fc.integer({ min: -3, max: 3 }), fc.nat(), (delta, seed) => {
        const total = BOUNDARY_CHARS + delta;
        const inSystem = seed % (total + 1);
        const prompt: LanguageModelV4Prompt = [
          { role: 'system', content: 's'.repeat(inSystem) },
          {
            role: 'user',
            content: [
              { type: 'text', text: 'u'.repeat(total - inSystem) },
              { type: 'file', mediaType: 'application/pdf', data: { type: 'data', data: new Uint8Array(8) } },
            ],
          },
        ];
        expect(keepsLocal(prompt)).toBe(delta <= 0);
      }),
    );
  });

  it('system text alone decides the gate', () => {
    expect(keepsLocal([{ role: 'system', content: 's'.repeat(BOUNDARY_CHARS) }])).toBe(true);
    expect(keepsLocal([{ role: 'system', content: 's'.repeat(BOUNDARY_CHARS + 1) }])).toBe(false);
  });

  it('the estimate depends on the total only, however the chars split between system, text and inline text file', () => {
    fc.assert(
      fc.property(fc.integer({ min: -3, max: 3 }), fc.nat(), fc.nat(), (delta, a, b) => {
        const total = BOUNDARY_CHARS + delta;
        const inSystem = a % (total + 1);
        const inFile = b % (total - inSystem + 1);
        const prompt: LanguageModelV4Prompt = [
          { role: 'system', content: 's'.repeat(inSystem) },
          {
            role: 'user',
            content: [
              { type: 'text', text: 'u'.repeat(total - inSystem - inFile) },
              { type: 'file', mediaType: 'text/plain', data: { type: 'text', text: 'f'.repeat(inFile) } },
            ],
          },
        ];
        expect(keepsLocal(prompt)).toBe(delta <= 0);
      }),
    );
  });

  it('an inline text file part alone decides the gate, as a text part does', () => {
    const inline = (chars: number): LanguageModelV4Prompt => [
      {
        role: 'user',
        content: [{ type: 'file', mediaType: 'text/plain', data: { type: 'text', text: 'f'.repeat(chars) } }],
      },
    ];
    expect(keepsLocal(inline(BOUNDARY_CHARS))).toBe(true);
    expect(keepsLocal(inline(BOUNDARY_CHARS + 1))).toBe(false);
  });

  it('a file part with binary data carries no text and does not count', () => {
    const file = {
      type: 'file' as const,
      mediaType: 'application/pdf',
      data: { type: 'data' as const, data: new Uint8Array(100_000) },
    };
    expect(keepsLocal([{ role: 'user', content: [file, { type: 'text', text: 'hi' }] }])).toBe(true);
  });
});
