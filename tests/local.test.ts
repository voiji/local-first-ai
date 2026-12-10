import { describe, expect, it } from 'bun:test';
import { createRouter } from '../src';
import webllmCatalogJson from '../src/adapters/webllm-catalog.json';
import type { AvailabilitySnapshot } from '../src/availability';
import { modelIdOrThrow } from '../src/types/branded';
import { ALL_LOCAL } from './helpers/local-engines';

// Catalog-derived: smallest + biggest webllm entries. The IDs change
// with catalog edits; test asserts behaviour not specific model names.
const sortedByVram = [...webllmCatalogJson].sort((a, b) => (a.vramMB ?? 0) - (b.vramMB ?? 0));
const smallestEntry = sortedByVram[0];
const biggestEntry = sortedByVram[sortedByVram.length - 1];
if (smallestEntry === undefined || biggestEntry === undefined) {
  throw new Error('webllm catalog empty — edit the catalog by hand');
}
const SMALL_MODEL = modelIdOrThrow(smallestEntry.id);
const BIG_MODEL = modelIdOrThrow(biggestEntry.id);

const fullDevice = { hasGPU: true, gpuMaxBuffer: 8_000_000_000 } as const;
const tinyDevice = { hasGPU: true, gpuMaxBuffer: 100_000_000 } as const;

const availability = (overrides: Partial<AvailabilitySnapshot> = {}): AvailabilitySnapshot => ({
  device: fullDevice,
  cachedModels: new Set(),
  ...overrides,
});

describe('createRouter with every local engine', () => {
  describe('control.candidates', () => {
    it('includes webllm + prompt-api + transformers-js entries (matching the local catalog)', () => {
      const r = createRouter({ providers: { local: ALL_LOCAL } });
      const cs = r.control.candidates.get();
      expect(cs.length).toBeGreaterThan(0);
      for (const c of cs) {
        const isLocal =
          c.id.startsWith('webllm/') || c.id.startsWith('prompt-api/') || c.id.startsWith('transformers-js/');
        expect(isLocal).toBe(true);
      }
    });

    it('reports available: false for every local entry when no probe is wired (Bun default)', () => {
      const r = createRouter({ providers: { local: ALL_LOCAL } });
      for (const c of r.control.candidates.get()) {
        expect(c.available).toBe(false);
      }
    });

    it('reports available: true when device has GPU + buffer + cache hit', () => {
      const r = createRouter(
        { providers: { local: ALL_LOCAL } },
        { availability: availability({ cachedModels: new Set([SMALL_MODEL]) }) },
      );
      const item = r.control.candidates.get().find((c) => c.id === SMALL_MODEL);
      expect(item?.available).toBe(true);
    });

    it('drops cached entry from available when vramMB exceeds gpuMaxBuffer', () => {
      const r = createRouter(
        { providers: { local: ALL_LOCAL } },
        {
          availability: availability({
            device: tinyDevice,
            cachedModels: new Set([BIG_MODEL]),
          }),
        },
      );
      const item = r.control.candidates.get().find((c) => c.id === BIG_MODEL);
      expect(item?.available).toBe(false);
    });
  });

  describe('control.current', () => {
    it('falls back to highest-ranked entry even when none available (snapshot for UI)', () => {
      const r = createRouter({ providers: { local: ALL_LOCAL } });
      // ranked[0] is the catalog's quality-top local entry; provider
      // is whichever runtime holds that entry (it changes with the
      // catalog numbers).
      expect(['webllm', 'transformers-js']).toContain(r.control.current.get().provider);
    });

    it('names the highest-ranked AVAILABLE entry when probe + cache succeed', () => {
      const r = createRouter(
        { providers: { local: ALL_LOCAL } },
        { availability: availability({ cachedModels: new Set([SMALL_MODEL]) }) },
      );
      expect(r.control.current.get().id).toBe(SMALL_MODEL);
    });
  });
});

describe('createRouter mixed mode (anthropic + every local engine)', () => {
  it('cached webllm beats cloud per tier ordering (DESIGN.md§122)', () => {
    // minLocalQuality: 0 because this test is about the tier order. The default
    // floor keeps a small cached model behind the cloud.
    const r = createRouter(
      { providers: { anthropic: 'sk-test', local: ALL_LOCAL }, minLocalQuality: 0 },
      { availability: availability({ cachedModels: new Set([SMALL_MODEL]) }) },
    );
    const cur = r.control.current.get();
    expect(cur.id).toBe(SMALL_MODEL);
    expect(cur.local).toBe(true);
  });

  it('falls back to cloud when no webllm is cached', () => {
    const r = createRouter({ providers: { anthropic: 'sk-test', local: ALL_LOCAL } });
    const cur = r.control.current.get();
    expect(cur.provider).toBe('anthropic');
    expect(cur.local).toBe(false);
  });

  it('candidates list spans both providers', () => {
    const r = createRouter({ providers: { anthropic: 'sk-test', local: ALL_LOCAL } });
    const providers = new Set(r.control.candidates.get().map((c) => c.id.split('/')[0]));
    expect(providers.has('anthropic')).toBe(true);
    expect(providers.has('webllm')).toBe(true);
  });
});

describe('privacy: "local" + uncached webllm', () => {
  it('first call rejects with RouterError no-eligible-candidates', async () => {
    const r = createRouter({ providers: { local: ALL_LOCAL }, privacy: 'local' });
    await expect(
      r.model.doGenerate({ prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] }),
    ).rejects.toThrow();
  });
});
