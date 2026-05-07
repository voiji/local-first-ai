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

  test('transformers-js Llama-3.2-1B quality reflects ONNX int8 penalty', () => {
    const base = qualityFor('meta-llama/Llama-3.2-1B-Instruct');
    const entry = transformersJsAdapter.catalog.find(
      (e) => e.id === 'transformers-js/onnx-community/Llama-3.2-1B-Instruct',
    );
    if (base === null) throw new Error('benchmarks.json missing base');
    if (!entry) throw new Error('transformers-js catalog missing 1B entry');
    expect(entry.quality).toBeLessThan(base);
    expect(entry.quality).toBeGreaterThan(base * 0.9);
  });

  test('webllm and transformers-js entries for same base both get a quant penalty', () => {
    const webllm = webllmAdapter.catalog.find((e) => e.id === 'webllm/Qwen2.5-1.5B-Instruct-q4f16_1-MLC');
    const tjs = transformersJsAdapter.catalog.find(
      (e) => e.id === 'transformers-js/onnx-community/Qwen2.5-1.5B-Instruct',
    );
    const base = qualityFor('Qwen/Qwen2.5-1.5B-Instruct');
    if (!webllm || !tjs || base === null) throw new Error('catalog or benchmarks missing entries');
    expect(webllm.quality).toBeLessThan(base);
    expect(tjs.quality).toBeLessThan(base);
    // webllm's q4 is heavier quantization than transformers-js's int8/fp16
    expect(webllm.quality).toBeLessThan(tjs.quality);
  });

  test('Qwen2.5-1.5B outranks Llama-3.2-1B in same-VRAM-class routing', () => {
    const qwen = webllmAdapter.catalog.find((e) => e.id === 'webllm/Qwen2.5-1.5B-Instruct-q4f16_1-MLC');
    const llama = webllmAdapter.catalog.find((e) => e.id === 'webllm/Llama-3.2-1B-Instruct-q4f16_1-MLC');
    if (!qwen || !llama) throw new Error('webllm catalog missing 1B-class entries');
    expect(qwen.quality).toBeGreaterThan(llama.quality);
    if (qwen.vramMB === null || llama.vramMB === null) throw new Error('expected vramMB set');
    expect(qwen.vramMB).toBeLessThan(2 * 1024);
  });
});
