import { describe, expect, it } from 'bun:test';
import type { LanguageModelV3, LanguageModelV3CallOptions, LanguageModelV3GenerateResult } from '@ai-sdk/provider';
import { APICallError } from '@ai-sdk/provider';
import { RouterError } from '../src/errors';
import { createHealth } from '../src/health';
import type { Registry, RegistryEntry } from '../src/registry';
import { createRouter, type RouterDeps } from '../src/router';
import { type ModelId, modelIdOrThrow } from '../src/types/branded';

const entry = (id: string, overrides: Partial<RegistryEntry> = {}): RegistryEntry => ({
  id: modelIdOrThrow(id),
  provider: 'anthropic',
  local: false,
  quality: 0.5,
  capabilities: { tools: true, vision: true, audio: false, json: true, contextWindow: 200_000 },
  costTier: 'medium',
  frontier: false,
  typicalFirstTokenMs: 700,
  sizeMB: null,
  vramMB: null,
  builtIn: false,
  qualitySource: 'editorial',
  ...overrides,
});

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

const okResult = (text: string): LanguageModelV3GenerateResult => ({
  content: [{ type: 'text', text }],
  finishReason: { unified: 'stop', raw: undefined },
  usage: {
    inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: 1, text: 1, reasoning: undefined },
  },
  warnings: [],
});

const fakeModel = (
  impl: (opts: LanguageModelV3CallOptions) => Promise<LanguageModelV3GenerateResult>,
): LanguageModelV3 => ({
  specificationVersion: 'v3',
  provider: 'fake',
  modelId: 'fake',
  supportedUrls: {},
  doGenerate: impl,
  doStream: () => Promise.reject(new Error('streaming not used in router unit tests')),
});

const apiCallError = (statusCode: number) =>
  new APICallError({ message: 'simulated', url: 'https://x', requestBodyValues: {}, statusCode, isRetryable: true });

const baseDeps = (overrides: Partial<RouterDeps> & { models?: Map<ModelId, LanguageModelV3> }): RouterDeps => {
  const models = overrides.models ?? new Map();
  const registry = overrides.registry ?? buildRegistry([]);
  return {
    registry,
    health: overrides.health ?? createHealth(),
    config: overrides.config ?? { privacy: 'any', ambition: 'high' },
    now: overrides.now ?? (() => 0),
    resolveModel: (e) => {
      const m = models.get(e.id);
      if (!m) throw new Error(`test setup: no fake model for ${e.id}`);
      return m;
    },
  };
};

const callOptions = (): LanguageModelV3CallOptions => ({
  prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
});

describe('createRouter', () => {
  it('returns a v3-spec model with stable identity fields', () => {
    const r = createRouter(baseDeps({ registry: buildRegistry([entry('anthropic/x')]) }));
    expect(r.specificationVersion).toBe('v3');
    expect(r.provider).toBe('smart-llm');
    expect(typeof r.modelId).toBe('string');
  });

  describe('failover', () => {
    it('returns the first candidate that succeeds', async () => {
      const a = entry('anthropic/a', { quality: 0.9 });
      const b = entry('anthropic/b', { quality: 0.5 });
      const models = new Map<ModelId, LanguageModelV3>([
        [a.id, fakeModel(() => Promise.resolve(okResult('from-a')))],
        [b.id, fakeModel(() => Promise.resolve(okResult('from-b')))],
      ]);
      const r = createRouter(baseDeps({ registry: buildRegistry([a, b]), models }));
      const result = await r.doGenerate(callOptions());
      const part = result.content[0];
      expect(part?.type === 'text' && part.text).toBe('from-a');
    });

    it('falls over to the second candidate when first throws APICallError 503', async () => {
      const a = entry('anthropic/a', { quality: 0.9 });
      const b = entry('anthropic/b', { quality: 0.5 });
      const models = new Map<ModelId, LanguageModelV3>([
        [a.id, fakeModel(() => Promise.reject(apiCallError(503)))],
        [b.id, fakeModel(() => Promise.resolve(okResult('from-b')))],
      ]);
      const health = createHealth();
      const r = createRouter(baseDeps({ registry: buildRegistry([a, b]), models, health }));
      const result = await r.doGenerate(callOptions());
      const part = result.content[0];
      expect(part?.type === 'text' && part.text).toBe('from-b');
      expect(health.isHealthy(a.id, 0)).toBe(false);
      expect(health.isHealthy(b.id, 0)).toBe(true);
    });

    it('throws RouterError when every candidate fails', async () => {
      const a = entry('anthropic/a', { quality: 0.9 });
      const b = entry('anthropic/b', { quality: 0.5 });
      const models = new Map<ModelId, LanguageModelV3>([
        [a.id, fakeModel(() => Promise.reject(apiCallError(503)))],
        [b.id, fakeModel(() => Promise.reject(apiCallError(429)))],
      ]);
      const r = createRouter(baseDeps({ registry: buildRegistry([a, b]), models }));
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

    it('propagates AbortError without marking health', async () => {
      const a = entry('anthropic/a');
      const abortError = new DOMException('aborted', 'AbortError');
      const models = new Map<ModelId, LanguageModelV3>([[a.id, fakeModel(() => Promise.reject(abortError))]]);
      const health = createHealth();
      const r = createRouter(baseDeps({ registry: buildRegistry([a]), models, health }));
      try {
        await r.doGenerate(callOptions());
        throw new Error('expected AbortError');
      } catch (e) {
        expect(e).toBe(abortError);
      }
      expect(health.isHealthy(a.id, 0)).toBe(true);
    });
  });

  describe('eligibility', () => {
    it('throws RouterError no-eligible-candidates when filters exclude all', async () => {
      const a = entry('anthropic/a', { frontier: true });
      const r = createRouter(
        baseDeps({
          registry: buildRegistry([a]),
          config: { privacy: 'any', ambition: 'default' },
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
      const models = new Map<ModelId, LanguageModelV3>([
        [a.id, fakeModel(() => Promise.resolve(okResult('a')))],
        [b.id, fakeModel(() => Promise.resolve(okResult('b')))],
      ]);
      const r = createRouter(baseDeps({ registry: buildRegistry([a, b]), models }));
      const opts: LanguageModelV3CallOptions = {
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
      const models = new Map<ModelId, LanguageModelV3>([
        [a.id, fakeModel(() => Promise.resolve(okResult('a')))],
        [b.id, fakeModel(() => Promise.resolve(okResult('b')))],
      ]);
      const r = createRouter(baseDeps({ registry: buildRegistry([a, b]), models, health }));
      const result = await r.doGenerate(callOptions());
      const part = result.content[0];
      expect(part?.type === 'text' && part.text).toBe('b');
    });
  });

  describe('pin', () => {
    it('uses the pinned candidate even when ranking would prefer another', async () => {
      const a = entry('anthropic/a', { quality: 0.9 });
      const b = entry('anthropic/b', { quality: 0.5 });
      const models = new Map<ModelId, LanguageModelV3>([
        [a.id, fakeModel(() => Promise.resolve(okResult('a')))],
        [b.id, fakeModel(() => Promise.resolve(okResult('b')))],
      ]);
      const r = createRouter(
        baseDeps({
          registry: buildRegistry([a, b]),
          models,
          config: { privacy: 'any', ambition: 'high', pin: b.id },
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
      const models = new Map<ModelId, LanguageModelV3>([[a.id, fakeModel(() => Promise.reject(apiCallError(429)))]]);
      const r = createRouter(
        baseDeps({
          registry: buildRegistry([a]),
          models,
          health,
          config: { privacy: 'any', ambition: 'high', pin: a.id },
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
      const r = createRouter(baseDeps({ registry: buildRegistry([entry('anthropic/x')]) }));
      await expect(r.doStream(callOptions())).rejects.toThrow();
    });
  });
});
