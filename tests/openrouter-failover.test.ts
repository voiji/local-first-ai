import { describe, expect, it } from 'bun:test';
import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4GenerateResult } from '@ai-sdk/provider';
import { APICallError } from '@ai-sdk/provider';
import { openrouterAdapter } from '../src/adapters/openrouter';
import { RouterError } from '../src/errors';
import { createHealth } from '../src/health';
import type { Registry, RegistryEntry } from '../src/registry';
import { createRoutingModel, type RouterDeps } from '../src/router';
import { type ModelId, modelIdOrThrow } from '../src/types/branded';
import { ALL_ENGINES } from './helpers/local-engines';

/**
 * Failover scenarios the OpenRouter adapter unlocks:
 *
 *   429 on a free route → router marks unhealthy → next ranked
 *   OpenRouter entry tried → on cascade exhaustion, paid fallback.
 *
 * Tests use the real openrouterAdapter catalog + fake provider models
 * so we exercise routing/ranking/health without HTTP fixtures. Entries
 * are sorted by quality desc at test time — independent of catalog
 * declaration order — so reordering the catalog doesn't silently
 * break test expectations.
 */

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
  doStream: () => Promise.reject(new Error('streaming not exercised here')),
});

const rateLimit = () =>
  new APICallError({
    message: 'Rate limit exceeded for this free route',
    url: 'https://openrouter.ai/api/v1/chat/completions',
    requestBodyValues: {},
    statusCode: 429,
    isRetryable: true,
  });

const callOptions = (): LanguageModelV4CallOptions => ({
  prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
});

/** Sorted quality desc — matches the router's tier-2 ranking semantics. */
function rankedCatalog(): readonly RegistryEntry[] {
  return [...openrouterAdapter.catalog].sort((a, b) => b.quality - a.quality);
}

function makeDeps(entries: readonly RegistryEntry[], models: Map<ModelId, LanguageModelV4>): RouterDeps {
  const byProvider = new Map<RegistryEntry['provider'], RegistryEntry[]>();
  for (const e of entries) {
    const list = byProvider.get(e.provider) ?? [];
    list.push(e);
    byProvider.set(e.provider, list);
  }
  const registry: Registry = {
    byId: new Map(entries.map((e) => [e.id, e])),
    byProvider,
  };
  return {
    registry,
    local: ALL_ENGINES,
    health: createHealth(),
    config: { privacy: 'any', costCeiling: 'high' },
    now: () => 0,
    resolveModel: (e) => {
      const m = models.get(e.id);
      if (!m) throw new Error(`no fake for ${e.id}`);
      return m;
    },
  };
}

describe('OpenRouter failover scenario', () => {
  it('catalog: every entry is free, cloud, non-frontier, with quality in (0, 1)', () => {
    expect(openrouterAdapter.catalog.length).toBeGreaterThan(0);
    for (const entry of openrouterAdapter.catalog) {
      expect(['free', 'low', 'medium', 'high']).toContain(entry.costTier);
      expect(entry.provider).toBe('openrouter');
      expect(entry.local).toBe(false);
      expect(entry.frontier).toBe(false);
      expect(entry.quality).toBeGreaterThan(0);
      expect(entry.quality).toBeLessThan(1);
    }
  });

  it('rate-limited top-quality entry yields to next-quality entry', async () => {
    const ranked = rankedCatalog();
    const [top, second] = ranked;
    if (!top || !second) throw new Error('expected at least two catalog entries');

    const callOrder: string[] = [];
    const models = new Map<ModelId, LanguageModelV4>(
      ranked.map((e) => [
        e.id,
        fakeModel(() => {
          callOrder.push(e.id);
          return e.id === top.id ? Promise.reject(rateLimit()) : Promise.resolve(okResult(`from-${e.id}`));
        }),
      ]),
    );

    const r = createRoutingModel(makeDeps(ranked, models));
    const result = await r.doGenerate(callOptions());
    const part = result.content[0];
    expect(part?.type === 'text' && part.text).toBe(`from-${second.id}`);
    expect(callOrder).toEqual([top.id, second.id]);
  });

  it('cascades through every OpenRouter entry to a paid fallback when all 429', async () => {
    const ranked = rankedCatalog();
    const paidId = modelIdOrThrow('anthropic/claude-sonnet-5-5');
    // Synthetic paid entry — quality below every OpenRouter entry so
    // it sits last in ranked order. Reached only after full cascade.
    const lowestFreeQuality = Math.min(...ranked.map((e) => e.quality));
    const paidEntry: RegistryEntry = {
      id: paidId,
      provider: 'anthropic',
      local: false,
      quality: lowestFreeQuality - 0.1,
      qualitySource: 'estimated',
      capabilitySource: 'provider',
      capabilities: { tools: true, vision: true, audio: false, json: true, contextWindow: 200_000 },
      costTier: 'medium',
      frontier: false,
      typicalFirstTokenMs: 700,
      sizeMB: null,
      vramMB: null,
      builtIn: false,
    };

    const allEntries = [...ranked, paidEntry];
    const callOrder: string[] = [];
    const models = new Map<ModelId, LanguageModelV4>(
      ranked.map((e) => [
        e.id,
        fakeModel(() => {
          callOrder.push(e.id);
          return Promise.reject(rateLimit());
        }),
      ]),
    );
    models.set(
      paidId,
      fakeModel(() => {
        callOrder.push(paidId);
        return Promise.resolve(okResult('from-anthropic'));
      }),
    );

    const deps = makeDeps(allEntries, models);
    const r = createRoutingModel(deps);
    const result = await r.doGenerate(callOptions());
    const part = result.content[0];
    expect(part?.type === 'text' && part.text).toBe('from-anthropic');
    // Free entries hit in quality-desc order, paid last.
    const expectedOrder = [...ranked.map((e) => e.id), paidId];
    expect(callOrder).toEqual(expectedOrder);
    for (const e of ranked) expect(deps.health.isHealthy(e.id, 0)).toBe(false);
    expect(deps.health.isHealthy(paidId, 0)).toBe(true);
  });

  it('throws RouterError with all rate-limit attempts when only free entries configured', async () => {
    const ranked = rankedCatalog();
    const models = new Map<ModelId, LanguageModelV4>(
      ranked.map((e) => [e.id, fakeModel(() => Promise.reject(rateLimit()))]),
    );
    const r = createRoutingModel(makeDeps(ranked, models));
    try {
      await r.doGenerate(callOptions());
      throw new Error('expected RouterError');
    } catch (e) {
      expect(e).toBeInstanceOf(RouterError);
      if (e instanceof RouterError) {
        expect(e.reason).toBe('all-exhausted');
        expect(e.attempts.length).toBe(ranked.length);
        for (const a of e.attempts) expect(a.classification.kind).toBe('rate-limit');
      }
    }
  });
});
