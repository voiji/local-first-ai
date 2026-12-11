import { describe, expect, it } from 'bun:test';
import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4GenerateResult } from '@ai-sdk/provider';
import * as fc from 'fast-check';
import {
  type CapabilityMismatchEvent,
  type Config,
  type ControlCurrent,
  createRouter,
  InvalidConfigError,
  DEFAULT_MIN_LOCAL_QUALITY as PUBLIC_DEFAULT_MIN_LOCAL_QUALITY,
  RouterError,
  type UpgradeEvent,
} from '../src';
import { anthropicAdapter } from '../src/adapters';
import { type AvailabilitySnapshot, canLoad } from '../src/availability';
import { resolveConfig } from '../src/config';
import { createEvents } from '../src/events';
import { createHealth, type Health } from '../src/health';
import { DEFAULT_MIN_LOCAL_QUALITY } from '../src/pipeline/constants';
import { diagnoseEligibility, filterEligible, isBelowLocalFloor, type PolicyConfig } from '../src/pipeline/policy';
import { pickPrepTargets } from '../src/prep-targets';
import type { Registry, RegistryEntry } from '../src/registry';
import { createRoutingModel, pickCandidates, pickPool, type RouterDeps } from '../src/router';
import type { ModelId } from '../src/types/branded';
import { arbitraryAvailabilityWithCache, arbitraryEntry } from './arbitraries';
import { untilEvent, untilSignal } from './helpers/await-signal';
import {
  ALL_ENGINES,
  afterWarmUp,
  promptApi,
  promptApiAdapter,
  warmPromptApi,
  webllm,
  webllmAdapter,
} from './helpers/local-engines';
import { offlineAnthropic } from './helpers/offline-provider';
import { entry } from './helpers/registry-entry';

/**
 * The floor between local models and the cloud (`minLocalQuality`). A local
 * model whose score is below the floor does not serve while a cloud model is
 * eligible by policy. With no eligible cloud model the caller chose local
 * only, and the floor drops nothing.
 */

const MIB = 1024 * 1024;

const NO_CAPS = { tools: false, json: false, vision: false, longContext: false };
const TOOLS = { ...NO_CAPS, tools: true };

const callOptions = (): LanguageModelV4CallOptions => ({
  prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
});

const local = (id: string, quality: number, overrides: Partial<RegistryEntry> = {}): RegistryEntry =>
  entry(id, { provider: 'webllm', local: true, quality, costTier: 'free', sizeMB: 100, vramMB: 100, ...overrides });

const builtIn = (quality: number): RegistryEntry =>
  local('prompt-api/text', quality, { provider: 'prompt-api', builtIn: true, sizeMB: 0, vramMB: 0 });

const cloud = (id: string, overrides: Partial<RegistryEntry> = {}): RegistryEntry => entry(id, overrides);

const policy = (overrides: Partial<PolicyConfig> = {}): PolicyConfig => ({
  privacy: 'any',
  costCeiling: 'standard',
  ...overrides,
});

const idsOf = (entries: readonly RegistryEntry[]): readonly string[] => entries.map((e) => e.id);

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

const roomyDevice = { hasGPU: true, gpuMaxBuffer: 64_000 * MIB, memoryGB: 64, tabBudgetMB: 64_000 };

describe('the floor in the policy filter', () => {
  const c = cloud('anthropic/c');

  it('drops a local entry below the floor, and keeps one at the floor and one above it', () => {
    const below = local('webllm/below', 0.49);
    const equal = local('webllm/equal', 0.5);
    const above = local('webllm/above', 0.51);

    const kept = filterEligible(NO_CAPS, policy({ minLocalQuality: 0.5 }), [below, equal, above, c]);

    expect(idsOf(kept)).toEqual([equal.id, above.id, c.id]);
  });

  it('uses the default floor when the configuration names none', () => {
    const below = local('webllm/below', DEFAULT_MIN_LOCAL_QUALITY - 0.01);
    const equal = local('webllm/equal', DEFAULT_MIN_LOCAL_QUALITY);

    expect(DEFAULT_MIN_LOCAL_QUALITY).toBeGreaterThan(0);
    expect(DEFAULT_MIN_LOCAL_QUALITY).toBeLessThanOrEqual(1);
    expect(idsOf(filterEligible(NO_CAPS, policy(), [below, equal, c]))).toEqual([equal.id, c.id]);
  });

  it('the package exports the default floor, and it is the number the Config comment states', () => {
    expect(PUBLIC_DEFAULT_MIN_LOCAL_QUALITY).toBe(DEFAULT_MIN_LOCAL_QUALITY);
    expect(PUBLIC_DEFAULT_MIN_LOCAL_QUALITY).toBe(0.5);
  });

  it('compares the score the caller resolved, not the catalog quality', () => {
    const raised = local('webllm/raised', 0.1);
    const lowered = local('webllm/lowered', 0.9);
    const score = (e: RegistryEntry): number => (e.id === raised.id ? 0.8 : e.id === lowered.id ? 0.2 : e.quality);

    const kept = filterEligible(NO_CAPS, policy({ minLocalQuality: 0.5 }), [raised, lowered, c], score);

    expect(idsOf(kept)).toEqual([raised.id, c.id]);
  });

  it('never drops a cloud entry, whatever its score', () => {
    const weakCloud = cloud('anthropic/weak', { quality: 0.01 });

    expect(idsOf(filterEligible(NO_CAPS, policy({ minLocalQuality: 1 }), [weakCloud]))).toEqual([weakCloud.id]);
  });

  it('holds the built-in entry to the same rule', () => {
    const nano = builtIn(0.4);

    expect(idsOf(filterEligible(NO_CAPS, policy({ minLocalQuality: 0.5 }), [nano, c]))).toEqual([c.id]);
    expect(idsOf(filterEligible(NO_CAPS, policy({ minLocalQuality: 0.4 }), [nano, c]))).toEqual([nano.id, c.id]);
  });

  it('is off at zero', () => {
    const zero = local('webllm/zero', 0);

    expect(idsOf(filterEligible(NO_CAPS, policy({ minLocalQuality: 0 }), [zero, c]))).toEqual([zero.id, c.id]);
  });

  describe('with no cloud entry eligible by policy, drops nothing', () => {
    const weak = local('webllm/weak', 0.1, { capabilities: { ...c.capabilities, tools: true } });
    const floor = { minLocalQuality: 0.9 };

    it('no cloud entry in the set', () => {
      expect(idsOf(filterEligible(NO_CAPS, policy(floor), [weak]))).toEqual([weak.id]);
    });

    it("privacy: 'local'", () => {
      expect(idsOf(filterEligible(NO_CAPS, policy({ ...floor, privacy: 'local' }), [weak, c]))).toEqual([weak.id]);
    });

    it('every cloud entry is above the cost ceiling', () => {
      const frontier = cloud('anthropic/frontier', { frontier: true });

      expect(idsOf(filterEligible(NO_CAPS, policy(floor), [weak, frontier]))).toEqual([weak.id]);
      expect(idsOf(filterEligible(NO_CAPS, policy({ ...floor, costCeiling: 'high' }), [weak, frontier]))).toEqual([
        frontier.id,
      ]);
    });

    it('every cloud entry lacks a capability the call needs', () => {
      const noTools = cloud('anthropic/no-tools', { capabilities: { ...c.capabilities, tools: false } });

      expect(idsOf(filterEligible(TOOLS, policy(floor), [weak, noTools]))).toEqual([weak.id]);
      expect(idsOf(filterEligible(NO_CAPS, policy(floor), [weak, noTools]))).toEqual([noTools.id]);
    });
  });

  it('does not ask for a score when no cloud entry is eligible, or when the floor is off', () => {
    const weak = local('webllm/weak', 0.1);
    const asked: string[] = [];
    const score = (e: RegistryEntry): number => {
      asked.push(e.id);
      return e.quality;
    };

    filterEligible(NO_CAPS, policy({ minLocalQuality: 0.9 }), [weak], score);
    filterEligible(NO_CAPS, policy({ minLocalQuality: 0 }), [weak, c], score);
    expect(asked).toEqual([]);

    filterEligible(NO_CAPS, policy({ minLocalQuality: 0.9 }), [weak, c], score);
    expect(asked).toEqual([weak.id]);
  });

  it('the diagnosis names localFloor for each entry the floor dropped, and agrees with the filter', () => {
    const weak = local('webllm/weak', 0.1);
    const strong = local('webllm/strong', 0.9);
    const frontier = cloud('anthropic/frontier', { frontier: true });
    const entries = [weak, strong, c, frontier];
    const config = policy({ minLocalQuality: 0.5 });

    const dropped = diagnoseEligibility(NO_CAPS, config, entries);

    expect([...dropped]).toEqual([
      [weak.id, 'localFloor'],
      [frontier.id, 'frontier'],
    ]);
    expect(idsOf(filterEligible(NO_CAPS, config, entries))).toEqual(idsOf(entries.filter((e) => !dropped.has(e.id))));
  });

  it('the diagnosis keeps the other reason for a local entry that another filter dropped first', () => {
    const weakNoTools = local('webllm/weak', 0.1, { capabilities: { ...c.capabilities, tools: false } });

    expect([...diagnoseEligibility(TOOLS, policy({ minLocalQuality: 0.5 }), [weakNoTools, c])]).toEqual([
      [weakNoTools.id, 'tools'],
    ]);
  });

  it('isBelowLocalFloor is true only for a local entry strictly below the floor', () => {
    const config = policy({ minLocalQuality: 0.5 });
    const score = (e: RegistryEntry): number => e.quality;

    expect(isBelowLocalFloor(local('webllm/a', 0.49), config, score)).toBe(true);
    expect(isBelowLocalFloor(local('webllm/b', 0.5), config, score)).toBe(false);
    expect(isBelowLocalFloor(cloud('anthropic/weak', { quality: 0.1 }), config, score)).toBe(false);
    expect(isBelowLocalFloor(local('webllm/z', 0), policy({ minLocalQuality: 0 }), score)).toBe(false);
    expect(isBelowLocalFloor(local('webllm/d', DEFAULT_MIN_LOCAL_QUALITY - 0.01), policy(), score)).toBe(true);
  });

  it('a score that is not a number fails closed: the entry is below the floor', () => {
    const config = policy({ minLocalQuality: 0.5 });
    const odd = local('webllm/odd', 0.9);
    const notANumber = (): number => Number.NaN;

    expect(isBelowLocalFloor(odd, config, notANumber)).toBe(true);
    expect(idsOf(filterEligible(NO_CAPS, config, [odd, c], notANumber))).toEqual([c.id]);
    expect([...diagnoseEligibility(NO_CAPS, config, [odd, c], notANumber)]).toEqual([[odd.id, 'localFloor']]);
    // The floor is off at zero, whatever the score.
    expect(isBelowLocalFloor(odd, policy({ minLocalQuality: 0 }), notANumber)).toBe(false);
  });
});

const okResult = (text: string): LanguageModelV4GenerateResult => ({
  content: [{ type: 'text', text }],
  finishReason: { unified: 'stop', raw: undefined },
  usage: {
    inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: 1, text: 1, reasoning: undefined },
  },
  warnings: [],
});

const fakeModel = (impl: () => Promise<LanguageModelV4GenerateResult>): LanguageModelV4 => ({
  specificationVersion: 'v4',
  provider: 'fake',
  modelId: 'fake',
  supportedUrls: {},
  doGenerate: impl,
  doStream: () => Promise.reject(new Error('streaming is not used here')),
});

/** The `RouterError` a call fails with. Any other outcome fails the test. */
const routerErrorOf = async (call: PromiseLike<object>): Promise<RouterError> => {
  try {
    await call;
  } catch (err) {
    if (err instanceof RouterError) return err;
    throw err;
  }
  throw new Error('the call did not fail');
};

/** A health record that reads the given ids as unhealthy and records nothing. */
const healthWithDown = (down: ReadonlySet<string>): Health => ({
  isHealthy: (id) => !down.has(id),
  mark: () => {},
  serialize: () => ({}),
  hydrate: () => {},
  onChange: () => () => {},
});

describe('the floor in the router', () => {
  const weak = local('webllm/weak', 0.2);
  const strong = local('webllm/strong', 0.8);
  const c = cloud('anthropic/c');
  const cached = (...entries: readonly RegistryEntry[]): AvailabilitySnapshot => ({
    device: roomyDevice,
    cachedModels: new Set(entries.map((e) => e.id)),
  });
  const deps = (overrides: Partial<RouterDeps>): RouterDeps => ({
    registry: buildRegistry([weak, strong, c]),
    local: ALL_ENGINES,
    health: createHealth(),
    config: { privacy: 'any', costCeiling: 'standard', minLocalQuality: 0.5 },
    availability: cached(weak, strong),
    resolveModel: () => {
      throw new Error('test setup: no model');
    },
    now: () => 0,
    ...overrides,
  });

  it('names the pool: the models that serve now, or the fallback to models that can load', () => {
    expect(pickPool(deps({}), callOptions()).from).toBe('available');
    const fallback = pickPool(deps({ availability: cached(), health: healthWithDown(new Set([c.id])) }), callOptions());
    expect(fallback.from).toBe('loadable');
    expect(idsOf(fallback.candidates)).toEqual([strong.id]);
    const pinned = pickPool(deps({ config: { privacy: 'any', costCeiling: 'standard', pin: c.id } }), callOptions());
    expect(pinned.from).toBe('available');
  });

  it('offers the strong cached local model and the cloud, never the weak one', () => {
    expect(idsOf(pickCandidates(deps({}), callOptions()))).toEqual([strong.id, c.id]);
  });

  it('offers the weak model again when the caller turns the floor off', () => {
    const config = { privacy: 'any', costCeiling: 'standard', minLocalQuality: 0 } as const;

    expect(idsOf(pickCandidates(deps({ config }), callOptions()))).toEqual([strong.id, weak.id, c.id]);
  });

  it("compares the score from the caller's quality function", () => {
    const config: RouterDeps['config'] = {
      privacy: 'any',
      costCeiling: 'standard',
      minLocalQuality: 0.5,
      quality: (e) => (e.id === weak.id ? 0.95 : e.id === strong.id ? 0.05 : null),
    };

    expect(idsOf(pickCandidates(deps({ config }), callOptions()))).toEqual([weak.id, c.id]);
  });

  it('a pinned model bypasses the floor', () => {
    const config: RouterDeps['config'] = {
      privacy: 'any',
      costCeiling: 'standard',
      minLocalQuality: 0.5,
      pin: weak.id,
    };

    expect(idsOf(pickCandidates(deps({ config }), callOptions()))).toEqual([weak.id]);
  });

  it('with the cloud down, a weak cached local model does not serve and the call fails', async () => {
    const resolved: string[] = [];
    const events = createEvents();
    const mismatches: CapabilityMismatchEvent[] = [];
    events.on('capability-mismatch', (e) => mismatches.push(e));
    const router = createRoutingModel(
      deps({
        registry: buildRegistry([weak, c]),
        availability: cached(weak),
        events,
        resolveModel: (e) => {
          resolved.push(e.id);
          if (e.id === c.id) return fakeModel(() => Promise.reject(new Error('the cloud is down')));
          return fakeModel(() => Promise.resolve(okResult('from the weak local model')));
        },
      }),
    );

    // First call: the cloud is tried, fails, and goes into its cooldown.
    const first = await routerErrorOf(router.doGenerate(callOptions()));
    expect(first.attempts.map((a) => a.candidate)).toEqual([c.id]);

    // Second call: the cloud is unhealthy. The floor still holds, because it
    // reads policy and not health. No candidate is left.
    const second = await routerErrorOf(router.doGenerate(callOptions()));
    expect(second.attempts).toEqual([]);

    expect(resolved).toEqual([c.id]);
    // Each failed call names the model the floor held back: the first after
    // its one attempt, the second with no attempt at all.
    expect(mismatches.map((m) => [...m.droppedReasons])).toEqual([
      [[weak.id, 'localFloor']],
      [[weak.id, 'localFloor']],
    ]);
    expect(first.reason).toBe('all-exhausted');
    expect(second.reason).toBe('no-eligible-candidates');
  });

  it('with the cloud down, a stream does not come from the weak cached local model', async () => {
    const events = createEvents();
    const mismatches: CapabilityMismatchEvent[] = [];
    events.on('capability-mismatch', (e) => mismatches.push(e));
    const router = createRoutingModel(
      deps({
        registry: buildRegistry([weak, c]),
        availability: cached(weak),
        health: healthWithDown(new Set([c.id])),
        events,
      }),
    );

    const failure = await routerErrorOf(router.doStream(callOptions()));

    expect(failure.attempts).toEqual([]);
    expect(failure.reason).toBe('no-eligible-candidates');
    expect(mismatches.map((m) => ({ caps: m.caps, dropped: [...m.droppedReasons] }))).toEqual([
      { caps: NO_CAPS, dropped: [[weak.id, 'localFloor']] },
    ]);
  });

  it('a stream whose only candidate fails names the model the floor held back', async () => {
    const events = createEvents();
    const mismatches: CapabilityMismatchEvent[] = [];
    events.on('capability-mismatch', (e) => mismatches.push(e));
    const router = createRoutingModel(
      deps({
        registry: buildRegistry([weak, c]),
        availability: cached(weak),
        events,
        // `fakeModel` rejects every stream.
        resolveModel: () => fakeModel(() => Promise.reject(new Error('down'))),
      }),
    );

    const failure = await routerErrorOf(router.doStream(callOptions()));

    expect(failure.reason).toBe('all-exhausted');
    expect(failure.attempts.map((a) => a.candidate)).toEqual([c.id]);
    expect(mismatches.map((m) => [...m.droppedReasons])).toEqual([[[weak.id, 'localFloor']]]);
  });

  it('a call that tried every candidate emits no diagnosis when the floor dropped nothing', async () => {
    const frontier = cloud('anthropic/frontier', { frontier: true });
    const events = createEvents();
    const mismatches: CapabilityMismatchEvent[] = [];
    events.on('capability-mismatch', (e) => mismatches.push(e));
    const router = createRoutingModel(
      deps({
        registry: buildRegistry([c, frontier]),
        events,
        resolveModel: () => fakeModel(() => Promise.reject(new Error('down'))),
      }),
    );

    const generated = await routerErrorOf(router.doGenerate(callOptions()));
    const streamed = await routerErrorOf(router.doStream(callOptions()));

    expect(generated.reason).toBe('all-exhausted');
    expect(streamed.reason).toBe('no-eligible-candidates');
    // The second call has an empty pool (every candidate is in a cooldown),
    // so it carries the whole diagnosis. The first carries none.
    expect(mismatches.map((m) => [...m.droppedReasons])).toEqual([[[frontier.id, 'frontier']]]);
  });

  describe('the error of a failed call names the floor', () => {
    const down = (): LanguageModelV4 => ({
      ...fakeModel(() => Promise.reject(new Error('down'))),
      doStream: () => Promise.reject(new Error('down')),
    });

    for (const path of ['doGenerate', 'doStream'] as const) {
      it(`${path}: the cloud in a cooldown and one local model below the floor`, async () => {
        // No `events`: the message does not depend on a subscriber.
        const router = createRoutingModel(
          deps({
            registry: buildRegistry([weak, c]),
            availability: cached(weak),
            health: healthWithDown(new Set([c.id])),
          }),
        );

        await expect(router[path](callOptions())).rejects.toThrow(RouterError);
        const failure = await routerErrorOf(router[path](callOptions()));
        expect(failure.message).toContain('minLocalQuality');
        expect(failure.message).toBe(
          'local-first-ai: no-eligible-candidates (0 attempts); 1 local model held back by minLocalQuality 0.5',
        );
        expect(failure.attempts).toEqual([]);
      });

      it(`${path}: the cloud fails and two local models are below the floor`, async () => {
        const weaker = local('webllm/weaker', 0.1);
        const router = createRoutingModel(
          deps({
            registry: buildRegistry([weak, weaker, strong, c]),
            availability: cached(weak, weaker),
            // The default floor: the message states the number that applied.
            config: { privacy: 'any', costCeiling: 'standard' },
            health: healthWithDown(new Set([strong.id])),
            resolveModel: down,
          }),
        );

        await expect(router[path](callOptions())).rejects.toThrow(RouterError);
        const failure = await routerErrorOf(router[path](callOptions()));
        expect(failure.message).toBe(
          `local-first-ai: all-exhausted (1 attempts); 2 local models held back by minLocalQuality ${DEFAULT_MIN_LOCAL_QUALITY}`,
        );
        expect(failure.attempts.map((a) => a.candidate)).toEqual([c.id]);
        expect(failure.detail).toBe(`${c.id}: down`);
      });

      it(`${path}: the cloud fails and the models below the floor are not cached: the floor is no cause`, async () => {
        const weaker = local('webllm/weaker', 0.1);
        const router = createRoutingModel(
          deps({
            registry: buildRegistry([weak, weaker, c]),
            // Nothing cached: a lower floor would not have tried either model.
            availability: cached(),
            config: { privacy: 'any', costCeiling: 'standard' },
            resolveModel: down,
          }),
        );

        const failure = await routerErrorOf(router[path](callOptions()));
        expect(failure.message).toBe('local-first-ai: all-exhausted (1 attempts)');
        expect(failure.heldBack).toBeUndefined();
        expect(failure.attempts.map((a) => a.candidate)).toEqual([c.id]);
      });

      it(`${path}: one model below the floor is cached and one is not: the count names the cached one`, async () => {
        const weaker = local('webllm/weaker', 0.1);
        const router = createRoutingModel(
          deps({
            registry: buildRegistry([weak, weaker, c]),
            availability: cached(weak),
            config: { privacy: 'any', costCeiling: 'standard' },
            resolveModel: down,
          }),
        );

        const failure = await routerErrorOf(router[path](callOptions()));
        expect(failure.heldBack).toEqual({ count: 1, minLocalQuality: DEFAULT_MIN_LOCAL_QUALITY });
      });

      it(`${path}: the call fell back to a model that can load and it failed: a model below the floor that can load counts`, async () => {
        // The cloud is in a cooldown and nothing is cached, so the pool is the
        // fallback to models that can load. A lower floor would have put the
        // weak model in that pool too.
        const router = createRoutingModel(
          deps({
            availability: cached(),
            health: healthWithDown(new Set([c.id])),
            resolveModel: down,
          }),
        );

        const failure = await routerErrorOf(router[path](callOptions()));
        expect(failure.attempts.map((a) => a.candidate)).toEqual([strong.id]);
        expect(failure.message).toBe(
          'local-first-ai: all-exhausted (1 attempts); 1 local model held back by minLocalQuality 0.5',
        );
      });

      it(`${path}: no attempt, and the model below the floor is not cached but can load: it counts`, async () => {
        const router = createRoutingModel(
          deps({
            registry: buildRegistry([weak, c]),
            availability: cached(),
            health: healthWithDown(new Set([c.id])),
          }),
        );

        const failure = await routerErrorOf(router[path](callOptions()));
        expect(failure.message).toBe(
          'local-first-ai: no-eligible-candidates (0 attempts); 1 local model held back by minLocalQuality 0.5',
        );
      });

      it(`${path}: no attempt, and the model below the floor cannot load on this device: the floor is no cause`, async () => {
        const router = createRoutingModel(
          deps({
            registry: buildRegistry([weak, c]),
            availability: { device: { ...roomyDevice, hasGPU: false }, cachedModels: new Set() },
            health: healthWithDown(new Set([c.id])),
          }),
        );

        const failure = await routerErrorOf(router[path](callOptions()));
        expect(failure.message).toBe('local-first-ai: no-eligible-candidates (0 attempts)');
        expect(failure.heldBack).toBeUndefined();
      });

      it(`${path}: with no local model held back, the message is as it was`, async () => {
        // The floor is off, so the weak model is tried too.
        const off = createRoutingModel(
          deps({
            registry: buildRegistry([weak, c]),
            availability: cached(weak),
            config: { privacy: 'any', costCeiling: 'standard', minLocalQuality: 0 },
            resolveModel: down,
          }),
        );
        expect((await routerErrorOf(off[path](callOptions()))).message).toBe(
          'local-first-ai: all-exhausted (2 attempts)',
        );

        // The floor is on and no local model is below it.
        const none = createRoutingModel(
          deps({
            registry: buildRegistry([strong, c]),
            availability: cached(strong),
            health: healthWithDown(new Set([strong.id, c.id])),
          }),
        );
        expect((await routerErrorOf(none[path](callOptions()))).message).toBe(
          'local-first-ai: no-eligible-candidates (0 attempts)',
        );

        // No cloud model is eligible, so the floor holds nothing back.
        const localOnly = createRoutingModel(
          deps({
            registry: buildRegistry([weak]),
            availability: cached(weak),
            resolveModel: down,
          }),
        );
        expect((await routerErrorOf(localOnly[path](callOptions()))).message).toBe(
          'local-first-ai: all-exhausted (1 attempts)',
        );
      });

      it(`${path}: a pinned call that fails does not name the floor`, async () => {
        const router = createRoutingModel(
          deps({
            registry: buildRegistry([weak, c]),
            availability: cached(weak),
            config: { privacy: 'any', costCeiling: 'standard', minLocalQuality: 0.5, pin: c.id },
            resolveModel: down,
          }),
        );
        expect((await routerErrorOf(router[path](callOptions()))).message).toBe(
          'local-first-ai: all-exhausted (1 attempts)',
        );
      });
    }
  });

  it('a pinned call that fails emits no diagnosis', async () => {
    const events = createEvents();
    const mismatches: CapabilityMismatchEvent[] = [];
    events.on('capability-mismatch', (e) => mismatches.push(e));
    const router = createRoutingModel(
      deps({
        config: { privacy: 'any', costCeiling: 'standard', minLocalQuality: 0.5, pin: c.id },
        events,
        resolveModel: () => fakeModel(() => Promise.reject(new Error('down'))),
      }),
    );

    await routerErrorOf(router.doGenerate(callOptions()));
    await routerErrorOf(router.doStream(callOptions()));

    expect(mismatches).toEqual([]);
  });

  it('the diagnosis compares the score of the call, under a quality function that reads its capabilities', async () => {
    // By catalog quality, and by the score outside any call, the local model
    // passes the floor. Only the score for a call with tools is below it.
    const good = local('webllm/good', 0.9);
    const events = createEvents();
    const mismatches: CapabilityMismatchEvent[] = [];
    events.on('capability-mismatch', (e) => mismatches.push(e));
    const router = createRoutingModel(
      deps({
        registry: buildRegistry([good, c]),
        availability: cached(good),
        health: healthWithDown(new Set([c.id])),
        config: {
          privacy: 'any',
          costCeiling: 'standard',
          minLocalQuality: 0.5,
          quality: (e, ctx) => (e.id === good.id && ctx.required.tools ? 0.1 : null),
        },
        events,
      }),
    );
    const withTools: LanguageModelV4CallOptions = {
      ...callOptions(),
      tools: [{ type: 'function', name: 't', inputSchema: { type: 'object', properties: {} } }],
    };

    const generated = await routerErrorOf(router.doGenerate(withTools));
    const streamed = await routerErrorOf(router.doStream(withTools));

    expect(generated.attempts).toEqual([]);
    expect(streamed.attempts).toEqual([]);
    expect(mismatches.map((m) => ({ caps: m.caps, dropped: [...m.droppedReasons] }))).toEqual([
      { caps: TOOLS, dropped: [[good.id, 'localFloor']] },
      { caps: TOOLS, dropped: [[good.id, 'localFloor']] },
    ]);
  });

  it('property: the floor holds back every local entry below it while a cloud entry is eligible, and no other entry', () => {
    const clamp = (n: number): number => Math.min(1, Math.max(0, n));
    // A score on the floor, just beside it, or anywhere from 0 to 1.
    const scoreNear = (floor: number): fc.Arbitrary<number> =>
      fc.oneof(
        fc.constantFrom(floor, clamp(floor - 0.01), clamp(floor + 0.01), clamp(floor - 0.2), clamp(floor + 0.2)),
        fc.double({ min: 0, max: 1, noNaN: true }),
      );
    // Every local entry serves now: cached, on a device with room, with both engine flags.
    const allServable = (entries: readonly RegistryEntry[]): AvailabilitySnapshot => ({
      device: roomyDevice,
      cachedModels: new Set(entries.map((e) => e.id)),
      promptApi: true,
      transformersJs: true,
    });

    const cloudEntry = arbitraryEntry().filter((e) => !e.local);

    const scenario = fc
      .record({
        // Mostly a floor that can hold something back. Off (0) is the rare case.
        floor: fc.oneof(
          { weight: 2, arbitrary: fc.constant(undefined) },
          { weight: 4, arbitrary: fc.constantFrom(0.3, 0.5, 0.8, 1) },
          { weight: 2, arbitrary: fc.double({ min: 0, max: 1, noNaN: true }) },
          { weight: 1, arbitrary: fc.constant(0) },
        ),
        // At least one local entry, always. Cloud entries are likely, not certain.
        raw: fc
          .tuple(
            fc.array(
              arbitraryEntry().filter((e) => e.local),
              { minLength: 1, maxLength: 4 },
            ),
            fc.oneof(
              { weight: 3, arbitrary: fc.array(cloudEntry, { minLength: 1, maxLength: 3 }) },
              { weight: 1, arbitrary: fc.constant([]) },
            ),
            fc.array(arbitraryEntry(), { maxLength: 6 }),
          )
          .map(([locals, clouds, others]) => {
            const byId = new Map([...locals, ...clouds, ...others].map((e) => [e.id, e]));
            return [...byId.values()];
          }),
      })
      .chain(({ floor, raw }) => {
        const score = scoreNear(floor ?? DEFAULT_MIN_LOCAL_QUALITY);
        return fc
          .array(score, { minLength: raw.length, maxLength: raw.length })
          .map((scores) => raw.map((e, i) => ({ ...e, quality: scores[i] ?? e.quality })))
          .chain((entries) => {
            const ids = entries.map((e) => e.id);
            return fc.record({
              floor: fc.constant(floor),
              entries: fc.constant(entries),
              availability: fc.oneof(
                { weight: 2, arbitrary: fc.constant({ everyLocalServes: true, snapshot: allServable(entries) }) },
                {
                  weight: 1,
                  arbitrary: arbitraryAvailabilityWithCache(entries).map((snapshot) => ({
                    everyLocalServes: false,
                    snapshot,
                  })),
                },
              ),
              // Cooldowns: any subset, none, or the whole cloud.
              down: fc.oneof(
                fc.subarray(ids),
                fc.constant([]),
                fc.constant(entries.filter((e) => !e.local).map((e) => e.id)),
              ),
              privacy: fc.constantFrom<'any' | 'local'>('any', 'any', 'any', 'any', 'any', 'local'),
              costCeiling: fc.constantFrom<'standard' | 'high'>('standard', 'high'),
              tools: fc.constantFrom(false, false, true),
              overrides: fc.dictionary(fc.constantFrom(...ids), score),
            });
          });
      });

    let cases = 0;
    let floorChangedTheList = 0;
    let exactCases = 0;

    fc.assert(
      fc.property(scenario, ({ entries, availability, down, floor, privacy, costCeiling, tools, overrides }) => {
        const downIds = new Set<string>(down);
        const config: RouterDeps['config'] = {
          privacy,
          costCeiling,
          ...(floor !== undefined && { minLocalQuality: floor }),
          quality: (e) => overrides[e.id] ?? null,
        };
        const options: LanguageModelV4CallOptions = {
          ...callOptions(),
          ...(tools && {
            tools: [{ type: 'function', name: 't', inputSchema: { type: 'object', properties: {} } }],
          }),
        };
        const candidatesWith = (c: RouterDeps['config']): readonly RegistryEntry[] =>
          pickCandidates(
            deps({
              registry: buildRegistry(entries),
              availability: availability.snapshot,
              health: healthWithDown(downIds),
              config: c,
            }),
            options,
          );
        const candidates = candidatesWith(config);

        // The oracle, from the generated data alone. It calls no policy code.
        const scoreOf = (e: RegistryEntry): number => overrides[e.id] ?? e.quality;
        const keptAlone = (e: RegistryEntry): boolean =>
          !(privacy === 'local' && !e.local) &&
          !(costCeiling === 'standard' && e.frontier) &&
          !(tools && !e.capabilities.tools);
        // Policy only: a cloud entry in a cooldown still counts.
        const cloudEligible = entries.some((e) => !e.local && keptAlone(e));
        const effectiveFloor = floor ?? DEFAULT_MIN_LOCAL_QUALITY;
        const heldBack = (e: RegistryEntry): boolean => cloudEligible && e.local && scoreOf(e) < effectiveFloor;

        // One direction, under any availability: no entry the floor holds back is a candidate.
        expect(idsOf(candidates.filter(heldBack))).toEqual([]);

        // The other direction needs a snapshot where every local entry serves
        // now. The candidates are then exactly the entries that policy keeps
        // alone, that are healthy, and that the floor does not hold back. A
        // local entry at or above the floor is among them.
        if (availability.everyLocalServes) {
          exactCases += 1;
          const expected = entries.filter((e) => keptAlone(e) && !downIds.has(e.id) && !heldBack(e));
          expect([...idsOf(candidates)].sort()).toEqual([...idsOf(expected)].sort());
        }

        // Not part of the oracle: how often the floor changes the list.
        cases += 1;
        const withoutFloor = candidatesWith({ ...config, minLocalQuality: 0 });
        if (idsOf(candidates).join() !== idsOf(withoutFloor).join()) floorChangedTheList += 1;
      }),
      { numRuns: 1000 },
    );

    // A change to the generators that makes the floor idle fails here. The
    // seed is random. Over twelve seeds the floor changed the list in 29 to
    // 35 percent of the cases, so 20 percent is far below any honest run.
    expect(cases).toBeGreaterThanOrEqual(1000);
    expect(floorChangedTheList / cases).toBeGreaterThan(0.2);
    expect(exactCases / cases).toBeGreaterThan(0.25);
    // 1000 cases of pure CPU work: 0.6 s on a quiet machine, nothing waits on
    // real time. At a load average of 40 or more the default 5 s limit measures
    // the machine, not the code, so the limit is wide. The run count stays at
    // 1000 because `cases` above must reach it.
  }, 120_000);
});

/**
 * A device that loads the small webllm models and not the large ones.
 * The same shape as the fixture in `tests/index-control.test.ts`.
 */
const midDevice = { hasGPU: true, gpuMaxBuffer: 2_000 * MIB, memoryGB: 16, tabBudgetMB: 5_000 };
const midSnapshot: AvailabilitySnapshot = { device: midDevice, cachedModels: new Set<ModelId>() };
const webllmByQuality = [...webllmAdapter.catalog].sort((a, b) => b.quality - a.quality);
const bestFitting = webllmByQuality.find((e) => canLoad(e, midSnapshot, ALL_ENGINES));
const cloudBest = [...anthropicAdapter.catalog].filter((e) => !e.frontier).sort((a, b) => b.quality - a.quality)[0];
const nano = promptApiAdapter.catalog[0];
if (bestFitting === undefined || cloudBest === undefined || nano === undefined) {
  throw new Error('a catalog is empty, or no webllm model fits midDevice: adjust the fixture');
}
if (bestFitting.quality <= 0.01 || bestFitting.quality >= 0.99) {
  throw new Error('the best fitting webllm model leaves no room for a floor on each side: adjust the fixture');
}
/** A floor just above the best model that fits `midDevice`, and one that it meets exactly. */
const floorAbove = Math.min(1, bestFitting.quality + 0.01);
const floorAt = bestFitting.quality;

const cachedOnMid = (...ids: readonly ModelId[]): AvailabilitySnapshot => ({
  device: midDevice,
  cachedModels: new Set(ids),
});

const withCloudAndWebllm = { anthropic: offlineAnthropic, local: [webllm] } as const;

describe('the floor through createRouter()', () => {
  it('a cached local model below the floor is not current and not a candidate, the cloud is', () => {
    const r = createRouter(
      { providers: withCloudAndWebllm, minLocalQuality: floorAbove },
      { availability: cachedOnMid(bestFitting.id), prep: 'off' },
    );

    expect(r.control.current.get().id).toBe(cloudBest.id);
    expect(r.control.candidates.get().map((x) => x.id)).not.toContain(bestFitting.id);
  });

  it('a cached local model at the floor is current', () => {
    const r = createRouter(
      { providers: withCloudAndWebllm, minLocalQuality: floorAt },
      { availability: cachedOnMid(bestFitting.id), prep: 'off' },
    );

    expect(r.control.current.get().id).toBe(bestFitting.id);
  });

  it('the default floor is in force when the configuration names none', () => {
    const weakest = webllmByQuality[webllmByQuality.length - 1];
    if (weakest === undefined || weakest.quality >= DEFAULT_MIN_LOCAL_QUALITY) {
      throw new Error('no webllm model sits below the default floor: adjust the fixture');
    }
    const r = createRouter({ providers: withCloudAndWebllm }, { availability: cachedOnMid(weakest.id), prep: 'off' });

    expect(r.control.current.get().id).toBe(cloudBest.id);
    expect(r.control.candidates.get().map((x) => x.id)).not.toContain(weakest.id);
  });

  it('a quality function that returns NaN does not lift a weak model over the floor', () => {
    const weakest = webllmByQuality[webllmByQuality.length - 1];
    if (weakest === undefined || weakest.quality >= DEFAULT_MIN_LOCAL_QUALITY) {
      throw new Error('no webllm model sits below the default floor: adjust the fixture');
    }
    const notANumber = (): number => Number.NaN;
    const availability = cachedOnMid(weakest.id);

    const withCloud = createRouter(
      { providers: withCloudAndWebllm, quality: notANumber },
      { availability, prep: 'off' },
    );
    const localOnly = createRouter(
      { providers: { local: [webllm] }, quality: notANumber },
      { availability, prep: 'off' },
    );

    expect(withCloud.control.current.get()).toEqual({
      id: cloudBest.id,
      provider: 'anthropic',
      local: false,
      degraded: false,
      belowFloor: false,
    });
    expect(withCloud.control.candidates.get().map((x) => x.id)).not.toContain(weakest.id);
    // The catalog score stands in for the unusable one.
    expect(localOnly.control.current.get()).toEqual({
      id: weakest.id,
      provider: 'webllm',
      local: true,
      degraded: false,
      belowFloor: true,
    });
    expect(localOnly.control.candidates.get().find((x) => x.id === weakest.id)?.score).toBe(weakest.quality);
  });

  it("the floor compares the caller's quality override", () => {
    const r = createRouter(
      { providers: withCloudAndWebllm, minLocalQuality: floorAbove, quality: { [bestFitting.id]: floorAbove } },
      { availability: cachedOnMid(bestFitting.id), prep: 'off' },
    );

    expect(r.control.current.get().id).toBe(bestFitting.id);
  });

  it('the built-in Prompt API model follows the same rule', async () => {
    // The kept model warms up first, and the cloud answers until then
    // (docs/lanes/nano-warm.md). `warmPromptApi` ends its warm-up at once.
    const withNano = { anthropic: offlineAnthropic, local: [warmPromptApi] } as const;
    const availability: AvailabilitySnapshot = { device: midDevice, cachedModels: new Set(), promptApi: true };
    if (nano.quality <= 0.01) throw new Error('the Prompt API quality leaves no room below it: adjust the fixture');

    const dropped = createRouter({ providers: withNano, minLocalQuality: nano.quality + 0.01 }, { availability });
    const kept = createRouter({ providers: withNano, minLocalQuality: nano.quality }, { availability });

    expect(dropped.control.current.get().id).toBe(cloudBest.id);
    expect(dropped.control.candidates.get().map((x) => x.id)).not.toContain(nano.id);
    expect(kept.control.current.get().id).toBe(cloudBest.id);
    await afterWarmUp();
    expect(kept.control.current.get().id).toBe(nano.id);
    expect(dropped.control.current.get().id).toBe(cloudBest.id);
  });

  it('with the cloud down, the call fails and the weak cached local model is never tried', async () => {
    const r = createRouter(
      { providers: withCloudAndWebllm, minLocalQuality: floorAbove },
      { availability: cachedOnMid(bestFitting.id), prep: 'off' },
    );
    const tried: string[] = [];
    r.control.on('attempt', (e) => tried.push(e.id));

    const failure = await routerErrorOf(r.model.doGenerate(callOptions()));

    expect(failure.attempts.length).toBe(tried.length);
    expect(tried.length).toBeGreaterThan(0);
    expect(tried.filter((id) => !id.startsWith('anthropic/'))).toEqual([]);
  });

  describe('with()', () => {
    const opts = { availability: cachedOnMid(bestFitting.id), prep: 'off' } as const;

    it('carries the floor to a child', () => {
      const r = createRouter({ providers: withCloudAndWebllm, minLocalQuality: floorAbove }, opts);

      expect(r.control.with({}).control.current.get().id).toBe(cloudBest.id);
      expect(r.control.with({ costCeiling: 'high' }).control.current.get().local).toBe(false);
    });

    it('carries a floor of zero to a child', () => {
      const r = createRouter({ providers: withCloudAndWebllm, minLocalQuality: 0 }, opts);

      expect(r.control.current.get().id).toBe(bestFitting.id);
      expect(r.control.with({}).control.current.get().id).toBe(bestFitting.id);
    });

    it('lets a child override the floor, both ways', () => {
      const strict = createRouter({ providers: withCloudAndWebllm, minLocalQuality: floorAbove }, opts);
      const open = createRouter({ providers: withCloudAndWebllm, minLocalQuality: 0 }, opts);

      expect(strict.control.with({ minLocalQuality: 0 }).control.current.get().id).toBe(bestFitting.id);
      expect(open.control.with({ minLocalQuality: floorAbove }).control.current.get().id).toBe(cloudBest.id);
      // The parent is untouched.
      expect(strict.control.current.get().id).toBe(cloudBest.id);
      expect(open.control.current.get().id).toBe(bestFitting.id);
    });

    it('rejects an override outside 0 to 1', () => {
      const r = createRouter({ providers: withCloudAndWebllm }, opts);

      expect(() => r.control.with({ minLocalQuality: 1.01 })).toThrow(InvalidConfigError);
      expect(() => r.control.with({ minLocalQuality: 1.01 })).toThrow("invalid config at 'minLocalQuality'");
      expect(() => r.control.with({ minLocalQuality: -0.01 })).toThrow(InvalidConfigError);
      expect(() => r.control.with({ minLocalQuality: -0.01 })).toThrow("invalid config at 'minLocalQuality'");
    });
  });

  it('rejects a floor outside 0 to 1, or not a number, at configuration time', () => {
    const build = (minLocalQuality: number | string) => () =>
      resolveConfig({ providers: { anthropic: 'sk-test' }, minLocalQuality });

    for (const bad of [1.01, -0.01, Number.NaN, '0.5']) {
      expect(build(bad)).toThrow(InvalidConfigError);
      expect(build(bad)).toThrow("invalid config at 'minLocalQuality'");
    }
    expect(build(0)).not.toThrow();
    expect(build(1)).not.toThrow();
  });

  it('a child with an eligible cloud model does not move to a prepared model below its floor', async () => {
    // The root is local only, so it prepares the best model that fits, below
    // the floor. The child lets the cloud in, and its router never serves that
    // model: its `current` stays on the cloud.
    const loaded: string[] = [];
    const root = createRouter(
      { providers: withCloudAndWebllm, privacy: 'local', minLocalQuality: floorAbove },
      {
        availability: midSnapshot,
        loadEngine: async (target) => {
          loaded.push(target);
        },
      },
    );
    const child = root.control.with({ privacy: 'any' });
    expect(child.control.current.get().id).toBe(cloudBest.id);

    const upgrades: UpgradeEvent[] = [];
    child.control.on('upgrade', (e) => upgrades.push(e));
    const ready = untilSignal(root.control.status, (s) => s === 'preparing').then(() =>
      untilSignal(root.control.status, (s) => s === 'ready'),
    );
    root.control.warm();
    await ready;

    expect(loaded).toEqual([bestFitting.id]);
    expect(root.control.current.get().id).toBe(bestFitting.id);
    expect(child.control.current.get().id).toBe(cloudBest.id);
    expect(upgrades.filter((e) => e.from === cloudBest.id)).toEqual([]);
  });
});

describe('preparation targets and the floor', () => {
  const weak = local('webllm/weak', 0.2);
  const strong = local('webllm/strong', 0.8);
  const c = cloud('anthropic/c');
  const snapshot: AvailabilitySnapshot = { device: roomyDevice, cachedModels: new Set() };
  const byIdOf = (...entries: readonly RegistryEntry[]): ReadonlyMap<ModelId, RegistryEntry> =>
    new Map(entries.map((e) => [e.id, e]));
  const catalogScore = (e: RegistryEntry): number => e.quality;
  const targets = (
    entries: readonly RegistryEntry[],
    config: PolicyConfig,
    score: (e: RegistryEntry) => number = catalogScore,
  ): readonly string[] => idsOf(pickPrepTargets(byIdOf(...entries), snapshot, config, score, ALL_ENGINES));

  it('offers no entry below the floor while a cloud entry is eligible', () => {
    expect(targets([weak, strong, c], policy({ minLocalQuality: 0.5 }))).toEqual([strong.id]);
    expect(targets([weak, c], policy({ minLocalQuality: 0.5 }))).toEqual([]);
  });

  it('offers an entry at the floor', () => {
    expect(targets([weak, c], policy({ minLocalQuality: 0.2 }))).toEqual([weak.id]);
  });

  it('uses the default floor when the configuration names none', () => {
    const below = local('webllm/below', DEFAULT_MIN_LOCAL_QUALITY - 0.01);
    const equal = local('webllm/equal', DEFAULT_MIN_LOCAL_QUALITY);

    expect(targets([below, equal, c], policy())).toEqual([equal.id]);
  });

  it('offers every loadable entry when the floor is off', () => {
    expect(targets([weak, strong, c], policy({ minLocalQuality: 0 }))).toEqual([strong.id, weak.id]);
  });

  it('offers every loadable entry when no cloud entry is eligible', () => {
    const frontier = cloud('anthropic/frontier', { frontier: true });

    expect(targets([weak, strong], policy({ minLocalQuality: 0.5 }))).toEqual([strong.id, weak.id]);
    expect(targets([weak, strong, c], policy({ minLocalQuality: 0.5, privacy: 'local' }))).toEqual([
      strong.id,
      weak.id,
    ]);
    expect(targets([weak, strong, frontier], policy({ minLocalQuality: 0.5 }))).toEqual([strong.id, weak.id]);
  });

  it('compares the resolved score, not the catalog quality', () => {
    const score = (e: RegistryEntry): number => (e.id === weak.id ? 0.9 : e.id === strong.id ? 0.1 : e.quality);

    expect(targets([weak, strong, c], policy({ minLocalQuality: 0.5 }), score)).toEqual([weak.id]);
  });
});

describe('preparation through createRouter() and the floor', () => {
  /** Builds a router on `midDevice`, asks for a preparation, and reports what the loader was asked for. */
  const prepared = async (config: Config): Promise<readonly string[]> => {
    const loaded: string[] = [];
    const r = createRouter(config, {
      availability: midSnapshot,
      loadEngine: async (target) => {
        loaded.push(target);
      },
    });
    r.control.warm();
    // A loader that resolves at once is done within two microtasks.
    await Promise.resolve();
    await Promise.resolve();
    expect(r.control.status.get()).toBe('ready');
    return loaded;
  };

  it('downloads no model below the floor while a cloud model is eligible', async () => {
    expect(await prepared({ providers: withCloudAndWebllm, minLocalQuality: floorAbove })).toEqual([]);
  });

  it('downloads no model below the default floor while a cloud model is eligible', async () => {
    if (bestFitting.quality >= DEFAULT_MIN_LOCAL_QUALITY) {
      throw new Error('a webllm model that fits midDevice passes the default floor: adjust the fixture');
    }
    expect(await prepared({ providers: withCloudAndWebllm })).toEqual([]);
  });

  it('downloads the model at the floor', async () => {
    expect(await prepared({ providers: withCloudAndWebllm, minLocalQuality: floorAt })).toEqual([bestFitting.id]);
  });

  it("follows the caller's quality override", async () => {
    const raised = { providers: withCloudAndWebllm, minLocalQuality: floorAbove, quality: { [bestFitting.id]: 1 } };
    const lowered = { providers: withCloudAndWebllm, minLocalQuality: floorAt, quality: () => 0 };

    expect(await prepared(raised)).toEqual([bestFitting.id]);
    expect(await prepared(lowered)).toEqual([]);
  });

  it('a local-only router downloads the best model that fits, below the floor or not', async () => {
    const localOnly = { local: [webllm] } as const;

    expect(await prepared({ providers: localOnly, minLocalQuality: floorAbove })).toEqual([bestFitting.id]);
    expect(await prepared({ providers: withCloudAndWebllm, privacy: 'local', minLocalQuality: floorAbove })).toEqual([
      bestFitting.id,
    ]);
  });
});

describe('control.current.belowFloor', () => {
  const localOnly = { local: [webllm] } as const;
  const off = { availability: midSnapshot, prep: 'off' } as const;
  const bestLocal = { id: bestFitting.id, provider: 'webllm', local: true } as const;

  it('is true on a local-only router whose best fitting model is below the floor', () => {
    const r = createRouter({ providers: localOnly, minLocalQuality: floorAbove }, off);

    expect(r.control.current.get()).toEqual({ ...bestLocal, degraded: true, belowFloor: true });
  });

  it("is true under privacy: 'local' with a cloud provider configured", () => {
    const r = createRouter({ providers: withCloudAndWebllm, privacy: 'local', minLocalQuality: floorAbove }, off);

    expect(r.control.current.get()).toEqual({ ...bestLocal, degraded: true, belowFloor: true });
  });

  it('is false on a local-only router whose model meets the floor, and with the floor off', () => {
    const atFloor = createRouter({ providers: localOnly, minLocalQuality: floorAt }, off);
    const floorOff = createRouter({ providers: localOnly, minLocalQuality: 0 }, off);

    expect(atFloor.control.current.get()).toEqual({ ...bestLocal, degraded: true, belowFloor: false });
    expect(floorOff.control.current.get()).toEqual({ ...bestLocal, degraded: true, belowFloor: false });
  });

  it("follows the caller's quality override", () => {
    const r = createRouter(
      { providers: localOnly, minLocalQuality: floorAbove, quality: { [bestFitting.id]: floorAbove } },
      off,
    );

    expect(r.control.current.get()).toEqual({ ...bestLocal, degraded: true, belowFloor: false });
  });

  it('is false for a cloud model', () => {
    const r = createRouter({ providers: withCloudAndWebllm, minLocalQuality: 1 }, off);

    expect(r.control.current.get()).toEqual({
      id: cloudBest.id,
      provider: 'anthropic',
      local: false,
      degraded: false,
      belowFloor: false,
    });
  });

  it('is true for a pinned model below the floor, which the floor does not drop', () => {
    const availability = cachedOnMid(bestFitting.id);
    const below = createRouter(
      { providers: withCloudAndWebllm, minLocalQuality: floorAbove, pin: bestFitting.id },
      { availability, prep: 'off' },
    );
    const at = createRouter(
      { providers: withCloudAndWebllm, minLocalQuality: floorAt, pin: bestFitting.id },
      { availability, prep: 'off' },
    );
    const pinnedCloud = createRouter({ providers: withCloudAndWebllm, minLocalQuality: 1, pin: cloudBest.id }, off);

    expect(below.control.current.get()).toEqual({ ...bestLocal, degraded: false, belowFloor: true });
    expect(at.control.current.get()).toEqual({ ...bestLocal, degraded: false, belowFloor: false });
    expect(pinnedCloud.control.current.get().belowFloor).toBe(false);
  });

  it('a child reports against its own floor', () => {
    const r = createRouter({ providers: localOnly, minLocalQuality: floorAbove }, off);

    expect(r.control.with({ minLocalQuality: 0 }).control.current.get().belowFloor).toBe(false);
    expect(r.control.with({}).control.current.get().belowFloor).toBe(true);
  });

  it('is true for the built-in model on a local-only router with a floor above it', () => {
    const availability: AvailabilitySnapshot = { device: midDevice, cachedModels: new Set(), promptApi: true };
    const r = createRouter(
      { providers: { local: [promptApi] }, minLocalQuality: nano.quality + 0.01 },
      { availability },
    );

    expect(r.control.current.get()).toEqual({
      id: nano.id,
      provider: 'prompt-api',
      local: true,
      degraded: false,
      belowFloor: true,
    });
  });

  it('a change of belowFloor alone reaches a subscriber of current', async () => {
    // The pinned child serves a cached local model. Its score comes from a
    // function the test can change. A failed cloud call on the root changes
    // the shared health record, and every control refreshes.
    let localScore = 0.9;
    const root = createRouter(
      {
        providers: withCloudAndWebllm,
        minLocalQuality: 0.5,
        quality: (e) => (e.id === bestFitting.id ? localScore : null),
      },
      { availability: cachedOnMid(bestFitting.id), prep: 'off' },
    );
    const child = root.control.with({ pin: bestFitting.id });
    const before = child.control.current.get();
    expect(before).toEqual({ ...bestLocal, degraded: false, belowFloor: false });
    const seen: ControlCurrent[] = [];
    child.control.current.subscribe((value) => seen.push(value));

    localScore = 0.1;
    const failure = await routerErrorOf(root.model.doGenerate(callOptions()));

    // Only cloud models were tried, so the health of the pinned model is unchanged.
    expect(failure.attempts.length).toBeGreaterThan(0);
    expect(failure.attempts.filter((a) => !a.candidate.startsWith('anthropic/'))).toEqual([]);
    expect(seen.length).toBeGreaterThan(0);
    expect(new Set(seen.map((value) => JSON.stringify(value)))).toEqual(
      new Set([JSON.stringify({ ...before, belowFloor: true })]),
    );
    expect(child.control.current.get()).toEqual({ ...before, belowFloor: true });
  });

  it('stays true when a local-only router moves to the model it prepared', async () => {
    const r = createRouter(
      { providers: localOnly, minLocalQuality: floorAbove },
      { availability: midSnapshot, loadEngine: async () => {} },
    );
    const upgraded = untilEvent(r.control, 'upgrade');
    r.control.warm();
    await upgraded;

    expect(r.control.current.get()).toEqual({ ...bestLocal, degraded: false, belowFloor: true });
  });
});
