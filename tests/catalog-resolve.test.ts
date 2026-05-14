import { describe, expect, it } from 'bun:test';
import * as v from 'valibot';
import { IncludeEntrySchema, resolveQuality } from '../scripts/catalog-resolve';

describe('resolveQuality', () => {
  const lookupFrom = (table: Record<string, number>) => (id: string) => table[id] ?? null;

  it('looks up quality via baseModelId when present in benchmarks', () => {
    const lookup = lookupFrom({
      'meta-llama/Llama-3.3-70B-Instruct': 0.81,
      'Qwen/Qwen3-32B': 0.74,
    });
    expect(resolveQuality({ id: 'x', baseModelId: 'meta-llama/Llama-3.3-70B-Instruct' }, lookup)).toBe(0.81);
    expect(resolveQuality({ id: 'y', baseModelId: 'Qwen/Qwen3-32B' }, lookup)).toBe(0.74);
  });

  it('falls back to include.quality literal when baseModelId is not in benchmarks', () => {
    const lookup = lookupFrom({});
    expect(resolveQuality({ id: 'x', baseModelId: 'unknown/model', quality: 0.75 }, lookup)).toBe(0.75);
  });

  it('uses include.quality literal when no baseModelId is specified', () => {
    const lookup = lookupFrom({ 'some/model': 0.99 });
    expect(resolveQuality({ id: 'x', quality: 0.6 }, lookup)).toBe(0.6);
  });

  it('prefers benchmark quality over literal when both are present', () => {
    const lookup = lookupFrom({ 'meta-llama/Llama-3.3-70B-Instruct': 0.81 });
    // include.quality is a fallback, not an override — benchmark wins.
    expect(
      resolveQuality({ id: 'x', baseModelId: 'meta-llama/Llama-3.3-70B-Instruct', quality: 0.5 }, lookup),
    ).toBe(0.81);
  });

  it('throws when neither baseModelId nor quality resolves to a value', () => {
    // Schema would normally prevent this, but guard the invariant
    // in the resolver itself.
    expect(() => resolveQuality({ id: 'x', baseModelId: 'unknown/model' }, () => null)).toThrow();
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
    expect(() =>
      v.parse(IncludeEntrySchema, { id: 'foo', baseModelId: 'org/Foo', quality: 0.5 }),
    ).not.toThrow();
  });

  it('rejects entry with neither baseModelId nor quality', () => {
    expect(() => v.parse(IncludeEntrySchema, { id: 'foo' })).toThrow();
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
});
