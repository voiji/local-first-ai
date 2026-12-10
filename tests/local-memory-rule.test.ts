import { describe, expect, it } from 'bun:test';
import { prebuiltAppConfig } from '@mlc-ai/web-llm';
import * as v from 'valibot';
import {
  archFromHfConfig,
  compareMemory,
  isFlagged,
  kvBytesPerCtxToken,
  MEMORY_TOLERANCE,
  type ModelArch,
  peakMemoryMB,
  transformersJsMemory,
  webllmMemory,
} from '../scripts/local-memory-rule';
import { CatalogJsonSchema } from '../src/adapters/catalog';
import transformersJsCatalogJson from '../src/adapters/transformers-js-catalog.json';
import webllmCatalogJson from '../src/adapters/webllm-catalog.json';

/**
 * The memory rule against its oracle: the catalog numbers that exist today.
 * The transformers.js rows were computed by hand with this rule from the byte
 * counts below (`docs/lanes/load-fallback.md`, section R1). The WebLLM rows
 * take three of their four numbers from the same rule and MLC's stated GPU
 * memory. So the rule, given the same inputs, must give those numbers exactly.
 *
 * The fourth WebLLM number, `sizeMB`, is the size of the weights repository as
 * a person read it (`docs/lanes/ladder-proposal.md`, section 1.3). The rule
 * states 85% of the GPU memory instead, which is far more for every row. The
 * catalog check prints that difference. `peakMemoryMB` still follows the
 * rule's own size, so it errs on the high side.
 */

const transformersJsRows = v.parse(CatalogJsonSchema, transformersJsCatalogJson);
const webllmRows = v.parse(CatalogJsonSchema, webllmCatalogJson);

/** Qwen3.5 is a hybrid: every fourth layer is a full-attention layer, as `layer_types` of its `config.json` says. */
const hybridLayers = (n: number): string[] =>
  Array.from({ length: n }, (_, i) => (i % 4 === 3 ? 'full_attention' : 'linear_attention'));
const QWEN35_SMALL = {
  num_hidden_layers: 24,
  num_attention_heads: 8,
  num_key_value_heads: 2,
  head_dim: 256,
  layer_types: hybridLayers(24),
};
const QWEN35_LARGE = {
  num_hidden_layers: 32,
  num_attention_heads: 16,
  num_key_value_heads: 4,
  head_dim: 256,
  layer_types: hybridLayers(32),
};

/**
 * The fields of each model's `config.json` that the rule reads, as Hugging Face
 * publishes them. The Qwen3.5 models state them under `text_config`. Three
 * models are in no catalog today and stay here as examples of the rule.
 */
const HF_CONFIGS: Readonly<
  Record<string, Record<string, number> | { text_config: Record<string, number | string[]> }>
> = {
  'SmolLM2-360M': { hidden_size: 960, num_hidden_layers: 32, num_attention_heads: 15, num_key_value_heads: 5 },
  'Llama-3.2-1B': { hidden_size: 2048, num_hidden_layers: 16, num_attention_heads: 32, num_key_value_heads: 8 },
  'Qwen2.5-1.5B': { hidden_size: 1536, num_hidden_layers: 28, num_attention_heads: 12, num_key_value_heads: 2 },
  'Phi-4-mini': { hidden_size: 3072, num_hidden_layers: 32, num_attention_heads: 24, num_key_value_heads: 8 },
  'Qwen2.5-7B': { hidden_size: 3584, num_hidden_layers: 28, num_attention_heads: 28, num_key_value_heads: 4 },
  'Qwen3.5-0.8B': { text_config: { ...QWEN35_SMALL, hidden_size: 1024 } },
  'Qwen3.5-2B': { text_config: { ...QWEN35_SMALL, hidden_size: 2048 } },
  'Qwen3.5-4B': { text_config: { ...QWEN35_LARGE, hidden_size: 2560 } },
  'Qwen3.5-9B': { text_config: { ...QWEN35_LARGE, hidden_size: 4096 } },
};

/** The size of each WebLLM weights repository in MB, read on 2026-12-04. */
const WEBLLM_DOWNLOAD_MB: Readonly<Record<string, number>> = {
  'SmolLM2-360M': 198,
  'Qwen3.5-0.8B': 427,
  'Qwen3.5-2B': 1032,
  'Qwen3.5-4B': 2280,
  'Phi-4-mini': 2079,
  'Qwen3.5-9B': 4827,
};

function archOf(model: string): ModelArch {
  const arch = archFromHfConfig(HF_CONFIGS[model]);
  if (arch === null) throw new Error(`no configuration fixture for ${model}`);
  return arch;
}

function modelOf(id: string): string {
  const model = Object.keys(HF_CONFIGS).find((name) => id.includes(name));
  if (model === undefined) throw new Error(`no configuration fixture matches ${id}`);
  return model;
}

/** Bytes of the two builds each transformers.js row names (webgpu, wasm), measured on 2026-12-04. */
const BUILD_BYTES: Readonly<Record<string, readonly number[]>> = {
  'SmolLM2-360M': [386_495_938, 363_115_262],
  'Llama-3.2-1B': [1_089_755_422],
  'Qwen2.5-1.5B': [1_578_954_395, 1_578_954_293],
};

describe('archFromHfConfig', () => {
  it('reads the layer count, and derives the head dimension when the configuration has none', () => {
    expect(archOf('SmolLM2-360M')).toEqual({ numHiddenLayers: 32, numKeyValueHeads: 5, headDim: 64 });
    expect(archOf('Qwen2.5-1.5B')).toEqual({ numHiddenLayers: 28, numKeyValueHeads: 2, headDim: 128 });
  });

  it('uses every attention head when the configuration shares none', () => {
    expect(archFromHfConfig({ hidden_size: 768, num_hidden_layers: 12, num_attention_heads: 12 })).toEqual({
      numHiddenLayers: 12,
      numKeyValueHeads: 12,
      headDim: 64,
    });
  });

  it('keeps a stated head dimension, and floors a derived one', () => {
    const base = { hidden_size: 1000, num_hidden_layers: 2, num_attention_heads: 3 };
    expect(archFromHfConfig(base)?.headDim).toBe(333);
    expect(archFromHfConfig({ ...base, head_dim: 256 })?.headDim).toBe(256);
  });

  it('reads a nested text_config when the top level states no architecture', () => {
    // The shape of `Qwen/Qwen3.5-2B`: a text model and a vision encoder, each with its own block.
    const qwen35 = {
      model_type: 'qwen3_5',
      text_config: {
        model_type: 'qwen3_5_text',
        hidden_size: 2048,
        num_hidden_layers: 24,
        num_attention_heads: 8,
        num_key_value_heads: 2,
        head_dim: 256,
      },
      vision_config: { hidden_size: 1024, num_hidden_layers: 12, num_attention_heads: 16 },
    };
    const arch = archFromHfConfig(qwen35);
    expect(arch).toEqual({ numHiddenLayers: 24, numKeyValueHeads: 2, headDim: 256 });
    if (arch === null) throw new Error('no architecture');
    expect(kvBytesPerCtxToken(arch)).toBe(49152);
  });

  it('prefers the top level over a nested text_config, and never reads the vision block', () => {
    const top = { hidden_size: 768, num_hidden_layers: 12, num_attention_heads: 12 };
    const nested = { hidden_size: 2048, num_hidden_layers: 24, num_attention_heads: 8 };
    expect(archFromHfConfig({ ...top, text_config: nested })?.numHiddenLayers).toBe(12);
    expect(archFromHfConfig({ vision_config: nested })).toBeNull();
    expect(archFromHfConfig({ text_config: { hidden_size: 2048 } })).toBeNull();
    expect(archFromHfConfig({ text_config: 'x' })).toBeNull();
    expect(archFromHfConfig({ text_config: { text_config: nested } })).toBeNull();
  });

  it('gives null for anything that is not a model configuration', () => {
    for (const raw of [
      null,
      undefined,
      'x',
      7,
      [],
      {},
      { hidden_size: 960 },
      { ...HF_CONFIGS['Phi-4-mini'], num_hidden_layers: '32' },
    ]) {
      expect(archFromHfConfig(raw)).toBeNull();
    }
  });
});

describe('kvBytesPerCtxToken', () => {
  it('is a key and a value per layer, shared head and head dimension, in two bytes each', () => {
    expect(kvBytesPerCtxToken({ numHiddenLayers: 1, numKeyValueHeads: 1, headDim: 1 })).toBe(4);
    expect(kvBytesPerCtxToken({ numHiddenLayers: 3, numKeyValueHeads: 5, headDim: 7 })).toBe(420);
  });

  it('gives the catalog number for each model', () => {
    expect(kvBytesPerCtxToken(archOf('SmolLM2-360M'))).toBe(40960);
    expect(kvBytesPerCtxToken(archOf('Llama-3.2-1B'))).toBe(32768);
    expect(kvBytesPerCtxToken(archOf('Qwen2.5-1.5B'))).toBe(28672);
    expect(kvBytesPerCtxToken(archOf('Phi-4-mini'))).toBe(131072);
    expect(kvBytesPerCtxToken(archOf('Qwen2.5-7B'))).toBe(57344);
  });
});

describe('peakMemoryMB', () => {
  it('adds the weights, 1.8 times the weights, the cache at 4096 tokens, and 200 MB', () => {
    // 369 + round(664.2) + 40960 * 4096 / 1048576 + 200
    expect(peakMemoryMB(369, 40960)).toBe(369 + 664 + 160 + 200);
    expect(peakMemoryMB(0, 0)).toBe(200);
    // The cache term alone: 256 bytes per token is exactly 1 MB at 4096 tokens.
    expect(peakMemoryMB(0, 256)).toBe(201);
    // The activation term alone rounds to the nearest MB.
    expect(peakMemoryMB(1, 0)).toBe(1 + 2 + 200);
    expect(peakMemoryMB(3, 0)).toBe(3 + 5 + 200);
  });
});

describe('transformersJsMemory reproduces the catalog', () => {
  it('the three numbers the owner named: vramMB and peakMemoryMB', () => {
    const got = (model: string) => {
      const m = transformersJsMemory(BUILD_BYTES[model] ?? [], archOf(model));
      return m === null ? null : [m.vramMB, m.peakMemoryMB];
    };
    expect(got('SmolLM2-360M')).toEqual([406, 1393]);
    expect(got('Llama-3.2-1B')).toEqual([1143, 3237]);
    expect(got('Qwen2.5-1.5B')).toEqual([1657, 4529]);
  });

  it('every transformers.js row of the catalog, all four fields, exactly', () => {
    expect(transformersJsRows.length).toBe(2);
    for (const row of transformersJsRows) {
      const model = modelOf(row.id);
      const rule = transformersJsMemory(BUILD_BYTES[model] ?? [], archOf(model));
      const catalog = [row.sizeMB, row.vramMB, row.peakMemoryMB, row.kvBytesPerCtxToken];
      expect([row.id, rule?.sizeMB, rule?.vramMB, rule?.peakMemoryMB, rule?.kvBytesPerCtxToken]).toStrictEqual([
        row.id,
        ...catalog,
      ]);
      expect(catalog.every((n) => typeof n === 'number')).toBe(true);
    }
  });

  it('describes the larger build, whatever the order of the two', () => {
    const arch = archOf('SmolLM2-360M');
    const larger = transformersJsMemory([386_495_938], arch);
    expect(transformersJsMemory([386_495_938, 363_115_262], arch)).toEqual(larger);
    expect(transformersJsMemory([363_115_262, 386_495_938], arch)).toEqual(larger);
    // The smaller build alone gives smaller numbers, so the choice is visible.
    expect(transformersJsMemory([363_115_262], arch)?.sizeMB).toBe(346);
    expect(larger?.sizeMB).toBe(369);
  });

  it('gives null when no build size is known', () => {
    expect(transformersJsMemory([], archOf('SmolLM2-360M'))).toBeNull();
  });
});

describe('webllmMemory reproduces the catalog', () => {
  const vramOf = (id: string): number => {
    const record = prebuiltAppConfig.model_list.find((r) => `webllm/${r.model_id}` === id);
    if (record?.vram_required_MB === undefined) throw new Error(`MLC states no vram_required_MB for ${id}`);
    return record.vram_required_MB;
  };

  it('every extrapolated WebLLM row: GPU memory, peak memory and cache bytes follow the rule exactly', () => {
    expect(webllmRows.length).toBe(6);
    for (const row of webllmRows.filter((r) => r.peakMemoryConfidence === 'extrapolated')) {
      const rule = webllmMemory(vramOf(row.id), archOf(modelOf(row.id)));
      expect([row.id, rule.vramMB, rule.peakMemoryMB, rule.kvBytesPerCtxToken]).toStrictEqual([
        row.id,
        row.vramMB,
        row.peakMemoryMB,
        row.kvBytesPerCtxToken,
      ]);
      expect(typeof row.peakMemoryMB).toBe('number');
    }
  });

  it('the two measured WebLLM rows keep the rule for GPU memory and cache bytes', () => {
    const measured = webllmRows.filter((r) => r.peakMemoryConfidence !== 'extrapolated');
    expect(measured.map((r) => [r.id, r.peakMemoryConfidence])).toEqual([
      ['webllm/Qwen3.5-0.8B-q4f16_1-MLC', 'measured'],
      ['webllm/Qwen3.5-2B-q4f16_1-MLC', 'measured'],
    ]);
    for (const row of measured) {
      const rule = webllmMemory(vramOf(row.id), archOf(modelOf(row.id)));
      expect([rule.vramMB, rule.kvBytesPerCtxToken]).toStrictEqual([row.vramMB, row.kvBytesPerCtxToken]);
    }
  });

  it('the measured peak, load spike included, is below the rule for 0.8B and above the rule for 2B', () => {
    // The rule has no term for the load spike. The highest sample of the 2B
    // load (5935 MB) is above the rule, so the rule does not cover that spike
    // for 2B. The 0.8B spike stays under its prompt phase.
    const measured = webllmRows.filter((r) => r.peakMemoryConfidence === 'measured');
    expect(
      measured.map((row) => {
        const rule = webllmMemory(vramOf(row.id), archOf(modelOf(row.id))).peakMemoryMB ?? Number.NaN;
        return [modelOf(row.id), row.peakMemoryMB, rule, (row.peakMemoryMB ?? Number.NaN) < rule ? 'below' : 'above'];
      }),
    ).toEqual([
      ['Qwen3.5-0.8B', 2884, 4126, 'below'],
      ['Qwen3.5-2B', 5935, 5593, 'above'],
    ]);
  });

  it('the peak memory of each WebLLM row: the rule, and measured in Chrome for Qwen3.5-0.8B (2884) and Qwen3.5-2B (5935, the load spike)', () => {
    expect(webllmRows.map((row) => [modelOf(row.id), row.vramMB, row.peakMemoryMB, row.kvBytesPerCtxToken])).toEqual([
      ['SmolLM2-360M', 376, 1256, 40960],
      ['Qwen3.5-0.8B', 1629, 2884, 12288],
      ['Qwen3.5-2B', 2245, 5935, 12288],
      ['Qwen3.5-4B', 3868, 9534, 32768],
      ['Phi-4-mini', 3438, 8894, 131072],
      ['Qwen3.5-9B', 6433, 15638, 32768],
    ]);
  });

  it('sizeMB of each WebLLM row is the size of its repository, which is below the size the rule states', () => {
    for (const row of webllmRows) {
      const model = modelOf(row.id);
      const rule = webllmMemory(vramOf(row.id), null);
      expect({ id: row.id, sizeMB: row.sizeMB }).toEqual({ id: row.id, sizeMB: WEBLLM_DOWNLOAD_MB[model] });
      expect({ id: row.id, belowTheRule: (row.sizeMB ?? Number.NaN) < rule.sizeMB }).toEqual({
        id: row.id,
        belowTheRule: true,
      });
    }
  });

  it('the download size is 85% of the stated GPU memory, and the GPU memory is rounded', () => {
    expect(webllmMemory(1000, null)).toStrictEqual({ sizeMB: 850, vramMB: 1000 });
    expect(webllmMemory(376.06, null)).toStrictEqual({ sizeMB: 320, vramMB: 376 });
    expect(webllmMemory(879.5, null)).toStrictEqual({ sizeMB: 748, vramMB: 880 });
  });
});

describe('compareMemory', () => {
  const expected = { sizeMB: 1000, vramMB: 1100, peakMemoryMB: 3000, kvBytesPerCtxToken: 32768 };

  it('agrees with a catalog that states the rule exactly', () => {
    const rows = compareMemory(expected, expected);
    expect(rows.map((r) => r.field)).toEqual(['sizeMB', 'vramMB', 'peakMemoryMB', 'kvBytesPerCtxToken']);
    expect(rows.map((r) => r.verdict)).toEqual(['ok', 'ok', 'ok', 'ok']);
    expect(rows.some(isFlagged)).toBe(false);
  });

  it('flags a field beyond the tolerance and passes one at the tolerance', () => {
    expect(MEMORY_TOLERANCE).toBe(0.02);
    const at = compareMemory({ ...expected, sizeMB: 1020 }, expected);
    expect(at[0]).toEqual({ field: 'sizeMB', catalog: 1020, expected: 1000, verdict: 'ok' });
    const over = compareMemory({ ...expected, sizeMB: 1021 }, expected);
    expect(over[0]).toEqual({ field: 'sizeMB', catalog: 1021, expected: 1000, verdict: 'differs' });
    expect(isFlagged(over[0] ?? at[0] ?? { field: 'sizeMB', catalog: 0, expected: 0, verdict: 'ok' })).toBe(true);
    const under = compareMemory({ ...expected, peakMemoryMB: 2939 }, expected);
    expect(under[2]?.verdict).toBe('differs');
    expect(compareMemory({ ...expected, peakMemoryMB: 2940 }, expected)[2]?.verdict).toBe('ok');
  });

  it('takes the tolerance it is given', () => {
    expect(compareMemory({ ...expected, sizeMB: 1001 }, expected, 0)[0]?.verdict).toBe('differs');
    expect(compareMemory({ ...expected, sizeMB: 1500 }, expected, 0.5)[0]?.verdict).toBe('ok');
  });

  it('flags a field the rule expects and the catalog lacks', () => {
    const rows = compareMemory({ sizeMB: 1000, vramMB: 1100 }, expected);
    expect(rows.map((r) => r.verdict)).toEqual(['ok', 'ok', 'missing', 'missing']);
    expect(rows.filter(isFlagged).map((r) => r.field)).toEqual(['peakMemoryMB', 'kvBytesPerCtxToken']);
  });

  it('does not flag a field the rule could not compute, and says it was not checked', () => {
    const rows = compareMemory(expected, { sizeMB: 1000, vramMB: 1100 });
    expect(rows.map((r) => r.verdict)).toEqual(['ok', 'ok', 'not-checked', 'not-checked']);
    expect(rows.some(isFlagged)).toBe(false);
  });

  it('leaves out a field that neither side has', () => {
    expect(compareMemory({ sizeMB: 1000, vramMB: 1100 }, { sizeMB: 1000, vramMB: 1100 }).map((r) => r.field)).toEqual([
      'sizeMB',
      'vramMB',
    ]);
  });

  it('compares a small expected value on a scale of at least 1', () => {
    expect(compareMemory({ sizeMB: 0, vramMB: 0 }, { sizeMB: 0, vramMB: 0 }).map((r) => r.verdict)).toEqual([
      'ok',
      'ok',
    ]);
    expect(compareMemory({ sizeMB: 1, vramMB: 0 }, { sizeMB: 0, vramMB: 0 })[0]?.verdict).toBe('differs');
  });
});
