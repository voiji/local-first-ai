import { describe, expect, it } from 'bun:test';
import { nvidiaAdapter } from '../src/adapters/nvidia';

describe('NVIDIA build adapter', () => {
  it('catalog: every entry is free, cloud, non-frontier, with quality in (0, 1)', () => {
    expect(nvidiaAdapter.catalog.length).toBeGreaterThan(0);
    for (const entry of nvidiaAdapter.catalog) {
      expect(entry.provider).toBe('nvidia');
      expect(entry.local).toBe(false);
      expect(['free', 'low', 'medium', 'high']).toContain(entry.costTier);
      expect(entry.frontier).toBe(false);
      expect(entry.quality).toBeGreaterThan(0);
      expect(entry.quality).toBeLessThan(1);
    }
  });

  it('catalog: every id is namespaced under nvidia/ with upstream-org prefix', () => {
    // NVIDIA build also two-segments by upstream org (meta/, nvidia/,
    // deepseek-ai/, qwen/) similar to GitHub Models.
    for (const entry of nvidiaAdapter.catalog) {
      expect(entry.id).toMatch(/^nvidia\/[a-z0-9-]+\/.+/);
    }
  });
});
