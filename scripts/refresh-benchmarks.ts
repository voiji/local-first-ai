#!/usr/bin/env bun
/**
 * Refresh src/registry/benchmarks.json from public benchmark sources.
 *
 * Sources:
 *   1. HuggingFace Open LLM Leaderboard v2 — composite score across IFEval,
 *      BBH, MATH, GPQA, MUSR, MMLU-PRO. Range 0–100. Public dataset:
 *      https://huggingface.co/datasets/open-llm-leaderboard/contents
 *
 *   2. LMSYS Arena ELO — human-preference rating. Range ~800–1500. NOT yet
 *      wired (the LMSYS leaderboard schema and dataset path keep changing).
 *      Stubbed; revisit when the upstream interface stabilises.
 *
 * Quality blend: 0.6 * normHF + 0.4 * normArena, falling back to whichever
 * source is available. Arena-only blends are slightly de-rated to reflect
 * the weaker signal (style preference vs benchmark accuracy).
 *
 * Usage:
 *   bun run scripts/refresh-benchmarks.ts             # writes JSON
 *   bun run scripts/refresh-benchmarks.ts --dry-run   # prints, doesn't write
 */
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import * as v from 'valibot';
import { ADAPTERS } from '../src/adapters';

const REPO_ROOT = resolve(import.meta.dir, '..');
const OUTPUT_PATH = resolve(REPO_ROOT, 'src/registry/benchmarks.json');

const HF_DATASETS_API = 'https://datasets-server.huggingface.co/rows';
const HF_DATASET = 'open-llm-leaderboard/contents';
const HF_PAGE_SIZE = 100;
const HF_MAX_PAGES = 100;

const HFRowSchema = v.object({
  row: v.object({
    fullname: v.optional(v.string()),
    'Average ⬆️': v.optional(v.number()),
  }),
});
const HFPageSchema = v.object({
  rows: v.array(HFRowSchema),
});

const BenchmarkEntrySchema = v.object({
  quality: v.pipe(v.number(), v.minValue(0), v.maxValue(1)),
  hfAverage: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(1))),
  arenaElo: v.optional(v.pipe(v.number(), v.minValue(0))),
  notes: v.optional(v.string()),
});

const BenchmarksFileSchema = v.object({
  generatedAt: v.string(),
  source: v.optional(v.string()),
  models: v.record(v.string(), BenchmarkEntrySchema),
});

interface BenchmarkEntry {
  quality: number;
  hfAverage?: number;
  arenaElo?: number;
  notes?: string;
}

interface BenchmarksFile {
  generatedAt: string;
  source: string;
  models: Record<string, BenchmarkEntry>;
}

function collectTargets(): ReadonlySet<string> {
  const out = new Set<string>();
  for (const adapter of ADAPTERS) {
    if (adapter.kind !== 'local') continue;
    for (const entry of adapter.catalog) {
      const base = adapter.baseModelIdFor(entry.id);
      if (base !== null) out.add(base);
    }
  }
  return out;
}

async function fetchHFPage(offset: number): Promise<{ rows: ReadonlyArray<{ fullname?: string; avg?: number }> }> {
  const url = `${HF_DATASETS_API}?dataset=${encodeURIComponent(HF_DATASET)}&config=default&split=train&offset=${offset}&length=${HF_PAGE_SIZE}`;
  for (let attempt = 0; attempt < 4; attempt++) {
    const resp = await fetch(url);
    if (resp.ok) {
      const json = await resp.json();
      const parsed = v.parse(HFPageSchema, json);
      return {
        rows: parsed.rows.map((r) => ({
          ...(r.row.fullname !== undefined && { fullname: r.row.fullname }),
          ...(r.row['Average ⬆️'] !== undefined && { avg: r.row['Average ⬆️'] }),
        })),
      };
    }
    if (resp.status === 429 || resp.status >= 500) {
      const backoff = 1000 * 2 ** attempt;
      console.warn(`[hf] ${resp.status} on offset ${offset}, retry in ${backoff}ms`);
      await new Promise((r) => setTimeout(r, backoff));
      continue;
    }
    throw new Error(`HF datasets-server ${resp.status}: ${url}`);
  }
  throw new Error(`HF datasets-server: gave up after retries on offset ${offset}`);
}

async function fetchHFLeaderboard(targets: ReadonlySet<string>): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const remaining = new Set(targets);
  for (let page = 0; page < HF_MAX_PAGES && remaining.size > 0; page++) {
    let result: Awaited<ReturnType<typeof fetchHFPage>>;
    try {
      result = await fetchHFPage(page * HF_PAGE_SIZE);
    } catch (e) {
      console.warn(`[hf] page ${page} fetch failed: ${e instanceof Error ? e.message : String(e)}`);
      break;
    }
    if (result.rows.length === 0) break;
    for (const row of result.rows) {
      if (row.fullname === undefined || row.avg === undefined) continue;
      if (!remaining.has(row.fullname)) continue;
      out.set(row.fullname, row.avg);
      remaining.delete(row.fullname);
    }
    console.log(`[hf] page ${page}: matched ${out.size}/${targets.size}, ${remaining.size} remaining`);
  }
  if (remaining.size > 0) {
    console.warn(`[hf] not found in leaderboard: ${[...remaining].join(', ')}`);
  }
  return out;
}

async function fetchArenaELO(_targets: ReadonlySet<string>): Promise<Map<string, number>> {
  // LMSYS Arena leaderboard schema and dataset path change often. The
  // historical path was lmarena-ai/chatbot-arena-leaderboard but that
  // moved to lmsys-org/, then to a Gradio Space-only API. Wire this when
  // the upstream stabilises; for now, blend HF-only.
  console.log('[arena] skipped (no stable public dataset wired)');
  return new Map();
}

/**
 * HF Open LLM Leaderboard v2 uses harder benchmarks (IFEval, BBH, MATH,
 * GPQA, MUSR, MMLU-PRO) — top frontier models score ~50/100, not 100/100.
 * Rescale so the practical ceiling maps to 1.0 instead of compressing
 * everything into the bottom half of [0,1].
 */
const HF_TOP_SCORE = 50;

function blendQuality(hfAverage: number | undefined, arenaElo: number | undefined): number {
  const hf = hfAverage !== undefined ? Math.min(1, hfAverage / HF_TOP_SCORE) : null;
  // Arena ELO ~800–1500 in practice; clamp+normalize.
  const arena = arenaElo !== undefined ? Math.max(0, Math.min(1, (arenaElo - 800) / 700)) : null;

  if (hf !== null && arena !== null) return Number((0.6 * hf + 0.4 * arena).toFixed(3));
  if (hf !== null) return Number(hf.toFixed(3));
  if (arena !== null) return Number((arena * 0.9).toFixed(3));
  throw new Error('blendQuality requires at least one signal');
}

async function readExistingBenchmarks(): Promise<Record<string, BenchmarkEntry>> {
  try {
    const raw = await readFile(OUTPUT_PATH, 'utf8');
    const parsed = v.safeParse(BenchmarksFileSchema, JSON.parse(raw));
    return parsed.success ? parsed.output.models : {};
  } catch {
    return {};
  }
}

function buildBenchmarks(
  targets: ReadonlySet<string>,
  hf: ReadonlyMap<string, number>,
  arena: ReadonlyMap<string, number>,
  existing: Record<string, BenchmarkEntry>,
): BenchmarksFile {
  const models: Record<string, BenchmarkEntry> = {};
  for (const id of targets) {
    const hfAvg = hf.get(id);
    const arenaScore = arena.get(id);
    if (hfAvg === undefined && arenaScore === undefined) {
      const prev = existing[id];
      if (prev) {
        console.warn(`[preserve] ${id} — no fresh benchmark signal; keeping existing entry`);
        models[id] = prev;
      } else {
        console.warn(`[skip] ${id} — no benchmark signal and no existing entry; add manually`);
      }
      continue;
    }
    const entry: BenchmarkEntry = {
      quality: blendQuality(hfAvg, arenaScore),
      ...(hfAvg !== undefined && { hfAverage: Number((hfAvg / 100).toFixed(3)) }),
      ...(arenaScore !== undefined && { arenaElo: arenaScore }),
    };
    models[id] = entry;
  }
  return {
    generatedAt: new Date().toISOString(),
    source: 'HuggingFace Open LLM Leaderboard v2 + (Arena ELO TODO)',
    models,
  };
}

async function main(): Promise<void> {
  const dryRun = process.argv.includes('--dry-run');
  const targets = collectTargets();
  console.log(`Refreshing benchmarks for ${targets.size} base models:`);
  for (const t of targets) console.log(`  - ${t}`);

  const existing = await readExistingBenchmarks();
  const hf = await fetchHFLeaderboard(targets);
  const arena = await fetchArenaELO(targets);
  const out = buildBenchmarks(targets, hf, arena, existing);

  if (dryRun) {
    console.log('\n--- DRY RUN ---');
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  await writeFile(OUTPUT_PATH, `${JSON.stringify(out, null, 2)}\n`);
  console.log(`\nWrote ${OUTPUT_PATH}`);
  console.log(`  models: ${Object.keys(out.models).length}`);
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
