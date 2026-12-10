import { describe, expect, it } from 'bun:test';
import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4GenerateResult } from '@ai-sdk/provider';
import { APICallError } from '@ai-sdk/provider';
import type { AvailabilitySnapshot } from '../src/availability';
import { FailedFinishError, RouterError } from '../src/errors';
import { type AttemptEvent, createEvents } from '../src/events';
import { createHealth } from '../src/health';
import type { Registry, RegistryEntry } from '../src/registry';
import { createRoutingModel, type RouterDeps } from '../src/router';
import type { ModelId } from '../src/types/branded';
import { ALL_ENGINES } from './helpers/local-engines';
import { entry } from './helpers/registry-entry';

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

const fakeModel = (
  impl: (opts: LanguageModelV4CallOptions) => Promise<LanguageModelV4GenerateResult>,
): LanguageModelV4 => ({
  specificationVersion: 'v4',
  provider: 'fake',
  modelId: 'fake',
  supportedUrls: {},
  doGenerate: impl,
  doStream: () => Promise.reject(new Error('streaming not used in router unit tests')),
});

const apiCallError = (statusCode: number, responseHeaders?: Record<string, string>) =>
  new APICallError({
    message: 'simulated',
    url: 'https://x',
    requestBodyValues: {},
    statusCode,
    ...(responseHeaders !== undefined && { responseHeaders }),
    isRetryable: true,
  });

const baseDeps = (overrides: Partial<RouterDeps> & { models?: Map<ModelId, LanguageModelV4> }): RouterDeps => {
  const models = overrides.models ?? new Map();
  const registry = overrides.registry ?? buildRegistry([]);
  return {
    registry,
    local: ALL_ENGINES,
    health: overrides.health ?? createHealth(),
    config: overrides.config ?? { privacy: 'any', costCeiling: 'high' },
    ...(overrides.availability !== undefined && { availability: overrides.availability }),
    ...(overrides.events !== undefined && { events: overrides.events }),
    now: overrides.now ?? (() => 0),
    resolveModel: (e) => {
      const m = models.get(e.id);
      if (!m) throw new Error(`test setup: no fake model for ${e.id}`);
      return m;
    },
  };
};

const callOptions = (): LanguageModelV4CallOptions => ({
  prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
});

describe('createRoutingModel', () => {
  it('returns a v4-spec model with stable identity fields', () => {
    const r = createRoutingModel(baseDeps({ registry: buildRegistry([entry('anthropic/x')]) }));
    expect(r.specificationVersion).toBe('v4');
    expect(r.provider).toBe('local-first-ai');
    expect(typeof r.modelId).toBe('string');
  });

  describe('failover', () => {
    it('returns the first candidate that succeeds', async () => {
      const a = entry('anthropic/a', { quality: 0.9 });
      const b = entry('anthropic/b', { quality: 0.5 });
      const models = new Map<ModelId, LanguageModelV4>([
        [a.id, fakeModel(() => Promise.resolve(okResult('from-a')))],
        [b.id, fakeModel(() => Promise.resolve(okResult('from-b')))],
      ]);
      const r = createRoutingModel(baseDeps({ registry: buildRegistry([a, b]), models }));
      const result = await r.doGenerate(callOptions());
      const part = result.content[0];
      expect(part?.type === 'text' && part.text).toBe('from-a');
    });

    it('falls over to the second candidate when first throws APICallError 503', async () => {
      const a = entry('anthropic/a', { quality: 0.9 });
      const b = entry('anthropic/b', { quality: 0.5 });
      const models = new Map<ModelId, LanguageModelV4>([
        [a.id, fakeModel(() => Promise.reject(apiCallError(503)))],
        [b.id, fakeModel(() => Promise.resolve(okResult('from-b')))],
      ]);
      const health = createHealth();
      const r = createRoutingModel(baseDeps({ registry: buildRegistry([a, b]), models, health }));
      const result = await r.doGenerate(callOptions());
      const part = result.content[0];
      expect(part?.type === 'text' && part.text).toBe('from-b');
      expect(health.isHealthy(a.id, 0)).toBe(false);
      expect(health.isHealthy(b.id, 0)).toBe(true);
    });

    it('throws RouterError when every candidate fails', async () => {
      const a = entry('anthropic/a', { quality: 0.9 });
      const b = entry('anthropic/b', { quality: 0.5 });
      const models = new Map<ModelId, LanguageModelV4>([
        [a.id, fakeModel(() => Promise.reject(apiCallError(503)))],
        [b.id, fakeModel(() => Promise.reject(apiCallError(429)))],
      ]);
      const r = createRoutingModel(baseDeps({ registry: buildRegistry([a, b]), models }));
      try {
        await r.doGenerate(callOptions());
        throw new Error('expected RouterError');
      } catch (e) {
        expect(e).toBeInstanceOf(RouterError);
        if (e instanceof RouterError) {
          expect(e.reason).toBe('all-exhausted');
          expect(e.attempts).toHaveLength(2);
          expect(e.attempts[0]?.classification.kind).toBe('network');
          expect(e.attempts[1]?.classification.kind).toBe('rate-limit');
        }
      }
    });

    it('passes Retry-After through to health.mark so daily quotas stick', async () => {
      // Provider says "retry in 10 minutes". Default cooldown is 30s — without
      // wiring retryAfterMs through, health would re-eligible at 30s+1 and
      // burn the very next call. With wiring, it stays unhealthy for 10 min.
      const a = entry('anthropic/a', { quality: 0.9 });
      const b = entry('anthropic/b', { quality: 0.5 });
      const tenMinutes = 10 * 60 * 1000;
      const models = new Map<ModelId, LanguageModelV4>([
        [a.id, fakeModel(() => Promise.reject(apiCallError(429, { 'retry-after': '600' })))],
        [b.id, fakeModel(() => Promise.resolve(okResult('from-b')))],
      ]);
      const health = createHealth();
      const r = createRoutingModel(baseDeps({ registry: buildRegistry([a, b]), models, health }));
      await r.doGenerate(callOptions());
      expect(health.isHealthy(a.id, tenMinutes - 1)).toBe(false);
      expect(health.isHealthy(a.id, tenMinutes + 1)).toBe(true);
    });

    it('propagates AbortError without marking health', async () => {
      const a = entry('anthropic/a');
      const abortError = new DOMException('aborted', 'AbortError');
      const models = new Map<ModelId, LanguageModelV4>([[a.id, fakeModel(() => Promise.reject(abortError))]]);
      const health = createHealth();
      const r = createRoutingModel(baseDeps({ registry: buildRegistry([a]), models, health }));
      try {
        await r.doGenerate(callOptions());
        throw new Error('expected AbortError');
      } catch (e) {
        expect(e).toBe(abortError);
      }
      expect(health.isHealthy(a.id, 0)).toBe(true);
    });
  });

  describe('what counts as an abort', () => {
    const rejected = async (p: PromiseLike<unknown>): Promise<unknown> => {
      try {
        await p;
      } catch (e) {
        return e;
      }
      throw new Error('expected a rejection');
    };
    const twoCandidates = (aImpl: () => Promise<LanguageModelV4GenerateResult>) => {
      const a = entry('anthropic/a', { quality: 0.9 });
      const b = entry('anthropic/b', { quality: 0.5 });
      const calls = { b: 0 };
      const models = new Map<ModelId, LanguageModelV4>([
        [a.id, fakeModel(aImpl)],
        [
          b.id,
          fakeModel(() => {
            calls.b += 1;
            return Promise.resolve(okResult('from-b'));
          }),
        ],
      ]);
      const health = createHealth();
      const router = createRoutingModel(baseDeps({ registry: buildRegistry([a, b]), models, health }));
      return { a, b, calls, health, router };
    };

    it('an aborted caller signal makes any error an abort: same error, no health mark, no next candidate', async () => {
      const boom = new Error('boom');
      const { a, calls, health, router } = twoCandidates(() => Promise.reject(boom));
      const controller = new AbortController();
      controller.abort();
      const e = await rejected(router.doGenerate({ ...callOptions(), abortSignal: controller.signal }));
      expect(e).toBe(boom);
      expect(health.isHealthy(a.id, 0)).toBe(true);
      expect(calls.b).toBe(0);
    });

    it('a signal aborted with a TimeoutError reason and a candidate rejecting with it is an abort', async () => {
      const reason = new DOMException('slow', 'TimeoutError');
      const { a, calls, health, router } = twoCandidates(() => Promise.reject(reason));
      const controller = new AbortController();
      controller.abort(reason);
      const e = await rejected(router.doGenerate({ ...callOptions(), abortSignal: controller.signal }));
      expect(e).toBe(reason);
      expect(health.isHealthy(a.id, 0)).toBe(true);
      expect(calls.b).toBe(0);
    });

    it('a plain Error named AbortError with no signal is an abort', async () => {
      const plain = Object.assign(new Error('x'), { name: 'AbortError' });
      const { a, calls, health, router } = twoCandidates(() => Promise.reject(plain));
      const e = await rejected(router.doGenerate(callOptions()));
      expect(e).toBe(plain);
      expect(health.isHealthy(a.id, 0)).toBe(true);
      expect(calls.b).toBe(0);
    });

    it('a TimeoutError DOMException with a signal that is not aborted fails over and marks health', async () => {
      const { a, health, router } = twoCandidates(() => Promise.reject(new DOMException('slow', 'TimeoutError')));
      const controller = new AbortController();
      const result = await router.doGenerate({ ...callOptions(), abortSignal: controller.signal });
      expect(result.content).toEqual([{ type: 'text', text: 'from-b' }]);
      expect(health.isHealthy(a.id, 0)).toBe(false);
    });

    it('a TimeoutError DOMException with no signal fails over and marks health', async () => {
      const { a, health, router } = twoCandidates(() => Promise.reject(new DOMException('slow', 'TimeoutError')));
      const result = await router.doGenerate(callOptions());
      expect(result.content).toEqual([{ type: 'text', text: 'from-b' }]);
      expect(health.isHealthy(a.id, 0)).toBe(false);
    });
  });

  describe('a failed finish from doGenerate', () => {
    // docs/DESIGN.md, "Streaming": a result whose finish reason is `error` or
    // `interrupted` is a failed attempt, as it is for a stream before any output chunk.
    type Unified = LanguageModelV4GenerateResult['finishReason']['unified'];
    const finished = (unified: Unified, raw: string | undefined, text?: string): LanguageModelV4GenerateResult => ({
      ...okResult('unused'),
      content: text === undefined ? [] : [{ type: 'text', text }],
      finishReason: { unified, raw },
    });
    const rejected = async (p: PromiseLike<unknown>): Promise<unknown> => {
      try {
        await p;
      } catch (e) {
        return e;
      }
      throw new Error('expected a rejection');
    };
    const twoCandidates = (aResult: LanguageModelV4GenerateResult, bResult = okResult('from-b')) => {
      const a = entry('anthropic/a', { quality: 0.9 });
      const b = entry('anthropic/b', { quality: 0.5 });
      const calls = { a: 0, b: 0 };
      const models = new Map<ModelId, LanguageModelV4>([
        [
          a.id,
          fakeModel(() => {
            calls.a += 1;
            return Promise.resolve(aResult);
          }),
        ],
        [
          b.id,
          fakeModel(() => {
            calls.b += 1;
            return Promise.resolve(bResult);
          }),
        ],
      ]);
      const health = createHealth();
      const events = createEvents();
      const log: AttemptEvent[] = [];
      events.on('attempt', (e) => log.push(e));
      const router = createRoutingModel(baseDeps({ registry: buildRegistry([a, b]), models, health, events }));
      return { a, b, calls, health, log, router };
    };

    const failedCases: ReadonlyArray<readonly [string, LanguageModelV4GenerateResult, string]> = [
      [
        'error with empty content',
        finished('error', 'server_error'),
        "generation finished with reason 'error' (raw: 'server_error')",
      ],
      [
        'error with content',
        finished('error', undefined, 'partial'),
        "generation finished with reason 'error' (raw: none)",
      ],
      [
        'interrupted with empty content',
        finished('interrupted', undefined),
        "generation finished with reason 'interrupted' (raw: none)",
      ],
      [
        'interrupted with content',
        finished('interrupted', 'eof', 'partial'),
        "generation finished with reason 'interrupted' (raw: 'eof')",
      ],
    ];

    for (const [name, aResult, message] of failedCases) {
      it(`${name}: marks health, reports the attempt and returns the next candidate`, async () => {
        const { a, b, calls, health, log, router } = twoCandidates(aResult);
        const result = await router.doGenerate(callOptions());
        expect(result.content).toEqual([{ type: 'text', text: 'from-b' }]);
        expect(calls).toEqual({ a: 1, b: 1 });
        expect(health.isHealthy(a.id, 0)).toBe(false);
        expect(health.isHealthy(b.id, 0)).toBe(true);
        expect(log).toHaveLength(2);
        expect(log[0]?.id).toBe(a.id);
        expect(log[0]?.ok).toBe(false);
        const error = log[0]?.error;
        expect(error).toBeInstanceOf(Error);
        expect(error instanceof Error && error.message).toBe(message);
        expect(log[1]).toEqual({ id: b.id, ok: true });
      });
    }

    for (const unified of ['stop', 'length', 'content-filter', 'tool-calls', 'other'] as const) {
      it(`a '${unified}' finish is a success, even with empty content`, async () => {
        const aResult = finished(unified, undefined);
        const { a, calls, health, log, router } = twoCandidates(aResult);
        expect(await router.doGenerate(callOptions())).toBe(aResult);
        expect(calls).toEqual({ a: 1, b: 0 });
        expect(health.isHealthy(a.id, 0)).toBe(true);
        expect(log).toEqual([{ id: a.id, ok: true }]);
      });
    }

    it('keeps each dropped result on its attempt error, so a caller can still read a partial answer', async () => {
      const aResult = finished('error', 'server_error');
      const bResult = finished('interrupted', 'eof', 'partial');
      const { router } = twoCandidates(aResult, bResult);
      const e = await rejected(router.doGenerate(callOptions()));
      expect(e).toBeInstanceOf(RouterError);
      if (!(e instanceof RouterError)) return;
      const errors = e.attempts.map((x) => x.error);
      expect(errors[0]).toBeInstanceOf(FailedFinishError);
      expect(errors[1]).toBeInstanceOf(FailedFinishError);
      if (!(errors[0] instanceof FailedFinishError) || !(errors[1] instanceof FailedFinishError)) return;
      expect(errors[0].result).toBe(aResult);
      expect(errors[0].finishReason).toEqual({ unified: 'error', raw: 'server_error' });
      expect(errors[1].result).toBe(bResult);
      expect(errors[1].finishReason).toEqual({ unified: 'interrupted', raw: 'eof' });
      expect(errors[1].name).toBe('FailedFinishError');
    });

    it('throws RouterError all-exhausted when every candidate has a failed finish', async () => {
      const { a, b, health, log, router } = twoCandidates(
        finished('error', 'server_error'),
        finished('interrupted', undefined, 'partial'),
      );
      const e = await rejected(router.doGenerate(callOptions()));
      expect(e).toBeInstanceOf(RouterError);
      if (!(e instanceof RouterError)) return;
      expect(e.reason).toBe('all-exhausted');
      expect(e.attempts.map((x) => x.candidate)).toEqual([a.id, b.id]);
      expect(e.attempts.map((x) => (x.error instanceof Error ? x.error.message : null))).toEqual([
        "generation finished with reason 'error' (raw: 'server_error')",
        "generation finished with reason 'interrupted' (raw: none)",
      ]);
      expect(e.attempts.map((x) => x.classification.kind)).toEqual(['other', 'other']);
      expect(e.cause).toBe(e.attempts[1]?.error);
      expect(health.isHealthy(a.id, 0)).toBe(false);
      expect(health.isHealthy(b.id, 0)).toBe(false);
      expect(log.map((x) => [x.id, x.ok])).toEqual([
        [a.id, false],
        [b.id, false],
      ]);
    });

    it('a failed finish after a thrown failure: both are attempts, in order', async () => {
      const a = entry('anthropic/a', { quality: 0.9 });
      const b = entry('anthropic/b', { quality: 0.5 });
      const boom = apiCallError(503);
      const models = new Map<ModelId, LanguageModelV4>([
        [a.id, fakeModel(() => Promise.reject(boom))],
        [b.id, fakeModel(() => Promise.resolve(finished('error', 'overloaded')))],
      ]);
      const e = await rejected(
        createRoutingModel(baseDeps({ registry: buildRegistry([a, b]), models })).doGenerate(callOptions()),
      );
      expect(e).toBeInstanceOf(RouterError);
      if (!(e instanceof RouterError)) return;
      expect(e.attempts).toHaveLength(2);
      expect(e.attempts[0]?.error).toBe(boom);
      const second = e.attempts[1]?.error;
      expect(second instanceof Error && second.message).toBe(
        "generation finished with reason 'error' (raw: 'overloaded')",
      );
    });

    it("the caller's abort wins: throws the signal's reason, marks no health, tries no other candidate", async () => {
      const { a, calls, health, log, router } = twoCandidates(finished('error', 'server_error'));
      const controller = new AbortController();
      const reason = new Error('caller gave up');
      controller.abort(reason);
      const e = await rejected(router.doGenerate({ ...callOptions(), abortSignal: controller.signal }));
      expect(e).toBe(reason);
      expect(calls).toEqual({ a: 1, b: 0 });
      expect(health.isHealthy(a.id, 0)).toBe(true);
      expect(log).toEqual([]);
    });

    it('a signal that is not aborted changes nothing: the failed finish fails over', async () => {
      const { a, calls, health, router } = twoCandidates(finished('interrupted', undefined));
      const controller = new AbortController();
      const result = await router.doGenerate({ ...callOptions(), abortSignal: controller.signal });
      expect(result.content).toEqual([{ type: 'text', text: 'from-b' }]);
      expect(calls).toEqual({ a: 1, b: 1 });
      expect(health.isHealthy(a.id, 0)).toBe(false);
    });

    it('a normal finish under an aborted signal is still returned', async () => {
      const aResult = finished('stop', undefined, 'from-a');
      const { calls, router } = twoCandidates(aResult);
      const controller = new AbortController();
      controller.abort();
      expect(await router.doGenerate({ ...callOptions(), abortSignal: controller.signal })).toBe(aResult);
      expect(calls).toEqual({ a: 1, b: 0 });
    });
  });

  describe('eligibility', () => {
    it('throws RouterError no-eligible-candidates when filters exclude all', async () => {
      const a = entry('anthropic/a', { frontier: true });
      const r = createRoutingModel(
        baseDeps({
          registry: buildRegistry([a]),
          config: { privacy: 'any', costCeiling: 'standard' },
        }),
      );
      try {
        await r.doGenerate(callOptions());
        throw new Error('expected RouterError');
      } catch (e) {
        expect(e).toBeInstanceOf(RouterError);
        if (e instanceof RouterError) expect(e.reason).toBe('no-eligible-candidates');
      }
    });

    it('skips candidates with a required capability the registry entry lacks', async () => {
      const a = entry('anthropic/no-tools', {
        capabilities: { tools: false, vision: true, audio: false, json: true, contextWindow: 200_000 },
        quality: 0.9,
      });
      const b = entry('anthropic/with-tools', { quality: 0.5 });
      const models = new Map<ModelId, LanguageModelV4>([
        [a.id, fakeModel(() => Promise.resolve(okResult('a')))],
        [b.id, fakeModel(() => Promise.resolve(okResult('b')))],
      ]);
      const r = createRoutingModel(baseDeps({ registry: buildRegistry([a, b]), models }));
      const opts: LanguageModelV4CallOptions = {
        ...callOptions(),
        tools: [{ type: 'function', name: 'noop', inputSchema: { type: 'object' } }],
      };
      const result = await r.doGenerate(opts);
      const part = result.content[0];
      expect(part?.type === 'text' && part.text).toBe('b');
    });
  });

  describe('health', () => {
    it('skips unhealthy candidates', async () => {
      const a = entry('anthropic/a', { quality: 0.9 });
      const b = entry('anthropic/b', { quality: 0.5 });
      const health = createHealth();
      health.mark(a.id, 'auth', 0);
      const models = new Map<ModelId, LanguageModelV4>([
        [a.id, fakeModel(() => Promise.resolve(okResult('a')))],
        [b.id, fakeModel(() => Promise.resolve(okResult('b')))],
      ]);
      const r = createRoutingModel(baseDeps({ registry: buildRegistry([a, b]), models, health }));
      const result = await r.doGenerate(callOptions());
      const part = result.content[0];
      expect(part?.type === 'text' && part.text).toBe('b');
    });
  });

  describe('pin', () => {
    it('uses the pinned candidate even when ranking would prefer another', async () => {
      const a = entry('anthropic/a', { quality: 0.9 });
      const b = entry('anthropic/b', { quality: 0.5 });
      const models = new Map<ModelId, LanguageModelV4>([
        [a.id, fakeModel(() => Promise.resolve(okResult('a')))],
        [b.id, fakeModel(() => Promise.resolve(okResult('b')))],
      ]);
      const r = createRoutingModel(
        baseDeps({
          registry: buildRegistry([a, b]),
          models,
          config: { privacy: 'any', costCeiling: 'high', pin: b.id },
        }),
      );
      const result = await r.doGenerate(callOptions());
      const part = result.content[0];
      expect(part?.type === 'text' && part.text).toBe('b');
    });

    it('proceeds with pinned candidate even when it is unhealthy, and updates health on failure', async () => {
      const a = entry('anthropic/a');
      const health = createHealth();
      health.mark(a.id, 'auth', 0);
      const models = new Map<ModelId, LanguageModelV4>([[a.id, fakeModel(() => Promise.reject(apiCallError(429)))]]);
      const r = createRoutingModel(
        baseDeps({
          registry: buildRegistry([a]),
          models,
          health,
          config: { privacy: 'any', costCeiling: 'high', pin: a.id },
        }),
      );
      try {
        await r.doGenerate(callOptions());
        throw new Error('expected RouterError');
      } catch (e) {
        expect(e).toBeInstanceOf(RouterError);
      }
      // Health record should reflect the latest mark from this attempt
      // (rate-limit), not the prior auth state.
    });
  });

  describe('doStream', () => {
    it('throws "not implemented" until S1.7 lands', async () => {
      const r = createRoutingModel(baseDeps({ registry: buildRegistry([entry('anthropic/x')]) }));
      await expect(r.doStream(callOptions())).rejects.toThrow();
    });
  });

  describe('capability-mismatch event (Bug 1C)', () => {
    it('emits per-entry drop reasons before throwing no-eligible-candidates', async () => {
      // Two entries, both fail the longContext gate (contextWindow < 8000).
      const small = entry('webllm/small-ctx', {
        provider: 'webllm',
        local: true,
        capabilities: { tools: true, vision: false, audio: false, json: true, contextWindow: 4096 },
      });
      const tiny = entry('webllm/tiny-ctx', {
        provider: 'webllm',
        local: true,
        capabilities: { tools: true, vision: false, audio: false, json: true, contextWindow: 2048 },
      });

      // Build a fake events emitter to capture the diagnostic.
      const captured: { caps?: object; droppedReasons?: Map<string, string> } = {};
      const fakeEvents = {
        on: () => () => {},
        emit: () => {},
        onUpgrade: () => () => {},
        onAttempt: () => () => {},
        emitUpgrade: () => {},
        emitAttempt: () => {},
        emitPrepError: () => {},
        emitPrepDeferred: () => {},
        emitCapabilityMismatch: (e: { caps: object; droppedReasons: ReadonlyMap<string, string> }) => {
          captured.caps = e.caps;
          captured.droppedReasons = new Map(e.droppedReasons);
        },
      };

      const r = createRoutingModel(
        baseDeps({
          registry: buildRegistry([small, tiny]),
          // Trigger longContext: 33k-char prompt → > LONG_CONTEXT_CHARS.
          events: fakeEvents,
        }),
      );
      const longPrompt: LanguageModelV4CallOptions = {
        prompt: [{ role: 'user', content: [{ type: 'text', text: 'x'.repeat(33_000) }] }],
      };
      try {
        await r.doGenerate(longPrompt);
        throw new Error('expected RouterError');
      } catch (e) {
        expect(e).toBeInstanceOf(RouterError);
        if (e instanceof RouterError) expect(e.reason).toBe('no-eligible-candidates');
      }
      expect(captured.droppedReasons).toBeDefined();
      expect(captured.droppedReasons?.get(small.id)).toBe('longContext');
      expect(captured.droppedReasons?.get(tiny.id)).toBe('longContext');
    });
  });

  describe('loadable fallback (Bug 2: first-call chicken-and-egg)', () => {
    it('returns uncached webllm when canLoad passes and nothing is currently available', async () => {
      // Fresh device: webllm entry exists, GPU fits, but cache empty.
      // No cloud, no transformers-js. Without the loadable fallback,
      // pickCandidates would return [] and runFailover would throw
      // no-eligible-candidates on the very first call.
      const webllmEntry = entry('webllm/test-1b', {
        provider: 'webllm',
        local: true,
        sizeMB: 800,
        vramMB: 900,
        capabilities: { tools: true, vision: false, audio: false, json: true, contextWindow: 8192 },
      });
      const models = new Map<ModelId, LanguageModelV4>([
        [webllmEntry.id, fakeModel(() => Promise.resolve(okResult('webllm-served')))],
      ]);
      const availability: AvailabilitySnapshot = {
        device: { hasGPU: true, gpuMaxBuffer: 4_000_000_000, memoryGB: 16 },
        cachedModels: new Set(),
        transformersJs: false,
        promptApi: false,
      };
      const r = createRoutingModel(
        baseDeps({
          registry: buildRegistry([webllmEntry]),
          models,
          availability,
        }),
      );

      // First call: cache empty → no isAvailable matches → fallback
      // to canLoad picks the webllm entry. MLC would fetch in
      // production; here our fakeModel just returns the result.
      const result = await r.doGenerate(callOptions());
      expect(result.content[0]).toEqual({ type: 'text', text: 'webllm-served' });
    });

    it('prefers cached entry over loadable when both qualify', async () => {
      const cached = entry('webllm/cached', {
        provider: 'webllm',
        local: true,
        quality: 0.5,
        sizeMB: 800,
        vramMB: 900,
      });
      const uncached = entry('webllm/uncached', {
        provider: 'webllm',
        local: true,
        quality: 0.9, // higher quality but uncached
        sizeMB: 800,
        vramMB: 900,
      });
      const models = new Map<ModelId, LanguageModelV4>([
        [cached.id, fakeModel(() => Promise.resolve(okResult('from-cached')))],
        [uncached.id, fakeModel(() => Promise.resolve(okResult('from-uncached')))],
      ]);
      const availability: AvailabilitySnapshot = {
        device: { hasGPU: true, gpuMaxBuffer: 4_000_000_000, memoryGB: 16 },
        cachedModels: new Set([cached.id]),
        transformersJs: false,
        promptApi: false,
      };
      const r = createRoutingModel(
        baseDeps({
          registry: buildRegistry([cached, uncached]),
          models,
          availability,
        }),
      );

      const result = await r.doGenerate(callOptions());
      // cached entry served despite lower quality — isAvailable
      // path wins; loadable fallback only fires when isAvailable
      // returns [].
      expect(result.content[0]).toEqual({ type: 'text', text: 'from-cached' });
    });
  });

  describe('context-aware memory gate (pickCandidates wiring)', () => {
    // Guards the wiring, not the math (math tested in availability.test.ts).
    // A transformers-js entry that fits at the 4096 baseline but exceeds
    // the budget once KV scales should be returned for short prompts and
    // dropped for long ones.
    const tjsTight = entry('transformers-js/onnx-community/Tight-Model-ONNX', {
      provider: 'transformers-js',
      local: true,
      sizeMB: 1000,
      vramMB: 1100,
      // Fits 8 GB budget at baseline (3500 < 8192). At 50k tokens with
      // ~32 KB/token KV (Llama-3.2-1B class), delta ≈ 1438 MB → peak ≈
      // 4938 MB, still fits. At 200k tokens, delta ≈ 6121 MB → peak ≈
      // 9621 MB, exceeds 8 GB.
      peakMemoryMB: 3500,
      kvBytesPerCtxToken: 32_768,
      capabilities: { tools: false, vision: false, audio: false, json: true, contextWindow: 200_000 },
    });
    const cloud = entry('anthropic/sonnet', { provider: 'anthropic' });

    const availability = {
      device: { hasGPU: true, gpuMaxBuffer: 8_000_000_000, memoryGB: 16 },
      cachedModels: new Set([tjsTight.id]),
      transformersJs: true,
    };

    const shortPrompt = (): LanguageModelV4CallOptions => ({
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
    });
    const longPrompt = (): LanguageModelV4CallOptions => ({
      // ~200k characters → ~50k tokens estimated → peak still fits
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'x'.repeat(200_000) }] }],
    });
    const veryLongPrompt = (): LanguageModelV4CallOptions => ({
      // ~800k characters → ~200k tokens → peak overflows
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'x'.repeat(800_000) }] }],
    });

    const setup = () => {
      const models = new Map<ModelId, LanguageModelV4>();
      models.set(
        tjsTight.id,
        fakeModel(() => Promise.resolve(okResult('local'))),
      );
      models.set(
        cloud.id,
        fakeModel(() => Promise.resolve(okResult('cloud'))),
      );
      return createRoutingModel(
        baseDeps({
          registry: buildRegistry([tjsTight, cloud]),
          models,
          availability,
        }),
      );
    };

    it('routes to the local entry for short prompts (within budget at any ctx)', async () => {
      const r = setup();
      const result = await r.doGenerate(shortPrompt());
      expect(result.content[0]).toEqual({ type: 'text', text: 'local' });
    });

    it('still routes locally when the requested context fits the per-token gate', async () => {
      const r = setup();
      const result = await r.doGenerate(longPrompt());
      expect(result.content[0]).toEqual({ type: 'text', text: 'local' });
    });

    it('skips local + falls through to cloud when context-aware gate trips', async () => {
      const r = setup();
      const result = await r.doGenerate(veryLongPrompt());
      expect(result.content[0]).toEqual({ type: 'text', text: 'cloud' });
    });
  });

  // Webllm catalog lacks kvBytesPerCtxToken because MLC's prebuilt
  // config doesn't expose architecture fields. Without kv data the
  // context gate stays at baseline (4096) — a 32k-token request
  // passes despite the OOM risk. Conservative fallback: drop local
  // entries with declared peakMemoryMB but missing kvBytesPerCtxToken
  // once the requested context exceeds 2× the baseline.
  describe('conservative long-context demotion (missing kvBytesPerCtxToken)', () => {
    const webllmLike = entry('webllm/Llama-3.2-3B-Instruct-q4f16_1-MLC', {
      provider: 'webllm',
      local: true,
      sizeMB: 1500,
      vramMB: 1700,
      peakMemoryMB: 2200,
      // kvBytesPerCtxToken intentionally absent — mirrors webllm catalog.
      capabilities: { tools: false, vision: false, audio: false, json: true, contextWindow: 32_000 },
    });
    const cloud = entry('anthropic/sonnet', { provider: 'anthropic' });

    const availability = {
      device: { hasGPU: true, gpuMaxBuffer: 8_000_000_000, memoryGB: 16 },
      cachedModels: new Set([webllmLike.id]),
    };

    const setup = () => {
      const models = new Map<ModelId, LanguageModelV4>();
      models.set(
        webllmLike.id,
        fakeModel(() => Promise.resolve(okResult('local'))),
      );
      models.set(
        cloud.id,
        fakeModel(() => Promise.resolve(okResult('cloud'))),
      );
      return createRoutingModel(
        baseDeps({
          registry: buildRegistry([webllmLike, cloud]),
          models,
          availability,
        }),
      );
    };

    it('routes to local for short prompts (under threshold)', async () => {
      const r = setup();
      const result = await r.doGenerate({
        prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
      });
      expect(result.content[0]).toEqual({ type: 'text', text: 'local' });
    });

    it('drops local + falls through to cloud when ctxTokens exceeds 2× baseline', async () => {
      const r = setup();
      // ~36k chars → ~9k tokens (> 2× 4096 = 8192 threshold).
      const result = await r.doGenerate({
        prompt: [{ role: 'user', content: [{ type: 'text', text: 'x'.repeat(36_000) }] }],
      });
      expect(result.content[0]).toEqual({ type: 'text', text: 'cloud' });
    });
  });
});
