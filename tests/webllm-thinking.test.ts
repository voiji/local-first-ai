import { describe, expect, it } from 'bun:test';
import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4StreamPart } from '@ai-sdk/provider';
import catalog from '../src/adapters/webllm-catalog.json';
import {
  EMPTY_THINK_BLOCK,
  stripEmptyThinkFromContent,
  stripEmptyThinkFromStream,
  thinkingOffOptions,
  thinksByDefault,
  withoutThinking,
} from '../src/adapters/webllm-thinking';

const CALL: LanguageModelV4CallOptions = {
  prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
};

async function partsOf(parts: readonly LanguageModelV4StreamPart[]): Promise<LanguageModelV4StreamPart[]> {
  const source = new ReadableStream<LanguageModelV4StreamPart>({
    start(controller) {
      for (const p of parts) controller.enqueue(p);
      controller.close();
    },
  });
  const out: LanguageModelV4StreamPart[] = [];
  const reader = stripEmptyThinkFromStream(source).getReader();
  for (;;) {
    const next = await reader.read();
    if (next.done) break;
    out.push(next.value);
  }
  return out;
}

const FINISH: LanguageModelV4StreamPart = {
  type: 'finish',
  finishReason: { unified: 'stop', raw: 'stop' },
  usage: {
    inputTokens: { total: 1, noCache: undefined, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: 1, text: undefined, reasoning: undefined },
  },
};
const delta = (text: string): LanguageModelV4StreamPart => ({ type: 'text-delta', id: 't', delta: text });
const textOf = (parts: readonly LanguageModelV4StreamPart[]): string =>
  parts.map((p) => (p.type === 'text-delta' ? p.delta : '')).join('');

describe('which WebLLM models think by default', () => {
  it('knows the Qwen3 and Qwen3.5 builds, and no other family', () => {
    expect(thinksByDefault('Qwen3.5-2B-q4f16_1-MLC')).toBe(true);
    expect(thinksByDefault('Qwen3-4B-q4f16_1-MLC')).toBe(true);
    expect(thinksByDefault('Qwen2.5-1.5B-Instruct-q4f16_1-MLC')).toBe(false);
    expect(thinksByDefault('Phi-4-mini-instruct-q4f16_1-MLC')).toBe(false);
    expect(thinksByDefault('SmolLM2-360M-Instruct-q4f16_1-MLC')).toBe(false);
  });

  it('agrees with the catalog: the rows of family Qwen3.5 think, the others do not', () => {
    for (const row of catalog) {
      const suffix = row.id.slice('webllm/'.length);
      expect(thinksByDefault(suffix)).toBe(row.family === 'Qwen3.5');
    }
  });
});

describe('thinkingOffOptions', () => {
  it('asks MLC for no thinking, and keeps the other provider options', () => {
    const out = thinkingOffOptions({ ...CALL, providerOptions: { other: { a: 1 }, 'web-llm': { keep: true } } });
    expect(out?.providerOptions).toEqual({
      other: { a: 1 },
      'web-llm': { keep: true, extra_body: { enable_thinking: false } },
    });
    expect(out?.prompt).toBe(CALL.prompt);
  });

  it('adds the option when the caller gave no provider options', () => {
    expect(thinkingOffOptions(CALL)?.providerOptions).toEqual({
      'web-llm': { extra_body: { enable_thinking: false } },
    });
  });

  it('returns null when the caller gave an extra_body: the caller decides', () => {
    for (const extra of [{ enable_thinking: true }, { enable_thinking: false }, { enable_latency_breakdown: true }]) {
      expect(thinkingOffOptions({ ...CALL, providerOptions: { 'web-llm': { extra_body: extra } } })).toBeNull();
    }
  });
});

describe('stripEmptyThinkFromContent', () => {
  it('removes the empty block from the start of the first text part only', () => {
    const out = stripEmptyThinkFromContent([
      { type: 'text', text: `${EMPTY_THINK_BLOCK}Paris.` },
      { type: 'text', text: `${EMPTY_THINK_BLOCK}kept` },
    ]);
    expect(out).toEqual([
      { type: 'text', text: 'Paris.' },
      { type: 'text', text: `${EMPTY_THINK_BLOCK}kept` },
    ]);
  });

  it('leaves a text with no block, and a block that is not at the start', () => {
    const content = [{ type: 'text' as const, text: `Paris.${EMPTY_THINK_BLOCK}` }];
    expect(stripEmptyThinkFromContent(content)).toEqual(content);
    expect(stripEmptyThinkFromContent([{ type: 'text', text: 'Paris.' }])).toEqual([{ type: 'text', text: 'Paris.' }]);
  });

  it('leaves a block that holds thoughts: only the empty block is removed', () => {
    const content = [{ type: 'text' as const, text: '<think>\nhm\n</think>\n\nParis.' }];
    expect(stripEmptyThinkFromContent(content)).toEqual(content);
  });
});

describe('stripEmptyThinkFromStream', () => {
  it('removes the block when one delta holds it', async () => {
    const out = await partsOf([delta(`${EMPTY_THINK_BLOCK}Paris`), delta('.')]);
    expect(textOf(out)).toBe('Paris.');
  });

  it('removes the block when it arrives in pieces, token by token', async () => {
    const out = await partsOf([
      delta('<think>'),
      delta('\n\n'),
      delta('</think>'),
      delta('\n\n'),
      delta('Paris'),
      delta('.'),
    ]);
    expect(textOf(out)).toBe('Paris.');
    // No empty delta is sent for the pieces of the block.
    expect(out.every((p) => p.type !== 'text-delta' || p.delta.length > 0)).toBe(true);
  });

  it('removes the block when a delta holds its end and the first words', async () => {
    const out = await partsOf([delta('<think>\n\n</thi'), delta('nk>\n\nParis.')]);
    expect(textOf(out)).toBe('Paris.');
  });

  it('gives back what it held when the text turns out to be no empty block', async () => {
    const out = await partsOf([delta('<think>'), delta('\nLet me see'), delta('</think>ok')]);
    expect(textOf(out)).toBe('<think>\nLet me see</think>ok');
  });

  it('gives back a held start of the block when the text ends there', async () => {
    const end: LanguageModelV4StreamPart = { type: 'text-end', id: 't' };
    const out = await partsOf([{ type: 'text-start', id: 't' }, delta('<thi'), end]);
    expect(textOf(out)).toBe('<thi');
    expect(out.map((p) => p.type)).toEqual(['text-start', 'text-delta', 'text-end']);
  });

  it('passes a text with no block unchanged, part by part', async () => {
    const parts = [delta('Paris'), delta(' is'), delta(' it.')];
    expect(await partsOf(parts)).toEqual(parts);
  });

  it('gives back a held start when the stream finishes with no text-end', async () => {
    const out = await partsOf([delta('<think>'), FINISH]);
    expect(textOf(out)).toBe('<think>');
    expect(out.map((p) => p.type)).toEqual(['text-delta', 'finish']);
  });

  it('gives back a held start when the stream closes with no further part', async () => {
    expect(textOf(await partsOf([delta('<think>\n')]))).toBe('<think>\n');
  });

  it('keeps the text of each block in its block when a second block begins', async () => {
    const out = await partsOf([
      { type: 'text-delta', id: 'a', delta: '<th' },
      { type: 'text-delta', id: 'b', delta: 'hello' },
    ]);
    expect(out).toEqual([
      { type: 'text-delta', id: 'a', delta: '<th' },
      { type: 'text-delta', id: 'b', delta: 'hello' },
    ]);
  });

  it('looks at the start of the answer only: a later block stays', async () => {
    const out = await partsOf([delta('A'), delta(EMPTY_THINK_BLOCK), delta('B')]);
    expect(textOf(out)).toBe(`A${EMPTY_THINK_BLOCK}B`);
  });
});

describe('withoutThinking', () => {
  const provider = (): { model: LanguageModelV4; seen: LanguageModelV4CallOptions[] } => {
    const seen: LanguageModelV4CallOptions[] = [];
    const model: LanguageModelV4 = {
      specificationVersion: 'v4',
      provider: 'web-llm',
      modelId: 'Qwen3.5-2B-q4f16_1-MLC',
      supportedUrls: {},
      doGenerate: async (options) => {
        seen.push(options);
        return {
          content: [{ type: 'text', text: `${EMPTY_THINK_BLOCK}Paris.` }],
          finishReason: { unified: 'stop', raw: 'stop' },
          usage: {
            inputTokens: { total: 1, noCache: undefined, cacheRead: undefined, cacheWrite: undefined },
            outputTokens: { total: 1, text: undefined, reasoning: undefined },
          },
          warnings: [],
        };
      },
      doStream: async (options) => {
        seen.push(options);
        return {
          stream: new ReadableStream<LanguageModelV4StreamPart>({
            start(controller) {
              controller.enqueue(delta(EMPTY_THINK_BLOCK));
              controller.enqueue(delta('Paris.'));
              controller.close();
            },
          }),
        };
      },
    };
    return { model, seen };
  };
  const OFF = { 'web-llm': { extra_body: { enable_thinking: false } } };

  it('sends the option to the provider and answers with no block, for both calls', async () => {
    const { model, seen } = provider();
    const wrapped = withoutThinking(model);

    const generated = await wrapped.doGenerate(CALL);
    expect(generated.content).toEqual([{ type: 'text', text: 'Paris.' }]);

    const { stream } = await wrapped.doStream(CALL);
    const reader = stream.getReader();
    let text = '';
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      if (next.value.type === 'text-delta') text += next.value.delta;
    }
    expect(text).toBe('Paris.');
    expect(seen.map((o) => o.providerOptions)).toEqual([OFF, OFF]);
  });

  it('sends the options of a caller who gave an extra_body as written, and still removes the empty block', async () => {
    const { model, seen } = provider();
    const mine = { 'web-llm': { extra_body: { enable_thinking: false, enable_latency_breakdown: true } } };
    const generated = await withoutThinking(model).doGenerate({ ...CALL, providerOptions: mine });
    expect(seen[0]?.providerOptions).toBe(mine);
    expect(generated.content).toEqual([{ type: 'text', text: 'Paris.' }]);
  });

  it('keeps the identity of the model it wraps', () => {
    const { model } = provider();
    const wrapped = withoutThinking(model);
    expect([wrapped.provider, wrapped.modelId, wrapped.specificationVersion]).toEqual([
      'web-llm',
      'Qwen3.5-2B-q4f16_1-MLC',
      'v4',
    ]);
  });
});
