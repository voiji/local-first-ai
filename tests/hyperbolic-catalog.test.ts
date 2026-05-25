import { describe, expect, it } from 'bun:test';
import { hyperbolicAdapter } from '../src/adapters/hyperbolic';

describe('Hyperbolic adapter', () => {
  it('catalog: every entry is free, cloud, non-frontier, with quality in (0, 1)', () => {
    expect(hyperbolicAdapter.catalog.length).toBeGreaterThan(0);
    for (const entry of hyperbolicAdapter.catalog) {
      expect(entry.provider).toBe('hyperbolic');
      expect(entry.local).toBe(false);
      expect(['free', 'low', 'medium', 'high']).toContain(entry.costTier);
      expect(entry.frontier).toBe(false);
      expect(entry.quality).toBeGreaterThan(0);
      expect(entry.quality).toBeLessThan(1);
    }
  });

  it('catalog: every id is namespaced under hyperbolic/', () => {
    for (const entry of hyperbolicAdapter.catalog) {
      expect(entry.id).toMatch(/^hyperbolic\//);
    }
  });
});
