import { afterEach, describe, expect, it, setSystemTime } from 'bun:test';
import type { LanguageModelV4CallOptions } from '@ai-sdk/provider';
import * as v from 'valibot';
import {
  type Config,
  type ControlCurrent,
  createRouter,
  EmptyCandidatePoolError,
  InvalidConfigError,
  MissingPinnedModelError,
  RouterError,
  type UpgradeEvent,
} from '../src';
import { anthropicAdapter } from '../src/adapters';
import type { LocalEngine } from '../src/adapters/types';
import { type AvailabilitySnapshot, canLoad } from '../src/availability';
import { DEFAULT_MIN_LOCAL_QUALITY } from '../src/pipeline/constants';
import type { RegistryEntry } from '../src/registry';
import type { ModelId } from '../src/types/branded';
import { anthropicEndpoint } from './helpers/anthropic-endpoint';
import { untilEvent, untilSignal } from './helpers/await-signal';
import { ALL_ENGINES, webllm, webllmAdapter } from './helpers/local-engines';
import { offlineAnthropic, offlineFetch } from './helpers/offline-provider';

/**
 * What `control` reports when the device, a pin or an override narrows the
 * choice: `current` and the `upgrade` event never name a model the device
 * cannot load while one that can load exists, a pinned model that serves is
 * not degraded, and `control.with()` refuses what `createRouter()` refuses.
 */

const MIB = 1024 * 1024;

/**
 * What `current.belowFloor` reads for a local model on a router that serves
 * it with no `minLocalQuality` and no `quality` override: its catalog
 * quality against the default floor.
 */
const belowDefaultFloor = (e: RegistryEntry): boolean => e.quality < DEFAULT_MIN_LOCAL_QUALITY;

const callOptions = (): LanguageModelV4CallOptions => ({
  prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
});

/**
 * A device that loads the small webllm models and not the large ones: the GPU
 * buffer and the tab budget each sit between the two groups.
 */
const midDevice: AvailabilitySnapshot = {
  device: { hasGPU: true, gpuMaxBuffer: 2_000 * MIB, memoryGB: 16, tabBudgetMB: 5_000 },
  cachedModels: new Set<ModelId>(),
};

const byQualityDesc = [...webllmAdapter.catalog].sort((a, b) => b.quality - a.quality);
const fitting = byQualityDesc.filter((e) => canLoad(e, midDevice, ALL_ENGINES));
const notFitting = byQualityDesc.filter((e) => !canLoad(e, midDevice, ALL_ENGINES));
const bestFitting = fitting[0];
const bestOverall = byQualityDesc[0];
if (bestFitting === undefined || bestOverall === undefined || notFitting.length === 0) {
  throw new Error('the webllm catalog no longer has a model on each side of midDevice: adjust the fixture');
}
if (bestOverall.id === bestFitting.id) {
  throw new Error('the best webllm model fits midDevice: the fixture no longer separates rank from fit');
}

describe('a local-only router whose every download fails', () => {
  const failingLoader = async (): Promise<void> => {
    throw new Error('download failed');
  };

  it('never announces an upgrade to a model the device cannot load, and current stays on one that can', async () => {
    const upgrades: UpgradeEvent[] = [];
    const r = createRouter({ providers: { local: [webllm] } }, { availability: midDevice, loadEngine: failingLoader });
    const before = r.control.current.get();
    expect(before).toEqual({
      id: bestFitting.id,
      provider: 'webllm',
      local: true,
      degraded: true,
      belowFloor: belowDefaultFloor(bestFitting),
    });

    r.control.on('upgrade', (e) => upgrades.push(e));
    const exhausted = untilEvent(r.control, 'prep-error', (e) => e.final);
    r.control.warm();
    await exhausted;

    expect(upgrades).toEqual([]);
    expect(r.control.current.get()).toEqual(before);
  });

  it('a child built after every download failed still names a model the device can load', async () => {
    const r = createRouter({ providers: { local: [webllm] } }, { availability: midDevice, loadEngine: failingLoader });
    const exhausted = untilEvent(r.control, 'prep-error', (e) => e.final);
    r.control.warm();
    await exhausted;

    // Every fitting model is in its health cooldown now. The pick must not
    // fall through to the top-ranked model, which does not fit.
    expect(r.control.with({}).control.current.get()).toEqual({
      id: bestFitting.id,
      provider: 'webllm',
      local: true,
      degraded: true,
      belowFloor: belowDefaultFloor(bestFitting),
    });
  });

  it('with no model the device can load, current is the top-ranked model, degraded, and no upgrade fires', async () => {
    // No GPU: no webllm model can load. `current` cannot be empty, so it
    // names the top-ranked model and says `degraded: true`.
    const noGpu: AvailabilitySnapshot = {
      device: { hasGPU: false, gpuMaxBuffer: 0, memoryGB: 16, tabBudgetMB: 5_000 },
      cachedModels: new Set<ModelId>(),
    };
    for (const e of webllmAdapter.catalog) expect(canLoad(e, noGpu, ALL_ENGINES)).toBe(false);
    const upgrades: UpgradeEvent[] = [];
    const r = createRouter({ providers: { local: [webllm] } }, { availability: noGpu, loadEngine: failingLoader });
    r.control.on('upgrade', (e) => upgrades.push(e));
    r.control.warm();
    try {
      await r.model.doGenerate(callOptions());
    } catch {
      /* no model can serve: the call fails, and marks the model it tried */
    }

    expect(r.control.current.get()).toEqual({
      id: bestOverall.id,
      provider: 'webllm',
      local: true,
      degraded: true,
      belowFloor: belowDefaultFloor(bestOverall),
    });
    expect(upgrades).toEqual([]);
  });
});

describe('a pinned model and the degraded flag', () => {
  const cloud = { providers: { anthropic: offlineAnthropic } };

  /** The ranked cloud candidates of the plain router: the first is its current model. */
  function rankedIds(): readonly string[] {
    return createRouter(cloud)
      .control.candidates.get()
      .map((c) => c.id);
  }

  it('a healthy pinned model that is not the top-ranked one is not degraded: it is the model that serves', () => {
    const [top, second] = rankedIds();
    if (top === undefined || second === undefined) throw new Error('the anthropic catalog needs two eligible models');
    const r = createRouter(cloud);
    expect(r.control.current.get().id).toBe(top);

    expect(r.control.with({ pin: second }).control.current.get()).toEqual({
      id: second,
      provider: 'anthropic',
      local: false,
      degraded: false,
      belowFloor: false,
    });
    // The same pin given at construction reads the same.
    expect(createRouter({ ...cloud, pin: second }).control.current.get()).toEqual({
      id: second,
      provider: 'anthropic',
      local: false,
      degraded: false,
      belowFloor: false,
    });
  });

  it('a pinned model that the cost ceiling keeps out of the candidates is not degraded either', () => {
    const eligible = new Set(rankedIds());
    const excluded = anthropicAdapter.catalog.find((e) => !eligible.has(e.id));
    if (excluded === undefined) throw new Error('every anthropic model is eligible: no policy-excluded model to pin');

    expect(createRouter(cloud).control.with({ pin: excluded.id }).control.current.get()).toEqual({
      id: excluded.id,
      provider: 'anthropic',
      local: false,
      degraded: false,
      belowFloor: false,
    });
  });

  it('a pinned model in a health cooldown is degraded', async () => {
    const [, second] = rankedIds();
    if (second === undefined) throw new Error('the anthropic catalog needs two eligible models');
    const r = createRouter(cloud);
    const pinned = r.control.with({ pin: second });
    expect(pinned.control.current.get().degraded).toBe(false);

    // The offline provider fails the call, which puts the pinned model in its cooldown.
    const failed = untilEvent(pinned.control, 'attempt', (e) => e.id === second && !e.ok);
    try {
      await pinned.model.doGenerate(callOptions());
    } catch {
      /* the failure is the point */
    }
    await failed;

    const inCooldown = { id: second, provider: 'anthropic', local: false, degraded: true, belowFloor: false };
    // The control that existed before the failure says so, not only a new one.
    expect(pinned.control.current.get()).toEqual(inCooldown);
    expect(r.control.with({ pin: second }).control.current.get()).toEqual(inCooldown);
  });
});

describe('the degraded flag of a control that already exists follows the health of its model', () => {
  // The cooldown is 30 s by default. These tests move the test runner's clock
  // past it. Nothing tells a control that a cooldown ran out: it looks again
  // on the next health change, which here is an unrelated model failing.
  const t0 = 1_800_000_000_000;
  const later = t0 + 10 * 60_000;
  const suffixOf = (id: string): string => id.slice(id.indexOf('/') + 1);
  afterEach(() => {
    setSystemTime();
  });

  function threeModels(): {
    readonly config: Config;
    readonly failing: Set<string>;
    readonly best: string;
    readonly second: string;
    readonly third: string;
  } {
    const endpoint = anthropicEndpoint();
    const config: Config = {
      providers: { anthropic: { apiKey: 'sk-test', fetch: endpoint.fetch } },
      costCeiling: 'high',
    };
    const [best, second, third] = createRouter(config)
      .control.candidates.get()
      .map((c) => c.id);
    if (best === undefined || second === undefined || third === undefined) {
      throw new Error('the anthropic catalog needs three eligible models for this scenario');
    }
    return { config, failing: endpoint.failing, best, second, third };
  }

  it('an unpinned control: degraded turns true when its model fails, false after the cooldown, one update each', async () => {
    setSystemTime(new Date(t0));
    const { config, failing, best, third } = threeModels();
    const r = createRouter(config);
    const healthy: ControlCurrent = {
      id: best,
      provider: 'anthropic',
      local: false,
      degraded: false,
      belowFloor: false,
    };
    const inCooldown: ControlCurrent = { ...healthy, degraded: true };
    expect(r.control.current.get()).toEqual(healthy);
    const seen: ControlCurrent[] = [];
    r.control.current.subscribe((c) => seen.push(c));
    const other = r.control.with({ pin: third });

    // The current model fails once. The call is served by the next model.
    failing.add(suffixOf(best));
    await r.model.doGenerate(callOptions());
    expect(r.control.current.get()).toEqual(inCooldown);
    expect(seen).toEqual([inCooldown]);

    // A health change that changes nothing about the current model: no update.
    // (A call pinned to the third model has one candidate, so it fails.)
    failing.add(suffixOf(third));
    await expect(other.model.doGenerate(callOptions())).rejects.toThrow(RouterError);
    expect(r.control.current.get()).toEqual(inCooldown);
    expect(seen).toEqual([inCooldown]);

    // The cooldown runs out. The next health change makes the control look again.
    setSystemTime(new Date(later));
    failing.delete(suffixOf(best));
    await expect(other.model.doGenerate(callOptions())).rejects.toThrow(RouterError);
    expect(r.control.current.get()).toEqual(healthy);
    expect(seen).toEqual([inCooldown, healthy]);
  });

  it('a pinned control: degraded turns true when the pinned model fails, false after the cooldown, one update each', async () => {
    setSystemTime(new Date(t0));
    const { config, failing, second, third } = threeModels();
    const r = createRouter({ ...config, pin: second });
    const healthy: ControlCurrent = {
      id: second,
      provider: 'anthropic',
      local: false,
      degraded: false,
      belowFloor: false,
    };
    const inCooldown: ControlCurrent = { ...healthy, degraded: true };
    expect(r.control.current.get()).toEqual(healthy);
    const seen: ControlCurrent[] = [];
    r.control.current.subscribe((c) => seen.push(c));
    const other = r.control.with({ pin: third });

    // A pinned call has one candidate: it fails, and the pinned model goes into its cooldown.
    failing.add(suffixOf(second));
    await expect(r.model.doGenerate(callOptions())).rejects.toThrow(RouterError);
    expect(r.control.current.get()).toEqual(inCooldown);
    expect(seen).toEqual([inCooldown]);

    failing.add(suffixOf(third));
    await expect(other.model.doGenerate(callOptions())).rejects.toThrow(RouterError);
    expect(r.control.current.get()).toEqual(inCooldown);
    expect(seen).toEqual([inCooldown]);

    setSystemTime(new Date(later));
    failing.delete(suffixOf(second));
    await expect(other.model.doGenerate(callOptions())).rejects.toThrow(RouterError);
    expect(r.control.current.get()).toEqual(healthy);
    expect(seen).toEqual([inCooldown, healthy]);
  });
});

describe('a pinned control and a preparation that finishes', () => {
  const roomy: AvailabilitySnapshot = {
    device: { hasGPU: true, gpuMaxBuffer: 64_000_000_000, memoryGB: 64, tabBudgetMB: 64_000 },
    cachedModels: new Set<ModelId>(),
  };
  const providers = { anthropic: offlineAnthropic, local: [webllm] };

  /** A download that finishes when the test says so. */
  function heldDownload(): { readonly loadEngine: () => Promise<void>; readonly finish: () => void } {
    let finish: () => void = () => {};
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    return { loadEngine: () => done, finish: () => finish() };
  }

  function topCloudModel(): string {
    const top = createRouter({ providers }, { availability: roomy }).control.current.get();
    if (top.local) throw new Error('the top model of a fresh cloud plus webllm router is no longer a cloud model');
    return top.id;
  }

  it('a control pinned at construction keeps its pin and announces no upgrade', async () => {
    const pin = topCloudModel();
    const download = heldDownload();
    const r = createRouter({ providers, pin }, { availability: roomy, loadEngine: download.loadEngine });
    const pinned: ControlCurrent = { id: pin, provider: 'anthropic', local: false, degraded: false, belowFloor: false };
    expect(r.control.current.get()).toEqual(pinned);
    const upgrades: UpgradeEvent[] = [];
    r.control.on('upgrade', (e) => upgrades.push(e));

    r.control.warm();
    await untilSignal(r.control.status, (s) => s === 'preparing');
    download.finish();
    await untilSignal(r.control.status, (s) => s === 'ready');

    expect(r.control.current.get()).toEqual(pinned);
    expect(upgrades).toEqual([]);
  });

  it('a pinned child keeps its pin while its unpinned parent moves to the prepared model, with one upgrade', async () => {
    const pin = topCloudModel();
    const download = heldDownload();
    const r = createRouter({ providers }, { availability: roomy, loadEngine: download.loadEngine });
    const child = r.control.with({ pin });
    const pinned: ControlCurrent = { id: pin, provider: 'anthropic', local: false, degraded: false, belowFloor: false };
    expect(r.control.current.get()).toEqual(pinned);
    expect(child.control.current.get()).toEqual(pinned);
    const upgrades: UpgradeEvent[] = [];
    r.control.on('upgrade', (e) => upgrades.push(e));

    r.control.warm();
    await untilSignal(r.control.status, (s) => s === 'preparing');
    download.finish();
    await untilSignal(r.control.status, (s) => s === 'ready');

    // The prepared model is the best webllm model: the device loads all of them.
    expect(r.control.current.get()).toEqual({
      id: bestOverall.id,
      provider: 'webllm',
      local: true,
      degraded: false,
      belowFloor: false,
    });
    expect(child.control.current.get()).toEqual(pinned);
    // One event, the parent's. The emitter is shared, so a second one would show here.
    expect(upgrades).toEqual([{ from: pin, to: bestOverall.id }]);
  });
});

describe('a router depends on its configuration as it was when createRouter() was called', () => {
  const dev: AvailabilitySnapshot = {
    device: { hasGPU: true, gpuMaxBuffer: 64_000_000_000, memoryGB: 64, tabBudgetMB: 64_000 },
    cachedModels: new Set<ModelId>(),
  };

  it('a top-level field set on the input object afterwards reaches neither the router nor a child', () => {
    const input: Config = { providers: { anthropic: offlineAnthropic, local: [webllm] } };
    const r = createRouter(input, { availability: dev });
    const before = r.control.current.get();
    expect(before.local).toBe(false);
    const candidatesBefore = r.control.candidates.get();

    input.privacy = 'local';
    input.costCeiling = 'high';

    expect(r.control.current.get()).toEqual(before);
    const child = r.control.with({});
    expect(child.control.current.get()).toEqual(before);
    expect(child.control.candidates.get()).toEqual(candidatesBefore);
  });

  it('a provider key removed from the input object afterwards is still there for a child', () => {
    const input: Config = { providers: { anthropic: offlineAnthropic } };
    const r = createRouter(input);
    const before = r.control.current.get();

    delete input.providers.anthropic;

    expect(r.control.current.get()).toEqual(before);
    expect(r.control.with({}).control.current.get()).toEqual(before);
  });

  it('a field changed inside a provider object afterwards is not read by a child', () => {
    const anthropic = { apiKey: 'sk-test', fetch: offlineFetch };
    const local: LocalEngine[] = [webllm];
    const input: Config = { providers: { anthropic, local } };
    const r = createRouter(input, { availability: dev });
    const before = r.control.current.get();

    // An empty key is a configuration that createRouter() refuses.
    anthropic.apiKey = '';
    expect(r.control.with({}).control.current.get()).toEqual(before);

    // With webllm taken out of the list, `privacy: 'local'` has no engine and is refused.
    local.pop();
    expect(r.control.with({ privacy: 'local' }).control.current.get()).toEqual({
      id: bestOverall.id,
      provider: 'webllm',
      local: true,
      degraded: true,
      belowFloor: belowDefaultFloor(bestOverall),
    });
  });

  it('a score changed in the quality record afterwards moves no candidate of the router or of a child', () => {
    const [top, second] = createRouter({ providers: { anthropic: offlineAnthropic } })
      .control.candidates.get()
      .map((c) => c.id);
    if (top === undefined || second === undefined) throw new Error('the anthropic catalog needs two eligible models');
    const quality: Record<string, number> = { [second]: 1 };
    const r = createRouter({ providers: { anthropic: offlineAnthropic }, quality });
    expect(r.control.current.get().id).toBe(second);
    const candidatesBefore = r.control.candidates.get();

    quality[second] = 0;

    const child = r.control.with({});
    expect(child.control.current.get().id).toBe(second);
    expect(child.control.candidates.get()).toEqual(candidatesBefore);
  });

  it('an override object changed after with() returned is not read by a grandchild', () => {
    const r = createRouter({ providers: { anthropic: offlineAnthropic } });
    const [top, second] = r.control.candidates.get().map((c) => c.id);
    if (top === undefined || second === undefined) throw new Error('the anthropic catalog needs two eligible models');
    const quality: Record<string, number> = { [second]: 1 };
    const child = r.control.with({ quality });
    expect(child.control.current.get().id).toBe(second);
    const candidatesBefore = child.control.candidates.get();

    quality[second] = 0;

    const grandchild = child.control.with({});
    expect(grandchild.control.current.get().id).toBe(second);
    expect(grandchild.control.candidates.get()).toEqual(candidatesBefore);
  });
});

describe('control.with() refuses a configuration that createRouter() refuses', () => {
  const cloudOnly = { providers: { anthropic: offlineAnthropic } };

  it("privacy: 'local' on a cloud-only router throws the error a fresh createRouter() throws", () => {
    expect(() => createRouter({ ...cloudOnly, privacy: 'local' })).toThrow(EmptyCandidatePoolError);

    const r = createRouter(cloudOnly);
    expect(() => r.control.with({ privacy: 'local' })).toThrow(EmptyCandidatePoolError);
    // A grandchild is checked against the whole chain, not only its own override.
    const child = r.control.with({ costCeiling: 'high' });
    expect(() => child.control.with({ privacy: 'local' })).toThrow(EmptyCandidatePoolError);
  });

  it('a value that the configuration schema rejects is rejected by with() too', () => {
    const r = createRouter(cloudOnly);
    const bad: unknown = JSON.parse('{"privacy":"nowhere"}');
    const parsed = v.parse(v.looseObject({}), bad);

    expect(() => createRouter({ ...cloudOnly, ...parsed })).toThrow(InvalidConfigError);
    expect(() => createRouter({ ...cloudOnly, ...parsed })).toThrow("invalid config at 'privacy'");
    expect(() => r.control.with(parsed)).toThrow(InvalidConfigError);
    expect(() => r.control.with(parsed)).toThrow("invalid config at 'privacy'");
  });

  it('a pin that no configured provider serves still throws MissingPinnedModelError', () => {
    const r = createRouter(cloudOnly);
    expect(() => createRouter({ ...cloudOnly, pin: 'openai/gpt-4o' })).toThrow(MissingPinnedModelError);
    expect(() => r.control.with({ pin: 'openai/gpt-4o' })).toThrow(MissingPinnedModelError);
    expect(() => r.control.with({ pin: 'not a model id' })).toThrow(MissingPinnedModelError);
  });

  it('a valid override leaves the router and its registry in place', () => {
    const r = createRouter(cloudOnly);
    const child = r.control.with({ costCeiling: 'high' });
    const fresh = createRouter({ ...cloudOnly, costCeiling: 'high' });

    expect(child.control.candidates.get()).toEqual(fresh.control.candidates.get());
    expect(child.control.current.get()).toEqual(fresh.control.current.get());
    // The parent is untouched.
    expect(r.control.candidates.get()).toEqual(createRouter(cloudOnly).control.candidates.get());
  });
});

describe('current prefers a healthy model that needs a download over a better one in a cooldown', () => {
  it('the best fitting model fails its download, and a child names the next model, which still loads', async () => {
    const second = fitting[1];
    if (second === undefined) throw new Error('midDevice fits only one webllm model: adjust the fixture');
    // The best fitting model fails. Every other load never ends, so the next
    // model is healthy, loadable and not yet cached.
    const loader = (target: ModelId): Promise<void> =>
      target === bestFitting.id ? Promise.reject(new Error('download failed')) : new Promise<void>(() => {});
    const r = createRouter({ providers: { local: [webllm] } }, { availability: midDevice, loadEngine: loader });
    const failed = untilEvent(r.control, 'prep-error', (e) => e.id === bestFitting.id);
    r.control.warm();
    expect((await failed).final).toBe(false);

    // `current` of this router keeps its model, because the next one is no
    // improvement. A child picks afresh, from the same health records.
    const current = r.control.with({}).control.current.get();
    expect(current.id).not.toBe(bestFitting.id);
    expect(fitting.map((e): string => e.id)).toContain(current.id);
    // Not cached yet, so it does not serve now.
    expect(current.degraded).toBe(true);
  });
});
