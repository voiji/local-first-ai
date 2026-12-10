import { describe, expect, it } from 'bun:test';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import * as v from 'valibot';
import { createRouter } from '../src';
import { type CatalogJsonEntry, CatalogJsonSchema, type CatalogStep } from '../src/adapters/catalog';
import { promptApiRowFor } from '../src/adapters/local-catalogs';
import { EmptyCandidatePoolError } from '../src/errors';
import { DEFAULT_MIN_LOCAL_QUALITY } from '../src/pipeline/constants';
import { ADAPTERS } from './helpers/local-engines';
import { offlineAnthropic, offlineFetch } from './helpers/offline-provider';

/**
 * The ladder the owner approved (`docs/lanes/ladder-proposal.md`, applied by
 * task T16). These tests read the catalog files as they are written, so a
 * hand edit that breaks the ladder fails here.
 */

const ADAPTERS_DIR = join(import.meta.dir, '..', 'src', 'adapters');
const CATALOG_SUFFIX = '-catalog.json';
const CATALOG_FILES: readonly string[] = readdirSync(ADAPTERS_DIR)
  .filter((name) => name.endsWith(CATALOG_SUFFIX))
  .sort();

const LOCAL_ENGINES: readonly string[] = ['webllm', 'transformers-js'];
/** Providers that serve their own models. Their best model is `frontier`. */
const MODEL_MAKERS: readonly string[] = ['anthropic', 'google', 'mistral', 'openai'];
/** Hosts of open-weight models. A host holds no `frontier` entry. */
const HOSTS: readonly string[] = ['cerebras', 'groq', 'nvidia', 'openrouter'];
/** Hosts whose ids nobody verified. Their catalog files are empty and their adapters stay. */
const DROPPED: readonly ('hyperbolic' | 'sambanova')[] = ['hyperbolic', 'sambanova'];

const SIZE_STEPS: readonly CatalogStep[] = ['0.4B', '1B', '2B', '4B', '8B'];
const PRICE_STEPS: readonly CatalogStep[] = ['best', 'standard', 'cheap'];
const QUALITY_OF_PRICE_STEP: ReadonlyMap<CatalogStep, number> = new Map([
  ['best', 0.9],
  ['standard', 0.7],
  ['cheap', 0.5],
]);

async function rowsOf(provider: string): Promise<readonly CatalogJsonEntry[]> {
  const raw: unknown = await Bun.file(join(ADAPTERS_DIR, `${provider}${CATALOG_SUFFIX}`)).json();
  return v.parse(CatalogJsonSchema, raw);
}

const providerOf = (file: string): string => file.slice(0, -CATALOG_SUFFIX.length);
const PROVIDERS: readonly string[] = CATALOG_FILES.map(providerOf);
const CLOUD_PROVIDERS: readonly string[] = PROVIDERS.filter((p) => !LOCAL_ENGINES.includes(p));

const idsOf = (rows: readonly CatalogJsonEntry[]): readonly string[] => rows.map((row) => row.id);
const stepsOf = (rows: readonly CatalogJsonEntry[]): ReadonlySet<CatalogStep | undefined> =>
  new Set(rows.map((row) => row.step));

describe('the ladder: which catalogs exist', () => {
  it('every catalog file belongs to exactly one group', () => {
    expect([...LOCAL_ENGINES, ...MODEL_MAKERS, ...HOSTS, ...DROPPED].sort()).toEqual([...PROVIDERS].sort());
  });
});

describe('the ladder: local rows', () => {
  it('WebLLM holds exactly the six approved rows', async () => {
    expect(idsOf(await rowsOf('webllm'))).toEqual([
      'webllm/SmolLM2-360M-Instruct-q4f16_1-MLC',
      'webllm/Qwen3.5-0.8B-q4f16_1-MLC',
      'webllm/Qwen3.5-2B-q4f16_1-MLC',
      'webllm/Qwen3.5-4B-q4f16_1-MLC',
      'webllm/Phi-4-mini-instruct-q4f16_1-MLC',
      'webllm/Qwen3.5-9B-q4f16_1-MLC',
    ]);
  });

  it('transformers.js holds exactly the two approved rows', async () => {
    expect(idsOf(await rowsOf('transformers-js'))).toEqual([
      'transformers-js/onnx-community/SmolLM2-360M-Instruct-ONNX',
      'transformers-js/onnx-community/Qwen2.5-1.5B-Instruct',
    ]);
  });

  it('every local row states a size step, a family and a published score with its reference', async () => {
    for (const engine of LOCAL_ENGINES) {
      for (const row of await rowsOf(engine)) {
        expect({
          id: row.id,
          sizeStep: row.step !== undefined && SIZE_STEPS.includes(row.step),
          family: (row.family ?? '').length > 0,
          source: row.qualitySource,
          hasRef: (row.qualityRef ?? '').startsWith('MMLU-Pro '),
        }).toEqual({ id: row.id, sizeStep: true, family: true, source: 'published', hasRef: true });
      }
    }
  });

  it('WebLLM serves every size step, and transformers.js the two below the floor', async () => {
    expect(stepsOf(await rowsOf('webllm'))).toEqual(new Set(SIZE_STEPS));
    expect(stepsOf(await rowsOf('transformers-js'))).toEqual(new Set<CatalogStep>(['0.4B', '1B']));
  });

  it('inside a family of one engine, a higher step has a higher quality', async () => {
    let compared = 0;
    for (const engine of LOCAL_ENGINES) {
      const rows = await rowsOf(engine);
      for (const low of rows) {
        for (const high of rows) {
          if (low.family !== high.family || low.step === undefined || high.step === undefined) continue;
          if (SIZE_STEPS.indexOf(low.step) >= SIZE_STEPS.indexOf(high.step)) continue;
          compared++;
          expect({ low: low.id, high: high.id, rises: low.quality < high.quality }).toEqual({
            low: low.id,
            high: high.id,
            rises: true,
          });
        }
      }
    }
    // Qwen3.5 on WebLLM holds four steps, which is six pairs.
    expect(compared).toBe(6);
  });

  it('every row of the 2B step and above is at or above the default floor, and every row below it is under', async () => {
    const seen = new Map<CatalogStep, number>();
    for (const engine of LOCAL_ENGINES) {
      for (const row of await rowsOf(engine)) {
        if (row.step === undefined) throw new Error(`${row.id} states no step`);
        seen.set(row.step, (seen.get(row.step) ?? 0) + 1);
        const belowTheFloorStep = SIZE_STEPS.indexOf(row.step) < SIZE_STEPS.indexOf('2B');
        expect({ id: row.id, belowFloor: row.quality < DEFAULT_MIN_LOCAL_QUALITY }).toEqual({
          id: row.id,
          belowFloor: belowTheFloorStep,
        });
      }
    }
    expect(seen.get('1B')).toBe(2);
    expect(seen.get('2B')).toBe(1);
  });

  it('the default floor is 0.5', () => {
    expect(DEFAULT_MIN_LOCAL_QUALITY).toBe(0.5);
  });

  it('a WebLLM row states the four memory numbers, extrapolated, and Qwen3.5-0.8B and Qwen3.5-2B measured', async () => {
    const measured = new Set(['webllm/Qwen3.5-0.8B-q4f16_1-MLC', 'webllm/Qwen3.5-2B-q4f16_1-MLC']);
    for (const row of await rowsOf('webllm')) {
      expect({
        id: row.id,
        numbers: [row.sizeMB, row.vramMB, row.peakMemoryMB, row.kvBytesPerCtxToken].every((n) => n !== undefined),
        confidence: row.peakMemoryConfidence,
      }).toEqual({
        id: row.id,
        numbers: true,
        confidence: measured.has(row.id) ? 'measured' : 'extrapolated',
      });
    }
  });

  it('the built-in Prompt API entry is an estimate below the default floor; in Google Chrome it is at or above it', () => {
    const promptApi = ADAPTERS.find((a) => a.id === 'prompt-api');
    if (promptApi === undefined) throw new Error('prompt-api adapter not found');
    expect(promptApi.catalog.length).toBe(1);
    const [entry] = promptApi.catalog;
    expect(entry?.quality).toBe(0.4);
    expect(entry?.qualitySource).toBe('estimated');
    expect(entry?.quality).toBeLessThan(DEFAULT_MIN_LOCAL_QUALITY);
    const chrome = promptApiRowFor('chrome');
    expect(chrome.quality).toBe(0.67);
    expect(chrome.qualitySource).toBe('estimated');
    expect(chrome.qualityRef).toBe(
      'estimated: Gemini Nano in Google Chrome, MMLU-Pro, 280 questions, two calibration models, 2026-12-09, docs/lanes/nano-eval.md',
    );
    expect(chrome.quality).toBeGreaterThanOrEqual(DEFAULT_MIN_LOCAL_QUALITY);
  });
});

describe('the ladder: cloud rows', () => {
  it('every cloud row is a tier row on a price step, and its number and frontier mark follow the step', async () => {
    let seen = 0;
    for (const provider of CLOUD_PROVIDERS) {
      for (const row of await rowsOf(provider)) {
        seen++;
        if (row.step === undefined) throw new Error(`${row.id} states no step`);
        expect({ id: row.id, priceStep: PRICE_STEPS.includes(row.step), source: row.qualitySource }).toEqual({
          id: row.id,
          priceStep: true,
          source: 'tier',
        });
        expect({ id: row.id, quality: row.quality, frontier: row.frontier }).toEqual({
          id: row.id,
          quality: QUALITY_OF_PRICE_STEP.get(row.step) ?? Number.NaN,
          frontier: row.step === 'best',
        });
        expect({ id: row.id, namespaced: row.id.startsWith(`${provider}/`) }).toEqual({ id: row.id, namespaced: true });
      }
    }
    expect(seen).toBe(23);
  });

  it('a provider with its own models holds each price step, except mistral, which has no best row', async () => {
    // The owner removed mistral-large-4-0 on 2026-12-08: the key that ran verify-catalogs cannot see it.
    for (const provider of MODEL_MAKERS) {
      const steps =
        provider === 'mistral' ? new Set(PRICE_STEPS.filter((step) => step !== 'best')) : new Set(PRICE_STEPS);
      expect({ provider, steps: stepsOf(await rowsOf(provider)) }).toEqual({ provider, steps });
    }
  });

  it('a host holds no frontier entry: one standard row, and the rest cheap', async () => {
    for (const provider of HOSTS) {
      const rows = await rowsOf(provider);
      expect({ provider, frontier: rows.filter((row) => row.frontier === true).map((row) => row.id) }).toEqual({
        provider,
        frontier: [],
      });
      expect({ provider, standard: rows.filter((row) => row.step === 'standard').length }).toEqual({
        provider,
        standard: 1,
      });
      expect({ provider, steps: stepsOf(rows) }).toEqual({
        provider,
        steps: new Set<CatalogStep>(['standard', 'cheap']),
      });
    }
  });

  it('each provider with entries holds an entry that is not frontier', async () => {
    let withEntries = 0;
    for (const provider of CLOUD_PROVIDERS) {
      const rows = await rowsOf(provider);
      if (rows.length === 0) continue;
      withEntries++;
      expect({ provider, hasStandardCost: rows.some((row) => row.frontier !== true) }).toEqual({
        provider,
        hasStandardCost: true,
      });
    }
    expect(withEntries).toBe(MODEL_MAKERS.length + HOSTS.length);
  });

  it('with the default cost ceiling, a router of one provider starts on the standard row of that provider', async () => {
    for (const provider of [...MODEL_MAKERS, ...HOSTS]) {
      const standard = (await rowsOf(provider)).filter((row) => row.step === 'standard');
      expect({ provider, standardRows: standard.length }).toEqual({ provider, standardRows: 1 });
      const router = createRouter({ providers: { [provider]: { apiKey: 'k', fetch: offlineFetch } } });
      const current: string = router.control.current.get().id;
      expect({ provider, current }).toEqual({ provider, current: standard[0]?.id ?? '' });
    }
  });

  it('Anthropic marks both of its best models frontier', async () => {
    const best = (await rowsOf('anthropic')).filter((row) => row.frontier === true);
    expect(idsOf(best)).toEqual(['anthropic/claude-fable-5-2', 'anthropic/claude-opus-5-5']);
  });

  it('ministral-8b-latest takes vision from capabilities.vision of the Mistral listing', async () => {
    const mistral = await rowsOf('mistral');
    const id = 'mistral/ministral-8b-latest';
    expect({ id, vision: mistral.find((row) => row.id === id)?.vision }).toEqual({ id, vision: true });
  });

  it('Cerebras rows state the context of the free tier', async () => {
    const rows = await rowsOf('cerebras');
    expect(rows.length).toBe(2);
    for (const row of rows)
      expect({ id: row.id, contextWindow: row.contextWindow }).toEqual({ id: row.id, contextWindow: 65536 });
  });
});

describe('the ladder: the dropped hosts', () => {
  for (const provider of DROPPED) {
    describe(provider, () => {
      it('has an empty catalog file, and its adapter stays', async () => {
        expect(await rowsOf(provider)).toEqual([]);
        const adapter = ADAPTERS.find((a) => a.id === provider);
        expect(adapter?.catalog).toEqual([]);
      });

      it('configured alone, the router refuses to start and names the provider', () => {
        const start = (): unknown => createRouter({ providers: { [provider]: { apiKey: 'k', fetch: offlineFetch } } });
        expect(start).toThrow(EmptyCandidatePoolError);
        expect(start).toThrow(`(enabled: ${provider})`);
      });

      it('configured beside a provider with entries, it adds no candidate', () => {
        const router = createRouter({
          providers: { [provider]: { apiKey: 'k', fetch: offlineFetch }, anthropic: offlineAnthropic },
          costCeiling: 'high',
        });
        const ids = router.control.candidates.get().map((c) => c.id);
        expect(ids.length).toBeGreaterThan(0);
        expect(ids.filter((id) => !id.startsWith('anthropic/'))).toEqual([]);
      });
    });
  }
});
