import { describe, expect, it } from 'bun:test';
import { cerebrasAdapter } from '../src/adapters/cerebras';

describe('Cerebras adapter', () => {
  it('catalog: two rows, well-formed, namespaced under cerebras/', () => {
    expect(cerebrasAdapter.catalog.length).toBe(2);
    for (const entry of cerebrasAdapter.catalog) {
      expect(entry.id).toMatch(/^cerebras\//);
      expect(entry.provider).toBe('cerebras');
      expect(entry.local).toBe(false);
      expect(['free', 'low', 'medium', 'high']).toContain(entry.costTier);
      expect(entry.quality).toBeGreaterThanOrEqual(0);
      expect(entry.quality).toBeLessThanOrEqual(1);
    }
  });
});
