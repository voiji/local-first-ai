import { describe, expect, it } from 'bun:test';
import { cerebrasAdapter } from '../src/adapters/cerebras';

describe('Cerebras adapter', () => {
  // Catalog can be empty (operator chose to ship 0 entries while
  // cerebras's lineup turns over). When non-empty, every entry must
  // still meet the same structural rules as other cloud adapters.
  it('catalog: well-formed when non-empty, namespaced under cerebras/', () => {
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
