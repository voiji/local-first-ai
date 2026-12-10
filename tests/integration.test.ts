import { describe, expect, it } from 'bun:test';
import { createAnthropic } from '@ai-sdk/anthropic';
import { createOpenAI } from '@ai-sdk/openai';
import {
  APICallError,
  type LanguageModelV4,
  type LanguageModelV4CallOptions,
  type LanguageModelV4GenerateResult,
} from '@ai-sdk/provider';
import { classifyError, RouterError } from '../src/errors';
import { createHealth } from '../src/health';
import type { Registry, RegistryEntry } from '../src/registry';
import { createRoutingModel } from '../src/router';
import { type ModelId, modelIdOrThrow } from '../src/types/branded';
import { ALL_ENGINES } from './helpers/local-engines';

const status503 = (): Response => new Response('', { status: 503, statusText: 'Service Unavailable' });

const callOptions = (): LanguageModelV4CallOptions => ({
  prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
});

describe('real provider error shape (smoke check)', () => {
  it('@ai-sdk/anthropic propagates statusCode 503 via APICallError, classified as network', async () => {
    const client = createAnthropic({
      apiKey: 'test',
      fetch: (() => Promise.resolve(status503())) as unknown as typeof fetch,
    });
    const model = client('claude-sonnet-5-5');
    let captured: unknown;
    try {
      await model.doGenerate(callOptions());
    } catch (err) {
      captured = err;
    }
    expect(captured).toBeInstanceOf(APICallError);
    if (captured instanceof APICallError) {
      expect(captured.statusCode).toBe(503);
    }
    expect(classifyError(captured).kind).toBe('network');
  });

  it('@ai-sdk/openai propagates statusCode 429 via APICallError, classified as rate-limit', async () => {
    const client = createOpenAI({
      apiKey: 'test',
      fetch: (() =>
        Promise.resolve(new Response('', { status: 429, statusText: 'Too Many Requests' }))) as unknown as typeof fetch,
    });
    const model = client('gpt-6-luna');
    let captured: unknown;
    try {
      await model.doGenerate(callOptions());
    } catch (err) {
      captured = err;
    }
    expect(captured).toBeInstanceOf(APICallError);
    if (captured instanceof APICallError) {
      expect(captured.statusCode).toBe(429);
    }
    expect(classifyError(captured).kind).toBe('rate-limit');
  });
});

describe('end-to-end router failover with a real anthropic provider', () => {
  const okResult = (text: string): LanguageModelV4GenerateResult => ({
    content: [{ type: 'text', text }],
    finishReason: { unified: 'stop', raw: undefined },
    usage: {
      inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
      outputTokens: { total: 1, text: 1, reasoning: undefined },
    },
    warnings: [],
  });

  const fakeSuccessModel: LanguageModelV4 = {
    specificationVersion: 'v4',
    provider: 'fake',
    modelId: 'fake',
    supportedUrls: {},
    doGenerate: () => Promise.resolve(okResult('fallback-served')),
    doStream: () => Promise.reject(new Error('not used')),
  };

  const realAnthropicEntry: RegistryEntry = {
    id: modelIdOrThrow('anthropic/claude-sonnet-5-5'),
    provider: 'anthropic',
    local: false,
    quality: 0.9,
    qualitySource: 'estimated',
    capabilitySource: 'provider',
    capabilities: { tools: true, vision: true, audio: false, json: true, contextWindow: 200_000 },
    costTier: 'low',
    frontier: false,
    typicalFirstTokenMs: 600,
    sizeMB: null,
    vramMB: null,
    builtIn: false,
  };

  const fakeFallbackEntry: RegistryEntry = {
    id: modelIdOrThrow('openai/fake-fallback'),
    provider: 'openai',
    local: false,
    quality: 0.5,
    qualitySource: 'estimated',
    capabilitySource: 'provider',
    capabilities: { tools: true, vision: true, audio: false, json: true, contextWindow: 200_000 },
    costTier: 'low',
    frontier: false,
    typicalFirstTokenMs: 600,
    sizeMB: null,
    vramMB: null,
    builtIn: false,
  };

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

  it('503 from real anthropic → router classifies network, marks unhealthy, falls over to next candidate', async () => {
    const realAnthropic = createAnthropic({
      apiKey: 'test',
      fetch: (() => Promise.resolve(status503())) as unknown as typeof fetch,
    });
    const realAnthropicModel = realAnthropic('claude-sonnet-5-5');
    const models = new Map<ModelId, LanguageModelV4>([
      [realAnthropicEntry.id, realAnthropicModel],
      [fakeFallbackEntry.id, fakeSuccessModel],
    ]);
    const health = createHealth();
    const router = createRoutingModel({
      local: ALL_ENGINES,
      registry: buildRegistry([realAnthropicEntry, fakeFallbackEntry]),
      health,
      config: { privacy: 'any', costCeiling: 'high' },
      now: () => 1_000,
      resolveModel: (e) => {
        const m = models.get(e.id);
        if (!m) throw new Error(`no model for ${e.id}`);
        return m;
      },
    });

    const result = await router.doGenerate(callOptions());
    const part = result.content[0];
    expect(part?.type === 'text' && part.text).toBe('fallback-served');
    expect(health.isHealthy(realAnthropicEntry.id, 1_000)).toBe(false);
    expect(health.isHealthy(fakeFallbackEntry.id, 1_000)).toBe(true);
  });

  it('503 from real anthropic and no fallback → RouterError(all-exhausted) with a network attempt', async () => {
    const realAnthropic = createAnthropic({
      apiKey: 'test',
      fetch: (() => Promise.resolve(status503())) as unknown as typeof fetch,
    });
    const models = new Map<ModelId, LanguageModelV4>([[realAnthropicEntry.id, realAnthropic('claude-sonnet-5-5')]]);
    const router = createRoutingModel({
      local: ALL_ENGINES,
      registry: buildRegistry([realAnthropicEntry]),
      health: createHealth(),
      config: { privacy: 'any', costCeiling: 'high' },
      now: () => 0,
      resolveModel: (e) => {
        const m = models.get(e.id);
        if (!m) throw new Error(`no model for ${e.id}`);
        return m;
      },
    });

    let captured: unknown;
    try {
      await router.doGenerate(callOptions());
    } catch (err) {
      captured = err;
    }
    expect(captured).toBeInstanceOf(RouterError);
    if (captured instanceof RouterError) {
      expect(captured.reason).toBe('all-exhausted');
      expect(captured.attempts).toHaveLength(1);
      expect(captured.attempts[0]?.classification.kind).toBe('network');
      expect(captured.attempts[0]?.classification.status).toBe(503);
    }
  });
});
