/**
 * The pure checks of `scripts/verify-local-catalogs.ts`. Each function takes
 * the catalog rows and the data the script fetched, and returns what a person
 * needs to read. Nothing here fetches, and nothing here writes a file, so the
 * unit tests run it with no network.
 */
import type { TransformersDtype } from '../src/adapters/catalog';
import { archFromHfConfig, type ModelArch } from './local-memory-rule';

/** The part of a local catalog row that the checks read. */
export interface LocalRow {
  readonly id: string;
  readonly family?: string;
}

/** A record of MLC's prebuilt list (`prebuiltAppConfig.model_list`), as far as the checks read it. */
export interface PrebuiltMlcRecord {
  readonly model_id: string;
  readonly vram_required_MB?: number;
}

/** One entry of a Hugging Face repository tree listing. */
export interface HfTreeEntry {
  readonly type: 'file' | 'directory';
  readonly path: string;
  readonly size?: number;
}

export const WEBLLM_ID_PREFIX = 'webllm/';
export const TRANSFORMERS_JS_ID_PREFIX = 'transformers-js/';

/** The engine's own name for a row: the catalog id without the engine prefix. `null` for another engine's row. */
export function engineNameOf(id: string, prefix: string): string | null {
  return id.startsWith(prefix) && id.length > prefix.length ? id.slice(prefix.length) : null;
}

/** The last path segment: `onnx-community/X` gives `X`, and a bare name gives itself. */
function localNameOf(name: string): string {
  return name.slice(name.lastIndexOf('/') + 1);
}

// ── WebLLM ids against MLC's prebuilt list ──────────────────────────────────

/**
 * The WebLLM catalog ids that MLC's prebuilt list does not hold. WebLLM loads
 * a model by its prebuilt record, so such a row cannot load.
 */
export function webllmIdsNotPrebuilt(
  rows: readonly LocalRow[],
  prebuilt: readonly PrebuiltMlcRecord[],
): readonly string[] {
  const known = new Set(prebuilt.map((r) => r.model_id));
  const missing: string[] = [];
  for (const row of rows) {
    const name = engineNameOf(row.id, WEBLLM_ID_PREFIX);
    if (name !== null && !known.has(name)) missing.push(row.id);
  }
  return missing;
}

/**
 * The quantization tag of an MLC model id: `q4f16_1` in
 * `Llama-3.2-1B-Instruct-q4f16_1-MLC`, also with a suffix such as `-MLC-1k`.
 * `null` when the id carries none.
 */
export function mlcQuantizationOf(modelId: string): string | null {
  return /-(q\d+f\d+(?:_\d+)?)-MLC(?:-\w+)?$/.exec(modelId)?.[1] ?? null;
}

/**
 * False for a build that is not a general text model: vision, code, math and
 * embedding builds. The catalogs hold general text models only, so the list of
 * builds the catalog lacks leaves these out.
 */
export function isGeneralTextBuild(name: string): boolean {
  return !/(?:^|-)(?:vision|vl|multimodal|math|coder|embed(?:ding)?s?)(?:-|$)/i.test(localNameOf(name));
}

// ── Builds of a family that the catalog lacks ───────────────────────────────

export interface FamilyReport {
  readonly family: string;
  /** The catalog rows of this family, by the engine's name for them. */
  readonly held: readonly string[];
  /** Prebuilt builds of this family that no catalog row names. */
  readonly lacks: readonly string[];
}

/** True when a build's name starts with the family name and a hyphen, in any letter case. */
export function isOfFamily(name: string, family: string): boolean {
  return localNameOf(name).toLowerCase().startsWith(`${family.toLowerCase()}-`);
}

/**
 * For each family the rows name, the prebuilt builds the catalog lacks.
 * `prefix` is the engine's id prefix, and `prebuilt` holds the engine's names
 * for its prebuilt builds. Families come out in the order the catalog first
 * names them, and builds in the order of `prebuilt`.
 *
 * A row with no `family` joins no family. `rowsWithoutFamily` names those.
 */
export function buildsTheCatalogLacks(
  rows: readonly LocalRow[],
  prefix: string,
  prebuilt: readonly string[],
): readonly FamilyReport[] {
  const heldByFamily = new Map<string, string[]>();
  const heldNames = new Set<string>();
  for (const row of rows) {
    const name = engineNameOf(row.id, prefix);
    if (name === null) continue;
    heldNames.add(name);
    if (row.family === undefined) continue;
    const held = heldByFamily.get(row.family) ?? [];
    held.push(name);
    heldByFamily.set(row.family, held);
  }
  const reports: FamilyReport[] = [];
  for (const [family, held] of heldByFamily) {
    const lacks = prebuilt.filter((name) => isOfFamily(name, family) && !heldNames.has(name));
    reports.push({ family, held, lacks });
  }
  return reports;
}

/** The rows of an engine that state no family. The family comparison cannot see them. */
export function rowsWithoutFamily(rows: readonly LocalRow[], prefix: string): readonly string[] {
  return rows.filter((r) => engineNameOf(r.id, prefix) !== null && r.family === undefined).map((r) => r.id);
}

/**
 * The rows whose own name does not start with the family they state. Such a
 * family value matches no build, so the comparison would print nothing for it.
 */
export function rowsOutsideTheirFamily(rows: readonly LocalRow[], prefix: string): readonly string[] {
  const out: string[] = [];
  for (const row of rows) {
    const name = engineNameOf(row.id, prefix);
    if (name === null || row.family === undefined) continue;
    if (!isOfFamily(name, row.family)) out.push(row.id);
  }
  return out;
}

// ── transformers.js dtype files ─────────────────────────────────────────────

/**
 * The file-name suffix transformers.js gives each ONNX build. It mirrors
 * `DEFAULT_DTYPE_SUFFIX_MAPPING` of `@huggingface/transformers`. A test reads
 * the installed package and fails when the two disagree.
 */
export const DTYPE_FILE_SUFFIX: Readonly<Record<TransformersDtype, string>> = {
  fp32: '',
  fp16: '_fp16',
  int8: '_int8',
  uint8: '_uint8',
  q8: '_quantized',
  q4: '_q4',
  q4f16: '_q4f16',
  bnb4: '_bnb4',
};

/** The path of the ONNX graph file of a build, inside its repository. */
export function dtypeFilePath(dtype: TransformersDtype): string {
  return `onnx/model${DTYPE_FILE_SUFFIX[dtype]}.onnx`;
}

export interface DtypeBuild {
  readonly dtype: TransformersDtype;
  readonly file: string;
  /** True when the repository tree lists the graph file. */
  readonly exists: boolean;
  /** Bytes of the graph file and of its external data files. 0 when the file is absent. */
  readonly bytes: number;
}

/**
 * Looks one build up in a repository tree. A large build keeps its weights in
 * external data files beside the graph (`<file>_data`, `<file>_data_1`, ...).
 * They load with it, so they count toward its size.
 */
export function dtypeBuildIn(dtype: TransformersDtype, tree: readonly HfTreeEntry[]): DtypeBuild {
  const file = dtypeFilePath(dtype);
  const files = tree.filter((e) => e.type === 'file');
  const exists = files.some((e) => e.path === file);
  if (!exists) return { dtype, file, exists, bytes: 0 };
  let bytes = 0;
  for (const e of files) {
    if (e.path === file || e.path.startsWith(`${file}_data`)) bytes += e.size ?? 0;
  }
  return { dtype, file, exists, bytes };
}

/**
 * The builds a row names, one per distinct dtype: a row that names the same
 * dtype for both device kinds has one build.
 */
export function dtypeBuildsOf(
  dtype: { readonly webgpu: TransformersDtype; readonly wasm: TransformersDtype },
  tree: readonly HfTreeEntry[],
): readonly DtypeBuild[] {
  const names = dtype.webgpu === dtype.wasm ? [dtype.webgpu] : [dtype.webgpu, dtype.wasm];
  return names.map((name) => dtypeBuildIn(name, tree));
}

// ── Did the memory check run? ───────────────────────────────────────────────

/**
 * What the HTTP status of a request for a repository's `config.json` means.
 *
 *   'read'    2xx. The body is the configuration.
 *   'gated'   401 or 403. The repository wants a token (Meta Llama, for one).
 *             The catalog is not at fault, and the memory check cannot run.
 *   'failed'  Anything else. The run has failed.
 *
 * 404 is 'failed' on purpose. The script asks for a configuration only after
 * the row named the repository: a WebLLM row states it in `baseModelId`, and a
 * transformers.js repository has just answered 200. So a 404 means a wrong
 * name in the catalog or a repository with no `config.json`, and a person has
 * to look. A 429 or a 5xx says nothing about the catalog, and a run that
 * skipped rows for it is not a pass.
 */
export type ConfigFetchOutcome = 'read' | 'gated' | 'failed';

export function configFetchOutcomeOf(status: number): ConfigFetchOutcome {
  if (status >= 200 && status < 300) return 'read';
  if (status === 401 || status === 403) return 'gated';
  return 'failed';
}

/** What one request for a model's configuration gave the memory rule. */
export type ArchOutcome =
  | { readonly kind: 'arch'; readonly arch: ModelArch }
  | { readonly kind: 'gated'; readonly status: number }
  | { readonly kind: 'no-architecture' }
  | { readonly kind: 'failed'; readonly status: number };

/**
 * The outcome of a configuration request, from its HTTP status and its parsed
 * body. The body is read only for a 2xx status. A body that holds no
 * architecture (`archFromHfConfig` gives `null`) is its own outcome: the
 * request worked, and the memory rule still has no input.
 */
export function archOutcomeOf(status: number, body: unknown): ArchOutcome {
  const fetched = configFetchOutcomeOf(status);
  if (fetched === 'gated') return { kind: 'gated', status };
  if (fetched === 'failed') return { kind: 'failed', status };
  const arch = archFromHfConfig(body);
  return arch === null ? { kind: 'no-architecture' } : { kind: 'arch', arch };
}

/**
 * What the script found for one catalog row. `memory` is 'checked' only when
 * the memory rule had all its inputs and every memory field was compared.
 */
export interface RowResult {
  readonly failures: number;
  readonly memory: 'checked' | 'unchecked';
}

/** The counts of a whole run. `memoryChecked + memoryUnchecked` is the number of rows. */
export interface RunCounts {
  readonly failures: number;
  readonly memoryChecked: number;
  readonly memoryUnchecked: number;
}

/** Adds up the rows. Every row lands in exactly one of the two memory counts. */
export function countRows(rows: readonly RowResult[]): RunCounts {
  return {
    failures: rows.reduce((sum, r) => sum + r.failures, 0),
    memoryChecked: rows.filter((r) => r.memory === 'checked').length,
    memoryUnchecked: rows.filter((r) => r.memory === 'unchecked').length,
  };
}

/** The flag that lets a run with unchecked rows exit 0. */
export const ALLOW_UNCHECKED_FLAG = '--allow-unchecked';

/** Exit 1: a check failed. Exit 3: no check failed, and the memory check did not run for some row. */
export interface RunVerdict {
  readonly exitCode: 0 | 1 | 3;
  readonly message: string;
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * The last line of a run and its exit code, from the counts. "Every check
 * passed" is printed only when no check failed and the memory check ran for
 * every row. A run with unchecked rows exits 3 unless `allowUnchecked` is set,
 * and it states both counts either way.
 */
export function runVerdictOf(counts: RunCounts, allowUnchecked: boolean): RunVerdict {
  const { failures, memoryChecked, memoryUnchecked } = counts;
  const rows = memoryChecked + memoryUnchecked;
  const memory = `The memory check ran for ${memoryChecked} of ${plural(rows, 'row')} and did not run for ${memoryUnchecked}.`;
  if (failures > 0) {
    return {
      exitCode: 1,
      message: `${plural(failures, 'check')} failed. ${memory} Edit the catalog by hand: this script changes no file.`,
    };
  }
  if (rows === 0) return { exitCode: 1, message: 'The catalogs hold no row, so nothing was checked.' };
  if (memoryUnchecked === 0) {
    return { exitCode: 0, message: `Every check passed. The memory check ran for all ${plural(rows, 'row')}.` };
  }
  if (allowUnchecked) {
    return { exitCode: 0, message: `No check failed. ${memory} ${ALLOW_UNCHECKED_FLAG} accepts the unchecked rows.` };
  }
  return {
    exitCode: 3,
    message: `No check failed, but this is not a pass. ${memory} Read the skip lines above. Pass ${ALLOW_UNCHECKED_FLAG} to accept the unchecked rows.`,
  };
}
