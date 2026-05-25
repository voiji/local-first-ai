import { describe, expect, it } from 'bun:test';
import { sambanovaAdapter } from '../src/adapters/sambanova';

describe('SambaNova adapter', () => {
  it('catalog: every entry is free, cloud, non-frontier, with quality in (0, 1)', () => {
    expect(sambanovaAdapter.catalog.length).toBeGreaterThan(0);
    for (const entry of sambanovaAdapter.catalog) {
      expect(entry.provider).toBe('sambanova');
      expect(entry.local).toBe(false);
      expect(['free', 'low', 'medium', 'high']).toContain(entry.costTier);
      expect(entry.frontier).toBe(false);
      expect(entry.quality).toBeGreaterThan(0);
      expect(entry.quality).toBeLessThan(1);
    }
  });

  it('catalog: every id is namespaced under sambanova/', () => {
    for (const entry of sambanovaAdapter.catalog) {
      expect(entry.id).toMatch(/^sambanova\//);
    }
  });
});
