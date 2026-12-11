/**
 * A refusal is not a health failure.
 *
 * `LocalWorkerHeldError` and `LocalEngineUnusableError` say "not in this page".
 * They do not say "this model is broken". Health is stored in `sessionStorage`,
 * which survives the reload that frees the Worker or the engine. So the router
 * records the attempt and marks no health for them.
 */

import { describe, expect, it } from 'bun:test';
import type {
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4GenerateResult,
  LanguageModelV4StreamPart,
} from '@ai-sdk/provider';
import {
  isLocalRefusal,
  LocalEnginePackageError,
  LocalEngineRuntimeError,
  LocalEngineUnusableError,
  LocalWorkerHeldError,
  RouterError,
} from '../src/errors';
import { type AttemptEvent, createEvents } from '../src/events';
import { createHealth, type SerializedHealth } from '../src/health';
import type { Registry, RegistryEntry } from '../src/registry';
import { createRoutingModel } from '../src/router';
import { ALL_ENGINES } from './helpers/local-engines';
import { entry } from './helpers/registry-entry';

const callOptions = (): LanguageModelV4CallOptions => ({
  prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
});

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};

const served: LanguageModelV4GenerateResult = {
  content: [{ type: 'text', text: 'from the next candidate' }],
  finishReason: { unified: 'stop', raw: undefined },
  usage,
  warnings: [],
};

const servedParts: LanguageModelV4StreamPart[] = [
  { type: 'text-start', id: 't' },
  { type: 'text-delta', id: 't', delta: 'from the next candidate' },
  { type: 'text-end', id: 't' },
  { type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage },
];

/** A model whose two calls both reject with `reason`. */
const rejecting = (reason: unknown): LanguageModelV4 => ({
  specificationVersion: 'v4',
  provider: 'fake',
  modelId: 'rejecting',
  supportedUrls: {},
  doGenerate: () => Promise.reject(reason),
  doStream: () => Promise.reject(reason),
});

const serving: LanguageModelV4 = {
  specificationVersion: 'v4',
  provider: 'fake',
  modelId: 'serving',
  supportedUrls: {},
  doGenerate: () => Promise.resolve(served),
  doStream: () =>
    Promise.resolve({
      stream: new ReadableStream<LanguageModelV4StreamPart>({
        start(controller) {
          for (const part of servedParts) controller.enqueue(part);
          controller.close();
        },
      }),
    }),
};

/** What `call` rejects with, or `null` when it resolves. */
const failure = (call: PromiseLike<unknown>): Promise<unknown> =>
  Promise.resolve(call).then(
    () => null,
    (reason: unknown) => reason,
  );

async function textOfStream(stream: ReadableStream<LanguageModelV4StreamPart>): Promise<string> {
  const reader = stream.getReader();
  let text = '';
  for (;;) {
    const next = await reader.read();
    if (next.done) return text;
    if (next.value.type === 'text-delta') text += next.value.delta;
  }
}

const first = entry('anthropic/refused', { quality: 0.9 });
const second = entry('anthropic/next', { quality: 0.5 });

/** A router over two candidates. The first rejects with `reason`. The second is `next`. */
function routerWith(reason: unknown, next: LanguageModelV4) {
  const entries: RegistryEntry[] = [first, second];
  const registry: Registry = {
    byId: new Map(entries.map((e) => [e.id, e])),
    byProvider: new Map([['anthropic', entries]]),
  };
  const written: SerializedHealth[] = [];
  const health = createHealth({ storage: { read: () => null, write: (state) => written.push(state) } });
  const events = createEvents();
  const attempts: AttemptEvent[] = [];
  events.on('attempt', (e) => attempts.push(e));
  const router = createRoutingModel({
    local: ALL_ENGINES,
    registry,
    health,
    events,
    config: { privacy: 'any', costCeiling: 'high' },
    resolveModel: (e) => (e.id === first.id ? rejecting(reason) : next),
    now: () => 0,
  });
  return { router, health, written, attempts };
}

const refusals: readonly (readonly [string, () => Error])[] = [
  ['LocalWorkerHeldError', () => new LocalWorkerHeldError('webllm', 'webllm/holder', 'webllm/refused')],
  ['LocalEngineUnusableError', () => new LocalEngineUnusableError('transformers-js', new Error('the first failure'))],
  // An engine whose package failed its import. It is a `LocalEngineUnusableError`.
  [
    'LocalEnginePackageError',
    () => new LocalEnginePackageError('webllm', '@mlc-ai/web-llm', new Error("Cannot find package '@mlc-ai/web-llm'")),
  ],
  // A WebLLM runtime older than the model library. It is a `LocalEngineUnusableError`.
  [
    'LocalEngineRuntimeError',
    () =>
      new LocalEngineRuntimeError(
        'webllm',
        'runtime.TVMTensorAllocWithScope',
        undefined,
        new Error('Cannot find global function runtime.TVMTensorAllocWithScope'),
      ),
  ],
];

describe('the one rule for "this error is a refusal"', () => {
  it('holds for the errors that say "not in this page", and for nothing else', () => {
    for (const [, make] of refusals) expect(isLocalRefusal(make())).toBe(true);
    expect(isLocalRefusal(new Error('the load failed'))).toBe(false);
    expect(isLocalRefusal(new RouterError([], 'no-eligible-candidates'))).toBe(false);
    expect(isLocalRefusal('LocalWorkerHeldError')).toBe(false);
    expect(isLocalRefusal(undefined)).toBe(false);
  });
});

for (const [name, make] of refusals) {
  describe(`a ${name} is recorded as an attempt and marks no health`, () => {
    it('doGenerate: the next candidate serves, and the refused model stays healthy', async () => {
      const { router, health, written, attempts } = routerWith(make(), serving);

      expect(await router.doGenerate(callOptions())).toEqual(served);

      expect(attempts.map((e) => [e.id, e.ok])).toEqual([
        [first.id, false],
        [second.id, true],
      ]);
      expect(health.isHealthy(first.id, 0)).toBe(true);
      expect(health.serialize()).toEqual({});
      // Nothing was written to the storage that survives a reload.
      expect(written).toEqual([]);
    });

    it('doStream: the next candidate serves, and the refused model stays healthy', async () => {
      const { router, health, written, attempts } = routerWith(make(), serving);

      const { stream } = await router.doStream(callOptions());
      expect(await textOfStream(stream)).toBe('from the next candidate');

      expect(attempts.map((e) => [e.id, e.ok])).toEqual([
        [first.id, false],
        [second.id, true],
      ]);
      expect(health.isHealthy(first.id, 0)).toBe(true);
      expect(health.serialize()).toEqual({});
      expect(written).toEqual([]);
    });

    for (const path of ['doGenerate', 'doStream'] as const) {
      it(`${path}: when every candidate fails, the refusal is in the attempts and in the detail`, async () => {
        const refusal = make();
        const broken = new Error('the next candidate is down');
        const { router, health } = routerWith(refusal, rejecting(broken));

        const outcome = await failure(router[path](callOptions()));

        expect(outcome).toBeInstanceOf(RouterError);
        if (!(outcome instanceof RouterError)) return;
        expect(outcome.reason).toBe('all-exhausted');
        expect(outcome.attempts.map((a) => [a.candidate, a.error])).toEqual([
          [first.id, refusal],
          [second.id, broken],
        ]);
        expect(outcome.detail).toBe(`${first.id}: ${refusal.message}\n${second.id}: ${broken.message}`);
        // The refusal marked nothing. The real failure is marked, as before.
        expect(health.isHealthy(first.id, 0)).toBe(true);
        expect(health.isHealthy(second.id, 0)).toBe(false);
        expect(Object.keys(health.serialize())).toEqual([second.id]);
      });
    }
  });
}
