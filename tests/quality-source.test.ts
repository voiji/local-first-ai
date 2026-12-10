import { describe, expect, it } from 'bun:test';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import * as v from 'valibot';
import { type CatalogJsonEntry, CatalogJsonSchema } from '../src/adapters/catalog';
import { promptApiRowFor } from '../src/adapters/local-catalogs';
import type { QualitySource } from '../src/registry';
import { ADAPTERS } from './helpers/local-engines';

const VALID_SOURCES: ReadonlyArray<QualitySource> = ['published', 'estimated', 'tier'];
/** The values of the old benchmark-fed catalogs. The catalog schema refuses them now. */
const RETIRED_SOURCES: readonly string[] = ['aa', 'hf-blend', 'editorial', 'unknown'];

const ADAPTERS_DIR = join(import.meta.dir, '..', 'src', 'adapters');
const CATALOG_FILES: readonly string[] = readdirSync(ADAPTERS_DIR)
  .filter((name) => name.endsWith('-catalog.json'))
  .sort();

/** Every row of every catalog file, as the file states it. */
async function catalogRows(): Promise<ReadonlyArray<{ file: string; row: CatalogJsonEntry }>> {
  const out: Array<{ file: string; row: CatalogJsonEntry }> = [];
  for (const file of CATALOG_FILES) {
    const raw: unknown = await Bun.file(join(ADAPTERS_DIR, file)).json();
    for (const row of v.parse(CatalogJsonSchema, raw)) out.push({ file, row });
  }
  return out;
}

const isLocalRow = (row: CatalogJsonEntry): boolean => row.sizeMB !== undefined || row.vramMB !== undefined;

/**
 * The numbers a `tier` row may hold: one per price step. `tier` says that the
 * number follows the row's step, so any other number makes the mark false.
 */
const TIER_STEP_VALUES: readonly number[] = [0.9, 0.7, 0.5];

/** The ids of the rows that are marked `tier` and hold a number that is not a step value. */
function tierRowsOffTheSteps(
  rows: ReadonlyArray<Pick<CatalogJsonEntry, 'id' | 'qualitySource' | 'quality'>>,
): readonly string[] {
  return rows
    .filter((row) => row.qualitySource === 'tier' && !TIER_STEP_VALUES.includes(row.quality))
    .map((row) => row.id);
}

describe('qualitySource provenance', () => {
  it('every adapter catalog entry has a valid qualitySource', () => {
    let seen = 0;
    for (const adapter of ADAPTERS) {
      for (const entry of adapter.catalog) {
        expect(VALID_SOURCES).toContain(entry.qualitySource);
        seen++;
      }
    }
    expect(seen).toBeGreaterThan(0);
  });

  it('every published or estimated entry names its evidence in qualityRef', () => {
    let seen = 0;
    for (const adapter of ADAPTERS) {
      for (const entry of adapter.catalog) {
        if (entry.qualitySource === 'tier') continue;
        seen++;
        expect({ id: entry.id, hasRef: (entry.qualityRef ?? '').trim().length > 0 }).toEqual({
          id: entry.id,
          hasRef: true,
        });
      }
    }
    // Every local catalog row and the built-in entry are among them.
    expect(seen).toBeGreaterThan(0);
  });
});

describe('the catalog files state their provenance', () => {
  it('every catalog file parses, and the files hold rows', async () => {
    expect(CATALOG_FILES.length).toBeGreaterThan(0);
    expect((await catalogRows()).length).toBeGreaterThan(0);
  });

  it('every row states a qualitySource in the file itself, with no default to fall back on', async () => {
    for (const file of CATALOG_FILES) {
      const raw: unknown = await Bun.file(join(ADAPTERS_DIR, file)).json();
      const rows = v.parse(v.array(v.looseObject({ id: v.string(), qualitySource: v.optional(v.string()) })), raw);
      for (const row of rows) {
        expect({ id: row.id, stated: VALID_SOURCES.some((s) => s === row.qualitySource) }).toEqual({
          id: row.id,
          stated: true,
        });
      }
    }
  });

  it('a local row is published or estimated, never tier', async () => {
    for (const { row } of await catalogRows()) {
      if (!isLocalRow(row)) continue;
      expect({ id: row.id, tier: row.qualitySource === 'tier' }).toEqual({ id: row.id, tier: false });
    }
  });

  it('a tier row off the steps is caught, and a tier row on a step is not', () => {
    const offStep = { id: 'x/off-step', qualitySource: 'tier', quality: 0.83 } as const;
    const zero = { id: 'x/zero', qualitySource: 'tier', quality: 0 } as const;
    const onStep = TIER_STEP_VALUES.map((quality) => ({ id: `x/${quality}`, qualitySource: 'tier', quality }) as const);
    const notTier = { id: 'x/estimated', qualitySource: 'estimated', quality: 0.83 } as const;
    expect(tierRowsOffTheSteps([offStep, zero, ...onStep, notTier])).toEqual(['x/off-step', 'x/zero']);
  });

  it('no row is marked tier unless its number is a step value', async () => {
    const rows = (await catalogRows()).map(({ row }) => row);
    expect(rows.length).toBeGreaterThan(0);
    expect(tierRowsOffTheSteps(rows)).toEqual([]);
  });

  it('every cloud row is marked tier, so its number is a step value', async () => {
    const cloud = (await catalogRows()).map(({ row }) => row).filter((row) => !isLocalRow(row));
    expect(cloud.length).toBeGreaterThan(0);
    expect(cloud.filter((row) => row.qualitySource !== 'tier').map((row) => row.id)).toEqual([]);
  });

  it('every published or estimated row carries a qualityRef', async () => {
    for (const { row } of await catalogRows()) {
      if (row.qualitySource === 'tier') continue;
      expect({ id: row.id, hasRef: (row.qualityRef ?? '').trim().length > 0 }).toEqual({ id: row.id, hasRef: true });
    }
  });
});

describe('CatalogJsonSchema and qualitySource', () => {
  const validEntry = {
    id: 'anthropic/test',
    quality: 0.9,
    contextWindow: 200_000,
    tools: true,
    vision: true,
    costTier: 'medium' as const,
    typicalFirstTokenMs: 700,
  };

  it('refuses a row with no qualitySource', () => {
    expect(v.safeParse(CatalogJsonSchema, [validEntry]).success).toBe(false);
  });

  for (const qualitySource of VALID_SOURCES) {
    it(`parses with qualitySource: ${qualitySource}`, () => {
      const parsed = v.parse(CatalogJsonSchema, [{ ...validEntry, qualitySource }]);
      expect(parsed[0]?.qualitySource).toBe(qualitySource);
    });
  }

  for (const qualitySource of RETIRED_SOURCES) {
    it(`refuses the retired qualitySource: ${qualitySource}`, () => {
      expect(v.safeParse(CatalogJsonSchema, [{ ...validEntry, qualitySource }]).success).toBe(false);
    });
  }

  it('rejects out-of-set qualitySource value', () => {
    expect(() => v.parse(CatalogJsonSchema, [{ ...validEntry, qualitySource: 'made-up-source' }])).toThrow(v.ValiError);
  });

  it('keeps a qualityRef, and refuses one that is not a string', () => {
    const row = { ...validEntry, qualitySource: 'published', qualityRef: 'MMLU-Pro 0.41, Epoch AI 2026-12' };
    expect(v.parse(CatalogJsonSchema, [row])[0]?.qualityRef).toBe('MMLU-Pro 0.41, Epoch AI 2026-12');
    expect(v.safeParse(CatalogJsonSchema, [{ ...row, qualityRef: 7 }]).success).toBe(false);
  });

  it('keeps step and family, and refuses a step that is not on the ladder', () => {
    const row = {
      ...validEntry,
      qualitySource: 'estimated',
      qualityRef: 'estimated: 1.7B',
      step: '2B',
      family: 'Qwen3',
    };
    const [parsed] = v.parse(CatalogJsonSchema, [row]);
    expect(parsed?.step).toBe('2B');
    expect(parsed?.family).toBe('Qwen3');
    for (const step of ['0.4B', '1B', '2B', '4B', '8B', 'best', 'standard', 'cheap']) {
      expect(v.safeParse(CatalogJsonSchema, [{ ...row, step }]).success).toBe(true);
    }
    expect(v.safeParse(CatalogJsonSchema, [{ ...row, step: '3B' }]).success).toBe(false);
    expect(v.safeParse(CatalogJsonSchema, [{ ...row, family: 7 }]).success).toBe(false);
  });
});

describe('local adapter entries', () => {
  it('webllm catalog entries have valid qualitySource', () => {
    const webllm = ADAPTERS.find((a) => a.id === 'webllm');
    if (!webllm) throw new Error('webllm adapter not found');
    expect(webllm.catalog.length).toBeGreaterThan(0);
    for (const entry of webllm.catalog) {
      expect(VALID_SOURCES).toContain(entry.qualitySource);
    }
  });

  it('transformers-js catalog entries have valid qualitySource', () => {
    const tjs = ADAPTERS.find((a) => a.id === 'transformers-js');
    if (!tjs) throw new Error('transformers-js adapter not found');
    expect(tjs.catalog.length).toBeGreaterThan(0);
    for (const entry of tjs.catalog) {
      expect(VALID_SOURCES).toContain(entry.qualitySource);
    }
  });

  it('every local catalog entry has a quality above 0', () => {
    for (const id of ['webllm', 'transformers-js']) {
      const adapter = ADAPTERS.find((a) => a.id === id);
      if (!adapter) throw new Error(`${id} adapter not found`);
      for (const entry of adapter.catalog) {
        expect({ id: entry.id, positive: entry.quality > 0 }).toEqual({ id: entry.id, positive: true });
      }
    }
  });

  it('Qwen3.5-2B outranks Phi-4-mini, the larger model of the next step', () => {
    const webllm = ADAPTERS.find((a) => a.id === 'webllm');
    const qwen = webllm?.catalog.find((e) => e.id === 'webllm/Qwen3.5-2B-q4f16_1-MLC');
    const phi = webllm?.catalog.find((e) => e.id === 'webllm/Phi-4-mini-instruct-q4f16_1-MLC');
    if (!qwen || !phi) throw new Error('webllm catalog misses the 2B row or the Phi-4-mini row');
    expect(qwen.quality).toBeGreaterThan(phi.quality);
    if (qwen.vramMB === null || phi.vramMB === null) throw new Error('expected vramMB set');
    expect(qwen.vramMB).toBeLessThan(phi.vramMB);
  });

  it('prompt-api entry is estimated and names the eval behind the number (no published score covers Gemini Nano)', () => {
    const promptApi = ADAPTERS.find((a) => a.id === 'prompt-api');
    if (!promptApi) throw new Error('prompt-api adapter not found');
    expect(promptApi.catalog[0]?.qualitySource).toBe('estimated');
    expect(promptApi.catalog[0]?.qualityRef).toContain('not Google Chrome');
    expect(promptApiRowFor('chrome').qualitySource).toBe('estimated');
    expect(promptApiRowFor('chrome').qualityRef).toBe(
      'estimated: Gemini Nano in Google Chrome, MMLU-Pro, 280 questions, two calibration models, 2026-12-09, docs/lanes/nano-eval.md',
    );
  });
});
