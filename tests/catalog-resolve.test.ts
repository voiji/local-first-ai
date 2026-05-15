import { describe, expect, it } from 'bun:test';
import * as v from 'valibot';
import {
  IncludeEntrySchema,
  mergeContextWindow,
  mergeCostTier,
  mergeTools,
  mergeVision,
  resolveQuality,
} from '../scripts/catalog-resolve';

describe('resolveQuality', () => {
  const lookupFrom = (table: Record<string, number>) => (id: string) => table[id] ?? null;

  it('looks up quality via baseModelId when present in benchmarks', () => {
    const lookup = lookupFrom({
      'meta-llama/Llama-3.3-70B-Instruct': 0.81,
      'Qwen/Qwen3-32B': 0.74,
    });
    expect(resolveQuality({ id: 'x', baseModelId: 'meta-llama/Llama-3.3-70B-Instruct' }, lookup)).toEqual({
      quality: 0.81,
      qualitySource: 'hf-blend',
    });
    expect(resolveQuality({ id: 'y', baseModelId: 'Qwen/Qwen3-32B' }, lookup)).toEqual({
      quality: 0.74,
      qualitySource: 'hf-blend',
    });
  });

  it('aaSlug hit beats baseModelId hit (AA wins over HF)', () => {
    const lookup = lookupFrom({
      'claude-opus-4-7-non-reasoning': 0.52,
      'anthropic/Claude-Opus-4-7': 0.94, // hypothetical HF base id
    });
    expect(
      resolveQuality(
        { id: 'claude-opus-4-7', aaSlug: 'claude-opus-4-7-non-reasoning', baseModelId: 'anthropic/Claude-Opus-4-7' },
        lookup,
      ),
    ).toEqual({ quality: 0.52, qualitySource: 'aa' });
  });

  it('falls through aaSlug → baseModelId when AA lookup misses', () => {
    const lookup = lookupFrom({ 'meta-llama/Llama-3.3-70B-Instruct': 0.81 });
    expect(
      resolveQuality({ id: 'llama', aaSlug: 'not-on-aa', baseModelId: 'meta-llama/Llama-3.3-70B-Instruct' }, lookup),
    ).toEqual({ quality: 0.81, qualitySource: 'hf-blend' });
  });

  it('falls back to include.quality literal when baseModelId is not in benchmarks', () => {
    const lookup = lookupFrom({});
    expect(resolveQuality({ id: 'x', baseModelId: 'unknown/model', quality: 0.75 }, lookup)).toEqual({
      quality: 0.75,
      qualitySource: 'editorial',
    });
  });

  it('uses include.quality literal when no baseModelId is specified', () => {
    const lookup = lookupFrom({ 'some/model': 0.99 });
    expect(resolveQuality({ id: 'x', quality: 0.6 }, lookup)).toEqual({
      quality: 0.6,
      qualitySource: 'editorial',
    });
  });

  it('prefers benchmark quality over literal when both are present', () => {
    const lookup = lookupFrom({ 'meta-llama/Llama-3.3-70B-Instruct': 0.81 });
    expect(resolveQuality({ id: 'x', baseModelId: 'meta-llama/Llama-3.3-70B-Instruct', quality: 0.5 }, lookup)).toEqual(
      { quality: 0.81, qualitySource: 'hf-blend' },
    );
  });

  it("returns { quality: 0, qualitySource: 'unknown' } when nothing resolves (never throws)", () => {
    expect(resolveQuality({ id: 'x', baseModelId: 'unknown/model' }, () => null)).toEqual({
      quality: 0,
      qualitySource: 'unknown',
    });
  });

  it("bare entry with nothing set returns the 'unknown' sentinel", () => {
    expect(resolveQuality({ id: 'unmapped' }, () => null)).toEqual({
      quality: 0,
      qualitySource: 'unknown',
    });
  });
});

describe('IncludeEntrySchema', () => {
  it('accepts entry with baseModelId only', () => {
    expect(() => v.parse(IncludeEntrySchema, { id: 'foo', baseModelId: 'org/Foo' })).not.toThrow();
  });

  it('accepts entry with quality literal only', () => {
    expect(() => v.parse(IncludeEntrySchema, { id: 'foo', quality: 0.5 })).not.toThrow();
  });

  it('accepts entry with both baseModelId and quality', () => {
    expect(() => v.parse(IncludeEntrySchema, { id: 'foo', baseModelId: 'org/Foo', quality: 0.5 })).not.toThrow();
  });

  it("accepts entry with no quality sources (will resolve to qualitySource: 'unknown')", () => {
    expect(() => v.parse(IncludeEntrySchema, { id: 'foo' })).not.toThrow();
  });

  it('rejects entry with quality out of [0, 1]', () => {
    expect(() => v.parse(IncludeEntrySchema, { id: 'foo', quality: 1.5 })).toThrow();
    expect(() => v.parse(IncludeEntrySchema, { id: 'foo', quality: -0.1 })).toThrow();
  });

  it('passes typicalFirstTokenMs through when present', () => {
    const parsed = v.parse(IncludeEntrySchema, {
      id: 'foo',
      quality: 0.5,
      typicalFirstTokenMs: 250,
    });
    expect(parsed.typicalFirstTokenMs).toBe(250);
  });

  it('accepts optional fact overrides (contextWindow, tools, vision, costTier)', () => {
    const parsed = v.parse(IncludeEntrySchema, {
      id: 'foo',
      quality: 0.5,
      contextWindow: 131072,
      tools: true,
      vision: false,
      costTier: 'free',
    });
    expect(parsed.contextWindow).toBe(131_072);
    expect(parsed.tools).toBe(true);
    expect(parsed.vision).toBe(false);
    expect(parsed.costTier).toBe('free');
  });
});

describe('mergeContextWindow', () => {
  const include = (overrides: Record<string, unknown> = {}) =>
    v.parse(IncludeEntrySchema, { id: 'x', quality: 0.5, ...overrides });

  it('prefers remote when present', () => {
    expect(mergeContextWindow({ contextWindow: 256_000 }, include({ contextWindow: 64_000 }))).toBe(256_000);
  });

  it('falls back to include when remote is undefined', () => {
    expect(mergeContextWindow({}, include({ contextWindow: 131_072 }))).toBe(131_072);
  });

  it('returns null when neither side provides a value', () => {
    expect(mergeContextWindow({}, include())).toBeNull();
  });
});

describe('mergeTools', () => {
  const include = (overrides: Record<string, unknown> = {}) =>
    v.parse(IncludeEntrySchema, { id: 'x', quality: 0.5, ...overrides });

  it('prefers remote (including remote=false overriding include=true)', () => {
    // Provider listing is more authoritative; if it says NO tool
    // support, that wins over hand-typed include.tools=true.
    expect(mergeTools({ tools: false }, include({ tools: true }))).toBe(false);
    expect(mergeTools({ tools: true }, include({ tools: false }))).toBe(true);
  });

  it('falls back to include.tools when remote is undefined', () => {
    expect(mergeTools({}, include({ tools: true }))).toBe(true);
    expect(mergeTools({}, include({ tools: false }))).toBe(false);
  });

  it('returns null when neither side provides a value', () => {
    expect(mergeTools({}, include())).toBeNull();
  });
});

describe('mergeVision', () => {
  const include = (overrides: Record<string, unknown> = {}) =>
    v.parse(IncludeEntrySchema, { id: 'x', quality: 0.5, ...overrides });

  it('prefers remote when present', () => {
    expect(mergeVision({ vision: true }, include({ vision: false }))).toBe(true);
    expect(mergeVision({ vision: false }, include({ vision: true }))).toBe(false);
  });

  it('falls back to include.vision when remote is undefined', () => {
    expect(mergeVision({}, include({ vision: true }))).toBe(true);
  });

  it('defaults to false when neither side provides a value (conservative)', () => {
    // Marking unknown as `false` excludes the entry from vision-using
    // requests via capability filter — cheap mistake (extra failover)
    // beats expensive (route vision call to text-only model).
    expect(mergeVision({}, include())).toBe(false);
  });
});

describe('mergeCostTier', () => {
  const include = (overrides: Record<string, unknown> = {}) =>
    v.parse(IncludeEntrySchema, { id: 'x', quality: 0.5, ...overrides });

  it('prefers remote when present', () => {
    expect(mergeCostTier({ costTier: 'medium' }, include({ costTier: 'free' }))).toBe('medium');
  });

  it('falls back to include.costTier when remote is undefined', () => {
    expect(mergeCostTier({}, include({ costTier: 'free' }))).toBe('free');
  });

  it('returns null when neither side provides a value', () => {
    expect(mergeCostTier({}, include())).toBeNull();
  });
});
