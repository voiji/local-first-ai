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

  test("transformers-js Qwen3-0.6B lands as 'unknown' (no public benchmark covers it)", () => {
    // Qwen/Qwen3-0.6B isn't on HF Open LLM Leaderboard v2 and AA's
    // coverage floor sits above sub-1B models. The catalog entry exists
    // (reachable via pin, overrideable via Config.quality) but quality
    // is 0 — the library doesn't pretend to rate it.
    const entry = transformersJsAdapter.catalog.find((e) => e.id === 'transformers-js/onnx-community/Qwen3-0.6B-ONNX');
    if (!entry) throw new Error('transformers-js catalog missing Qwen3-0.6B entry');
    expect(entry.quality).toBe(0);
    expect(entry.qualitySource).toBe('unknown');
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
