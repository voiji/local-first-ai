import { describe, expect, it } from 'bun:test';
import { aiRouter } from '../src';
import { LOCAL_CATALOGS, promptApiRowFor } from '../src/adapters/local-catalogs';
import type { AvailabilitySnapshot } from '../src/availability';
import { DEFAULT_MIN_LOCAL_QUALITY } from '../src/pipeline/constants';
import type { ModelId } from '../src/types/branded';
import { afterWarmUp, promptApi, warmPromptApi } from './helpers/local-engines';
import { offlineAnthropic } from './helpers/offline-provider';

/**
 * Only Gemini Nano in Google Chrome was measured (docs/lanes/nano-eval.md).
 * So the number 0.67 is an allowlist: a router gives it to the row
 * `prompt-api/text` only when the device probe identified Google Chrome
 * (`browserBrand: 'chrome'`). Every other snapshot, Edge (Phi Silica), Opera,
 * Brave, Vivaldi, Samsung Internet, a plain Chromium and a snapshot built by
 * hand with no brand, gets the row of the catalog, 0.4, below the default
 * floor.
 */

const NANO = 'prompt-api/text';
const SONNET = 'anthropic/claude-sonnet-5-5';

const withBuiltIn = (browserBrand?: 'chrome'): AvailabilitySnapshot => ({
  device: { hasGPU: false, gpuMaxBuffer: 0, memoryGB: 16, ...(browserBrand !== undefined && { browserBrand }) },
  cachedModels: new Set<ModelId>(),
  promptApi: true,
});

// A built-in model that the router counts warms up first, and the cloud
// answers until then (docs/lanes/nano-warm.md). `warmPromptApi` ends its
// warm-up at once.
const cloudAndBuiltIn = { providers: { anthropic: offlineAnthropic, local: [warmPromptApi] } } as const;
const builtInOnly = { providers: { local: [promptApi] } } as const;

describe('the row of the built-in model per browser', () => {
  it('no brand: the catalog row, 0.4, an estimate that names no measured model', () => {
    const row = promptApiRowFor(undefined);
    expect(LOCAL_CATALOGS['prompt-api']).toEqual([row]);
    expect(String(row.id)).toBe(NANO);
    expect(row.quality).toBe(0.4);
    expect(row.qualitySource).toBe('estimated');
    expect(row.qualityRef).toContain('not Google Chrome');
    expect(row.quality).toBeLessThan(DEFAULT_MIN_LOCAL_QUALITY);
  });

  it('Google Chrome: the same id, 0.67, measured on Gemini Nano', () => {
    const row = promptApiRowFor('chrome');
    expect(String(row.id)).toBe(NANO);
    expect(row.quality).toBe(0.67);
    expect(row.qualitySource).toBe('estimated');
    expect(row.qualityRef).toContain('Gemini Nano in Google Chrome');
    expect(row.quality).toBeGreaterThanOrEqual(DEFAULT_MIN_LOCAL_QUALITY);
    // Everything but the number and its reference is the row of the catalog.
    const { quality: _q, qualityRef: _r, ...rest } = row;
    const { quality: _cq, qualityRef: _cr, ...catalog } = promptApiRowFor(undefined);
    expect(rest).toEqual(catalog);
  });
});

describe('a browser that is not Google Chrome, with the built-in model available and a cloud key', () => {
  it('the floor holds the built-in model back: the cloud answers the first call', () => {
    const r = aiRouter(cloudAndBuiltIn, { availability: withBuiltIn(), prep: 'off' });
    expect(r.control.current.get().id).toBe(SONNET);
    expect(r.control.candidates.get().some((c) => c.id === NANO)).toBe(false);
  });

  it('a child router built with with() reads the same row', () => {
    const r = aiRouter(cloudAndBuiltIn, { availability: withBuiltIn(), prep: 'off' });
    const child = r.control.with({ costPreference: 'free' });
    expect(child.control.current.get().id).not.toBe(NANO);
  });

  it('with no cloud provider the built-in model serves, marked below the floor with its score 0.4', () => {
    const r = aiRouter(builtInOnly, { availability: withBuiltIn(), prep: 'off' });
    const current = r.control.current.get();
    expect([current.id, current.belowFloor]).toEqual([NANO, true]);
    expect(r.control.candidates.get().find((c) => c.id === NANO)?.score).toBe(0.4);
  });
});

describe('Google Chrome with the built-in model available and a cloud key', () => {
  it('the built-in model answers at 0.67 once its warm-up ends', async () => {
    const r = aiRouter(cloudAndBuiltIn, { availability: withBuiltIn('chrome'), prep: 'off' });
    expect(r.control.current.get().local).toBe(false);
    await afterWarmUp();
    const current = r.control.current.get();
    expect([current.id, current.belowFloor]).toEqual([NANO, false]);
    expect(r.control.candidates.get().find((c) => c.id === NANO)?.score).toBe(0.67);
  });

  it('a child router built with with() reads the same row', async () => {
    const r = aiRouter(cloudAndBuiltIn, { availability: withBuiltIn('chrome'), prep: 'off' });
    await afterWarmUp();
    expect(r.control.with({ costPreference: 'free' }).control.current.get().id).toBe(NANO);
  });
});
