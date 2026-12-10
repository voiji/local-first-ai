/**
 * Board row ai-router-3e3: a local model that fails to load.
 *
 * Three rules are pinned here.
 *   1. A local adapter hands out ONE model instance per model, so a second call,
 *      a concurrent call and the prep load all share one engine load. A new
 *      instance per call loads the model again (observed in Chromium: every call
 *      fetched the model file again).
 *   2. A local load failure does not end the call: every other candidate is tried.
 *      This already held; the test keeps it, with domain-checker's own config.
 *   3. `RouterError.detail` names each failed candidate with its cause, because
 *      `message` carries only the count.
 */

import { describe, expect, it } from 'bun:test';
import type { LanguageModelV4 } from '@ai-sdk/provider';
import transformersJsCatalogJson from '../src/adapters/transformers-js-catalog.json';
import webllmCatalogJson from '../src/adapters/webllm-catalog.json';
import type { AvailabilitySnapshot } from '../src/availability';
import { resolveConfig } from '../src/config';
import { transformersJs as transformersJsAdapter } from '../src/engines/transformers-js';
import { webllm as webllmAdapter } from '../src/engines/webllm';
import { classifyError, RouterError } from '../src/errors';
import { type AttemptEvent, createEvents, type EventEmitter } from '../src/events';
import { createHealth } from '../src/health';
import { createRoutingModel } from '../src/router';
import type { ModelId } from '../src/types/branded';
import { ALL_ENGINES, ALL_LOCAL } from './helpers/local-engines';

/** domain-checker's setup: local providers only, no GPU, a large memory budget. */
const noGpuBigMemory: AvailabilitySnapshot = {
  device: { hasGPU: false, gpuMaxBuffer: 0, memoryGB: 32, tabBudgetMB: 16384 },
  cachedModels: new Set<ModelId>(),
  promptApi: false,
  transformersJs: true,
};

const callOptions = () => ({
  prompt: [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'hi' }] }],
});

describe('local adapters hand out one model instance per model', () => {
  // In Bun the provider takes its server path, which keeps instances of its own.
  // A browser has `window`, and there the provider returns a new instance per call.
  // Defining `window` for the test selects that path, so the adapter's own map is
  // what this test sees.
  const asBrowser = <T>(run: () => T): T => {
    Object.defineProperty(globalThis, 'window', { value: globalThis, configurable: true });
    try {
      return run();
    } finally {
      Reflect.deleteProperty(globalThis, 'window');
    }
  };

  it('transformers-js: the same suffix and device give the same instance', () => {
    asBrowser(() => {
      const a = transformersJsAdapter.createProvider().languageModel('org/one-instance', { hasGPU: false });
      const b = transformersJsAdapter.createProvider().languageModel('org/one-instance', { hasGPU: false });
      expect(b).toBe(a);
    });
  });

  it('transformers-js: another suffix or another device gives another instance', () => {
    asBrowser(() => {
      const builder = transformersJsAdapter.createProvider();
      const wasm = builder.languageModel('org/one-instance', { hasGPU: false });
      expect(builder.languageModel('org/other-model', { hasGPU: false })).not.toBe(wasm);
      expect(builder.languageModel('org/one-instance', { hasGPU: true })).not.toBe(wasm);
      expect(builder.languageModel('org/one-instance', { hasGPU: true }).modelId).toBe('org/one-instance');
    });
  });

  it('webllm: the same suffix gives the same instance, another suffix another', () => {
    const catalogSuffix = webllmCatalogJson[0]?.id.slice('webllm/'.length) ?? '';
    expect(catalogSuffix).not.toBe('');
    const builder = webllmAdapter.createProvider();
    const a = builder.languageModel(catalogSuffix, { hasGPU: true });
    expect(webllmAdapter.createProvider().languageModel(catalogSuffix, { hasGPU: true })).toBe(a);
    expect(builder.languageModel('not-a-catalog-model', { hasGPU: true })).not.toBe(a);
  });
});

describe('a local model that fails to load', () => {
  // The registry, the ranking and the gates are the real ones for domain-checker's
  // config. Only the engine is replaced, through the router's own `resolveModel`
  // seam, by one that fails the way a load failure does.
  const resolved = resolveConfig({ providers: { local: ALL_LOCAL } });
  const loadFailure = (id: string) => new Error(`Failed to initialize TransformersJS model: ${id}`);
  const failingEngine = (id: string): LanguageModelV4 => ({
    specificationVersion: 'v4',
    provider: 'transformers-js',
    modelId: id,
    supportedUrls: {},
    doGenerate: () => Promise.reject(loadFailure(id)),
    doStream: () => Promise.reject(loadFailure(id)),
  });
  const router = (events: EventEmitter) =>
    createRoutingModel({
      local: ALL_ENGINES,
      registry: resolved.registry,
      health: createHealth(),
      availability: noGpuBigMemory,
      events,
      config: { privacy: resolved.privacy, costCeiling: resolved.costCeiling },
      resolveModel: (entry) => failingEngine(entry.id),
      now: () => 0,
    });
  const byQuality = [...transformersJsCatalogJson].sort((a, b) => b.quality - a.quality).map((e) => e.id);

  for (const path of ['doGenerate', 'doStream'] as const) {
    it(`${path} tries every transformers-js candidate, best first, and reports each cause`, async () => {
      const events = createEvents();
      const attempts: AttemptEvent[] = [];
      events.on('attempt', (e) => attempts.push(e));

      const failure = await router(events)
        [path](callOptions())
        .then(
          () => null,
          (e: unknown) => e,
        );

      expect(failure).toBeInstanceOf(RouterError);
      if (!(failure instanceof RouterError)) return;
      expect(failure.reason).toBe('all-exhausted');
      expect(failure.attempts.map((a) => a.candidate)).toEqual(byQuality);
      expect(attempts.map((e) => e.id)).toEqual(byQuality);
      expect(attempts.every((e) => !e.ok)).toBe(true);
      expect(failure.detail.split('\n')).toEqual(
        byQuality.map((id) => `${id}: Failed to initialize TransformersJS model: ${id}`),
      );
    });
  }
});

describe('RouterError.detail', () => {
  const attempt = (candidate: string, error: unknown) => ({
    candidate,
    error,
    classification: classifyError(error),
    durationMs: 1,
  });

  it('has one line per failed attempt: the candidate and its cause', () => {
    const e = new RouterError(
      [attempt('a/one', new Error('external data could not be resolved')), attempt('b/two', 'a thrown string')],
      'all-exhausted',
    );
    expect(e.detail).toBe('a/one: external data could not be resolved\nb/two: a thrown string');
  });

  it('is empty when no candidate was attempted', () => {
    expect(new RouterError([], 'no-eligible-candidates').detail).toBe('');
  });

  it('leaves the message as it was', () => {
    const e = new RouterError([attempt('a/one', new Error('boom'))], 'all-exhausted');
    expect(e.message).toBe('local-first-ai: all-exhausted (1 attempts)');
    expect(e.cause).toBeInstanceOf(Error);
  });
});
