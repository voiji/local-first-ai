import { describe, expect, it } from 'bun:test';
import * as fc from 'fast-check';
import { type ModelId, modelId } from '../src/types/branded';

describe('modelId smart constructor', () => {
  it('accepts canonical provider/model id', () => {
    const r = modelId('anthropic/claude-sonnet-5-5');
    expect(r.isOk()).toBe(true);
    if (r.isOk()) {
      const id: ModelId = r.value;
      expect(id).toBe('anthropic/claude-sonnet-5-5' as ModelId);
    }
  });

  it("accepts ids with '.' and '_' in the model part", () => {
    expect(modelId('openai/gpt-6.2-sol').isOk()).toBe(true);
    expect(modelId('webllm/Llama-3_2-1B').isOk()).toBe(true);
  });

  it("accepts ids with ':' tier suffix (OpenRouter :free / :nitro / :beta variants)", () => {
    expect(modelId('openrouter/meta-llama/llama-3.3-70b-instruct:free').isOk()).toBe(true);
    expect(modelId('openrouter/deepseek/deepseek-chat-v3-0324:free').isOk()).toBe(true);
    expect(modelId('openrouter/nvidia/llama-3.1-nemotron-70b-instruct:free').isOk()).toBe(true);
  });

  it('rejects ids with no slash', () => {
    expect(modelId('claude-haiku').isErr()).toBe(true);
  });

  it('rejects ids with empty provider or model', () => {
    expect(modelId('/foo').isErr()).toBe(true);
    expect(modelId('foo/').isErr()).toBe(true);
  });

  it('rejects ids with uppercase in the provider part', () => {
    expect(modelId('Anthropic/claude').isErr()).toBe(true);
  });

  it('rejects ids with whitespace', () => {
    expect(modelId('anthropic /claude').isErr()).toBe(true);
    expect(modelId('anthropic/ claude').isErr()).toBe(true);
  });

  it('property: any well-formed id round-trips', () => {
    fc.assert(
      fc.property(
        fc.stringMatching(/^[a-z0-9-]{1,16}$/),
        fc.stringMatching(/^[a-zA-Z0-9._-]{1,32}$/),
        (provider, model) => {
          const raw = `${provider}/${model}`;
          const r = modelId(raw);
          if (!r.isOk()) return false;
          // ModelId extends string, so direct compare works without cast.
          return r.value === raw;
        },
      ),
      { numRuns: 200 },
    );
  });
});
