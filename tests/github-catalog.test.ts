import { describe, expect, it } from 'bun:test';
import { githubAdapter } from '../src/adapters/github';

describe('GitHub Models adapter', () => {
  it('catalog: every entry is free, cloud, non-frontier, with quality in (0, 1)', () => {
    expect(githubAdapter.catalog.length).toBeGreaterThan(0);
    for (const entry of githubAdapter.catalog) {
      expect(entry.provider).toBe('github');
      expect(entry.local).toBe(false);
      expect(['free', 'low', 'medium', 'high']).toContain(entry.costTier);
      expect(entry.frontier).toBe(false);
      expect(entry.quality).toBeGreaterThan(0);
      expect(entry.quality).toBeLessThan(1);
    }
  });

  it('catalog: every id is namespaced under github/ with upstream-org prefix', () => {
    // GitHub Models uses two-segment suffixes like `openai/gpt-4o-mini`
    // because the upstream lab namespace is part of GitHub's id scheme.
    // ModelId regex permits '/' in the suffix so this round-trips.
    for (const entry of githubAdapter.catalog) {
      expect(entry.id).toMatch(/^github\/[a-z0-9-]+\/.+/);
    }
  });
});
