import { afterEach, describe, expect, it, setSystemTime } from 'bun:test';
import type { LanguageModelV4CallOptions } from '@ai-sdk/provider';
import { type AttemptEvent, aiRouter, type RegistryEntry, type UpgradeEvent } from '../src';
import transformersJsCatalogJson from '../src/adapters/transformers-js-catalog.json';
import webllmCatalogJson from '../src/adapters/webllm-catalog.json';
import type { AvailabilitySnapshot } from '../src/availability';
import { DEFAULT_MIN_LOCAL_QUALITY } from '../src/pipeline/constants';
import { type ModelId, modelIdOrThrow } from '../src/types/branded';
import { untilEvent, untilSignal } from './helpers/await-signal';
import { offlineAnthropic } from './helpers/offline-provider';

/**
 * What `current.belowFloor` reads for a webllm model on a router that serves
 * it with no `minLocalQuality` and no `quality` override: its catalog
 * quality against the default floor.
 */
const belowDefaultFloor = (id: string): boolean => {
  const found = webllmCatalogJson.find((e) => e.id === id);
  if (found === undefined) throw new Error(`${id} is not in the webllm catalog`);
  return found.quality < DEFAULT_MIN_LOCAL_QUALITY;
};

/**
 * What `aiRouter()` wires together, seen from outside: a call reaches the
 * provider client built from the consumer's config, `control.with()` children
 * keep the parent's preferences, the availability snapshot reaches the local
 * adapters, and `control.current` moves only on a real improvement.
 *
 * Every test goes through a public seam: the provider `fetch`, the
 * `availability` snapshot, the `loadEngine` loader. One test moves the test
 * runner's clock (`setSystemTime`) to let a health cooldown expire; nothing
 * else about the cooldown is faked.
 */

const callOptions = (): LanguageModelV4CallOptions => ({
  prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
});

const suffixOf = (id: string): string => id.slice(id.indexOf('/') + 1);

/**
 * A `quality` function that scores every local model 0.8, above the default
 * floor. A test that needs a preparation target under the default floor uses
 * it, so the test does not depend on which catalog number passes the floor.
 * Such a test reads the target from an event or from the loader, never by name.
 */
const everyLocalPassesTheFloor = (e: RegistryEntry): number | null => (e.local ? 0.8 : null);

/**
 * An Anthropic Messages endpoint in memory. A request for a model listed in
 * `failing` gets a 500; any other request gets a valid one-block answer whose
 * text names the model that was asked for.
 */
function anthropicEndpoint(): {
  readonly fetch: typeof globalThis.fetch;
  readonly requestedModels: string[];
  readonly failing: Set<string>;
} {
  const requestedModels: string[] = [];
  const failing = new Set<string>();
  const fetch: typeof globalThis.fetch = Object.assign(
    (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const body: unknown = JSON.parse(typeof init?.body === 'string' ? init.body : '{}');
      const model =
        typeof body === 'object' && body !== null && 'model' in body && typeof body.model === 'string'
          ? body.model
          : '';
      requestedModels.push(model);
      if (failing.has(model)) return Promise.resolve(new Response('{}', { status: 500 }));
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id: 'msg_1',
            type: 'message',
            role: 'assistant',
            model,
            content: [{ type: 'text', text: `answer from ${model}` }],
            stop_reason: 'end_turn',
            stop_sequence: null,
            usage: { input_tokens: 1, output_tokens: 1 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );
    },
    { preconnect: (): void => {} },
  );
  return { fetch, requestedModels, failing };
}

const textOf = (content: ReadonlyArray<{ type: string; text?: string }>): string =>
  content.map((part) => (part.type === 'text' ? (part.text ?? '') : '')).join('');

describe('aiRouter(): a call reaches the configured provider client', () => {
  it('doGenerate asks the provider for the current model and returns its answer', async () => {
    const endpoint = anthropicEndpoint();
    const r = aiRouter({ providers: { anthropic: { apiKey: 'sk-test', fetch: endpoint.fetch } } });
    const current = r.control.current.get();

    const result = await r.model.doGenerate(callOptions());

    expect(endpoint.requestedModels).toEqual([suffixOf(current.id)]);
    expect(textOf(result.content)).toBe(`answer from ${suffixOf(current.id)}`);
  });
});

describe('after a health cooldown ran out', () => {
  // The cooldown is 30 s by default. These tests move the test runner's clock
  // past it; the health records and the router are the real ones.
  const t0 = 1_800_000_000_000;
  const later = t0 + 10 * 60_000;
  const roomy: AvailabilitySnapshot = {
    device: { hasGPU: true, gpuMaxBuffer: 64_000_000_000, memoryGB: 64, tabBudgetMB: 64_000 },
    cachedModels: new Set<ModelId>(),
  };
  afterEach(() => {
    setSystemTime();
  });

  it('a target whose download failed is not tried again in the same rotation', async () => {
    setSystemTime(new Date(t0));
    const tried: ModelId[] = [];
    let secondStarted: () => void = () => {};
    const secondIsDownloading = new Promise<void>((resolve) => {
      secondStarted = resolve;
    });
    let failSecond: () => void = () => {};
    const r = aiRouter(
      { providers: { local: { webllm: true } } },
      {
        availability: roomy,
        loadEngine: (id) => {
          tried.push(id);
          if (tried.length !== 2) return Promise.reject(new Error('download failed'));
          return new Promise<void>((_resolve, reject) => {
            failSecond = () => reject(new Error('download failed'));
            secondStarted();
          });
        },
      },
    );
    const exhausted = untilEvent(r.control, 'prep-error', (e) => e.final);
    r.control.warm();
    await secondIsDownloading;

    // The first target is healthy again by the time the second one fails.
    setSystemTime(new Date(later));
    failSecond();
    await exhausted;

    expect(tried.length).toBe(webllmCatalogJson.length);
    expect(new Set(tried).size).toBe(tried.length);
  });

  it('a preparation that gives up without an error still makes the control look again', async () => {
    setSystemTime(new Date(t0));
    const endpoint = anthropicEndpoint();
    const r = aiRouter(
      {
        providers: { anthropic: { apiKey: 'sk-test', fetch: endpoint.fetch }, local: { webllm: true } },
        costCeiling: 'high',
        quality: everyLocalPassesTheFloor,
      },
      {
        availability: roomy,
        // The download never finishes; the 20 ms budget ends it ('budget', not an error).
        prep: { budgetMs: 20 },
        loadEngine: (_id, signal) =>
          new Promise<void>((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
          }),
      },
    );
    const [best, second] = r.control.candidates
      .get()
      .map((c) => c.id)
      .filter((id) => id.startsWith('anthropic/'));
    if (best === undefined || second === undefined) throw new Error('the anthropic catalog needs two entries');

    // The best model fails once. The call settles, and the preparation starts.
    endpoint.failing.add(suffixOf(best));
    await r.model.doGenerate(callOptions());
    expect(r.control.status.get()).toBe('preparing');
    const child = r.control.with({});
    expect(child.control.current.get().id).toBe(second);
    const upgrades: UpgradeEvent[] = [];
    child.control.on('upgrade', (e) => upgrades.push(e));

    setSystemTime(new Date(later));
    endpoint.failing.clear();
    await untilSignal(r.control.status, (s) => s === 'ready');

    expect(upgrades).toEqual([{ from: second, to: best }]);
    expect(child.control.current.get().id).toBe(best);
  });

  it('a child that started on the second-best model moves up on the next health change, and says so', async () => {
    setSystemTime(new Date(t0));
    const endpoint = anthropicEndpoint();
    const r = aiRouter({
      providers: { anthropic: { apiKey: 'sk-test', fetch: endpoint.fetch } },
      costCeiling: 'high',
    });
    const [best, second, third] = r.control.candidates.get().map((c) => c.id);
    if (best === undefined || second === undefined || third === undefined) {
      throw new Error('the anthropic catalog needs three entries for this scenario');
    }
    expect(r.control.current.get().id).toBe(best);

    // The best model fails once; the router fails over to the second.
    endpoint.failing.add(suffixOf(best));
    const first = await r.model.doGenerate(callOptions());
    expect(textOf(first.content)).toBe(`answer from ${suffixOf(second)}`);
    // No downgrade of the parent's current on a transient failure.
    expect(r.control.current.get().id).toBe(best);

    // A child built now starts on the best HEALTHY model.
    const child = r.control.with({});
    expect(child.control.current.get()).toEqual({
      id: second,
      provider: 'anthropic',
      local: false,
      degraded: false,
      belowFloor: false,
    });
    expect(child.control.candidates.get().find((c) => c.id === best)?.available).toBe(false);

    const upgrades: UpgradeEvent[] = [];
    child.control.on('upgrade', (e) => upgrades.push(e));

    // The cooldown of the best model runs out, and it works again.
    setSystemTime(new Date(later));
    endpoint.failing.clear();
    // Nothing has told the control yet: it recomputes on a health change.
    expect(child.control.current.get().id).toBe(second);

    // An unrelated failure (a pinned call to the third model) is a health change.
    endpoint.failing.add(suffixOf(third));
    const pinned = r.control.with({ pin: third });
    await Promise.resolve(pinned.model.doGenerate(callOptions())).catch(() => {});

    expect(child.control.current.get()).toEqual({
      id: best,
      provider: 'anthropic',
      local: false,
      degraded: false,
      belowFloor: false,
    });
    expect(upgrades).toEqual([{ from: second, to: best }]);
    expect(child.control.candidates.get().find((c) => c.id === best)?.available).toBe(true);
    expect(child.control.candidates.get().find((c) => c.id === third)?.available).toBe(false);
  });
});

describe('control.with() keeps the preferences of the parent', () => {
  it('a child inherits costPreference', () => {
    const providers = { anthropic: offlineAnthropic, openrouter: 'sk-or-test' };
    const qualityFirst = aiRouter({ providers });
    const freeFirst = aiRouter({ providers, costPreference: 'free' });
    // The scenario discriminates: the two preferences pick different models.
    expect(qualityFirst.control.current.get().provider).toBe('anthropic');
    expect(freeFirst.control.current.get().provider).toBe('openrouter');

    expect(freeFirst.control.with({}).control.current.get()).toEqual(freeFirst.control.current.get());
    expect(freeFirst.control.with({ costPreference: 'quality' }).control.current.get()).toEqual(
      qualityFirst.control.current.get(),
    );
    expect(qualityFirst.control.with({ costPreference: 'free' }).control.current.get()).toEqual(
      freeFirst.control.current.get(),
    );
  });

  it('a child inherits localPreference', () => {
    // prompt-api is built in (no download); the cached webllm entry needs a GPU.
    const bestWebllm = [...webllmCatalogJson].sort((a, b) => b.quality - a.quality)[0];
    if (bestWebllm === undefined) throw new Error('webllm catalog empty — edit the catalog by hand');
    const availability: AvailabilitySnapshot = {
      device: { hasGPU: true, gpuMaxBuffer: 64_000_000_000, memoryGB: 64, tabBudgetMB: 64_000 },
      cachedModels: new Set<ModelId>([modelIdOrThrow(bestWebllm.id)]),
      promptApi: true,
    };
    const latencyFirst = aiRouter({ providers: { local: true } }, { availability, prep: 'off' });
    const qualityFirst = aiRouter(
      { providers: { local: true }, localPreference: 'quality' },
      { availability, prep: 'off' },
    );
    expect(latencyFirst.control.current.get().id).toBe('prompt-api/text');
    expect(qualityFirst.control.current.get().id).toBe(bestWebllm.id);

    expect(qualityFirst.control.with({}).control.current.get()).toEqual(qualityFirst.control.current.get());
    expect(qualityFirst.control.with({ localPreference: 'latency' }).control.current.get()).toEqual(
      latencyFirst.control.current.get(),
    );
  });
});

describe('the availability snapshot reaches the transformers-js adapter', () => {
  const device = { hasGPU: false, gpuMaxBuffer: 0, memoryGB: 64, tabBudgetMB: 64_000 };
  const transformersIds = new Set<string>(transformersJsCatalogJson.map((e) => e.id));

  it('transformersJs: true makes the transformers-js entries servable', () => {
    const r = aiRouter(
      { providers: { local: true } },
      { availability: { device, cachedModels: new Set(), transformersJs: true }, prep: 'off' },
    );
    const servable = r.control.candidates.get().filter((c) => c.available);
    expect(servable.length).toBeGreaterThan(0);
    for (const c of servable) expect(transformersIds.has(c.id)).toBe(true);
    expect(r.control.current.get().provider).toBe('transformers-js');
    expect(r.control.current.get().degraded).toBe(false);
  });

  it('without the flag no transformers-js entry is servable', () => {
    const r = aiRouter(
      { providers: { local: true } },
      { availability: { device, cachedModels: new Set() }, prep: 'off' },
    );
    expect(r.control.candidates.get().filter((c) => c.available)).toEqual([]);
    expect(r.control.current.get().degraded).toBe(true);
  });
});

describe('control after a preparation', () => {
  // webllm only: a webllm entry is servable exactly when it is cached, so the
  // cache write of a finished preparation is visible in `candidates`.
  const availability: AvailabilitySnapshot = {
    device: { hasGPU: true, gpuMaxBuffer: 64_000_000_000, memoryGB: 64, tabBudgetMB: 64_000 },
    cachedModels: new Set<ModelId>(),
  };

  it('a finished preparation makes the target current, not degraded, and servable in candidates', async () => {
    const r = aiRouter(
      { providers: { anthropic: offlineAnthropic, local: { webllm: true } }, quality: everyLocalPassesTheFloor },
      { availability, loadEngine: async () => {} },
    );
    expect(r.control.candidates.get().filter((c) => c.id.startsWith('webllm/') && c.available)).toEqual([]);
    const upgraded = untilEvent(r.control, 'upgrade');
    r.control.warm();
    const { to } = await upgraded;

    expect(r.control.current.get()).toEqual({
      id: to,
      provider: 'webllm',
      local: true,
      degraded: false,
      belowFloor: false,
    });
    expect(r.control.candidates.get().filter((c) => c.id.startsWith('webllm/') && c.available)).toEqual([
      { id: to, score: expect.any(Number), available: true },
    ]);
    expect(r.control.status.get()).toBe('ready');
    expect(r.control.progress.get()).toBeNull();
  });

  it('the progressive path at the default floor: the cloud answers first, then calls go to the prepared local model', async () => {
    const endpoint = anthropicEndpoint();
    const loaded: ModelId[] = [];
    const r = aiRouter(
      {
        providers: { anthropic: { apiKey: 'sk-test', fetch: endpoint.fetch }, local: { webllm: true } },
        quality: everyLocalPassesTheFloor,
      },
      {
        availability,
        loadEngine: async (id) => {
          loaded.push(id);
        },
      },
    );
    const cloudFirst = r.control.current.get();
    expect(cloudFirst).toEqual({
      id: cloudFirst.id,
      provider: 'anthropic',
      local: false,
      degraded: false,
      belowFloor: false,
    });
    const attempts: AttemptEvent[] = [];
    r.control.on('attempt', (e) => attempts.push(e));
    const upgraded = untilEvent(r.control, 'upgrade');

    // First call: nothing is cached, so the cloud model serves it.
    const first = await r.model.doGenerate(callOptions());
    expect(textOf(first.content)).toBe(`answer from ${suffixOf(cloudFirst.id)}`);
    expect(attempts).toEqual([{ id: cloudFirst.id, ok: true }]);

    // The call settled, so the preparation runs and the router moves up.
    const upgrade = await upgraded;
    expect(upgrade.from).toBe(cloudFirst.id);
    expect(loaded.map(String)).toEqual([upgrade.to]);
    expect(r.control.current.get()).toEqual({
      id: upgrade.to,
      provider: 'webllm',
      local: true,
      degraded: false,
      belowFloor: false,
    });

    // A later call goes to the local model first. This runtime has no WebGPU,
    // so the local attempt fails and the cloud answers: the test shows where
    // the router sent the call, not an answer from a local engine.
    attempts.length = 0;
    const later = await r.model.doGenerate(callOptions());
    expect(attempts[0]).toEqual({ id: upgrade.to, ok: false, error: expect.anything() });
    expect(attempts.slice(1)).toEqual([{ id: cloudFirst.id, ok: true }]);
    expect(textOf(later.content)).toBe(`answer from ${suffixOf(cloudFirst.id)}`);
    expect(endpoint.requestedModels).toEqual([suffixOf(cloudFirst.id), suffixOf(cloudFirst.id)]);
  });

  it('a failed target is never promoted: the only upgrade is to the target that did load', async () => {
    const tried: ModelId[] = [];
    const upgrades: UpgradeEvent[] = [];
    const r = aiRouter(
      { providers: { local: { webllm: true } } },
      {
        availability,
        loadEngine: async (id) => {
          tried.push(id);
          if (tried.length === 1) throw new Error('download failed');
        },
      },
    );
    const before = r.control.current.get();
    expect(before.degraded).toBe(true);
    r.control.on('upgrade', (e) => upgrades.push(e));
    const upgraded = untilEvent(r.control, 'upgrade', (e) => e.to !== before.id);
    r.control.warm();
    await upgraded;

    const [failed, loaded] = tried;
    if (failed === undefined || loaded === undefined) throw new Error('expected two preparation attempts');
    // The failed target was the degraded current: nothing may "promote" it.
    expect<string>(failed).toBe(before.id);
    expect(upgrades).toEqual([{ from: before.id, to: loaded }]);
    expect(r.control.current.get()).toEqual({
      id: loaded,
      provider: 'webllm',
      local: true,
      degraded: false,
      belowFloor: belowDefaultFloor(loaded),
    });
    expect(r.control.candidates.get().find((c) => c.id === failed)?.available).toBe(false);
  });
});
