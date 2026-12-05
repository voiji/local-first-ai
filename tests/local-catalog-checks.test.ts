import { describe, expect, it } from 'bun:test';
import { join } from 'node:path';
import { prebuiltAppConfig } from '@mlc-ai/web-llm';
import * as v from 'valibot';
import {
  ALLOW_UNCHECKED_FLAG,
  archOutcomeOf,
  buildsTheCatalogLacks,
  configFetchOutcomeOf,
  countRows,
  DTYPE_FILE_SUFFIX,
  dtypeBuildIn,
  dtypeBuildsOf,
  dtypeFilePath,
  engineNameOf,
  type HfTreeEntry,
  isGeneralTextBuild,
  isOfFamily,
  mlcQuantizationOf,
  type RowResult,
  rowsOutsideTheirFamily,
  rowsWithoutFamily,
  runVerdictOf,
  TRANSFORMERS_JS_ID_PREFIX,
  WEBLLM_ID_PREFIX,
  webllmIdsNotPrebuilt,
} from '../scripts/local-catalog-checks';
import { archFromHfConfig, transformersJsMemory } from '../scripts/local-memory-rule';
import { CatalogJsonSchema } from '../src/adapters/catalog';
import transformersJsCatalogJson from '../src/adapters/transformers-js-catalog.json';
import webllmCatalogJson from '../src/adapters/webllm-catalog.json';

/**
 * The pure parts of `scripts/verify-local-catalogs.ts`. The script fetches,
 * and these functions judge what it fetched, so every test here hands them
 * the fetched data as an argument. The only real upstream data is MLC's
 * prebuilt list, which is a constant of the installed package.
 */

const webllmRows = v.parse(CatalogJsonSchema, webllmCatalogJson);
const transformersJsRows = v.parse(CatalogJsonSchema, transformersJsCatalogJson);
const REPO_ROOT = join(import.meta.dir, '..');

describe('engineNameOf', () => {
  it('strips the engine prefix, and gives null for another engine or an empty name', () => {
    expect(engineNameOf('webllm/Some-Model-q4f16_1-MLC', WEBLLM_ID_PREFIX)).toBe('Some-Model-q4f16_1-MLC');
    expect(engineNameOf('transformers-js/onnx-community/X', TRANSFORMERS_JS_ID_PREFIX)).toBe('onnx-community/X');
    expect(engineNameOf('transformers-js/onnx-community/X', WEBLLM_ID_PREFIX)).toBeNull();
    expect(engineNameOf('webllm/', WEBLLM_ID_PREFIX)).toBeNull();
    expect(engineNameOf('xwebllm/a', WEBLLM_ID_PREFIX)).toBeNull();
  });
});

describe('each WebLLM id exists in the prebuilt list', () => {
  it('every WebLLM row of the catalog is a record of the installed MLC list', () => {
    expect(webllmRows.length).toBeGreaterThan(0);
    expect(prebuiltAppConfig.model_list.length).toBeGreaterThan(0);
    expect(webllmIdsNotPrebuilt(webllmRows, prebuiltAppConfig.model_list)).toEqual([]);
  });

  it('names a row whose id the list does not hold', () => {
    const prebuilt = [{ model_id: 'A-q4f16_1-MLC' }, { model_id: 'B-q4f16_1-MLC' }];
    const rows = [{ id: 'webllm/A-q4f16_1-MLC' }, { id: 'webllm/Gone-q4f16_1-MLC' }, { id: 'webllm/B-q4f16_1-MLC' }];
    expect(webllmIdsNotPrebuilt(rows, prebuilt)).toEqual(['webllm/Gone-q4f16_1-MLC']);
  });

  it('matches the whole id, not a part of it', () => {
    const prebuilt = [{ model_id: 'A-q4f16_1-MLC-1k' }];
    expect(webllmIdsNotPrebuilt([{ id: 'webllm/A-q4f16_1-MLC' }], prebuilt)).toEqual(['webllm/A-q4f16_1-MLC']);
  });

  it('every row is missing from an empty list, and rows of another engine are not judged', () => {
    expect(webllmIdsNotPrebuilt(webllmRows, [])).toEqual(webllmRows.map((r) => r.id));
    expect(webllmIdsNotPrebuilt(transformersJsRows, [])).toEqual([]);
  });
});

describe('mlcQuantizationOf', () => {
  it('reads the quantization tag, also before a context suffix', () => {
    expect(mlcQuantizationOf('Llama-3.2-1B-Instruct-q4f16_1-MLC')).toBe('q4f16_1');
    expect(mlcQuantizationOf('Llama-3.2-1B-Instruct-q4f32_1-MLC')).toBe('q4f32_1');
    expect(mlcQuantizationOf('Llama-3.2-1B-Instruct-q0f16-MLC')).toBe('q0f16');
    expect(mlcQuantizationOf('Phi-3.5-mini-instruct-q4f16_1-MLC-1k')).toBe('q4f16_1');
    expect(mlcQuantizationOf('webllm/Qwen2.5-7B-Instruct-q4f16_1-MLC')).toBe('q4f16_1');
  });

  it('gives null for an id with no tag', () => {
    expect(mlcQuantizationOf('Llama-3.2-1B-Instruct')).toBeNull();
    expect(mlcQuantizationOf('q4f16_1')).toBeNull();
  });
});

describe('isGeneralTextBuild', () => {
  it('keeps instruct builds and leaves out vision, code, math and embedding builds', () => {
    expect(isGeneralTextBuild('Qwen2.5-1.5B-Instruct-q4f16_1-MLC')).toBe(true);
    expect(isGeneralTextBuild('onnx-community/Qwen2.5-1.5B-Instruct')).toBe(true);
    expect(isGeneralTextBuild('Qwen2.5-Coder-1.5B-Instruct-q4f16_1-MLC')).toBe(false);
    expect(isGeneralTextBuild('Qwen2-Math-1.5B-Instruct-q4f16_1-MLC')).toBe(false);
    expect(isGeneralTextBuild('Phi-3.5-vision-instruct-q4f16_1-MLC')).toBe(false);
    expect(isGeneralTextBuild('onnx-community/Qwen2-VL-2B-Instruct')).toBe(false);
    expect(isGeneralTextBuild('onnx-community/Phi-4-multimodal-instruct')).toBe(false);
    expect(isGeneralTextBuild('snowflake-arctic-embed-m-q0f32-MLC-b4')).toBe(false);
  });

  it('judges the name of the build, not the name of its owner', () => {
    expect(isGeneralTextBuild('vision-lab/Qwen2.5-1.5B-Instruct')).toBe(true);
  });
});

describe('each family prints the prebuilt builds that the ladder lacks', () => {
  const rows = [
    { id: 'webllm/Qwen2.5-1.5B-Instruct-q4f16_1-MLC', family: 'Qwen2.5' },
    { id: 'webllm/SmolLM2-360M-Instruct-q4f16_1-MLC', family: 'SmolLM2' },
    { id: 'webllm/Qwen2.5-7B-Instruct-q4f16_1-MLC', family: 'Qwen2.5' },
    { id: 'transformers-js/onnx-community/Qwen2.5-1.5B-Instruct', family: 'Qwen2.5' },
  ];
  const prebuilt = [
    'Qwen2.5-0.5B-Instruct-q4f16_1-MLC',
    'Qwen2.5-1.5B-Instruct-q4f16_1-MLC',
    'Qwen2-1.5B-Instruct-q4f16_1-MLC',
    'SmolLM2-1.7B-Instruct-q4f16_1-MLC',
    'Qwen2.5-3B-Instruct-q4f16_1-MLC',
    'Qwen2.5-7B-Instruct-q4f16_1-MLC',
    'Llama-3.2-3B-Instruct-q4f16_1-MLC',
    'SmolLM2-360M-Instruct-q4f16_1-MLC',
  ];

  it('lists, per family, the builds upstream has and the catalog does not', () => {
    expect(buildsTheCatalogLacks(rows, WEBLLM_ID_PREFIX, prebuilt)).toEqual([
      {
        family: 'Qwen2.5',
        held: ['Qwen2.5-1.5B-Instruct-q4f16_1-MLC', 'Qwen2.5-7B-Instruct-q4f16_1-MLC'],
        lacks: ['Qwen2.5-0.5B-Instruct-q4f16_1-MLC', 'Qwen2.5-3B-Instruct-q4f16_1-MLC'],
      },
      {
        family: 'SmolLM2',
        held: ['SmolLM2-360M-Instruct-q4f16_1-MLC'],
        lacks: ['SmolLM2-1.7B-Instruct-q4f16_1-MLC'],
      },
    ]);
  });

  it('a family the catalog does not name gets no report, and another engine has its own rows', () => {
    const families = buildsTheCatalogLacks(rows, WEBLLM_ID_PREFIX, prebuilt).map((r) => r.family);
    expect(families).not.toContain('Llama-3.2');
    expect(buildsTheCatalogLacks(rows, TRANSFORMERS_JS_ID_PREFIX, ['onnx-community/Qwen2.5-0.5B-Instruct'])).toEqual([
      {
        family: 'Qwen2.5',
        held: ['onnx-community/Qwen2.5-1.5B-Instruct'],
        lacks: ['onnx-community/Qwen2.5-0.5B-Instruct'],
      },
    ]);
  });

  it('a family with nothing more upstream reports an empty list, not silence', () => {
    expect(
      buildsTheCatalogLacks(
        [{ id: 'webllm/Phi-4-mini-instruct-q4f16_1-MLC', family: 'Phi-4' }],
        WEBLLM_ID_PREFIX,
        prebuilt,
      ),
    ).toEqual([{ family: 'Phi-4', held: ['Phi-4-mini-instruct-q4f16_1-MLC'], lacks: [] }]);
  });

  it('a build held by a row with no family is still held', () => {
    const mixed = [
      { id: 'webllm/Qwen2.5-1.5B-Instruct-q4f16_1-MLC', family: 'Qwen2.5' },
      { id: 'webllm/Qwen2.5-3B-Instruct-q4f16_1-MLC' },
    ];
    expect(buildsTheCatalogLacks(mixed, WEBLLM_ID_PREFIX, prebuilt)[0]?.lacks).toEqual([
      'Qwen2.5-0.5B-Instruct-q4f16_1-MLC',
      'Qwen2.5-7B-Instruct-q4f16_1-MLC',
    ]);
    expect(rowsWithoutFamily(mixed, WEBLLM_ID_PREFIX)).toEqual(['webllm/Qwen2.5-3B-Instruct-q4f16_1-MLC']);
    expect(rowsWithoutFamily(mixed, TRANSFORMERS_JS_ID_PREFIX)).toEqual([]);
  });

  it('a family matches a whole name segment, in any letter case', () => {
    expect(isOfFamily('Qwen2.5-0.5B-Instruct', 'Qwen2.5')).toBe(true);
    expect(isOfFamily('qwen2.5-0.5b-instruct', 'Qwen2.5')).toBe(true);
    expect(isOfFamily('onnx-community/Qwen2.5-0.5B-Instruct', 'Qwen2.5')).toBe(true);
    expect(isOfFamily('Qwen2.5-0.5B-Instruct', 'Qwen2')).toBe(false);
    expect(isOfFamily('Qwen2.5', 'Qwen2.5')).toBe(false);
    expect(isOfFamily('Phi-4-mini-instruct', 'Phi-4')).toBe(true);
    expect(isOfFamily('Phi-3.5-mini-instruct', 'Phi-4')).toBe(false);
  });

  it('names a row whose own name is outside the family it states', () => {
    const wrong = [
      { id: 'webllm/Qwen2.5-1.5B-Instruct-q4f16_1-MLC', family: 'Qwen3' },
      { id: 'webllm/SmolLM2-360M-Instruct-q4f16_1-MLC', family: 'SmolLM2' },
      { id: 'webllm/No-Family-q4f16_1-MLC' },
    ];
    expect(rowsOutsideTheirFamily(wrong, WEBLLM_ID_PREFIX)).toEqual(['webllm/Qwen2.5-1.5B-Instruct-q4f16_1-MLC']);
  });

  it('every local row of the real catalogs states a family, and its own name is inside it', () => {
    expect(rowsWithoutFamily(webllmRows, WEBLLM_ID_PREFIX)).toEqual([]);
    expect(rowsWithoutFamily(transformersJsRows, TRANSFORMERS_JS_ID_PREFIX)).toEqual([]);
    expect(rowsOutsideTheirFamily(webllmRows, WEBLLM_ID_PREFIX)).toEqual([]);
    expect(rowsOutsideTheirFamily(transformersJsRows, TRANSFORMERS_JS_ID_PREFIX)).toEqual([]);
  });

  it('against the installed MLC list, every family of the catalog finds its own builds', () => {
    const quantizations = new Set(webllmRows.map((r) => mlcQuantizationOf(r.id)));
    const comparable = prebuiltAppConfig.model_list
      .map((r) => r.model_id)
      .filter((id) => quantizations.has(mlcQuantizationOf(id)) && isGeneralTextBuild(id));
    const reports = buildsTheCatalogLacks(webllmRows, WEBLLM_ID_PREFIX, comparable);
    expect(reports.map((r) => r.family)).toEqual(['SmolLM2', 'Qwen3.5', 'Phi-4']);
    expect(reports.flatMap((r) => r.held).length).toBe(webllmRows.length);
    for (const r of reports) {
      for (const name of r.lacks) {
        expect(isOfFamily(name, r.family)).toBe(true);
        expect(r.held).not.toContain(name);
      }
    }
    // The installed list has a larger SmolLM2 build than the catalog holds.
    expect(reports[0]?.lacks).toContain('SmolLM2-1.7B-Instruct-q4f16_1-MLC');
    // The catalog holds every Qwen3.5 build of the installed list: one per step.
    expect(reports[1]?.held.length).toBe(4);
    expect(reports[1]?.lacks).toEqual([]);
  });
});

describe('each dtype file is checked', () => {
  it('the suffix table is the one of the installed @huggingface/transformers', async () => {
    const source = await Bun.file(
      join(REPO_ROOT, 'node_modules', '@huggingface', 'transformers', 'src', 'utils', 'dtypes.js'),
    ).text();
    const start = source.indexOf('DEFAULT_DTYPE_SUFFIX_MAPPING = Object.freeze({');
    expect(start).toBeGreaterThan(-1);
    const block = source.slice(start, source.indexOf('});', start));
    const upstream = new Map<string, string>();
    for (const m of block.matchAll(/\[DATA_TYPES\.(\w+)\]:\s*'([^']*)'/g)) upstream.set(m[1] ?? '', m[2] ?? '');
    expect(upstream.size).toBeGreaterThanOrEqual(Object.keys(DTYPE_FILE_SUFFIX).length);
    for (const [dtype, suffix] of Object.entries(DTYPE_FILE_SUFFIX)) {
      expect({ dtype, suffix: upstream.get(dtype) }).toEqual({ dtype, suffix });
    }
  });

  it('names the graph file of each dtype', () => {
    expect(dtypeFilePath('fp32')).toBe('onnx/model.onnx');
    expect(dtypeFilePath('q8')).toBe('onnx/model_quantized.onnx');
    expect(dtypeFilePath('q4f16')).toBe('onnx/model_q4f16.onnx');
    expect(dtypeFilePath('uint8')).toBe('onnx/model_uint8.onnx');
  });

  const tree: readonly HfTreeEntry[] = [
    { type: 'directory', path: 'onnx/model_bnb4.onnx' },
    { type: 'file', path: 'onnx/model.onnx', size: 900 },
    { type: 'file', path: 'onnx/model.onnx_data', size: 5000 },
    { type: 'file', path: 'onnx/model.onnx_data_1', size: 4000 },
    { type: 'file', path: 'onnx/model_q4.onnx', size: 300 },
    { type: 'file', path: 'onnx/model_q4f16.onnx', size: 200 },
    { type: 'file', path: 'onnx/model_q4f16.onnx_data', size: 50 },
    { type: 'file', path: 'onnx/model_quantized.onnx' },
  ];

  it('finds a file that the tree lists, with its size', () => {
    expect(dtypeBuildIn('q4', tree)).toEqual({ dtype: 'q4', file: 'onnx/model_q4.onnx', exists: true, bytes: 300 });
  });

  it('adds the external data files of a build, and only its own', () => {
    expect(dtypeBuildIn('fp32', tree).bytes).toBe(9900);
    expect(dtypeBuildIn('q4f16', tree).bytes).toBe(250);
    // `model_q4.onnx` is a prefix of neither `model_q4f16.onnx` nor its data file.
    expect(dtypeBuildIn('q4', tree).bytes).toBe(300);
  });

  it('reports a file the tree does not list as absent, with no size', () => {
    expect(dtypeBuildIn('uint8', tree)).toEqual({
      dtype: 'uint8',
      file: 'onnx/model_uint8.onnx',
      exists: false,
      bytes: 0,
    });
    expect(dtypeBuildIn('q4', []).exists).toBe(false);
  });

  it('a directory with the name of the file is not the file', () => {
    expect(dtypeBuildIn('bnb4', tree).exists).toBe(false);
  });

  it('a listed file with no stated size exists and counts 0 bytes', () => {
    expect(dtypeBuildIn('q8', tree)).toEqual({
      dtype: 'q8',
      file: 'onnx/model_quantized.onnx',
      exists: true,
      bytes: 0,
    });
  });

  it('checks both builds of a row, and one build when both device kinds share it', () => {
    expect(dtypeBuildsOf({ webgpu: 'q4', wasm: 'uint8' }, tree).map((b) => [b.dtype, b.exists])).toEqual([
      ['q4', true],
      ['uint8', false],
    ]);
    expect(dtypeBuildsOf({ webgpu: 'q4f16', wasm: 'q4f16' }, tree)).toEqual([
      { dtype: 'q4f16', file: 'onnx/model_q4f16.onnx', exists: true, bytes: 250 },
    ]);
  });

  it('every transformers.js row of the catalog names a dtype pair the table knows', () => {
    expect(transformersJsRows.length).toBeGreaterThan(0);
    for (const row of transformersJsRows) {
      if (row.dtype === undefined) throw new Error(`${row.id} names no dtype`);
      expect(dtypeBuildsOf(row.dtype, []).map((b) => b.exists)).toEqual(
        row.dtype.webgpu === row.dtype.wasm ? [false] : [false, false],
      );
    }
  });

  it('from tree to memory fields: the larger of the two builds decides (SmolLM2-360M, bytes of 2026-12-04)', () => {
    const smolTree: readonly HfTreeEntry[] = [
      { type: 'file', path: 'onnx/model_q4.onnx', size: 386_495_938 },
      { type: 'file', path: 'onnx/model_uint8.onnx', size: 363_115_262 },
      { type: 'file', path: 'onnx/model_q4f16.onnx', size: 272_000_000 },
    ];
    const arch = archFromHfConfig({
      hidden_size: 960,
      num_hidden_layers: 32,
      num_attention_heads: 15,
      num_key_value_heads: 5,
    });
    if (arch === null) throw new Error('the configuration fixture did not parse');
    const builds = dtypeBuildsOf({ webgpu: 'q4', wasm: 'uint8' }, smolTree);
    expect(
      transformersJsMemory(
        builds.map((b) => b.bytes),
        arch,
      ),
    ).toEqual({ sizeMB: 369, vramMB: 406, peakMemoryMB: 1393, kvBytesPerCtxToken: 40960 });
  });
});

describe('the script writes no file', () => {
  const WRITES = /writeFile|appendFile|createWriteStream|Bun\.write|node:fs|\.writer\(|mkdir|rename\(|unlink/;

  for (const file of ['verify-local-catalogs.ts', 'local-catalog-checks.ts', 'local-memory-rule.ts']) {
    it(`scripts/${file} calls nothing that writes to disk`, async () => {
      const source = await Bun.file(join(REPO_ROOT, 'scripts', file)).text();
      expect(source.length).toBeGreaterThan(0);
      expect(WRITES.exec(source)?.[0] ?? null).toBeNull();
    });
  }

  it('the pattern does see a write call', () => {
    expect(WRITES.test('await writeFile(path, json)')).toBe(true);
    expect(WRITES.test('await Bun.write(path, json)')).toBe(true);
    expect(WRITES.test("import { resolve } from 'node:path';")).toBe(false);
  });

  it('the script runs its checks only when it is the entry point, so a test can import it', async () => {
    const source = await Bun.file(join(REPO_ROOT, 'scripts', 'verify-local-catalogs.ts')).text();
    expect(source).toContain('if (import.meta.main) await main();');
  });
});

describe('what the status of a config.json request means', () => {
  it('every 2xx status is read', () => {
    for (const status of [200, 204, 299]) expect(configFetchOutcomeOf(status)).toBe('read');
  });

  it('only 401 and 403 are a gated repository', () => {
    expect(configFetchOutcomeOf(401)).toBe('gated');
    expect(configFetchOutcomeOf(403)).toBe('gated');
    const gated: number[] = [];
    for (let status = 100; status < 600; status++) {
      if (configFetchOutcomeOf(status) === 'gated') gated.push(status);
    }
    expect(gated).toEqual([401, 403]);
  });

  it('a 404, a rate limit, a server error and a redirect are failures, not a skip', () => {
    for (const status of [404, 429, 500, 502, 503, 301, 307, 400, 199, 300]) {
      expect({ status, outcome: configFetchOutcomeOf(status) }).toEqual({ status, outcome: 'failed' });
    }
  });
});

describe('what a config.json answer gives the memory rule', () => {
  const config = { num_hidden_layers: 30, num_attention_heads: 9, num_key_value_heads: 3, hidden_size: 576 };

  it('a 200 with an architecture gives the architecture', () => {
    expect(archOutcomeOf(200, config)).toEqual({
      kind: 'arch',
      arch: { numHiddenLayers: 30, numKeyValueHeads: 3, headDim: 64 },
    });
  });

  it('a 200 whose body states no architecture is its own outcome, not a gated repository', () => {
    expect(archOutcomeOf(200, { model_type: 'something-else' })).toEqual({ kind: 'no-architecture' });
    expect(archOutcomeOf(200, undefined)).toEqual({ kind: 'no-architecture' });
  });

  it('401 and 403 are gated and keep the status, and the body is not read', () => {
    expect(archOutcomeOf(401, config)).toEqual({ kind: 'gated', status: 401 });
    expect(archOutcomeOf(403, undefined)).toEqual({ kind: 'gated', status: 403 });
  });

  it('any other status is a failure and keeps the status, even with a body that parses', () => {
    expect(archOutcomeOf(404, config)).toEqual({ kind: 'failed', status: 404 });
    expect(archOutcomeOf(429, undefined)).toEqual({ kind: 'failed', status: 429 });
    expect(archOutcomeOf(503, undefined)).toEqual({ kind: 'failed', status: 503 });
  });
});

describe('the counts of a run', () => {
  const rows: readonly RowResult[] = [
    { failures: 0, memory: 'checked' },
    { failures: 2, memory: 'checked' },
    { failures: 0, memory: 'unchecked' },
    { failures: 1, memory: 'unchecked' },
    { failures: 0, memory: 'unchecked' },
  ];

  it('adds the failures and puts every row in exactly one memory count', () => {
    const counts = countRows(rows);
    expect(counts).toEqual({ failures: 3, memoryChecked: 2, memoryUnchecked: 3 });
    expect(counts.memoryChecked + counts.memoryUnchecked).toBe(rows.length);
  });

  it('no row gives three zeros', () => {
    expect(countRows([])).toEqual({ failures: 0, memoryChecked: 0, memoryUnchecked: 0 });
  });
});

describe('the verdict of a run', () => {
  it('says every check passed only when no check failed and no row is unchecked', () => {
    expect(runVerdictOf({ failures: 0, memoryChecked: 8, memoryUnchecked: 0 }, false)).toEqual({
      exitCode: 0,
      message: 'Every check passed. The memory check ran for all 8 rows.',
    });
  });

  it('one unchecked row is not a pass: exit 3, both counts, and no "Every check passed"', () => {
    const verdict = runVerdictOf({ failures: 0, memoryChecked: 7, memoryUnchecked: 1 }, false);
    expect(verdict.exitCode).toBe(3);
    expect(verdict.message).toBe(
      'No check failed, but this is not a pass. The memory check ran for 7 of 8 rows and did not run for 1. ' +
        `Read the skip lines above. Pass ${ALLOW_UNCHECKED_FLAG} to accept the unchecked rows.`,
    );
    expect(verdict.message).not.toContain('Every check passed');
  });

  it('the flag turns unchecked rows into exit 0, still with both counts and no "Every check passed"', () => {
    const verdict = runVerdictOf({ failures: 0, memoryChecked: 5, memoryUnchecked: 3 }, true);
    expect(verdict.exitCode).toBe(0);
    expect(verdict.message).toBe(
      `No check failed. The memory check ran for 5 of 8 rows and did not run for 3. ${ALLOW_UNCHECKED_FLAG} accepts the unchecked rows.`,
    );
    expect(verdict.message).not.toContain('Every check passed');
  });

  it('a failed check is exit 1 with or without the flag, and states the memory counts', () => {
    for (const allow of [false, true]) {
      const verdict = runVerdictOf({ failures: 1, memoryChecked: 6, memoryUnchecked: 2 }, allow);
      expect(verdict.exitCode).toBe(1);
      expect(verdict.message).toBe(
        '1 check failed. The memory check ran for 6 of 8 rows and did not run for 2. ' +
          'Edit the catalog by hand: this script changes no file.',
      );
    }
    expect(runVerdictOf({ failures: 2, memoryChecked: 8, memoryUnchecked: 0 }, false).message).toContain(
      '2 checks failed. The memory check ran for 8 of 8 rows and did not run for 0.',
    );
  });

  it('a run over no row is not a pass, with or without the flag', () => {
    for (const allow of [false, true]) {
      expect(runVerdictOf({ failures: 0, memoryChecked: 0, memoryUnchecked: 0 }, allow)).toEqual({
        exitCode: 1,
        message: 'The catalogs hold no row, so nothing was checked.',
      });
    }
  });

  it('no combination of counts prints "Every check passed" with an unchecked row or a failure', () => {
    for (const failures of [0, 1, 3]) {
      for (const memoryChecked of [0, 1, 8]) {
        for (const memoryUnchecked of [0, 1, 8]) {
          for (const allow of [false, true]) {
            const verdict = runVerdictOf({ failures, memoryChecked, memoryUnchecked }, allow);
            const saysPassed = verdict.message.includes('Every check passed');
            expect({ failures, memoryChecked, memoryUnchecked, allow, saysPassed }).toEqual({
              failures,
              memoryChecked,
              memoryUnchecked,
              allow,
              saysPassed: failures === 0 && memoryUnchecked === 0 && memoryChecked > 0,
            });
            if (!allow && (failures > 0 || memoryUnchecked > 0)) expect(verdict.exitCode).not.toBe(0);
          }
        }
      }
    }
  });

  it('the flag is the one the script reads', () => {
    expect(ALLOW_UNCHECKED_FLAG).toBe('--allow-unchecked');
  });
});
