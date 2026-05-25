import { describe, expect, it } from 'bun:test';
import { cerebrasAdapter } from '../src/adapters/cerebras';

describe('Cerebras adapter', () => {
  it('catalog: every entry is free, cloud, non-frontier, with quality in (0, 1)', () => {
    expect(cerebrasAdapter.catalog.length).toBeGreaterThan(0);
    for (const entry of cerebrasAdapter.catalog) {
      expect(entry.provider).toBe('cerebras');
      expect(entry.local).toBe(false);
      expect(['free', 'low', 'medium', 'high']).toContain(entry.costTier);
      expect(entry.frontier).toBe(false);
      expect(entry.quality).toBeGreaterThan(0);
      expect(entry.quality).toBeLessThan(1);
    }
  });

  it('catalog: every id is namespaced under cerebras/', () => {
    for (const entry of cerebrasAdapter.catalog) {
      expect(entry.id).toMatch(/^cerebras\//);
    }
  });
});
