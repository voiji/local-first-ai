import { describe, expect, it } from 'bun:test';
import type {
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4GenerateResult,
  LanguageModelV4Usage,
} from '@ai-sdk/provider';
import { createRouter } from '../src';
import type { AvailabilitySnapshot } from '../src/availability';
import { CHARS_PER_TOKEN } from '../src/pipeline/constants';
import type { ModelId } from '../src/types/branded';
import { modelIdOrThrow } from '../src/types/branded';
import { anthropicEndpoint } from './helpers/anthropic-endpoint';
import { promptApi, webllm, withBuilder } from './helpers/local-engines';

/**
 * A prompt above the context window of a local row skips that row. The
 * window is `capabilities.contextWindow`. The prompt is counted as the router
 * counts it everywhere: characters of text over `CHARS_PER_TOKEN`, rounded up.
 *
 * Before this rule only `longContext` (a prompt of more than 8000 tokens)
 * dropped a row by context. The Nano row has no `peakMemoryMB`, so the memory
 * gate passed it at any size, and a prompt of 5000 or 7000 tokens went to Nano
 * first, though its row states 4000. Every local row has a `kvBytesPerCtxToken`,
 * so the `2 × BASELINE_CTX_TOKENS` rule of the memory gate never applies to
 * them either: the WebLLM 0.8B row (4096) had the same defect.
 */

const NANO = 'prompt-api/text';
const SONNET = 'anthropic/claude-sonnet-5-5';
const QWEN_08B = 'webllm/Qwen3.5-0.8B-q4f16_1-MLC';
const QWEN_2B = 'webllm/Qwen3.5-2B-q4f16_1-MLC';
const MIB = 1024 * 1024;

const usage: LanguageModelV4Usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};

/** A local model that answers at once. The test reads which models were tried, not what they said. */
const answering: LanguageModelV4 = {
  specificationVersion: 'v4',
  provider: 'fake',
  modelId: 'ok',
  supportedUrls: {},
  doGenerate: (): Promise<LanguageModelV4GenerateResult> =>
    Promise.resolve({
      content: [{ type: 'text', text: 'local answer' }],
      finishReason: { unified: 'stop', raw: undefined },
      usage,
      warnings: [],
    }),
  doStream: () => Promise.reject(new Error('test setup: the case calls doGenerate')),
};

/** A prompt that the router counts as `tokens` tokens. */
const promptOf = (tokens: number): LanguageModelV4CallOptions => ({
  prompt: [{ role: 'user', content: [{ type: 'text', text: 'x'.repeat(tokens * CHARS_PER_TOKEN) }] }],
});

/** The ids that a call tried, in order. */
async function attempts(model: LanguageModelV4, control: ReturnType<typeof createRouter>['control'], tokens: number) {
  const starts: string[] = [];
  const off = control.on('attempt-start', (e) => starts.push(e.id));
  await model.doGenerate(promptOf(tokens));
  off();
  return starts;
}

describe('Chrome with Nano available and a cloud key: the Nano row states 4000 tokens', () => {
  const chrome: AvailabilitySnapshot = {
    device: { hasGPU: true, gpuMaxBuffer: 4096 * MIB, memoryGB: 16, tabBudgetMB: 8192, browserBrand: 'chrome' },
    cachedModels: new Set<ModelId>(),
    promptApi: true,
  };
  const build = () => {
    const endpoint = anthropicEndpoint();
    return createRouter(
      {
        providers: {
          anthropic: { apiKey: 'sk-test', fetch: endpoint.fetch },
          local: [withBuilder(promptApi, { languageModel: () => answering })],
        },
      },
      { availability: chrome, prep: 'off' },
    );
  };

  for (const tokens of [5000, 7000]) {
    it(`a prompt of ${tokens} tokens skips Nano: the cloud answers first`, async () => {
      const { model, control } = build();
      expect(await attempts(model, control, tokens)).toEqual([SONNET]);
    });
  }

  it('a prompt of 4000 tokens, the window itself, still goes to Nano', async () => {
    const { model, control } = build();
    expect(await attempts(model, control, 4000)).toEqual([NANO]);
  });

  it('a prompt of 4001 tokens skips Nano', async () => {
    const { model, control } = build();
    const call: LanguageModelV4CallOptions = {
      // 16 001 characters: 4000.25 tokens, rounded up to 4001.
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'x'.repeat(4000 * CHARS_PER_TOKEN + 1) }] }],
    };
    const starts: string[] = [];
    control.on('attempt-start', (e) => starts.push(e.id));
    await model.doGenerate(call);
    expect(starts).toEqual([SONNET]);
  });

  it('the output budget does not count against the window: 3500 tokens with maxOutputTokens 2000 go to Nano', async () => {
    const { model, control } = build();
    const starts: string[] = [];
    control.on('attempt-start', (e) => starts.push(e.id));
    await model.doGenerate({ ...promptOf(3500), maxOutputTokens: 2000 });
    expect(starts).toEqual([NANO]);
  });
});

describe('the same defect on a WebLLM row: Qwen3.5-0.8B states 4096 tokens', () => {
  const cached: AvailabilitySnapshot = {
    device: { hasGPU: true, gpuMaxBuffer: 4096 * MIB, memoryGB: 16, tabBudgetMB: 8192 },
    cachedModels: new Set<ModelId>([modelIdOrThrow(QWEN_08B)]),
  };
  const build = () => {
    const endpoint = anthropicEndpoint();
    return createRouter(
      {
        providers: {
          anthropic: { apiKey: 'sk-test', fetch: endpoint.fetch },
          local: [withBuilder(webllm, { languageModel: () => answering })],
        },
        // The 0.8B row (0.3) is below the default floor. With no floor it ranks above the cloud.
        minLocalQuality: 0,
      },
      { availability: cached, prep: 'off' },
    );
  };

  it('a prompt of 4096 tokens goes to the cached 0.8B model', async () => {
    const { model, control } = build();
    expect(await attempts(model, control, 4096)).toEqual([QWEN_08B]);
  });

  it('a prompt of 5000 tokens skips it: the cloud answers first', async () => {
    const { model, control } = build();
    expect(await attempts(model, control, 5000)).toEqual([SONNET]);
  });
});

/**
 * The owner decided on 2026-12-10: on a page with only local engines, a
 * prompt above the window of Nano skips Nano, and the call can load a WebLLM
 * model inside the call, as the first call of a local-only page does when no
 * model is cached. The call does not fail for want of a model on the device.
 */
describe('Chrome with Nano available and no cloud provider: a prompt above the window of Nano', () => {
  const chrome: AvailabilitySnapshot = {
    device: { hasGPU: true, gpuMaxBuffer: 4096 * MIB, memoryGB: 16, tabBudgetMB: 8192, browserBrand: 'chrome' },
    cachedModels: new Set<ModelId>(),
    promptApi: true,
  };
  const build = () => {
    const loads: string[] = [];
    const r = createRouter(
      {
        providers: {
          local: [
            withBuilder(promptApi, { languageModel: () => answering }),
            withBuilder(webllm, {
              languageModel: (suffix) => {
                loads.push(`webllm/${suffix}`);
                return answering;
              },
            }),
          ],
        },
      },
      { availability: chrome, prep: 'off' },
    );
    return { r, loads };
  };

  it('a prompt of 4000 tokens goes to Nano', async () => {
    const { r, loads } = build();
    expect(await attempts(r.model, r.control, 4000)).toEqual([NANO]);
    expect(loads).toEqual([]);
  });

  it('a prompt of 5000 tokens skips Nano and loads a WebLLM model whose window takes it, inside the call', async () => {
    const { r, loads } = build();
    // Qwen3.5-2B is the first WebLLM row of the ranking that fits 8192 MB,
    // and its window (8192) takes the prompt. Nothing is cached, so the call
    // builds it, which in a page downloads it.
    expect(await attempts(r.model, r.control, 5000)).toEqual([QWEN_2B]);
    expect(loads).toEqual([QWEN_2B]);
  });
});
