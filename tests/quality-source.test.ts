import { describe, expect, it } from 'bun:test';
import * as v from 'valibot';
import { ADAPTERS } from '../src/adapters';
import { CatalogJsonSchema } from '../src/adapters/catalog';
import type { QualitySource } from '../src/registry';
import { qualityInfoFor } from '../src/registry/quality';

const VALID_SOURCES: ReadonlyArray<QualitySource> = ['aa', 'hf-blend', 'editorial', 'unknown'];

describe('qualitySource provenance', () => {
  it('every adapter catalog entry has a valid qualitySource', () => {
    for (const adapter of ADAPTERS) {
      for (const entry of adapter.catalog) {
        expect(VALID_SOURCES).toContain(entry.qualitySource);
      }
    }
  });

  it('benchmarks.json entries surface qualitySource via qualityInfoFor', () => {
    // Picks a known base model from the bundled benchmarks.json.
    // Llama-3.2-1B is the most stable across HF leaderboard refreshes.
    const info = qualityInfoFor('meta-llama/Llama-3.2-1B-Instruct');
    if (info === null) throw new Error('expected info for known base model');
    expect(info.quality).toBeGreaterThan(0);
    expect(info.quality).toBeLessThanOrEqual(1);
    expect(VALID_SOURCES).toContain(info.qualitySource);
  });

  it('qualityInfoFor returns null for unknown base model', () => {
    expect(qualityInfoFor('not-a-real-org/not-a-real-model')).toBeNull();
  });
});

describe('CatalogJsonSchema accepts qualitySource', () => {
  const validEntry = {
    id: 'anthropic/test',
    quality: 0.9,
    contextWindow: 200_000,
    tools: true,
    vision: true,
    costTier: 'medium' as const,
    typicalFirstTokenMs: 700,
  };

  it('parses without qualitySource and defaults to editorial', () => {
    const parsed = v.parse(CatalogJsonSchema, [validEntry]);
    expect(parsed[0]?.qualitySource).toBe('editorial');
  });

  it('parses with explicit qualitySource: aa', () => {
    const parsed = v.parse(CatalogJsonSchema, [{ ...validEntry, qualitySource: 'aa' }]);
    expect(parsed[0]?.qualitySource).toBe('aa');
  });

  it('parses with explicit qualitySource: hf-blend', () => {
    const parsed = v.parse(CatalogJsonSchema, [{ ...validEntry, qualitySource: 'hf-blend' }]);
    expect(parsed[0]?.qualitySource).toBe('hf-blend');
  });

  it("accepts 'unknown' qualitySource (sentinel for no-benchmark entries)", () => {
    const parsed = v.parse(CatalogJsonSchema, [{ ...validEntry, qualitySource: 'unknown' }]);
    expect(parsed[0]?.qualitySource).toBe('unknown');
  });

  it('rejects out-of-set qualitySource value', () => {
    expect(() => v.parse(CatalogJsonSchema, [{ ...validEntry, qualitySource: 'made-up-source' }])).toThrow();
  });
});

describe('local adapter entries inherit qualitySource from benchmarks.json', () => {
  it('webllm catalog entries have valid qualitySource', () => {
    const webllm = ADAPTERS.find((a) => a.id === 'webllm');
    if (!webllm) throw new Error('webllm adapter not found');
    for (const entry of webllm.catalog) {
      expect(VALID_SOURCES).toContain(entry.qualitySource);
    }
  });

  it('transformers-js catalog entries have valid qualitySource', () => {
    const tjs = ADAPTERS.find((a) => a.id === 'transformers-js');
    if (!tjs) throw new Error('transformers-js adapter not found');
    for (const entry of tjs.catalog) {
      expect(VALID_SOURCES).toContain(entry.qualitySource);
    }
  });

  it('prompt-api entry is editorial (Gemini Nano not on public leaderboards)', () => {
    const promptApi = ADAPTERS.find((a) => a.id === 'prompt-api');
    if (!promptApi) throw new Error('prompt-api adapter not found');
    expect(promptApi.catalog[0]?.qualitySource).toBe('editorial');
  });
});
