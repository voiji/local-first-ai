import { describe, expect, it } from 'bun:test';
import type { LanguageModelV4CallOptions } from '@ai-sdk/provider';
import { aiRouter, type UpgradeEvent } from '../src';
import { transformersJsAdapter, webllmAdapter } from '../src/adapters';
import { type AvailabilitySnapshot, canLoad } from '../src/availability';
import { pickPrepTargets } from '../src/prep-targets';
import type { ModelId } from '../src/types/branded';
import { offlineAnthropic } from './helpers/offline-provider';

/**
 * A preparation target is a model the router would download in the
 * background. It must pass the same `canLoad` rule that decides what
 * `control.candidates` and `control.current` may name, so the router never
 * downloads, or moves to, a model the device cannot run.
 */

const MIB = 1024 * 1024;

const callOptions = (): LanguageModelV4CallOptions => ({
  prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
});

/** A GPU and room for every model. It says nothing about transformers.js. */
const roomyDevice = { hasGPU: true, gpuMaxBuffer: 64_000 * MIB, memoryGB: 64, tabBudgetMB: 64_000 };

const localEntries = [...webllmAdapter.catalog, ...transformersJsAdapter.catalog];
const byId = new Map(localEntries.map((e) => [e.id, e]));
const transformersIds = transformersJsAdapter.catalog.map((e) => e.id);
const webllmIds = webllmAdapter.catalog.map((e) => e.id);
if (transformersIds.length === 0 || webllmIds.length === 0) throw new Error('a local catalog is empty');

const idsOf = (availability: AvailabilitySnapshot): readonly ModelId[] =>
  // `byId` holds local entries only, so the policy argument drops nothing.
  pickPrepTargets(byId, availability, { privacy: 'any', costCeiling: 'standard' }, (e) => e.quality).map((e) => e.id);
const byQualityDesc = (ids: readonly ModelId[]): readonly ModelId[] =>
  [...ids].sort((a, b) => (byId.get(b)?.quality ?? 0) - (byId.get(a)?.quality ?? 0));

describe('pickPrepTargets', () => {
  it('offers no transformers.js entry when the snapshot does not say transformers.js is supported', () => {
    const absent: AvailabilitySnapshot = { device: roomyDevice, cachedModels: new Set() };
    const refused: AvailabilitySnapshot = { device: roomyDevice, cachedModels: new Set(), transformersJs: false };

    expect(idsOf(absent)).toEqual(byQualityDesc(webllmIds));
    expect(idsOf(refused)).toEqual(byQualityDesc(webllmIds));
  });

  it('offers the transformers.js entries, ordered by quality with the others, when the snapshot says so', () => {
    const supported: AvailabilitySnapshot = { device: roomyDevice, cachedModels: new Set(), transformersJs: true };

    expect(idsOf(supported)).toEqual(byQualityDesc([...webllmIds, ...transformersIds]));
  });

  it('offers only entries that pass canLoad, on a device that fits some models and not others', () => {
    const tight: AvailabilitySnapshot = {
      device: { hasGPU: true, gpuMaxBuffer: 2_000 * MIB, memoryGB: 16, tabBudgetMB: 5_000 },
      cachedModels: new Set(),
      transformersJs: true,
    };
    const loadable = localEntries.filter((e) => canLoad(e, tight)).map((e) => e.id);
    if (loadable.length === 0 || loadable.length === localEntries.length) {
      throw new Error('the tight device no longer splits the local catalogs: adjust the fixture');
    }

    expect(idsOf(tight)).toEqual(byQualityDesc(loadable));
  });

  it('keeps an entry whose vramMB exceeds the GPU buffer out, whether or not canLoad looks at vramMB', () => {
    // Today canLoad accepts a transformers.js entry larger than the GPU
    // buffer, so pickPrepTargets carries its own buffer check. This test
    // holds with or without that check once the adapter rejects such entries.
    const bufferMB = 1_000;
    const smallBuffer: AvailabilitySnapshot = {
      device: { ...roomyDevice, gpuMaxBuffer: bufferMB * MIB },
      cachedModels: new Set(),
      transformersJs: true,
    };
    const tooBigForBuffer = transformersJsAdapter.catalog.filter((e) => e.vramMB !== null && e.vramMB > bufferMB);
    if (tooBigForBuffer.length === 0)
      throw new Error('no transformers.js entry exceeds the buffer: adjust the fixture');
    const expected = localEntries
      .filter((e) => canLoad(e, smallBuffer) && (e.vramMB === null || e.vramMB <= bufferMB))
      .map((e) => e.id);

    expect(idsOf(smallBuffer)).toEqual(byQualityDesc(expected));
  });
});

describe('aiRouter() on a device whose snapshot does not say transformers.js is supported', () => {
  it('never downloads a transformers.js model and never makes one current', async () => {
    const downloaded: ModelId[] = [];
    const upgrades: UpgradeEvent[] = [];
    const r = aiRouter(
      { providers: { anthropic: offlineAnthropic, local: { transformersJs: true } } },
      {
        availability: { device: roomyDevice, cachedModels: new Set() },
        loadEngine: async (id) => {
          downloaded.push(id);
        },
      },
    );
    const before = r.control.current.get();
    expect(before.provider).toBe('anthropic');
    r.control.on('upgrade', (e) => upgrades.push(e));

    r.control.warm();
    try {
      await r.model.doGenerate(callOptions());
    } catch {
      /* the offline provider rejects the call, and the call is what would start a preparation */
    }
    // A loader that resolves at once would have made its target current
    // within two microtasks of the call that started it.
    await Promise.resolve();
    await Promise.resolve();

    expect(downloaded).toEqual([]);
    expect(upgrades).toEqual([]);
    // The failed cloud call put the only cloud model in a health cooldown, so the
    // model stays current and now reads as degraded.
    expect(r.control.current.get()).toEqual({ ...before, degraded: true });
    expect(r.control.status.get()).toBe('ready');
  });
});
