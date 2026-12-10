/**
 * The page side of the peak-memory measurement (`scripts/measure/peak.ts`).
 * A throwaway: it is built into a scratch directory and served by the driver.
 *
 * Two ways to load a WebLLM model:
 *
 * - `mlc`: MLC directly, with the window set the way `buildAppConfigWithContextOverride`
 *   in `src/adapters/webllm.ts` sets it, and thinking off as `src/adapters/webllm-thinking.ts`
 *   asks for it. This is the only way to load a model at a window other than its catalog window.
 * - `router`: the library as an application uses it, a pinned WebLLM call with no Worker.
 *   The window is the catalog window.
 *
 * The page writes marks (`__mark`) that the driver timestamps, so a memory sample can be
 * placed in the load or in the prompt processing.
 */
import { CreateMLCEngine, type MLCEngine, prebuiltAppConfig } from '@mlc-ai/web-llm';
import { getGPU } from '../../src/dom-glue';
import { webllm } from '../../src/engines/webllm';
import { createRouter } from '../../src/index';
import { modelIdOrThrow } from '../../src/types/branded';

interface GenerateResult {
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly text: string;
}

interface Measure {
  load(model: string, ctx: number): Promise<void>;
  generate(prompt: string, maxTokens: number): Promise<GenerateResult>;
  overflow(prompt: string): Promise<string>;
  routerGenerate(model: string, prompts: readonly string[], maxTokens: number): Promise<string[]>;
}

declare global {
  interface Window {
    __measure?: Measure;
    __mark?: (name: string) => Promise<void>;
  }
}

async function mark(name: string): Promise<void> {
  if (window.__mark !== undefined) await window.__mark(name);
}

let engine: MLCEngine | undefined;

function loaded(): MLCEngine {
  if (engine === undefined) throw new Error('no model is loaded');
  return engine;
}

window.__measure = {
  async load(model, ctx) {
    const appConfig = {
      ...prebuiltAppConfig,
      model_list: prebuiltAppConfig.model_list.map((r) =>
        r.model_id === model ? { ...r, overrides: { ...r.overrides, context_window_size: ctx } } : r,
      ),
    };
    await mark('load-start');
    engine = await CreateMLCEngine(model, { appConfig });
    await mark('load-end');
  },

  async generate(prompt, maxTokens) {
    await mark('gen-start');
    const r = await loaded().chat.completions.create({
      messages: [{ role: 'user', content: prompt }],
      max_tokens: maxTokens,
      temperature: 0,
      extra_body: { enable_thinking: false },
    });
    await mark('gen-end');
    return {
      promptTokens: r.usage?.prompt_tokens ?? -1,
      completionTokens: r.usage?.completion_tokens ?? -1,
      text: (r.choices[0]?.message.content ?? '').slice(0, 200),
    };
  },

  /** A prompt above the window. MLC must refuse it; the message proves which window it holds. */
  async overflow(prompt) {
    try {
      await loaded().chat.completions.create({
        messages: [{ role: 'user', content: prompt }],
        max_tokens: 8,
        temperature: 0,
        extra_body: { enable_thinking: false },
      });
      return 'ACCEPTED (no error)';
    } catch (e) {
      return e instanceof Error ? `${e.name}: ${e.message}`.slice(0, 600) : String(e).slice(0, 600);
    }
  },

  /** One router, one call per prompt, in order. The first call loads the model. */
  async routerGenerate(model, prompts, maxTokens) {
    const gpu = getGPU();
    const adapter = gpu.isOk() ? await gpu.value.requestAdapter() : null;
    const gpuMaxBuffer = adapter?.limits.maxBufferSize ?? 0;
    const router = createRouter(
      { providers: { local: [webllm] }, pin: model },
      {
        prep: 'off',
        availability: {
          device: { hasGPU: true, gpuMaxBuffer, memoryGB: 32, tabBudgetMB: 16384 },
          cachedModels: new Set([modelIdOrThrow(model)]),
          promptApi: false,
          transformersJs: false,
        },
      },
    );
    await mark('load-start');
    const out: string[] = [];
    for (const prompt of prompts) {
      const res = await router.model.doGenerate({
        prompt: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
        maxOutputTokens: maxTokens,
        temperature: 0,
      });
      await mark('gen-end');
      let text = '';
      for (const part of res.content) if (part.type === 'text') text += part.text;
      out.push(JSON.stringify({ usage: res.usage, text: text.slice(0, 200) }));
    }
    return out;
  },
};
