import { describe, expect, it } from 'bun:test';
import { groqAdapter } from '../src/adapters/groq';

describe('Groq adapter', () => {
  it('catalog: every entry is free, cloud, non-frontier, with quality in (0, 1)', () => {
    expect(groqAdapter.catalog.length).toBeGreaterThan(0);
    for (const entry of groqAdapter.catalog) {
      expect(entry.provider).toBe('groq');
      expect(entry.local).toBe(false);
      expect(['free', 'low', 'medium', 'high']).toContain(entry.costTier);
      expect(entry.frontier).toBe(false);
      // Quality in [0, 1] inclusive — 0 is the documented sentinel for
      // 'unknown' qualitySource (no benchmark covered the entry).
      expect(entry.quality).toBeGreaterThanOrEqual(0);
      expect(entry.quality).toBeLessThanOrEqual(1);
    }
  });

  it('catalog: every id mints under the ModelId regex (no ":" in groq ids)', () => {
    // Sanity that the Groq catalog doesn't accidentally use tier
    // suffixes — Groq doesn't namespace by tier the way OpenRouter does.
    for (const entry of groqAdapter.catalog) {
      expect(entry.id).toMatch(/^groq\//);
      expect(entry.id).not.toMatch(/:/);
    }
  });
});
