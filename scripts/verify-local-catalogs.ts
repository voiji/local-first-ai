#!/usr/bin/env bun
/**
 * The check a person runs on the two local catalogs, which are kept by hand.
 * It reads the catalogs and upstream, and prints. It writes no file: a person
 * reads the output and edits the catalog.
 *
 * What it checks (a failed check exits 1):
 *
 *   1. Every WebLLM id is in MLC's prebuilt list (`prebuiltAppConfig` of the
 *      installed `@mlc-ai/web-llm`). WebLLM loads a model by that record.
 *   2. Every transformers.js repository answers HTTP 200. Hugging Face renames
 *      ONNX mirrors without notice, and a redirect breaks the cache probe.
 *   3. Every `dtype` a transformers.js row names has its ONNX file in the
 *      repository.
 *   4. The memory fields of each row agree with the extrapolation rule of
 *      `scripts/local-memory-rule.ts`. The expected value is printed beside
 *      the catalog's value, and a difference above the tolerance is flagged.
 *      The rule needs the model's `config.json`. A repository that answers
 *      401 or 403 is gated, and the row counts as not checked. Any other
 *      answer that is not 2xx, a 404 included, is a failed check.
 *
 * A row counts as checked only when every memory field was compared. The last
 * line gives both counts. "Every check passed" is printed only when no row is
 * unchecked.
 *
 * What it prints for a person to judge (never a failure):
 *
 *   5. For each family in a catalog, the prebuilt builds the catalog lacks.
 *
 * The pure parts live in `scripts/local-catalog-checks.ts` and
 * `scripts/local-memory-rule.ts`. This file holds the network and the output.
 * Cloud catalogs have their own check, `scripts/verify-catalogs.ts`.
 *
 * Usage:
 *   bun run scripts/verify-local-catalogs.ts
 *   bun run scripts/verify-local-catalogs.ts --allow-unchecked
 *
 * Exit codes:
 *   0  every check passed, or no check failed and `--allow-unchecked`
 *      accepted the rows whose memory check did not run
 *   1  one or more checks failed
 *   2  a catalog file could not be read, or the network failed
 *   3  no check failed, and the memory check did not run for some row
 */
import { resolve } from 'node:path';
import { prebuiltAppConfig } from '@mlc-ai/web-llm';
import * as v from 'valibot';
import { type CatalogJsonEntry, CatalogJsonSchema } from '../src/adapters/catalog';
import {
  ALLOW_UNCHECKED_FLAG,
  type ArchOutcome,
  archOutcomeOf,
  buildsTheCatalogLacks,
  configFetchOutcomeOf,
  countRows,
  type DtypeBuild,
  dtypeBuildsOf,
  engineNameOf,
  type FamilyReport,
  type HfTreeEntry,
  isGeneralTextBuild,
  mlcQuantizationOf,
  type PrebuiltMlcRecord,
  type RowResult,
  rowsOutsideTheirFamily,
  rowsWithoutFamily,
  runVerdictOf,
  TRANSFORMERS_JS_ID_PREFIX,
  WEBLLM_ID_PREFIX,
  webllmIdsNotPrebuilt,
} from './local-catalog-checks';
import {
  compareMemory,
  isFlagged,
  type MemoryComparison,
  type MemoryFields,
  transformersJsMemory,
  webllmMemory,
} from './local-memory-rule';

const REPO_ROOT = resolve(import.meta.dir, '..');
const WEBLLM_CATALOG = 'src/adapters/webllm-catalog.json';
const TRANSFORMERS_JS_CATALOG = 'src/adapters/transformers-js-catalog.json';
const HF = 'https://huggingface.co';
/** Page size of the one listing call. A full page means the listing may be cut short. */
const ONNX_COMMUNITY_LIMIT = 500;

const HfTreeSchema = v.array(
  v.object({ type: v.picklist(['file', 'directory']), path: v.string(), size: v.exactOptional(v.number()) }),
);
const HfSearchSchema = v.array(v.object({ id: v.string() }));

async function readCatalog(path: string): Promise<readonly CatalogJsonEntry[]> {
  const raw: unknown = await Bun.file(resolve(REPO_ROOT, path)).json();
  return v.parse(CatalogJsonSchema, raw);
}

async function hfJson<T>(path: string, schema: v.GenericSchema<T>): Promise<T> {
  const res = await fetch(`${HF}${path}`, { redirect: 'follow' });
  if (!res.ok) throw new Error(`GET ${path} gave HTTP ${res.status}`);
  const raw: unknown = await res.json();
  return v.parse(schema, raw);
}

/**
 * Asks for the model configuration of a repository. `archOutcomeOf` decides
 * what the answer means: only 401 and 403 count as a gated repository.
 */
async function fetchArch(repoPath: string): Promise<ArchOutcome> {
  const res = await fetch(`${HF}/${repoPath}/resolve/main/config.json`, { redirect: 'follow' });
  const body: unknown = configFetchOutcomeOf(res.status) === 'read' ? await res.json() : undefined;
  return archOutcomeOf(res.status, body);
}

/**
 * Prints why a row has no architecture, and returns the failures it adds: 1
 * for a failed request, 0 for a gated repository or a configuration with no
 * architecture. Each of the three leaves the row not checked.
 */
function printNoArch(outcome: Exclude<ArchOutcome, { kind: 'arch' }>, repoPath: string): number {
  if (outcome.kind === 'failed') {
    console.error(
      `      FAIL  config.json of ${repoPath} gave HTTP ${outcome.status}, so the memory check did not run`,
    );
    return 1;
  }
  const why =
    outcome.kind === 'gated'
      ? `${repoPath} is gated (HTTP ${outcome.status})`
      : `config.json of ${repoPath} states no architecture`;
  console.log(`      skip  ${why}, so peakMemoryMB and kvBytesPerCtxToken were not checked`);
  return 0;
}

function memoryOf(row: CatalogJsonEntry): Partial<MemoryFields> {
  return {
    ...(row.sizeMB !== undefined && { sizeMB: row.sizeMB }),
    ...(row.vramMB !== undefined && { vramMB: row.vramMB }),
    ...(row.peakMemoryMB !== undefined && { peakMemoryMB: row.peakMemoryMB }),
    ...(row.kvBytesPerCtxToken !== undefined && { kvBytesPerCtxToken: row.kvBytesPerCtxToken }),
  };
}

const show = (n: number | undefined): string => (n === undefined ? 'none' : String(n));

/** Prints one row's memory comparison and returns how many fields are flagged. */
function printMemory(comparisons: readonly MemoryComparison[]): number {
  let flagged = 0;
  for (const c of comparisons) {
    if (isFlagged(c)) flagged++;
    const mark = isFlagged(c) ? 'FLAG ' : c.verdict === 'not-checked' ? 'skip ' : 'ok   ';
    const note = c.verdict === 'ok' ? '' : `  (${c.verdict})`;
    console.log(
      `      ${mark}${c.field.padEnd(20)} catalog ${show(c.catalog).padStart(8)}   rule ${show(c.expected).padStart(8)}${note}`,
    );
  }
  return flagged;
}

function printFamilies(
  reports: readonly FamilyReport[],
  unnamed: readonly string[],
  misnamed: readonly string[],
): void {
  for (const r of reports) {
    console.log(`  family ${r.family}: the catalog holds ${r.held.length}, upstream has ${r.lacks.length} more`);
    for (const name of r.lacks) console.log(`      + ${name}`);
  }
  for (const id of unnamed) console.log(`  NOTE  ${id} states no family, so its family was not compared`);
  for (const id of misnamed)
    console.log(`  NOTE  ${id} does not start with its own family name, so nothing matches it`);
}

/** One WebLLM row: its id against the prebuilt list, then its memory fields. */
async function checkWebllmRow(
  row: CatalogJsonEntry,
  prebuilt: readonly PrebuiltMlcRecord[],
  missing: ReadonlySet<string>,
): Promise<RowResult> {
  const name = engineNameOf(row.id, WEBLLM_ID_PREFIX);
  if (name === null) {
    console.error(`  FAIL  ${row.id} does not start with ${WEBLLM_ID_PREFIX}`);
    return { failures: 1, memory: 'unchecked' };
  }
  if (missing.has(row.id)) {
    console.error(`  FAIL  ${row.id} is not in MLC's prebuilt list (${prebuilt.length} records)`);
    return { failures: 1, memory: 'unchecked' };
  }
  console.log(`  OK    ${row.id}`);
  const record = prebuilt.find((r) => r.model_id === name);
  if (record?.vram_required_MB === undefined) {
    console.log('      skip  MLC states no vram_required_MB for this build, so no memory field was checked');
    return { failures: 0, memory: 'unchecked' };
  }
  if (row.baseModelId === undefined) {
    console.log('      skip  the row states no baseModelId, so peakMemoryMB and kvBytesPerCtxToken were not checked');
    const flagged = printMemory(compareMemory(memoryOf(row), webllmMemory(record.vram_required_MB, null)));
    return { failures: flagged, memory: 'unchecked' };
  }
  const outcome = await fetchArch(row.baseModelId);
  if (outcome.kind !== 'arch') {
    const failed = printNoArch(outcome, row.baseModelId);
    const flagged = printMemory(compareMemory(memoryOf(row), webllmMemory(record.vram_required_MB, null)));
    return { failures: failed + flagged, memory: 'unchecked' };
  }
  const flagged = printMemory(compareMemory(memoryOf(row), webllmMemory(record.vram_required_MB, outcome.arch)));
  return { failures: flagged, memory: 'checked' };
}

async function checkWebllm(): Promise<readonly RowResult[]> {
  console.log(`\n== WebLLM (${WEBLLM_CATALOG}) ==`);
  const rows = await readCatalog(WEBLLM_CATALOG);
  const prebuilt = prebuiltAppConfig.model_list;
  const missing = new Set(webllmIdsNotPrebuilt(rows, prebuilt));
  const results: RowResult[] = [];
  for (const row of rows) results.push(await checkWebllmRow(row, prebuilt, missing));

  // Compare like with like: the quantizations the catalog itself uses, and
  // general text models only.
  const quantizations = new Set(rows.map((r) => mlcQuantizationOf(r.id)));
  const comparable = prebuilt
    .map((r) => r.model_id)
    .filter((id) => quantizations.has(mlcQuantizationOf(id)) && isGeneralTextBuild(id));
  console.log('\n  Prebuilt builds the catalog lacks, per family:');
  printFamilies(
    buildsTheCatalogLacks(rows, WEBLLM_ID_PREFIX, comparable),
    rowsWithoutFamily(rows, WEBLLM_ID_PREFIX),
    rowsOutsideTheirFamily(rows, WEBLLM_ID_PREFIX),
  );
  return results;
}

/** HEADs a repository without following a redirect: a rename shows as 307. */
async function headRepo(repoPath: string): Promise<{ status: number; location: string | null }> {
  const res = await fetch(`${HF}/api/models/${repoPath}`, { method: 'HEAD', redirect: 'manual' });
  return { status: res.status, location: res.headers.get('location') };
}

function printBuilds(builds: readonly DtypeBuild[]): number {
  let failures = 0;
  for (const b of builds) {
    if (b.exists) {
      console.log(`      ok    dtype ${b.dtype.padEnd(6)} ${b.file}  ${b.bytes} bytes`);
    } else {
      failures++;
      console.error(`      FAIL  dtype ${b.dtype.padEnd(6)} ${b.file} is not in the repository`);
    }
  }
  return failures;
}

async function checkTransformersJsRow(row: CatalogJsonEntry): Promise<RowResult> {
  const repoPath = engineNameOf(row.id, TRANSFORMERS_JS_ID_PREFIX);
  if (repoPath === null) {
    console.error(`  FAIL  ${row.id} does not start with ${TRANSFORMERS_JS_ID_PREFIX}`);
    return { failures: 1, memory: 'unchecked' };
  }
  const head = await headRepo(repoPath);
  if (head.status !== 200) {
    const where = head.location === null ? '' : `, now at ${head.location}`;
    console.error(`  FAIL  ${row.id} gave HTTP ${head.status}${where}`);
    return { failures: 1, memory: 'unchecked' };
  }
  console.log(`  OK    ${row.id}`);
  if (row.dtype === undefined) {
    console.log('      skip  the row names no dtype, so no build file and no memory field was checked');
    return { failures: 0, memory: 'unchecked' };
  }
  const tree: readonly HfTreeEntry[] = await hfJson(`/api/models/${repoPath}/tree/main/onnx`, HfTreeSchema);
  const builds = dtypeBuildsOf(row.dtype, tree);
  const missingBuilds = printBuilds(builds);
  const outcome = await fetchArch(repoPath);
  if (outcome.kind !== 'arch') {
    return { failures: missingBuilds + printNoArch(outcome, repoPath), memory: 'unchecked' };
  }
  const expected = transformersJsMemory(
    builds.filter((b) => b.exists).map((b) => b.bytes),
    outcome.arch,
  );
  if (expected === null) {
    console.log('      skip  no build file exists, so the memory rule has no size and no memory field was checked');
    return { failures: missingBuilds, memory: 'unchecked' };
  }
  return { failures: missingBuilds + printMemory(compareMemory(memoryOf(row), expected)), memory: 'checked' };
}

async function checkTransformersJs(): Promise<readonly RowResult[]> {
  console.log(`\n== transformers.js (${TRANSFORMERS_JS_CATALOG}) ==`);
  const rows = await readCatalog(TRANSFORMERS_JS_CATALOG);
  const results: RowResult[] = [];
  for (const row of rows) results.push(await checkTransformersJsRow(row));

  const listing = await hfJson(
    `/api/models?author=onnx-community&library=transformers.js&limit=${ONNX_COMMUNITY_LIMIT}`,
    HfSearchSchema,
  );
  console.log(`\n  Builds of onnx-community the catalog lacks, per family (${listing.length} repositories listed):`);
  if (listing.length >= ONNX_COMMUNITY_LIMIT) {
    console.log(`  NOTE  the listing is a full page of ${ONNX_COMMUNITY_LIMIT}, so it can be cut short`);
  }
  printFamilies(
    buildsTheCatalogLacks(rows, TRANSFORMERS_JS_ID_PREFIX, listing.map((m) => m.id).filter(isGeneralTextBuild)),
    rowsWithoutFamily(rows, TRANSFORMERS_JS_ID_PREFIX),
    rowsOutsideTheirFamily(rows, TRANSFORMERS_JS_ID_PREFIX),
  );
  return results;
}

async function main(): Promise<void> {
  const allowUnchecked = process.argv.includes(ALLOW_UNCHECKED_FLAG);
  const results: RowResult[] = [];
  try {
    results.push(...(await checkWebllm()));
    results.push(...(await checkTransformersJs()));
  } catch (err) {
    console.error(`\nERROR: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(2);
  }
  const verdict = runVerdictOf(countRows(results), allowUnchecked);
  if (verdict.exitCode === 0) console.log(`\n${verdict.message}`);
  else console.error(`\n${verdict.message}`);
  process.exit(verdict.exitCode);
}

if (import.meta.main) await main();
