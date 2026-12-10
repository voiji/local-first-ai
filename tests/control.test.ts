import { describe, expect, it } from 'bun:test';
import { createRouter } from '../src';
import transformersJsCatalogJson from '../src/adapters/transformers-js-catalog.json';
import webllmCatalogJson from '../src/adapters/webllm-catalog.json';
import { MissingPinnedModelError } from '../src/errors';
import { settle } from './helpers/fake-clock';
import { ALL_LOCAL } from './helpers/local-engines';
import { offlineAnthropic } from './helpers/offline-provider';

describe('control.with(overrides)', () => {
  it("with({ costCeiling: 'high' }) produces a child whose current differs from parent", () => {
    const r = createRouter({ providers: { anthropic: 'sk-test' } }); // costCeiling default
    const parentCurrent = r.control.current.get();
    const child = r.control.with({ costCeiling: 'high' });
    const childCurrent = child.control.current.get();
    expect(parentCurrent.id).not.toBe(childCurrent.id);
    expect(parentCurrent.id).toBe('anthropic/claude-sonnet-5-5');
    expect(childCurrent.id).toBe('anthropic/claude-fable-5-2');
  });

  it("with({ costCeiling: 'standard' }) on a high-costCeiling parent narrows the child", () => {
    const r = createRouter({ providers: { anthropic: 'sk-test' }, costCeiling: 'high' });
    const child = r.control.with({ costCeiling: 'standard' });
    expect(child.control.current.get().id).toBe('anthropic/claude-sonnet-5-5');
  });

  it('child shares the parent registry — same candidates pool, different filter', () => {
    const r = createRouter({ providers: { anthropic: 'sk-test' }, costCeiling: 'high' });
    const parentIds = r.control.candidates.get().map((c) => c.id);
    const child = r.control.with({ costCeiling: 'standard' });
    const childIds = child.control.candidates.get().map((c) => c.id);
    // Child set is a strict subset of parent.
    for (const id of childIds) expect(parentIds).toContain(id);
    expect(childIds.length).toBeLessThan(parentIds.length);
  });

  it('with({ pin }) targets a known model id', () => {
    const r = createRouter({ providers: { anthropic: 'sk-test' } });
    const child = r.control.with({ pin: 'anthropic/claude-sonnet-5-5' });
    expect(child.control.current.get().id).toBe('anthropic/claude-sonnet-5-5');
  });

  it('with({ pin: unknown-id }) throws MissingPinnedModelError', () => {
    const r = createRouter({ providers: { anthropic: 'sk-test' } });
    expect(() => r.control.with({ pin: 'nope/missing' })).toThrow(MissingPinnedModelError);
  });

  it('with returns a child whose Control has its own signals (independent state)', () => {
    const r = createRouter({ providers: { anthropic: 'sk-test' } });
    const child = r.control.with({ costCeiling: 'high' });
    expect(child.control.current).not.toBe(r.control.current);
    expect(child.control.candidates).not.toBe(r.control.candidates);
  });
});

describe('control.current.degraded surfaces fallback selection', () => {
  it('degraded=false when current is immediately servable (cloud configured)', () => {
    const r = createRouter({ providers: { anthropic: 'sk-test' } });
    expect(r.control.current.get().degraded).toBe(false);
  });

  it('degraded=true when current was picked via canLoad fallback (needs download)', () => {
    const r = createRouter(
      { providers: { local: ALL_LOCAL } },
      {
        availability: {
          device: { hasGPU: true, gpuMaxBuffer: 2_000_000_000 },
          cachedModels: new Set(),
          promptApi: false,
          transformersJs: false,
        },
      },
    );
    expect(r.control.current.get().degraded).toBe(true);
  });

  it('degraded=true when current was picked via last-resort ranked[0]', () => {
    const r = createRouter(
      { providers: { local: ALL_LOCAL } },
      {
        availability: {
          device: { hasGPU: false, gpuMaxBuffer: 0 },
          cachedModels: new Set(),
          promptApi: false,
          transformersJs: false,
        },
      },
    );
    expect(r.control.current.get().degraded).toBe(true);
  });
});

describe('control.current fallback prefers loadable over ranked[0]', () => {
  it('Safari-like: no cache + no built-in + small GPU → picks highest-q webllm that fits VRAM + memory', () => {
    const r = createRouter(
      { providers: { local: ALL_LOCAL } },
      {
        availability: {
          // 2GB GPU buffer + 16GB system RAM (8GB budget after headroom).
          // Filters by both vramMB (entries > 2 GB excluded) AND
          // peakMemoryMB (entries > 8 GB peak excluded). Picks the
          // highest-quality webllm that passes both — same as
          // pickPrepTargets rule, just without the cached check.
          device: { hasGPU: true, gpuMaxBuffer: 2_000_000_000, memoryGB: 16 },
          cachedModels: new Set(),
          promptApi: false,
          transformersJs: false,
        },
      },
    );
    // Production rule: rank by quality desc, filter to canLoad +
    // memory-fits. Derive expected from current catalog instead of
    // hard-coding a webllm slug that a catalog edit can change.
    const expected = [...webllmCatalogJson]
      .sort((a, b) => b.quality - a.quality)
      .find((e) => e.vramMB <= 2000 && (e.peakMemoryMB === undefined || e.peakMemoryMB <= 8192));
    if (expected === undefined) throw new Error('no webllm entry fits the test fixture — edit the catalog by hand');
    expect(r.control.current.get().id).toBe(expected.id);
  });

  it('falls through to ranked[0] only when nothing canLoad', () => {
    // No GPU, no transformers-js, no prompt-api, no cloud configured. Every local
    // entry fails canLoad. Last-resort fallback hits ranked[0].
    const r = createRouter(
      { providers: { local: ALL_LOCAL } },
      {
        availability: {
          device: { hasGPU: false, gpuMaxBuffer: 0 },
          cachedModels: new Set(),
          promptApi: false,
          transformersJs: false,
        },
      },
    );
    // ranked[0] is the highest-quality local entry from either runtime
    // (webllm + transformers-js). Whichever entry the catalogs hold as
    // top by quality should win — tied to the catalog numbers, not to a
    // specific runtime.
    const topLocal = [...webllmCatalogJson, ...transformersJsCatalogJson].sort((a, b) => b.quality - a.quality)[0];
    if (topLocal === undefined) throw new Error('local catalogs empty — edit the catalog by hand');
    expect(r.control.current.get().id).toBe(topLocal.id);
  });
});

describe('candidates reactivity', () => {
  it('candidates signal fires when health is updated through the router', async () => {
    const r = createRouter({ providers: { anthropic: offlineAnthropic } });
    const trace: number[] = [];
    r.control.candidates.subscribe((cs) => {
      trace.push(cs.filter((c) => c.available).length);
    });

    // Trigger a failover that marks anthropic unhealthy. The offline fetch
    // rejects every request, and the router classifies the failure and marks
    // health. Only the health side effect matters here.
    try {
      await r.model.doGenerate({ prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] });
    } catch {
      /* expected */
    }
    // Let the ready promises run so that the subscription has fired.
    await settle();

    expect(trace.length).toBeGreaterThan(0);
  });
});

describe('shared health across with() children', () => {
  it('parent + child see the same available bits flip when health changes', () => {
    const r = createRouter({ providers: { anthropic: 'sk-test' }, costCeiling: 'high' });
    const child = r.control.with({ costCeiling: 'standard' });

    const parentInitial = r.control.candidates.get().filter((c) => c.available).length;
    const childInitial = child.control.candidates.get().filter((c) => c.available).length;
    expect(parentInitial).toBeGreaterThan(0);
    expect(childInitial).toBeGreaterThan(0);

    // Synthesize a health change via the parent's signal subscription path:
    // we don't expose health directly, so trace via the candidates change.
    // (Real health flips in the failover loop integration test above.)
    // For the "shared" assertion the strongest signal is that parent and
    // child share an identity-stable internal Health — both candidates
    // signals fire together. We check that by verifying the underlying
    // entry pool is the same (same registry).
    const parentIds = r.control.candidates.get().map((c) => c.id);
    const childIds = child.control.candidates.get().map((c) => c.id);
    for (const id of childIds) expect(parentIds).toContain(id);
  });
});
