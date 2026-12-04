import { describe, expect, it } from 'bun:test';
import * as fc from 'fast-check';
import * as v from 'valibot';
import { type CatalogJsonEntry, CatalogJsonSchema, toRegistryEntry } from '../src/adapters/catalog';
import { modelIdOrThrow } from '../src/types/branded';
import { arbitraryCostTier } from './arbitraries';

/**
 * `catalog.ts` is the boundary between the bundled catalog JSON and the
 * registry. Two rules matter to the rest of the library: the schema refuses a
 * row the router could not rank (a quality outside [0, 1], a negative size),
 * and `toRegistryEntry` turns a row into an entry whose `local` flag, defaults
 * and optional memory fields are exactly what the row says.
 */

const minimal: CatalogJsonEntry = {
  id: 'anthropic/some-model',
  quality: 0.5,
  qualitySource: 'tier',
  contextWindow: 200_000,
  tools: true,
  vision: false,
  costTier: 'medium',
  typicalFirstTokenMs: 400,
};

const accepts = (row: unknown): boolean => v.safeParse(CatalogJsonSchema, [row]).success;

describe('CatalogJsonSchema', () => {
  it('accepts a row with only the required fields', () => {
    expect(accepts(minimal)).toBe(true);
  });

  it('accepts quality at both ends of [0, 1] and refuses a value outside it', () => {
    expect(accepts({ ...minimal, quality: 0 })).toBe(true);
    expect(accepts({ ...minimal, quality: 1 })).toBe(true);
    fc.assert(fc.property(fc.double({ min: 0, max: 1, noNaN: true }), (quality) => accepts({ ...minimal, quality })));
    fc.assert(
      fc.property(
        fc.oneof(
          fc.double({ min: 1, max: 1e6, minExcluded: true, noNaN: true }),
          fc.double({ min: -1e6, max: -Number.MIN_VALUE, noNaN: true }),
        ),
        (quality) => !accepts({ ...minimal, quality }),
      ),
    );
  });

  const sizeFields: ReadonlyArray<keyof CatalogJsonEntry> = ['sizeMB', 'vramMB', 'peakMemoryMB', 'kvBytesPerCtxToken'];
  for (const field of sizeFields) {
    it(`accepts ${field} of zero or more and refuses a negative one`, () => {
      expect(accepts({ ...minimal, [field]: 0 })).toBe(true);
      fc.assert(
        fc.property(fc.double({ min: 0, max: 1e9, noNaN: true }), (value) => accepts({ ...minimal, [field]: value })),
      );
      fc.assert(
        fc.property(
          fc.double({ min: -1e9, max: -Number.MIN_VALUE, noNaN: true }),
          (value) => !accepts({ ...minimal, [field]: value }),
        ),
      );
    });
  }

  it('accepts every documented enum member and refuses any other string', () => {
    for (const costTier of ['free', 'low', 'medium', 'high']) expect(accepts({ ...minimal, costTier })).toBe(true);
    for (const qualitySource of ['published', 'estimated', 'tier']) {
      expect(accepts({ ...minimal, qualitySource })).toBe(true);
    }
    for (const qualitySource of ['aa', 'hf-blend', 'editorial', 'unknown']) {
      expect(accepts({ ...minimal, qualitySource })).toBe(false);
    }
    for (const peakMemoryConfidence of ['measured', 'extrapolated']) {
      expect(accepts({ ...minimal, peakMemoryConfidence })).toBe(true);
    }
    for (const capabilitySource of ['provider', 'openrouter']) {
      expect(accepts({ ...minimal, capabilitySource })).toBe(true);
    }
    expect(accepts({ ...minimal, costTier: 'frontier' })).toBe(false);
    expect(accepts({ ...minimal, costTier: '' })).toBe(false);
    expect(accepts({ ...minimal, qualitySource: 'guess' })).toBe(false);
    expect(accepts({ ...minimal, qualitySource: '' })).toBe(false);
    expect(accepts({ ...minimal, peakMemoryConfidence: 'guess' })).toBe(false);
    expect(accepts({ ...minimal, peakMemoryConfidence: '' })).toBe(false);
    expect(accepts({ ...minimal, capabilitySource: 'guess' })).toBe(false);
    expect(accepts({ ...minimal, capabilitySource: '' })).toBe(false);
  });

  it('refuses a row with a required field missing or of the wrong type', () => {
    for (const key of [
      'id',
      'quality',
      'qualitySource',
      'contextWindow',
      'tools',
      'vision',
      'costTier',
      'typicalFirstTokenMs',
    ]) {
      const row: Record<string, unknown> = { ...minimal };
      delete row[key];
      expect(accepts(row)).toBe(false);
    }
    expect(accepts({ ...minimal, tools: 'yes' })).toBe(false);
    expect(accepts({ ...minimal, slowOnCpu: 'yes' })).toBe(false);
    expect(accepts({ ...minimal, frontier: 1 })).toBe(false);
    expect(accepts({ ...minimal, builtIn: 1 })).toBe(false);
    expect(accepts({ ...minimal, baseModelId: 7 })).toBe(false);
  });

  it('fills the documented defaults for the fields a row omits', () => {
    const [row] = v.parse(CatalogJsonSchema, [minimal]);
    expect(row).toEqual({
      ...minimal,
      frontier: false,
      builtIn: false,
      capabilitySource: 'provider',
    });
  });

  it('keeps every optional field a row states', () => {
    const full: CatalogJsonEntry = {
      ...minimal,
      qualitySource: 'published',
      qualityRef: 'MMLU-Pro 0.41, Epoch AI 2026-12',
      step: '2B',
      family: 'Qwen3',
      frontier: true,
      sizeMB: 900,
      vramMB: 1200,
      peakMemoryMB: 1500,
      peakMemoryConfidence: 'measured',
      kvBytesPerCtxToken: 64,
      slowOnCpu: true,
      builtIn: true,
      baseModelId: 'org/base',
      capabilitySource: 'openrouter',
    };
    expect(v.parse(CatalogJsonSchema, [full])).toEqual([full]);
  });
});

describe('toRegistryEntry', () => {
  it('maps a cloud row: not local, null sizes, defaults, and no optional memory key', () => {
    // Strict: an optional field the row omits is an absent key, not an `undefined` one.
    expect(toRegistryEntry(minimal, 'anthropic')).toStrictEqual({
      id: modelIdOrThrow('anthropic/some-model'),
      provider: 'anthropic',
      local: false,
      quality: 0.5,
      qualitySource: 'tier',
      capabilitySource: 'provider',
      capabilities: { tools: true, vision: false, audio: false, json: true, contextWindow: 200_000 },
      costTier: 'medium',
      frontier: false,
      typicalFirstTokenMs: 400,
      sizeMB: null,
      vramMB: null,
      builtIn: false,
    });
  });

  it('maps a full local row: every stated field reaches the entry', () => {
    const entry = toRegistryEntry(
      {
        id: 'webllm/some-model',
        quality: 0.25,
        qualitySource: 'estimated',
        qualityRef: 'estimated: 1.7B, Qwen3 family',
        step: '2B',
        family: 'Qwen3',
        capabilitySource: 'openrouter',
        contextWindow: 4096,
        tools: false,
        vision: true,
        costTier: 'free',
        frontier: true,
        typicalFirstTokenMs: 90,
        sizeMB: 0,
        vramMB: 0,
        peakMemoryMB: 0,
        peakMemoryConfidence: 'extrapolated',
        kvBytesPerCtxToken: 0,
        slowOnCpu: false,
        builtIn: true,
      },
      'webllm',
    );
    expect(entry).toStrictEqual({
      id: modelIdOrThrow('webllm/some-model'),
      provider: 'webllm',
      local: true,
      quality: 0.25,
      qualitySource: 'estimated',
      qualityRef: 'estimated: 1.7B, Qwen3 family',
      capabilitySource: 'openrouter',
      capabilities: { tools: false, vision: true, audio: false, json: true, contextWindow: 4096 },
      costTier: 'free',
      frontier: true,
      typicalFirstTokenMs: 90,
      sizeMB: 0,
      vramMB: 0,
      peakMemoryMB: 0,
      peakMemoryConfidence: 'extrapolated',
      kvBytesPerCtxToken: 0,
      slowOnCpu: false,
      builtIn: true,
    });
  });

  it('an entry is local exactly when the row states a download size or a VRAM need', () => {
    fc.assert(
      fc.property(
        fc.option(fc.integer({ min: 0, max: 8000 }), { nil: undefined }),
        fc.option(fc.integer({ min: 0, max: 8000 }), { nil: undefined }),
        arbitraryCostTier(),
        (sizeMB, vramMB, costTier) => {
          const entry = toRegistryEntry(
            {
              ...minimal,
              costTier,
              ...(sizeMB !== undefined && { sizeMB }),
              ...(vramMB !== undefined && { vramMB }),
            },
            'webllm',
          );
          expect(entry.local).toBe(sizeMB !== undefined || vramMB !== undefined);
          expect(entry.sizeMB).toBe(sizeMB ?? null);
          expect(entry.vramMB).toBe(vramMB ?? null);
          expect(entry.costTier).toBe(costTier);
        },
      ),
    );
  });

  it('refuses a row whose id is not a provider-prefixed model id', () => {
    expect(() => toRegistryEntry({ ...minimal, id: 'no-slash' }, 'anthropic')).toThrow(Error);
  });
});
