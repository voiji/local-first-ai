#!/usr/bin/env bun
/**
 * llm-bench — CLI facade over the benchmarks aggregator. Inspect and
 * diff data/benchmarks.json; delegates the heavy `fetch` to
 * scripts/refresh-benchmarks.ts so the AA / HF / lock-file machinery
 * stays in one place.
 *
 *   fetch [--dry-run] [--dump-aa]   Crawl AA + HF, regenerate JSON.
 *   inspect <model-id>              Show all sources' scores for one model.
 *   diff <old.json> <new.json>      Quality drift between two snapshots.
 *
 * Candidate 3 of EXTRACTION_PLAN. The composite-quality rule remains
 * project-internal until extraction earns the configurability lift.
 */
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import * as v from 'valibot';

const REPO_ROOT = resolve(import.meta.dir, '..');
const DEFAULT_BENCH_PATH = resolve(REPO_ROOT, 'data/benchmarks.json');
const REFRESH_SCRIPT = resolve(REPO_ROOT, 'scripts/refresh-benchmarks.ts');

const BenchmarkEntrySchema = v.object({
  quality: v.optional(v.number()),
  qualitySource: v.optional(v.string()),
  aaIntelligence: v.optional(v.number()),
  aaSlug: v.optional(v.string()),
  aaPricePerMTok: v.optional(v.number()),
  aaTimeToFirstTokenSeconds: v.optional(v.number()),
  hfAverage: v.optional(v.union([v.number(), v.null()])),
  hfBenchmarks: v.optional(v.record(v.string(), v.number())),
  arenaElo: v.optional(v.number()),
  updated: v.optional(v.string()),
});
const BenchmarksFileSchema = v.object({
  generatedAt: v.optional(v.string()),
  source: v.optional(v.string()),
  models: v.record(v.string(), BenchmarkEntrySchema),
});
type BenchmarkEntry = v.InferOutput<typeof BenchmarkEntrySchema>;
type BenchmarksFile = v.InferOutput<typeof BenchmarksFileSchema>;

type Command = 'fetch' | 'inspect' | 'diff' | 'help';

interface ParsedArgs {
  readonly command: Command;
  readonly positional: readonly string[];
  readonly json?: boolean;
  readonly dryRun?: boolean;
  readonly dumpAA?: boolean;
  readonly path?: string;
}

function isCommand(s: string | undefined): s is Command {
  return s === 'fetch' || s === 'inspect' || s === 'diff' || s === 'help';
}

function parseArgs(argv: readonly string[]): ParsedArgs {
  const first = argv[0];
  const command: Command = isCommand(first) ? first : 'help';
  const positional: string[] = [];
  const out: { -readonly [K in keyof ParsedArgs]: ParsedArgs[K] } = { command, positional };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') out.json = true;
    else if (a === '--dry-run') out.dryRun = true;
    else if (a === '--dump-aa') out.dumpAA = true;
    else if (a === '--path') {
      const v2 = argv[i + 1];
      if (v2 !== undefined) {
        out.path = v2;
        i++;
      }
    } else if (a !== undefined && !a.startsWith('--')) {
      positional.push(a);
    }
  }
  return out;
}

async function loadBenchmarks(path: string): Promise<BenchmarksFile> {
  const raw = await readFile(path, 'utf8');
  return v.parse(BenchmarksFileSchema, JSON.parse(raw));
}

async function runFetch(args: ParsedArgs): Promise<void> {
  const cliArgs = [REFRESH_SCRIPT];
  if (args.dryRun === true) cliArgs.push('--dry-run');
  if (args.dumpAA === true) cliArgs.push('--dump-aa');
  await new Promise<void>((res, rej) => {
    const child = spawn('bun', ['run', ...cliArgs], { stdio: 'inherit' });
    child.on('exit', (code) => {
      if (code === 0) res();
      else rej(new Error(`refresh-benchmarks exited with code ${code ?? '?'}`));
    });
    child.on('error', rej);
  });
}

function describeEntry(id: string, entry: BenchmarkEntry, jsonOut: boolean): void {
  if (jsonOut) {
    process.stdout.write(`${JSON.stringify({ id, ...entry }, null, 2)}\n`);
    return;
  }
  process.stdout.write(`${id}\n`);
  if (entry.quality !== undefined) {
    process.stdout.write(`  quality       ${entry.quality.toFixed(3)} (source: ${entry.qualitySource ?? 'n/a'})\n`);
  }
  if (entry.aaIntelligence !== undefined) {
    process.stdout.write(`  aaIntelligence ${entry.aaIntelligence.toFixed(3)}\n`);
  }
  if (entry.aaSlug !== undefined) process.stdout.write(`  aaSlug         ${entry.aaSlug}\n`);
  if (entry.aaPricePerMTok !== undefined) process.stdout.write(`  aaPricePerMTok ${entry.aaPricePerMTok.toFixed(3)}\n`);
  if (entry.aaTimeToFirstTokenSeconds !== undefined)
    process.stdout.write(`  aaTimeToFirstTokenSeconds ${entry.aaTimeToFirstTokenSeconds.toFixed(3)}s\n`);
  if (entry.hfAverage !== undefined && entry.hfAverage !== null)
    process.stdout.write(`  hfAverage      ${entry.hfAverage.toFixed(3)}\n`);
  if (entry.hfBenchmarks !== undefined) {
    process.stdout.write('  hfBenchmarks:\n');
    for (const [k, v2] of Object.entries(entry.hfBenchmarks)) {
      process.stdout.write(`    ${k.padEnd(10)} ${v2.toFixed(3)}\n`);
    }
  }
  if (entry.arenaElo !== undefined) process.stdout.write(`  arenaElo       ${entry.arenaElo}\n`);
  if (entry.updated !== undefined) process.stdout.write(`  updated        ${entry.updated}\n`);
}

async function runInspect(args: ParsedArgs): Promise<void> {
  const id = args.positional[0];
  if (id === undefined) {
    process.stderr.write('inspect requires a model id (try `llm-bench inspect <id>`)\n');
    process.exit(1);
  }
  const path = args.path ?? DEFAULT_BENCH_PATH;
  const file = await loadBenchmarks(path);
  const entry = file.models[id];
  if (entry === undefined) {
    const near = Object.keys(file.models)
      .filter((k) => k.toLowerCase().includes(id.toLowerCase()))
      .slice(0, 10);
    process.stderr.write(`No entry for '${id}' in ${path}.\n`);
    if (near.length > 0) {
      process.stderr.write('Did you mean:\n');
      for (const n of near) process.stderr.write(`  ${n}\n`);
    }
    process.exit(1);
  }
  describeEntry(id, entry, args.json === true);
}

interface DiffRow {
  id: string;
  status: 'added' | 'removed' | 'changed';
  oldQuality?: number;
  newQuality?: number;
  oldSource?: string;
  newSource?: string;
}

async function runDiff(args: ParsedArgs): Promise<void> {
  if (args.positional.length !== 2) {
    process.stderr.write('diff requires exactly 2 files: <old.json> <new.json>\n');
    process.exit(1);
  }
  const [oldPath, newPath] = args.positional;
  if (oldPath === undefined || newPath === undefined) return;
  const oldFile = await loadBenchmarks(oldPath);
  const newFile = await loadBenchmarks(newPath);
  const oldIds = new Set(Object.keys(oldFile.models));
  const newIds = new Set(Object.keys(newFile.models));
  const rows: DiffRow[] = [];
  for (const id of newIds) {
    if (!oldIds.has(id)) {
      const entry = newFile.models[id];
      rows.push({
        id,
        status: 'added',
        ...(entry?.quality !== undefined && { newQuality: entry.quality }),
        ...(entry?.qualitySource !== undefined && { newSource: entry.qualitySource }),
      });
    }
  }
  for (const id of oldIds) {
    if (!newIds.has(id)) {
      const entry = oldFile.models[id];
      rows.push({
        id,
        status: 'removed',
        ...(entry?.quality !== undefined && { oldQuality: entry.quality }),
        ...(entry?.qualitySource !== undefined && { oldSource: entry.qualitySource }),
      });
      continue;
    }
    const oldEntry = oldFile.models[id];
    const newEntry = newFile.models[id];
    if (oldEntry === undefined || newEntry === undefined) continue;
    const oldQ = oldEntry.quality;
    const newQ = newEntry.quality;
    if (oldQ !== newQ || oldEntry.qualitySource !== newEntry.qualitySource) {
      const row: DiffRow = {
        id,
        status: 'changed',
        ...(oldQ !== undefined && { oldQuality: oldQ }),
        ...(newQ !== undefined && { newQuality: newQ }),
        ...(oldEntry.qualitySource !== undefined && { oldSource: oldEntry.qualitySource }),
        ...(newEntry.qualitySource !== undefined && { newSource: newEntry.qualitySource }),
      };
      rows.push(row);
    }
  }
  if (args.json === true) {
    process.stdout.write(`${JSON.stringify(rows, null, 2)}\n`);
    return;
  }
  if (rows.length === 0) {
    process.stdout.write('No differences.\n');
    return;
  }
  const added = rows.filter((r) => r.status === 'added');
  const removed = rows.filter((r) => r.status === 'removed');
  const changed = rows.filter((r) => r.status === 'changed');
  process.stdout.write(`${added.length} added, ${removed.length} removed, ${changed.length} changed\n\n`);
  for (const r of added)
    process.stdout.write(`  + ${r.id}  quality=${r.newQuality ?? 'n/a'} (${r.newSource ?? 'n/a'})\n`);
  for (const r of removed)
    process.stdout.write(`  - ${r.id}  quality=${r.oldQuality ?? 'n/a'} (${r.oldSource ?? 'n/a'})\n`);
  for (const r of changed) {
    const oq = r.oldQuality === undefined ? 'n/a' : r.oldQuality.toFixed(3);
    const nq = r.newQuality === undefined ? 'n/a' : r.newQuality.toFixed(3);
    process.stdout.write(`  ~ ${r.id}  ${oq} (${r.oldSource ?? '?'}) → ${nq} (${r.newSource ?? '?'})\n`);
  }
}

function printHelp(): void {
  process.stdout.write(`llm-bench — public LLM benchmark aggregator

Usage:
  bun bin/llm-bench.ts fetch [--dry-run] [--dump-aa]
  bun bin/llm-bench.ts inspect <model-id> [--path <file>] [--json]
  bun bin/llm-bench.ts diff <old.json> <new.json> [--json]

Commands:
  fetch       Crawl AA + HF Open LLM Leaderboard, regenerate
              data/benchmarks.json. --dry-run prints without writing;
              --dump-aa dumps the first 50 AA records for inspection.
              Requires AA_API_KEY for AA source; HF is public.
  inspect     Print all benchmark sources' scores for one model id.
              --path overrides the benchmarks.json location.
  diff        Quality drift between two saved benchmarks.json files.
`);
}

const args = parseArgs(process.argv.slice(2));
switch (args.command) {
  case 'fetch':
    await runFetch(args);
    break;
  case 'inspect':
    await runInspect(args);
    break;
  case 'diff':
    await runDiff(args);
    break;
  default:
    printHelp();
}
