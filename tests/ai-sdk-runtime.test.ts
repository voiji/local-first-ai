/**
 * Drives the router through the REAL `generateText` / `streamText` from the
 * installed `ai` package. Every other test calls doGenerate/doStream directly,
 * which proves the V4 shape type-checks but not that the SDK runtime accepts it.
 */
import { describe, expect, it } from 'bun:test';
import type {
  LanguageModelV4,
  LanguageModelV4GenerateResult,
  LanguageModelV4StreamPart,
  LanguageModelV4StreamResult,
  LanguageModelV4Usage,
} from '@ai-sdk/provider';
import { generateText, streamText } from 'ai';
import { createHealth } from '../src/health';
import type { Registry, RegistryEntry } from '../src/registry';
import { createRoutingModel } from '../src/router';
import type { ModelId } from '../src/types/branded';
import { ALL_ENGINES } from './helpers/local-engines';
import { entry } from './helpers/registry-entry';

const usage: LanguageModelV4Usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 2, text: 2, reasoning: undefined },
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

const streamFrom = (parts: readonly LanguageModelV4StreamPart[]): LanguageModelV4StreamResult => ({
  stream: new ReadableStream({
    start(controller) {
      for (const p of parts) controller.enqueue(p);
      controller.close();
    },
  }),
});

const okModel = (text: string): LanguageModelV4 => ({
  specificationVersion: 'v4',
  provider: 'fake',
  modelId: 'ok',
  supportedUrls: {},
  doGenerate: (): Promise<LanguageModelV4GenerateResult> =>
    Promise.resolve({
      content: [{ type: 'text', text }],
      finishReason: { unified: 'stop', raw: undefined },
      usage,
      warnings: [],
    }),
  doStream: () =>
    Promise.resolve(
      streamFrom([
        { type: 'stream-start', warnings: [] },
        { type: 'text-start', id: 't' },
        { type: 'text-delta', id: 't', delta: text },
        { type: 'text-end', id: 't' },
        { type: 'finish', usage, finishReason: { unified: 'stop', raw: undefined } },
      ]),
    ),
});

const unavailable = (): Error => Object.assign(new Error('upstream down'), { statusCode: 503 });

const failingModel = (): LanguageModelV4 => ({
  specificationVersion: 'v4',
  provider: 'fake',
  modelId: 'down',
  supportedUrls: {},
  doGenerate: () => Promise.reject(unavailable()),
  doStream: () => Promise.resolve(streamFrom([{ type: 'error', error: unavailable() }])),
});

const routerOver = (models: ReadonlyArray<readonly [RegistryEntry, LanguageModelV4]>): LanguageModelV4 => {
  const byId = new Map<ModelId, LanguageModelV4>(models.map(([e, m]) => [e.id, m]));
  return createRoutingModel({
    local: ALL_ENGINES,
    registry: buildRegistry(models.map(([e]) => e)),
    health: createHealth(),
    config: { privacy: 'any', costCeiling: 'high' },
    now: () => 0,
    resolveModel: (e) => {
      const m = byId.get(e.id);
      if (!m) throw new Error(`test setup: no fake model for ${e.id}`);
      return m;
    },
  });
};

describe('router under the real ai SDK runtime', () => {
  it('generateText returns the routed model text', async () => {
    const model = routerOver([[entry('anthropic/a'), okModel('hello from a')]]);
    const result = await generateText({ model, prompt: 'hi' });
    expect(result.text).toBe('hello from a');
  });

  it('streamText streams the routed model text', async () => {
    const model = routerOver([[entry('anthropic/a'), okModel('streamed')]]);
    const result = streamText({ model, prompt: 'hi' });
    expect(await result.text).toBe('streamed');
  });

  it('generateText fails over to the next candidate on a 503', async () => {
    const model = routerOver([
      [entry('anthropic/down', { quality: 0.9 }), failingModel()],
      [entry('anthropic/up', { quality: 0.5 }), okModel('from fallback')],
    ]);
    const result = await generateText({ model, prompt: 'hi', maxRetries: 0 });
    expect(result.text).toBe('from fallback');
  });

  it('streamText fails over to the next candidate on a pre-content error part', async () => {
    const model = routerOver([
      [entry('anthropic/down', { quality: 0.9 }), failingModel()],
      [entry('anthropic/up', { quality: 0.5 }), okModel('streamed fallback')],
    ]);
    const result = streamText({ model, prompt: 'hi', maxRetries: 0 });
    expect(await result.text).toBe('streamed fallback');
  });
});
