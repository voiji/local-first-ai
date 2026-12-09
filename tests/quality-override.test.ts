import { describe, expect, it } from 'bun:test';
import { type AvailabilitySnapshot, NO_AVAILABILITY } from '../src/availability';
import { resolveConfig } from '../src/config';
import { InvalidConfigError } from '../src/errors';
import type { RequiredCapabilities } from '../src/pipeline/capability';
import { rankByTier } from '../src/pipeline/ranking';
import { normalizeQuality, type QualityFn, resolveScore } from '../src/quality';
import { modelIdOrThrow } from '../src/types/branded';
import { entryWithQuality as entry } from './helpers/registry-entry';

const NO_CAPS: RequiredCapabilities = { tools: false, vision: false, json: false, longContext: false };
const TOOLS_CAPS: RequiredCapabilities = { tools: true, vision: false, json: false, longContext: false };

const snapshot = (cached: readonly string[] = []): AvailabilitySnapshot => ({
  device: { hasGPU: true, gpuMaxBuffer: 8e9 },
  cachedModels: new Set(cached.map((c) => modelIdOrThrow(c))),
});

describe('normalizeQuality', () => {
  it('undefined input returns undefined', () => {
    expect(normalizeQuality(undefined)).toBeUndefined();
  });

  it('function input passes through unchanged', () => {
    const fn: QualityFn = () => 0.5;
    expect(normalizeQuality(fn)).toBe(fn);
  });

  it('object input becomes lookup function returning null for unlisted', () => {
    const fn = normalizeQuality({ 'anthropic/a': 0.9 });
    expect(fn).toBeDefined();
    const a = entry('anthropic/a', 0.5);
    const b = entry('anthropic/b', 0.5);
    expect(fn?.(a, { required: NO_CAPS, availability: NO_AVAILABILITY })).toBe(0.9);
    expect(fn?.(b, { required: NO_CAPS, availability: NO_AVAILABILITY })).toBeNull();
  });

  it('object lookup distinguishes 0 from absent', () => {
    const fn = normalizeQuality({ 'anthropic/zero': 0 });
    expect(fn).toBeDefined();
    const zero = entry('anthropic/zero', 0.5);
    expect(fn?.(zero, { required: NO_CAPS, availability: NO_AVAILABILITY })).toBe(0);
  });
});

describe('resolveScore', () => {
  const e = entry('anthropic/a', 0.5);
  const ctx = { required: NO_CAPS, availability: NO_AVAILABILITY };

  it('uses entry default when no override', () => {
    expect(resolveScore(e, ctx, undefined)).toBe(0.5);
  });

  it('uses entry default when fn returns null', () => {
    expect(resolveScore(e, ctx, () => null)).toBe(0.5);
  });

  it('uses fn result when number returned', () => {
    expect(resolveScore(e, ctx, () => 0.95)).toBe(0.95);
  });

  it('uses entry default when ctx is null even if fn provided', () => {
    expect(resolveScore(e, null, () => 0.95)).toBe(0.5);
  });

  it('uses entry default when fn returns a number that is not a score from 0 to 1', () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -0.01, 1.01]) {
      expect(resolveScore(e, ctx, () => bad)).toBe(0.5);
    }
  });

  it('keeps both ends of the range from fn', () => {
    expect(resolveScore(e, ctx, () => 0)).toBe(0);
    expect(resolveScore(e, ctx, () => 1)).toBe(1);
  });
});

describe('rankByTier with quality override', () => {
  it('object override reorders within tier', () => {
    const a = entry('anthropic/a', 0.4);
    const b = entry('anthropic/b', 0.6);
    const quality = normalizeQuality({ 'anthropic/a': 0.9 });
    const result = rankByTier([a, b], NO_AVAILABILITY, NO_CAPS, quality);
    expect(result.map((e) => e.id)).toEqual([a.id, b.id]);
  });

  it('function form sees per-call required capabilities', () => {
    const a = entry('anthropic/a', 0.4);
    const b = entry('anthropic/b', 0.6);
    const quality: QualityFn = (e, ctx) => (ctx.required.tools && e.id === a.id ? 0.95 : null);

    const bareRanked = rankByTier([a, b], NO_AVAILABILITY, NO_CAPS, quality);
    expect(bareRanked.map((e) => e.id)).toEqual([b.id, a.id]);

    const toolsRanked = rankByTier([a, b], NO_AVAILABILITY, TOOLS_CAPS, quality);
    expect(toolsRanked.map((e) => e.id)).toEqual([a.id, b.id]);
  });

  it('null return falls back to default for that entry', () => {
    const a = entry('anthropic/a', 0.9);
    const b = entry('anthropic/b', 0.5);
    const quality: QualityFn = (e) => (e.id === a.id ? null : 0.99);
    const result = rankByTier([a, b], NO_AVAILABILITY, NO_CAPS, quality);
    expect(result.map((e) => e.id)).toEqual([b.id, a.id]);
  });

  it('quality cannot reorder across tiers', () => {
    const cloud = entry('anthropic/cloud', 0.5);
    const cachedLocal = entry('webllm/cached', 0.5, { provider: 'webllm', local: true });
    const quality = normalizeQuality({ 'webllm/cached': 0.1, 'anthropic/cloud': 0.99 });
    const result = rankByTier([cloud, cachedLocal], snapshot([cachedLocal.id]), NO_CAPS, quality);
    expect(result.map((e) => e.id)).toEqual([cachedLocal.id, cloud.id]);
  });

  it('quality function errors propagate (no silent swallow)', () => {
    const a = entry('anthropic/a', 0.5);
    const b = entry('anthropic/b', 0.5);
    const broken: QualityFn = () => {
      throw new Error('consumer bug');
    };
    expect(() => rankByTier([a, b], NO_AVAILABILITY, NO_CAPS, broken)).toThrow('consumer bug');
  });

  it('legacy callers without required get defaults regardless of quality', () => {
    const a = entry('anthropic/a', 0.4);
    const b = entry('anthropic/b', 0.6);
    const quality: QualityFn = () => 0.99;
    const result = rankByTier([a, b], NO_AVAILABILITY, undefined, quality);
    expect(result.map((e) => e.id)).toEqual([b.id, a.id]);
  });
});

describe('resolveConfig with quality', () => {
  it('accepts object form and normalizes to function', () => {
    const resolved = resolveConfig({
      providers: { anthropic: 'sk-test' },
      quality: { 'anthropic/claude-sonnet-5-5': 0.95 },
    });
    expect(typeof resolved.quality).toBe('function');
    const haiku = resolved.registry.byId.get(modelIdOrThrow('anthropic/claude-sonnet-5-5'));
    expect(haiku).toBeDefined();
    if (haiku) {
      const score = resolved.quality?.(haiku, { required: NO_CAPS, availability: NO_AVAILABILITY });
      expect(score).toBe(0.95);
    }
  });

  it('accepts function form unchanged', () => {
    const fn: QualityFn = () => 0.75;
    const resolved = resolveConfig({
      providers: { anthropic: 'sk-test' },
      quality: fn,
    });
    expect(resolved.quality).toBe(fn);
  });

  it('omitted quality returns ResolvedConfig without the field', () => {
    const resolved = resolveConfig({ providers: { anthropic: 'sk-test' } });
    expect(resolved.quality).toBeUndefined();
  });

  it('rejects object form with out-of-range scores', () => {
    expect(() =>
      resolveConfig({
        providers: { anthropic: 'sk-test' },
        quality: { 'anthropic/claude-sonnet-5-5': 1.5 },
      }),
    ).toThrow(InvalidConfigError);
    expect(() =>
      resolveConfig({
        providers: { anthropic: 'sk-test' },
        quality: { 'anthropic/claude-sonnet-5-5': 1.5 },
      }),
    ).toThrow("invalid config at 'quality.anthropic/claude-sonnet-5-5'");
  });

  it('rejects object form with negative scores', () => {
    expect(() =>
      resolveConfig({
        providers: { anthropic: 'sk-test' },
        quality: { 'anthropic/claude-sonnet-5-5': -0.1 },
      }),
    ).toThrow(InvalidConfigError);
    expect(() =>
      resolveConfig({
        providers: { anthropic: 'sk-test' },
        quality: { 'anthropic/claude-sonnet-5-5': -0.1 },
      }),
    ).toThrow("invalid config at 'quality.anthropic/claude-sonnet-5-5'");
  });
});
