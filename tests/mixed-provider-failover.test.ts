import { describe, expect, it } from 'bun:test';
import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4GenerateResult } from '@ai-sdk/provider';
import { APICallError } from '@ai-sdk/provider';
import { cerebrasAdapter } from '../src/adapters/cerebras';
import { groqAdapter } from '../src/adapters/groq';
import { openrouterAdapter } from '../src/adapters/openrouter';
import { RouterError } from '../src/errors';
import { createHealth } from '../src/health';
import type { Registry, RegistryEntry } from '../src/registry';
import { createRoutingModel, type RouterDeps } from '../src/router';
import { type ModelId, modelIdOrThrow } from '../src/types/branded';
import { ALL_ENGINES } from './helpers/local-engines';

/**
 * Mixed-provider cascade failover — the scenario the multi-adapter
 * pivot exists to serve. Verifies that when a free route 429s on one
 * provider, the router fails over across providers in quality-desc
 * order (within tier 2 / cloud), eventually reaching a paid fallback
 * if all free entries exhaust.
 *
 * Uses REAL adapter catalogs (groqAdapter, openrouterAdapter,
 * cerebrasAdapter) so the test catches catalog drift: if a regen
 * removes or renames the entries this test exercises, the test
 * breaks loudly rather than silently passing on stale data.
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

const rateLimit = (url: string) =>
  new APICallError({
    message: 'rate limited',
    url,
    requestBodyValues: {},
    statusCode: 429,
    isRetryable: true,
  });

const callOptions = (): LanguageModelV4CallOptions => ({
  prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
});

function makeDeps(entries: readonly RegistryEntry[], models: Map<ModelId, LanguageModelV4>): RouterDeps {
  const byProvider = new Map<RegistryEntry['provider'], RegistryEntry[]>();
  for (const e of entries) {
    const list = byProvider.get(e.provider) ?? [];
    list.push(e);
    byProvider.set(e.provider, list);
  }
  const registry: Registry = { byId: new Map(entries.map((e) => [e.id, e])), byProvider };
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

function firstEntry(catalog: readonly RegistryEntry[]): RegistryEntry {
  const e = catalog[0];
  if (e === undefined) throw new Error('catalog is empty');
  return e;
}

describe('mixed-provider failover cascade', () => {
  it('cascades Groq 429 → OpenRouter 429 → Cerebras success across providers in quality-desc order', async () => {
    // Take ONE entry per provider from real catalogs. Tier 2 ranking
    // is quality-desc; the cascade follows that order regardless of
    // which provider each entry belongs to.
    // The hosts hold two step values, so two entries tie. The weakest entry
    // is listed first: if the cascade followed the list, it would start there.
    const weakest = cerebrasAdapter.catalog.find((e) => e.quality < firstEntry(groqAdapter.catalog).quality);
    if (weakest === undefined) throw new Error('cerebras holds no entry below the best of groq');
    const entries = [weakest, firstEntry(groqAdapter.catalog), firstEntry(openrouterAdapter.catalog)];
    const ranked = [...entries].sort((a, b) => b.quality - a.quality);
    const [top, mid, bottom] = ranked;
    if (top === undefined || mid === undefined || bottom === undefined) throw new Error('ranked has 3 entries');

    const callOrder: string[] = [];
    const models = new Map<ModelId, LanguageModelV4>([
      [
        top.id,
        fakeModel(() => {
          callOrder.push(top.id);
          return Promise.reject(rateLimit('https://test.example/0'));
        }),
      ],
      [
        mid.id,
        fakeModel(() => {
          callOrder.push(mid.id);
          return Promise.reject(rateLimit('https://test.example/1'));
        }),
      ],
      [
        bottom.id,
        fakeModel(() => {
          callOrder.push(bottom.id);
          return Promise.resolve(okResult(`from-${bottom.provider}`));
        }),
      ],
    ]);

    const deps = makeDeps(entries, models);
    const r = createRoutingModel(deps);
    const result = await r.doGenerate(callOptions());

    const part = result.content[0];
    expect(part?.type === 'text' && part.text).toBe(`from-${bottom.provider}`);
    // Order is strictly quality-desc; mid + top rate-limited; bottom served.
    expect(callOrder).toEqual([top.id, mid.id, bottom.id]);
    // Top two marked unhealthy; bottom stays healthy.
    expect(deps.health.isHealthy(top.id, 0)).toBe(false);
    expect(deps.health.isHealthy(mid.id, 0)).toBe(false);
    expect(deps.health.isHealthy(bottom.id, 0)).toBe(true);
  });

  it('exhausts every free entry then reaches paid fallback when all free 429', async () => {
    // Synthesize a paid Anthropic-like entry sitting at lower quality
    // than every free entry. Free-tier free-for-all rate-limits;
    // cascade must reach the paid entry as last resort.
    const freeEntries = [
      firstEntry(groqAdapter.catalog),
      firstEntry(openrouterAdapter.catalog),
      firstEntry(cerebrasAdapter.catalog),
    ];
    const lowestFreeQuality = Math.min(...freeEntries.map((e) => e.quality));

    const paidId = modelIdOrThrow('anthropic/claude-sonnet-5-5');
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
      typicalFirstTokenMs: 450,
      sizeMB: null,
      vramMB: null,
      builtIn: false,
    };

    const allEntries = [...freeEntries, paidEntry];
    const callOrder: string[] = [];
    const models = new Map<ModelId, LanguageModelV4>();
    for (const e of freeEntries) {
      models.set(
        e.id,
        fakeModel(() => {
          callOrder.push(e.id);
          return Promise.reject(rateLimit(`https://test.example/${e.provider}`));
        }),
      );
    }
    models.set(
      paidId,
      fakeModel(() => {
        callOrder.push(paidId);
        return Promise.resolve(okResult('from-paid'));
      }),
    );

    const deps = makeDeps(allEntries, models);
    const r = createRoutingModel(deps);
    const result = await r.doGenerate(callOptions());

    const part = result.content[0];
    expect(part?.type === 'text' && part.text).toBe('from-paid');
    expect(callOrder[callOrder.length - 1]).toBe(paidId);
    // All free entries marked unhealthy.
    for (const e of freeEntries) expect(deps.health.isHealthy(e.id, 0)).toBe(false);
    expect(deps.health.isHealthy(paidId, 0)).toBe(true);
  });

  it('throws RouterError with all-rate-limit attempts when no paid fallback configured', async () => {
    const freeEntries = [
      firstEntry(groqAdapter.catalog),
      firstEntry(openrouterAdapter.catalog),
      firstEntry(cerebrasAdapter.catalog),
    ];
    const models = new Map<ModelId, LanguageModelV4>();
    for (const e of freeEntries) {
      models.set(
        e.id,
        fakeModel(() => Promise.reject(rateLimit(`https://test.example/${e.provider}`))),
      );
    }

    const r = createRoutingModel(makeDeps(freeEntries, models));
    try {
      await r.doGenerate(callOptions());
      throw new Error('expected RouterError');
    } catch (e) {
      expect(e).toBeInstanceOf(RouterError);
      if (e instanceof RouterError) {
        expect(e.reason).toBe('all-exhausted');
        expect(e.attempts.length).toBe(freeEntries.length);
        for (const a of e.attempts) expect(a.classification.kind).toBe('rate-limit');
      }
    }
  });
});
