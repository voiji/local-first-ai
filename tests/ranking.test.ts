import { describe, expect, it } from 'bun:test';
import * as fc from 'fast-check';
import { rank } from '../src/pipeline/ranking';
import type { RegistryEntry } from '../src/registry';
import { modelIdOrThrow } from '../src/types/branded';

const entry = (id: string, quality: number): RegistryEntry => ({
  id: modelIdOrThrow(id),
  provider: 'anthropic',
  local: false,
  quality,
  capabilities: { tools: true, vision: true, audio: false, json: true, contextWindow: 200_000 },
  costTier: 'medium',
  frontier: false,
  typicalFirstTokenMs: 700,
  sizeMB: null,
  vramMB: null,
});

describe('rank', () => {
  it('returns empty array for empty input', () => {
    expect(rank([])).toEqual([]);
  });

  it('returns single-entry array unchanged', () => {
    const e = entry('a/x', 0.5);
    expect(rank([e])).toEqual([e]);
  });

  it('orders two entries by quality descending', () => {
    const lo = entry('a/lo', 0.3);
    const hi = entry('a/hi', 0.9);
    expect(rank([lo, hi]).map((e) => e.id)).toEqual([hi.id, lo.id]);
  });

  it('preserves input order for ties (stable sort)', () => {
    const a = entry('a/a', 0.5);
    const b = entry('a/b', 0.5);
    const c = entry('a/c', 0.5);
    expect(rank([a, b, c]).map((e) => e.id)).toEqual([a.id, b.id, c.id]);
  });

  it('does not mutate input array', () => {
    const lo = entry('a/lo', 0.3);
    const hi = entry('a/hi', 0.9);
    const input = [lo, hi];
    rank(input);
    expect(input.map((e) => e.id)).toEqual([lo.id, hi.id]);
  });

  it('is monotonic non-increasing on quality (property)', () => {
    fc.assert(
      fc.property(
        fc.array(fc.double({ min: 0, max: 1, noNaN: true }), { minLength: 0, maxLength: 30 }),
        (qualities) => {
          const entries = qualities.map((q, i) => entry(`a/m${i}`, q));
          const ranked = rank(entries);
          for (let i = 1; i < ranked.length; i++) {
            const prev = ranked[i - 1];
            const cur = ranked[i];
            if (prev !== undefined && cur !== undefined && prev.quality < cur.quality) return false;
          }
          return ranked.length === entries.length;
        },
      ),
    );
  });
});
