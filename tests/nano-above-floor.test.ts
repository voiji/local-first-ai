import { describe, expect, it } from 'bun:test';
import { type LanguageModelV4, type LanguageModelV4CallOptions, LoadSettingError } from '@ai-sdk/provider';
import { createRouter } from '../src';
import type { AvailabilitySnapshot } from '../src/availability';
import type { UpgradeEvent } from '../src/index';
import type { ModelId } from '../src/types/branded';
import { anthropicEndpoint } from './helpers/anthropic-endpoint';
import { createFakeClock } from './helpers/fake-clock';
import { afterWarmUp, promptApi, warmPromptApi, webllm, withBuilder } from './helpers/local-engines';
import { offlineAnthropic } from './helpers/offline-provider';

/**
 * Gemini Nano (`prompt-api/text`) holds quality 0.67, above the default floor
 * of 0.5 (docs/lanes/nano-eval.md). These cases read the real catalogs, so
 * they state what a Chrome page with the built-in model and a cloud key does
 * with the defaults.
 *
 * The built-in model is tier 0 in `rankByTier`, above the cloud (tier 2). The
 * default `localPreference` is `'latency'` (`resolveConfig`), so tier 0 also
 * ranks above a cached WebLLM model (tier 1), whatever its quality. A
 * preparation target must rank above the model that answers now, as if it
 * were cached (`pickPrepTargets`). So with the defaults no WebLLM model
 * downloads on such a page. With `'quality'` a target downloads only if its
 * quality is above 0.67.
 *
 * With a cloud model, the router warms the built-in model up when it is made,
 * and the cloud answers until the warm-up ends (docs/lanes/nano-warm.md). The
 * cases use a built-in model that answers at once (`warmPromptApi`), so the
 * warm-up ends within a few turns of the event loop and fires `upgrade` from
 * the cloud to the built-in model.
 */

const MIB = 1024 * 1024;
const NANO = 'prompt-api/text';
const SONNET = 'anthropic/claude-sonnet-5-5';
/** The upgrade at the end of the warm-up of the built-in model. */
const WARM = { from: SONNET, to: NANO };

/** Chrome with the `LanguageModel` global, WebGPU with a largest buffer of 4096 MiB, nothing cached. */
const chromeWithNano = (tabBudgetMB: number, promptApi = true): AvailabilitySnapshot => ({
  device: { hasGPU: true, gpuMaxBuffer: 4096 * MIB, memoryGB: tabBudgetMB / 512, tabBudgetMB, browserBrand: 'chrome' },
  cachedModels: new Set<ModelId>(),
  promptApi,
});

const config = { providers: { anthropic: offlineAnthropic, local: [webllm, warmPromptApi] } } as const;
const qualityFirst = { ...config, localPreference: 'quality' } as const;

/** Builds the router, starts the preparation, and reports the loads and the upgrades. */
async function prepared(
  tabBudgetMB: number,
  cfg: typeof config | typeof qualityFirst = config,
  availability: AvailabilitySnapshot = chromeWithNano(tabBudgetMB),
) {
  const loaded: string[] = [];
  const upgrades: UpgradeEvent[] = [];
  const r = createRouter(cfg, {
    availability,
    loadEngine: async (target) => {
      loaded.push(target);
    },
  });
  r.control.on('upgrade', (e) => upgrades.push(e));
  r.control.warm();
  // A loader that resolves at once is done within two microtasks, and the
  // warm-up of the built-in model within a few turns of the event loop.
  await afterWarmUp();
  return { r, loaded, upgrades };
}

describe('a Chrome page with Gemini Nano and a cloud key, default configuration', () => {
  it('the cloud answers while the built-in model warms up; then the built-in model is current, ahead of every cloud model', async () => {
    const r = createRouter(config, { availability: chromeWithNano(8192) });
    expect(r.control.current.get().id).toBe(SONNET);
    expect(r.control.candidates.get()[0]).toMatchObject({ id: NANO, available: false });
    await afterWarmUp();
    const current = r.control.current.get();
    expect([current.id, current.local, current.belowFloor]).toEqual([NANO, true, false]);
    expect(r.control.candidates.get()[0]).toMatchObject({ id: NANO, available: true });
  });

  it("with prep: 'off', no warm-up: the first call goes to the built-in model, ahead of every cloud model", () => {
    const r = createRouter(config, { availability: chromeWithNano(8192), prep: 'off' });
    const current = r.control.current.get();
    expect([current.id, current.local, current.belowFloor]).toEqual([NANO, true, false]);
    expect(r.control.candidates.get()[0]).toMatchObject({ id: NANO, available: true });
  });

  it('8 GB (4096 MB): the built-in model answers, and no WebLLM model is downloaded', async () => {
    const { r, loaded } = await prepared(4096);
    expect(loaded).toEqual([]);
    expect(r.control.current.get().id).toBe(NANO);
  });

  it('16 GB (8192 MB): no WebLLM model downloads, because none would rank above the built-in model', async () => {
    const { r, loaded, upgrades } = await prepared(8192);
    expect(loaded).toEqual([]);
    expect(r.control.status.get()).toBe('ready');
    expect(upgrades).toEqual([WARM]);
    expect(r.control.current.get().id).toBe(NANO);
  });

  it('32 GB (16384 MB): no WebLLM model downloads, not even Qwen3.5-4B (0.79): tier 0 ranks first', async () => {
    const { r, loaded, upgrades } = await prepared(16384);
    expect(loaded).toEqual([]);
    expect(r.control.status.get()).toBe('ready');
    expect(upgrades).toEqual([WARM]);
    expect(r.control.current.get().id).toBe(NANO);
  });
});

describe("the same page with localPreference: 'quality'", () => {
  it('16 GB (8192 MB): Qwen3.5-2B (0.55) does not download, because Nano (0.67) scores higher', async () => {
    const { r, loaded, upgrades } = await prepared(8192, qualityFirst);
    expect(loaded).toEqual([]);
    expect(upgrades).toEqual([WARM]);
    expect(r.control.current.get().id).toBe(NANO);
  });

  it('32 GB (16384 MB): Qwen3.5-4B (0.79) downloads and then takes over from the built-in model', async () => {
    const { r, loaded, upgrades } = await prepared(16384, qualityFirst);
    expect(loaded).toEqual(['webllm/Qwen3.5-4B-q4f16_1-MLC']);
    expect(upgrades).toEqual([WARM, { from: NANO, to: 'webllm/Qwen3.5-4B-q4f16_1-MLC' }]);
    expect(r.control.current.get().id).toBe('webllm/Qwen3.5-4B-q4f16_1-MLC');
  });
});

describe('the progressive path on a device where no built-in model answers, unchanged', () => {
  it('Chrome with no built-in model, 16 GB: the cloud answers, Qwen3.5-2B downloads, then takes over', async () => {
    const { r, loaded, upgrades } = await prepared(8192, config, chromeWithNano(8192, false));
    expect(loaded).toEqual(['webllm/Qwen3.5-2B-q4f16_1-MLC']);
    expect(upgrades).toEqual([{ from: 'anthropic/claude-sonnet-5-5', to: 'webllm/Qwen3.5-2B-q4f16_1-MLC' }]);
    expect(r.control.current.get().id).toBe('webllm/Qwen3.5-2B-q4f16_1-MLC');
  });

  it('a browser that is not Google Chrome, with its built-in model (0.4, below the floor), 16 GB: the cloud answers, Qwen3.5-2B downloads and takes over', async () => {
    const { browserBrand: _chrome, ...device } = chromeWithNano(8192).device;
    const notChrome: AvailabilitySnapshot = { ...chromeWithNano(8192), device };
    const { r, loaded, upgrades } = await prepared(8192, config, notChrome);
    expect(loaded).toEqual(['webllm/Qwen3.5-2B-q4f16_1-MLC']);
    expect(upgrades).toEqual([{ from: 'anthropic/claude-sonnet-5-5', to: 'webllm/Qwen3.5-2B-q4f16_1-MLC' }]);
    expect(r.control.current.get().id).toBe('webllm/Qwen3.5-2B-q4f16_1-MLC');
  });
});

describe('the snapshot says the model is available, and Chrome no longer has it', () => {
  /**
   * `@browser-ai/core` throws this error when it opens a session and
   * `LanguageModel.availability()` answers `'unavailable'`. The probe asks the
   * same question first (`tests/prompt-api-availability.test.ts`), so a router
   * built from a probe offers the model only if it was `available` then. This
   * case is the model that goes away after the probe.
   */
  const unavailable = (): LanguageModelV4 => ({
    specificationVersion: 'v4',
    provider: 'browser-ai',
    modelId: 'text',
    supportedUrls: {},
    doGenerate: () => Promise.reject(new LoadSettingError({ message: 'Built-in model not available in this browser' })),
    doStream: () => Promise.reject(new LoadSettingError({ message: 'Built-in model not available in this browser' })),
  });
  const call: LanguageModelV4CallOptions = { prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] };

  it("with prep: 'off', the call fails on the built-in model, the cloud answers, and the built-in model is tried again after 30 s", async () => {
    const endpoint = anthropicEndpoint();
    const clock = createFakeClock(1_000_000);
    const r = createRouter(
      {
        providers: {
          anthropic: { apiKey: 'sk-test', fetch: endpoint.fetch },
          local: [webllm, withBuilder(promptApi, { languageModel: unavailable })],
        },
      },
      { availability: chromeWithNano(8192), prep: 'off', internals: { clock } },
    );
    const starts: string[] = [];
    r.control.on('attempt-start', (e) => starts.push(e.id));
    const attemptsOf = async (): Promise<readonly string[]> => {
      starts.length = 0;
      await r.model.doGenerate(call);
      return [...starts];
    };

    // `prep: 'off'` turns the warm-up off, so call 1 is the first attempt on
    // the built-in model. A failed warm-up is in tests/nano-warm.test.ts.
    expect(await attemptsOf()).toEqual([NANO, 'anthropic/claude-sonnet-5-5']);
    await clock.advance(29_999);
    expect(await attemptsOf()).toEqual(['anthropic/claude-sonnet-5-5']);
    // The cooldown ends after 30 000 ms, not at it.
    await clock.advance(2);
    expect(await attemptsOf()).toEqual([NANO, 'anthropic/claude-sonnet-5-5']);
  });
});
