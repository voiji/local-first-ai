import { describe, expect, it } from 'bun:test';
import { aiRouter } from '../src';
import { LOCAL_CATALOGS, promptApiRowFor } from '../src/adapters/local-catalogs';
import type { AvailabilitySnapshot } from '../src/availability';
import { DEFAULT_MIN_LOCAL_QUALITY } from '../src/pipeline/constants';
import type { ModelId } from '../src/types/branded';
import { promptApi } from './helpers/local-engines';
import { offlineAnthropic } from './helpers/offline-provider';

/**
 * Edge serves its own built-in model (Phi Silica) through the same Prompt API
 * as Chrome (Gemini Nano). Only Gemini Nano was measured
 * (docs/lanes/nano-eval.md). So a router built from a snapshot of Edge gives
 * the row `prompt-api/text` the old number 0.4, below the default floor, and
 * a router built from any other snapshot gives it 0.67.
 */

const NANO = 'prompt-api/text';
const SONNET = 'anthropic/claude-sonnet-5-5';

const withBuiltIn = (browserBrand?: 'edge'): AvailabilitySnapshot => ({
  device: { hasGPU: false, gpuMaxBuffer: 0, memoryGB: 16, ...(browserBrand !== undefined && { browserBrand }) },
  cachedModels: new Set<ModelId>(),
  promptApi: true,
});

const cloudAndBuiltIn = { providers: { anthropic: offlineAnthropic, local: [promptApi] } } as const;
const builtInOnly = { providers: { local: [promptApi] } } as const;

describe('the row of the built-in model per browser', () => {
  it('Chrome, or a browser that is not Edge: the catalog row, 0.67, measured on Gemini Nano', () => {
    const row = promptApiRowFor(undefined);
    expect(LOCAL_CATALOGS['prompt-api']).toEqual([row]);
    expect(row.quality).toBe(0.67);
    expect(row.qualityRef).toContain('Gemini Nano in Chrome');
  });

  it('Edge: the same id, 0.4, an estimate that says Phi Silica was not measured', () => {
    const row = promptApiRowFor('edge');
    expect(String(row.id)).toBe(NANO);
    expect(row.quality).toBe(0.4);
    expect(row.qualitySource).toBe('estimated');
    expect(row.qualityRef).toContain('Phi Silica in Edge');
    expect(row.quality).toBeLessThan(DEFAULT_MIN_LOCAL_QUALITY);
    // Everything but the number and its reference is the row of Chrome.
    const { quality: _q, qualityRef: _r, ...rest } = row;
    const { quality: _cq, qualityRef: _cr, ...chrome } = promptApiRowFor(undefined);
    expect(rest).toEqual(chrome);
  });
});

describe('Edge with the built-in model available and a cloud key', () => {
  it('the floor holds the built-in model back: the cloud answers the first call', () => {
    const r = aiRouter(cloudAndBuiltIn, { availability: withBuiltIn('edge'), prep: 'off' });
    expect(r.control.current.get().id).toBe(SONNET);
    expect(r.control.candidates.get().some((c) => c.id === NANO)).toBe(false);
  });

  it('a child router built with with() reads the same row', () => {
    const r = aiRouter(cloudAndBuiltIn, { availability: withBuiltIn('edge'), prep: 'off' });
    const child = r.control.with({ costPreference: 'free' });
    expect(child.control.current.get().id).not.toBe(NANO);
  });

  it('with no cloud provider the built-in model serves, marked below the floor with its score 0.4', () => {
    const r = aiRouter(builtInOnly, { availability: withBuiltIn('edge'), prep: 'off' });
    const current = r.control.current.get();
    expect([current.id, current.belowFloor]).toEqual([NANO, true]);
    expect(r.control.candidates.get().find((c) => c.id === NANO)?.score).toBe(0.4);
  });
});

describe('Chrome with the built-in model available and a cloud key', () => {
  it('the built-in model answers the first call at 0.67, as before', () => {
    const r = aiRouter(cloudAndBuiltIn, { availability: withBuiltIn(), prep: 'off' });
    const current = r.control.current.get();
    expect([current.id, current.belowFloor]).toEqual([NANO, false]);
    expect(r.control.candidates.get().find((c) => c.id === NANO)?.score).toBe(0.67);
  });
});
