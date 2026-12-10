import { describe, expect, it } from 'bun:test';
import { CLOUD_ADAPTERS } from '../src/adapters';
import { LOCAL_CATALOGS } from '../src/adapters/local-catalogs';
import { buildRegistry, type RegistryEntry } from '../src/registry';
import { modelIdOrThrow } from '../src/types/branded';

describe('buildRegistry', () => {
  it('returns an empty registry when no providers enabled', () => {
    const r = buildRegistry([]);
    expect(r.byId.size).toBe(0);
    expect(r.byProvider.size).toBe(0);
  });

  it('populates byId and byProvider for anthropic only', () => {
    const r = buildRegistry(['anthropic']);
    expect(r.byId.size).toBe(4);
    expect(r.byProvider.get('anthropic')?.length).toBe(4);
    expect(r.byProvider.get('openai')).toBeUndefined();
  });

  it('populates both providers when enabled', () => {
    const r = buildRegistry(['anthropic', 'openai']);
    expect(r.byId.size).toBe(8);
    expect(r.byProvider.get('anthropic')?.length).toBe(4);
    expect(r.byProvider.get('openai')?.length).toBe(4);
  });

  it('byId lookup returns the same entry as byProvider scan', () => {
    const r = buildRegistry(['anthropic']);
    const fromProvider = r.byProvider.get('anthropic')?.[0];
    expect(fromProvider).toBeDefined();
    if (!fromProvider) return;
    const fromId = r.byId.get(fromProvider.id);
    expect(fromId).toBe(fromProvider);
  });

  it('byId holds the rows of byProvider, in the same order, for every provider', () => {
    // The router swaps the Prompt API row in `byProvider` and builds `byId`
    // from it (`forThisBrowser` in src/index.ts). The ranking is a stable
    // sort, so that order is part of what the router serves.
    const all = [...CLOUD_ADAPTERS.map((a) => a.id), ...Object.keys(LOCAL_CATALOGS)];
    const r = buildRegistry(all);
    expect(r.byId.size).toBeGreaterThan(0);
    expect([...r.byId.values()]).toEqual([...r.byProvider.values()].flat());
    expect([...r.byId.keys()]).toEqual([...r.byProvider.values()].flat().map((e) => e.id));
  });

  it('every entry has the required fields', () => {
    const r = buildRegistry(['anthropic', 'openai']);
    for (const entry of r.byId.values()) {
      expect(entry.id).toMatch(/^[a-z0-9-]+\/[a-zA-Z0-9._-]+$/);
      expect(['anthropic', 'openai', 'google', 'openrouter', 'webllm']).toContain(entry.provider);
      expect(typeof entry.local).toBe('boolean');
      expect(entry.quality).toBeGreaterThanOrEqual(0);
      expect(entry.quality).toBeLessThanOrEqual(1);
      expect(entry.capabilities).toBeDefined();
      expect(typeof entry.capabilities.contextWindow).toBe('number');
      expect(['free', 'low', 'medium', 'high']).toContain(entry.costTier);
      expect(typeof entry.frontier).toBe('boolean');
    }
  });

  it('two anthropic entries are frontier (Fable 5.2 and Opus 5.5)', () => {
    const r = buildRegistry(['anthropic']);
    const frontier = (r.byProvider.get('anthropic') ?? []).filter((e) => e.frontier);
    const ids: string[] = frontier.map((e) => e.id);
    expect(ids).toEqual(['anthropic/claude-fable-5-2', 'anthropic/claude-opus-5-5']);
  });

  it('exactly one openai entry is frontier (GPT-6.2 Astra)', () => {
    const r = buildRegistry(['openai']);
    const frontier = (r.byProvider.get('openai') ?? []).filter((e) => e.frontier);
    expect(frontier.length).toBe(1);
  });

  it('quality spread: the cloud pool covers a meaningful range', () => {
    // AA's normalized intelligence index lands frontier models around
    // 0.5-0.6 and mid-tier around 0.2-0.4. The test guards that the
    // pool isn't degenerate (all at 0 or all at 1), not specific bands.
    const r = buildRegistry(['anthropic', 'openai']);
    const qs = [...r.byId.values()].map((e) => e.quality);
    const min = Math.min(...qs);
    const max = Math.max(...qs);
    expect(max - min).toBeGreaterThan(0.1);
  });

  describe('webllm', () => {
    it('includes webllm entries when "webllm" is enabled', () => {
      const r = buildRegistry(['webllm']);
      expect(r.byId.size).toBeGreaterThan(0);
      const entries = r.byProvider.get('webllm') ?? [];
      expect(entries.length).toBeGreaterThan(0);
      for (const e of entries) {
        expect(e.local).toBe(true);
        expect(e.costTier).toBe('free');
        expect(e.frontier).toBe(false);
        expect(typeof e.vramMB).toBe('number');
        expect(typeof e.sizeMB).toBe('number');
        expect(e.vramMB).toBeGreaterThan(0);
      }
    });

    it('does not include webllm entries when "webllm" is not enabled', () => {
      const r = buildRegistry(['anthropic']);
      expect(r.byProvider.get('webllm')).toBeUndefined();
    });

    it('mixes webllm with cloud providers cleanly', () => {
      const r = buildRegistry(['anthropic', 'webllm']);
      expect((r.byProvider.get('anthropic') ?? []).length).toBe(4);
      expect((r.byProvider.get('webllm') ?? []).length).toBeGreaterThan(0);
    });
  });
});

describe('RegistryEntry type — compile-time shape check', () => {
  it('compiles a literal that conforms', () => {
    // If this compiles, the RegistryEntry shape is stable.
    const sample: RegistryEntry = {
      id: modelIdOrThrow('test/placeholder'),
      provider: 'anthropic',
      local: false,
      quality: 0.5,
      qualitySource: 'estimated',
      capabilitySource: 'provider',
      capabilities: { tools: true, vision: false, audio: false, json: true, contextWindow: 100_000 },
      costTier: 'low',
      frontier: false,
      typicalFirstTokenMs: 500,
      sizeMB: null,
      vramMB: null,
      builtIn: false,
    };
    expect(sample.provider).toBe('anthropic');
  });
});
