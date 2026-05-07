import { describe, expect, test } from 'bun:test';
import { transformersJsAdapter } from '../src/adapters/transformers-js';
import { webllmAdapter } from '../src/adapters/webllm';
import { qualityFor } from '../src/registry/quality';

describe('local adapter catalog quality is derived from qualityFor()', () => {
  test('webllm quantized entry quality <= base model quality (q4 penalty applied)', () => {
    const base = qualityFor('meta-llama/Llama-3.2-1B-Instruct');
    const entry = webllmAdapter.catalog.find((e) => e.id === 'webllm/Llama-3.2-1B-Instruct-q4f16_1-MLC');
    if (base === null) throw new Error('benchmarks.json missing meta-llama/Llama-3.2-1B-Instruct');
    if (!entry) throw new Error('webllm catalog missing 1B entry');
    expect(entry.quality).toBeLessThanOrEqual(base);
    expect(entry.quality).toBeGreaterThan(0);
  });

  test('transformers-js Llama-3.2-1B quality matches base (no quant penalty)', () => {
    const base = qualityFor('meta-llama/Llama-3.2-1B-Instruct');
    const entry = transformersJsAdapter.catalog.find(
      (e) => e.id === 'transformers-js/onnx-community/Llama-3.2-1B-Instruct',
    );
    if (base === null) throw new Error('benchmarks.json missing base');
    if (!entry) throw new Error('transformers-js catalog missing 1B entry');
    expect(entry.quality).toBe(base);
  });
});
