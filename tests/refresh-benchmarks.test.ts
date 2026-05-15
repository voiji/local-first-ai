import { describe, expect, it } from 'bun:test';
import { buildBenchmarks, compositeFrom } from '../scripts/refresh-benchmarks';

describe('compositeFrom — derivation rule', () => {
  it('AA wins when present (and source becomes aa)', () => {
    const result = compositeFrom({ aaIntelligence: 0.72, hfAverage: 25, arenaElo: 1300 });
    expect(result).toEqual({ quality: 0.72, qualitySource: 'aa' });
  });

  it('HF + Arena blend when both present (60/40)', () => {
    // hf normalized to /50: 25/50 = 0.5
    // arena normalized: (1300-800)/700 ≈ 0.714
    // blend: 0.6*0.5 + 0.4*0.714 ≈ 0.586
    const result = compositeFrom({ hfAverage: 25, arenaElo: 1300 });
    expect(result?.qualitySource).toBe('hf-blend');
    expect(result?.quality).toBeCloseTo(0.586, 2);
  });

  it('HF-only applies -5% confidence penalty', () => {
    // hf 25/50 = 0.5, penalty: 0.5 * 0.95 = 0.475
    const result = compositeFrom({ hfAverage: 25 });
    expect(result).toEqual({ quality: 0.475, qualitySource: 'hf-blend' });
  });

  it('Arena-only applies -10% confidence penalty', () => {
    // arena (1300-800)/700 ≈ 0.714, penalty: 0.714 * 0.9 ≈ 0.643
    const result = compositeFrom({ arenaElo: 1300 });
    expect(result?.qualitySource).toBe('hf-blend');
    expect(result?.quality).toBeCloseTo(0.643, 2);
  });

  it('no sources → null (caller preserves editorial)', () => {
    expect(compositeFrom({})).toBeNull();
  });

  it('clamps HF above 1.0 (model exceeds the HF_TOP_SCORE ceiling)', () => {
    const result = compositeFrom({ hfAverage: 75 }); // > 50 ceiling
    expect(result?.quality).toBe(0.95); // clamp to 1.0, then -5% penalty
  });
});

describe('buildBenchmarks — orchestration', () => {
  it('emits AA-sourced entry with all raw fields when AA present', () => {
    const out = buildBenchmarks({
      targets: new Set(['meta-llama/Llama-3.2-1B-Instruct']),
      aa: new Map([['meta-llama/Llama-3.2-1B-Instruct', { intelligence: 0.06 }]]),
      hf: new Map([
        [
          'meta-llama/Llama-3.2-1B-Instruct',
          {
            average: 14.4,
            hfBenchmarks: { ifeval: 0.984, bbh: 0.175 },
          },
        ],
      ]),
      arena: new Map(),
      existing: {},
    });
    const entry = out.models['meta-llama/Llama-3.2-1B-Instruct'];
    expect(entry?.qualitySource).toBe('aa');
    expect(entry?.quality).toBe(0.06);
    expect(entry?.aaIntelligence).toBe(0.06);
    expect(entry?.hfAverage).toBe(0.144);
    expect(entry?.hfBenchmarks?.ifeval).toBe(0.984);
  });

  it('emits hf-blend entry when AA absent but HF present', () => {
    const out = buildBenchmarks({
      targets: new Set(['Qwen/Qwen2.5-1.5B-Instruct']),
      aa: new Map(),
      hf: new Map([['Qwen/Qwen2.5-1.5B-Instruct', { average: 18.4 }]]),
      arena: new Map(),
      existing: {},
    });
    const entry = out.models['Qwen/Qwen2.5-1.5B-Instruct'];
    expect(entry?.qualitySource).toBe('hf-blend');
    // hf-only with -5% confidence penalty: (18.4 / 50) * 0.95 ≈ 0.350
    expect(entry?.quality).toBeCloseTo(0.35, 2);
    // Stored field is normalized to [0, 1]: 18.4 / 100 = 0.184.
    expect(entry?.hfAverage).toBe(0.184);
    expect(entry?.aaIntelligence).toBeUndefined();
  });

  it('preserves existing editorial entry when no sources match', () => {
    const out = buildBenchmarks({
      targets: new Set(['custom/no-sources']),
      aa: new Map(),
      hf: new Map(),
      arena: new Map(),
      existing: {
        'custom/no-sources': {
          quality: 0.42,
          qualitySource: 'editorial',
          notes: 'hand-curated',
        },
      },
    });
    const entry = out.models['custom/no-sources'];
    expect(entry?.qualitySource).toBe('editorial');
    expect(entry?.quality).toBe(0.42);
  });

  it('skips unknown target with no sources and no existing entry', () => {
    const out = buildBenchmarks({
      targets: new Set(['nonexistent/model']),
      aa: new Map(),
      hf: new Map(),
      arena: new Map(),
      existing: {},
    });
    expect(out.models['nonexistent/model']).toBeUndefined();
  });

  it('provenance distribution is observable from the output', () => {
    const out = buildBenchmarks({
      targets: new Set(['a/aa-sourced', 'b/hf-sourced']),
      aa: new Map([['a/aa-sourced', { intelligence: 0.9 }]]),
      hf: new Map([['b/hf-sourced', { average: 30 }]]),
      arena: new Map(),
      existing: {},
    });
    const sources = Object.values(out.models).map((e) => e.qualitySource);
    expect(sources).toContain('aa');
    expect(sources).toContain('hf-blend');
  });
});
