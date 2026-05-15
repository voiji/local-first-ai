#!/usr/bin/env bun
/**
 * Refresh src/registry/benchmarks.json from public benchmark sources.
 *
 * Sources, in priority order for the composite `quality` derivation:
 *
 *   1. Artificial Analysis (AA) — `aaIntelligence` from their
 *      /data/llms/models endpoint. Cross-provider Intelligence Index
 *      (proprietary composite over GPQA Diamond, SciCode, MMMU-Pro,
 *      Humanity's Last Exam, GDPval-AA, others). Requires AA_API_KEY
 *      env var; gracefully skipped when absent.
 *
 *   2. HuggingFace Open LLM Leaderboard v2 — `hfAverage` + per-benchmark
 *      columns into `hfBenchmarks`. Public dataset; no auth required.
 *      Covers OSS models; misses cloud frontier.
 *
 *   3. LMSYS Arena ELO — `arenaElo`. NOT yet wired (dataset path keeps
 *      moving). Stubbed; reactivation criteria in docs/QUALITY_DATA.md.
 *
 * Composite derivation rule (matches DESIGN.md§Behavior§Ranking):
 *
 *   - If aaIntelligence present → quality = aaIntelligence, source = 'aa'
 *   - Else if hfAverage present → quality = hfAverage (or blended with
 *     arenaElo when both present), source = 'hf-blend'
 *   - Else → preserve existing editorial entry, source = 'editorial'
 *
 * Usage:
 *   bun run scripts/refresh-benchmarks.ts             # writes JSON
 *   bun run scripts/refresh-benchmarks.ts --dry-run   # prints, doesn't write
 *   bun run scripts/refresh-benchmarks.ts --dump-aa   # diagnostic: dumps
 *                                                       first 50 AA records
 *                                                       with names + slugs
 *                                                       (needs AA_API_KEY)
 *
 * Environment:
 *   AA_API_KEY — Artificial Analysis API key. Free tier (1000 req/day)
 *                via https://artificialanalysis.ai/. Optional; if absent
 *                the script logs `[aa] skipped` and falls back to HF.
 */
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import * as v from 'valibot';
import { ADAPTERS } from '../src/adapters';
import type { QualitySource } from '../src/registry';
import { IncludeListSchema } from './catalog-resolve';

const REPO_ROOT = resolve(import.meta.dir, '..');
const OUTPUT_PATH = resolve(REPO_ROOT, 'src/registry/benchmarks.json');

// --------------------------------------------------------------------------
// HuggingFace Open LLM Leaderboard v2 (free, public).
// --------------------------------------------------------------------------
const HF_DATASETS_API = 'https://datasets-server.huggingface.co/rows';
const HF_DATASET = 'open-llm-leaderboard/contents';
const HF_PAGE_SIZE = 100;
const HF_MAX_PAGES = 100;
/** HF v2's effective ceiling — top instruction-tuned models top out near 50/100. */
const HF_TOP_SCORE = 50;

const HFRowSchema = v.object({
  row: v.object({
    fullname: v.optional(v.string()),
    'Average ⬆️': v.optional(v.number()),
    IFEval: v.optional(v.number()),
    BBH: v.optional(v.number()),
    'MATH Lvl 5': v.optional(v.number()),
    GPQA: v.optional(v.number()),
    MUSR: v.optional(v.number()),
    'MMLU-PRO': v.optional(v.number()),
  }),
});
const HFPageSchema = v.object({ rows: v.array(HFRowSchema) });

interface HFRow {
  average?: number;
  hfBenchmarks?: {
    ifeval?: number;
    bbh?: number;
    math?: number;
    gpqa?: number;
    musr?: number;
    mmluPro?: number;
  };
}

async function fetchHFPage(offset: number): Promise<{ rows: ReadonlyArray<{ fullname?: string; data: HFRow }> }> {
  const url = `${HF_DATASETS_API}?dataset=${encodeURIComponent(HF_DATASET)}&config=default&split=train&offset=${offset}&length=${HF_PAGE_SIZE}`;
  // HF datasets-server rate-limits aggressively; widen the retry budget
  // so a transient 429 doesn't bail the whole refresh. 7 attempts with
  // exponential backoff (1s, 2s, 4s, 8s, 16s, 32s, 64s) = ~127s ceiling
  // per offset — long enough to wait out most rate-limit windows.
  for (let attempt = 0; attempt < 7; attempt++) {
    const resp = await fetch(url);
    if (resp.ok) {
      const json = await resp.json();
      const parsed = v.parse(HFPageSchema, json);
      return {
        rows: parsed.rows.map((r) => {
          const benchmarks: NonNullable<HFRow['hfBenchmarks']> = {};
          if (r.row.IFEval !== undefined) benchmarks.ifeval = Number((r.row.IFEval / 100).toFixed(3));
          if (r.row.BBH !== undefined) benchmarks.bbh = Number((r.row.BBH / 100).toFixed(3));
          if (r.row['MATH Lvl 5'] !== undefined) benchmarks.math = Number((r.row['MATH Lvl 5'] / 100).toFixed(3));
          if (r.row.GPQA !== undefined) benchmarks.gpqa = Number((r.row.GPQA / 100).toFixed(3));
          if (r.row.MUSR !== undefined) benchmarks.musr = Number((r.row.MUSR / 100).toFixed(3));
          if (r.row['MMLU-PRO'] !== undefined) benchmarks.mmluPro = Number((r.row['MMLU-PRO'] / 100).toFixed(3));
          const data: HFRow = {};
          if (r.row['Average ⬆️'] !== undefined) data.average = r.row['Average ⬆️'];
          if (Object.keys(benchmarks).length > 0) data.hfBenchmarks = benchmarks;
          const out: { fullname?: string; data: HFRow } = { data };
          if (r.row.fullname !== undefined) out.fullname = r.row.fullname;
          return out;
        }),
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

export async function fetchHFLeaderboard(targets: ReadonlySet<string>): Promise<Map<string, HFRow>> {
  const out = new Map<string, HFRow>();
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
      if (row.fullname === undefined || !remaining.has(row.fullname)) continue;
      out.set(row.fullname, row.data);
      remaining.delete(row.fullname);
    }
    if (page % 10 === 9 || remaining.size === 0) {
      console.log(`[hf] page ${page}: matched ${out.size}/${targets.size}`);
    }
  }
  if (remaining.size > 0) {
    console.warn(`[hf] not found: ${[...remaining].join(', ')}`);
  }
  return out;
}

// --------------------------------------------------------------------------
// Artificial Analysis Intelligence Index.
// --------------------------------------------------------------------------
const AA_BASE_URL = 'https://artificialanalysis.ai/api/v2/data/llms/models';

/**
 * Best-effort schema for AA's `/data/llms/models` response. The exact
 * field names vary across AA's API revisions; we validate loosely
 * (Valibot accepts unknown extra keys) and pull the fields we need.
 * If AA returns a different shape, Valibot reports it clearly on the
 * first run.
 */
const AAModelSchema = v.looseObject({
  name: v.optional(v.string()),
  slug: v.optional(v.string()),
  // AA's actual field paths (verified via --dump-aa). The composite is on
  // a 0–100 scale (top frontier models ~60–70 at time of writing).
  // Older shapes (`intelligence_index` top-level, `evaluations.intelligence`)
  // kept as fallbacks in case AA restructures.
  evaluations: v.optional(
    v.looseObject({
      artificial_analysis_intelligence_index: v.optional(v.nullable(v.number())),
      intelligence: v.optional(v.nullable(v.number())),
    }),
  ),
  intelligence_index: v.optional(v.nullable(v.number())),
  // Pricing: USD per 1M tokens. `price_1m_blended_3_to_1` is AA's
  // composite (3:1 input:output blend) used to derive costTier bands.
  pricing: v.optional(
    v.looseObject({
      price_1m_blended_3_to_1: v.optional(v.nullable(v.number())),
      price_1m_input_tokens: v.optional(v.nullable(v.number())),
      price_1m_output_tokens: v.optional(v.nullable(v.number())),
    }),
  ),
  // Median time to first token in seconds — used to derive
  // typicalFirstTokenMs.
  median_time_to_first_token_seconds: v.optional(v.nullable(v.number())),
});
const AAResponseSchema = v.union([v.array(AAModelSchema), v.looseObject({ data: v.array(AAModelSchema) })]);

interface AARow {
  /** Intelligence Index normalized to [0, 1]. */
  intelligence: number;
  /**
   * AA's blended price per 1M tokens (3:1 input:output mix). USD.
   * Used to derive costTier bands in catalog assembly.
   */
  pricePerMTok?: number;
  /**
   * Median time-to-first-token in seconds — used to derive
   * typicalFirstTokenMs (× 1000) in catalog assembly.
   */
  timeToFirstTokenSeconds?: number;
}

function extractAAIntelligence(model: v.InferOutput<typeof AAModelSchema>): number | null {
  const raw =
    model.evaluations?.artificial_analysis_intelligence_index ??
    model.evaluations?.intelligence ??
    model.intelligence_index;
  if (raw === undefined || raw === null) return null;
  // AA reports the composite on 0–100; normalize to [0, 1] for storage.
  return Math.max(0, Math.min(1, raw / 100));
}

function extractAARow(model: v.InferOutput<typeof AAModelSchema>): AARow | null {
  const intelligence = extractAAIntelligence(model);
  if (intelligence === null) return null;
  const row: AARow = { intelligence };
  const price = model.pricing?.price_1m_blended_3_to_1;
  if (price !== undefined && price !== null && price >= 0) row.pricePerMTok = price;
  const ttft = model.median_time_to_first_token_seconds;
  if (ttft !== undefined && ttft !== null && ttft >= 0) row.timeToFirstTokenSeconds = ttft;
  return row;
}

export async function fetchAA(
  targets: ReadonlySet<string>,
  fetchFn: typeof fetch = fetch,
): Promise<Map<string, AARow>> {
  const apiKey = process.env.AA_API_KEY;
  if (apiKey === undefined || apiKey === '') {
    console.log('[aa] skipped (no AA_API_KEY env var)');
    return new Map();
  }

  const out = new Map<string, AARow>();
  try {
    const resp = await fetchFn(AA_BASE_URL, { headers: { 'x-api-key': apiKey } });
    if (!resp.ok) {
      console.warn(`[aa] ${resp.status} ${resp.statusText} — falling back to HF only`);
      return out;
    }
    const json = await resp.json();
    const parsed = v.parse(AAResponseSchema, json);
    const models = Array.isArray(parsed) ? parsed : parsed.data;

    // Lookup is by both `name` and `slug`. Targets come from
    // collectTargets() which returns HF base ids like
    // `meta-llama/Llama-3.2-1B-Instruct`. AA may match either field;
    // try both, case-insensitive.
    const targetsLower = new Set([...targets].map((t) => t.toLowerCase()));
    for (const model of models) {
      const row = extractAARow(model);
      if (row === null) continue;
      const candidates = [model.name, model.slug].filter((s): s is string => s !== undefined);
      for (const candidate of candidates) {
        if (targetsLower.has(candidate.toLowerCase())) {
          const matched = [...targets].find((t) => t.toLowerCase() === candidate.toLowerCase());
          if (matched !== undefined) {
            out.set(matched, row);
          }
        }
      }
    }
    console.log(`[aa] matched ${out.size}/${targets.size}`);
    if (out.size === 0 && models.length > 0) {
      console.warn(`[aa] response has ${models.length} models but none matched targets — check naming`);
      console.warn(
        `[aa] sample AA names: ${models
          .slice(0, 5)
          .map((m) => m.name ?? m.slug)
          .join(', ')}`,
      );
    }
  } catch (e) {
    console.warn(`[aa] fetch failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  return out;
}

// --------------------------------------------------------------------------
// Arena ELO (stubbed — DESIGN.md§Deferred).
// --------------------------------------------------------------------------
async function fetchArenaELO(_targets: ReadonlySet<string>): Promise<Map<string, number>> {
  console.log('[arena] skipped (no stable public dataset wired — see docs/QUALITY_DATA.md)');
  return new Map();
}

// --------------------------------------------------------------------------
// Composite derivation.
// --------------------------------------------------------------------------

export interface SourceInputs {
  readonly aaIntelligence?: number;
  readonly hfAverage?: number;
  readonly arenaElo?: number;
}

export interface CompositeResult {
  readonly quality: number;
  readonly qualitySource: QualitySource;
}

/**
 * Derive `{quality, qualitySource}` per the DESIGN.md§Ranking rule.
 * Pure function — no I/O. Used by the orchestrator and tested
 * independently.
 *
 * AA wins outright when present (it's a calibrated cross-provider
 * composite). HF blends with Arena when both are present; otherwise
 * a single-source HF or Arena number is used with a confidence
 * penalty (-5% for HF-only, -10% for Arena-only) reflecting the
 * weaker calibration.
 */
export function compositeFrom(s: SourceInputs): CompositeResult | null {
  if (s.aaIntelligence !== undefined) {
    return { quality: Number(s.aaIntelligence.toFixed(3)), qualitySource: 'aa' };
  }
  const hf = s.hfAverage !== undefined ? Math.min(1, s.hfAverage / HF_TOP_SCORE) : null;
  const arena = s.arenaElo !== undefined ? Math.max(0, Math.min(1, (s.arenaElo - 800) / 700)) : null;
  if (hf !== null && arena !== null) {
    return { quality: Number((0.6 * hf + 0.4 * arena).toFixed(3)), qualitySource: 'hf-blend' };
  }
  if (hf !== null) {
    // -5% confidence penalty for single-source HF.
    return { quality: Number((hf * 0.95).toFixed(3)), qualitySource: 'hf-blend' };
  }
  if (arena !== null) {
    // -10% confidence penalty for Arena-only (preference signal weaker
    // than benchmark accuracy).
    return { quality: Number((arena * 0.9).toFixed(3)), qualitySource: 'hf-blend' };
  }
  return null;
}

// --------------------------------------------------------------------------
// File-level types + I/O.
// --------------------------------------------------------------------------

const HFBenchmarksSchema = v.object({
  ifeval: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(1))),
  bbh: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(1))),
  math: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(1))),
  gpqa: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(1))),
  musr: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(1))),
  mmluPro: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(1))),
});

const BenchmarkEntrySchema = v.object({
  quality: v.pipe(v.number(), v.minValue(0), v.maxValue(1)),
  qualitySource: v.optional(v.picklist(['aa', 'hf-blend', 'editorial', 'unknown']), 'editorial'),
  aaIntelligence: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(1))),
  /**
   * USD per 1M tokens, AA's blended 3:1 (input:output) composite.
   * Used by catalog assembly to derive costTier bands.
   */
  aaPricePerMTok: v.optional(v.pipe(v.number(), v.minValue(0))),
  /**
   * Median time-to-first-token in seconds, from AA. Used by catalog
   * assembly to derive typicalFirstTokenMs (× 1000).
   */
  aaTimeToFirstTokenSeconds: v.optional(v.pipe(v.number(), v.minValue(0))),
  hfAverage: v.optional(v.pipe(v.number(), v.minValue(0), v.maxValue(1))),
  hfBenchmarks: v.optional(HFBenchmarksSchema),
  arenaElo: v.optional(v.pipe(v.number(), v.minValue(0))),
  notes: v.optional(v.string()),
});

const BenchmarksFileSchema = v.object({
  generatedAt: v.string(),
  source: v.optional(v.string()),
  models: v.record(v.string(), BenchmarkEntrySchema),
});

type BenchmarkEntry = v.InferOutput<typeof BenchmarkEntrySchema>;
type BenchmarksFile = v.InferOutput<typeof BenchmarksFileSchema>;

/**
 * Targets the refresh fetches benchmark data for. Two sources:
 *
 *   1. Local adapters → HuggingFace base model ids (e.g.
 *      `meta-llama/Llama-3.2-1B-Instruct`). Looked up by HF base id
 *      against the HF Open LLM Leaderboard.
 *   2. Cloud `*-include.json` → `aaSlug` fields (e.g.
 *      `claude-opus-4-7-non-reasoning`). Looked up by slug against AA's
 *      /data/llms/models. Cloud entries without an aaSlug stay
 *      editorial — present in catalog JSON with the hand-curated
 *      `quality` literal.
 *
 * benchmarks.json indexes both namespaces in one map keyed by the
 * lookup string. qualityFor returns the score regardless of which
 * source populated the entry; resolveQuality in catalog-resolve.ts
 * picks the right key per include entry.
 */
interface Targets {
  readonly hf: ReadonlySet<string>;
  readonly aa: ReadonlySet<string>;
}

async function collectTargets(): Promise<Targets> {
  const hf = new Set<string>();
  const aa = new Set<string>();
  // Local adapters → HF base ids.
  for (const adapter of ADAPTERS) {
    if (adapter.kind !== 'local') continue;
    for (const entry of adapter.catalog) {
      const base = adapter.baseModelIdFor(entry.id);
      if (base !== null) hf.add(base);
    }
  }
  // Cloud include.json files → AA slugs (preferred source) and HF
  // base ids (fallback source). Both populate benchmarks.json so the
  // catalog resolver hits AA first then falls through to HF before the
  // literal `quality` fallback.
  const adaptersDir = resolve(REPO_ROOT, 'src/adapters');
  const files = await readdir(adaptersDir);
  for (const file of files) {
    if (!file.endsWith('-include.json')) continue;
    try {
      const raw = await readFile(resolve(adaptersDir, file), 'utf-8');
      const parsed = v.parse(IncludeListSchema, JSON.parse(raw));
      for (const entry of parsed) {
        if (entry.aaSlug !== undefined) aa.add(entry.aaSlug);
        if (entry.baseModelId !== undefined) hf.add(entry.baseModelId);
      }
    } catch (err) {
      console.warn(`[collectTargets] failed to read ${file}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return { hf, aa };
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

interface BuildInputs {
  readonly targets: ReadonlySet<string>;
  readonly aa: ReadonlyMap<string, AARow>;
  readonly hf: ReadonlyMap<string, HFRow>;
  readonly arena: ReadonlyMap<string, number>;
  readonly existing: Record<string, BenchmarkEntry>;
}

export function buildBenchmarks(inputs: BuildInputs): BenchmarksFile {
  const { targets, aa, hf, arena, existing } = inputs;
  const models: Record<string, BenchmarkEntry> = {};
  for (const id of targets) {
    const aaRow = aa.get(id);
    const hfRow = hf.get(id);
    const arenaElo = arena.get(id);

    // compositeFrom takes hfAverage on its raw 0–100 scale and normalizes
    // internally (HF_TOP_SCORE ceiling). Don't pre-divide here — that
    // produced a double-normalization bug where Llama-3.1-8B came out at
    // quality 0.005 instead of ~0.226. Stored field is still /100
    // normalized to satisfy the [0,1] schema constraint.
    const composite = compositeFrom({
      ...(aaRow !== undefined && { aaIntelligence: aaRow.intelligence }),
      ...(hfRow?.average !== undefined && { hfAverage: hfRow.average }),
      ...(arenaElo !== undefined && { arenaElo }),
    });

    if (composite === null) {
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
      quality: composite.quality,
      qualitySource: composite.qualitySource,
      ...(aaRow !== undefined && { aaIntelligence: Number(aaRow.intelligence.toFixed(3)) }),
      ...(aaRow?.pricePerMTok !== undefined && { aaPricePerMTok: aaRow.pricePerMTok }),
      ...(aaRow?.timeToFirstTokenSeconds !== undefined && {
        aaTimeToFirstTokenSeconds: aaRow.timeToFirstTokenSeconds,
      }),
      ...(hfRow?.average !== undefined && { hfAverage: Number((hfRow.average / 100).toFixed(3)) }),
      ...(hfRow?.hfBenchmarks !== undefined && { hfBenchmarks: hfRow.hfBenchmarks }),
      ...(arenaElo !== undefined && { arenaElo }),
    };
    models[id] = entry;
  }
  return {
    generatedAt: new Date().toISOString(),
    source: 'AA Intelligence Index + HF Open LLM Leaderboard v2 (+ Arena TODO)',
    models,
  };
}

// --------------------------------------------------------------------------
// Orchestrator + CLI.
// --------------------------------------------------------------------------

async function dumpAA(): Promise<void> {
  const apiKey = process.env.AA_API_KEY;
  if (apiKey === undefined || apiKey === '') {
    console.error('[dump-aa] AA_API_KEY env var is required');
    process.exit(1);
  }
  console.log(`[dump-aa] GET ${AA_BASE_URL}`);
  const resp = await fetch(AA_BASE_URL, { headers: { 'x-api-key': apiKey } });
  if (!resp.ok) {
    console.error(`[dump-aa] ${resp.status} ${resp.statusText}`);
    const body = await resp.text();
    console.error(`[dump-aa] body: ${body.slice(0, 500)}`);
    process.exit(1);
  }
  const json = await resp.json();

  // First — print the raw top-level shape so we know whether it's an
  // array, { data: [...] }, or something else.
  const topKeys = Array.isArray(json) ? `<array of ${json.length}>` : Object.keys(json).join(', ');
  console.log(`[dump-aa] top-level: ${topKeys}`);

  // Parse loosely.
  const parsed = v.parse(AAResponseSchema, json);
  const models = Array.isArray(parsed) ? parsed : parsed.data;
  console.log(`[dump-aa] total models: ${models.length}`);
  console.log('');

  // Print first 50 with all extracted fields. Also peek at the first
  // raw record to see what other fields exist that the schema didn't
  // capture (slug variations, provider info, etc.). Narrow via
  // Valibot rather than casting to satisfy the no-cast rule.
  const RawEnvelope = v.union([v.array(v.unknown()), v.looseObject({ data: v.array(v.unknown()) })]);
  const rawParsed = v.parse(RawEnvelope, json);
  const raw = Array.isArray(rawParsed) ? rawParsed : rawParsed.data;
  if (raw.length > 0) {
    console.log('[dump-aa] first raw record (all keys):');
    console.log(JSON.stringify(raw[0], null, 2));
    console.log('');
  }

  const limit = process.argv.includes('--all') ? models.length : 50;
  console.log(`[dump-aa] ${process.argv.includes('--all') ? 'all' : 'first 50'} parsed records:`);
  console.log('idx  intelligence  name / slug');
  console.log('---  ------------  -----------');
  for (let i = 0; i < Math.min(limit, models.length); i++) {
    const m = models[i];
    if (m === undefined) continue;
    const intel = extractAAIntelligence(m);
    const intelStr = intel === null ? '  -  ' : intel.toFixed(3);
    const name = m.name ?? '(no name)';
    const slug = m.slug !== undefined ? ` [slug: ${m.slug}]` : '';
    console.log(`${String(i).padStart(3)}  ${intelStr}        ${name}${slug}`);
  }
}

async function main(): Promise<void> {
  if (process.argv.includes('--dump-aa')) {
    await dumpAA();
    return;
  }
  const dryRun = process.argv.includes('--dry-run');
  const { hf: hfTargets, aa: aaTargets } = await collectTargets();
  console.log(`Refreshing benchmarks: ${hfTargets.size} HF target(s), ${aaTargets.size} AA target(s):`);
  console.log('  HF:');
  for (const t of hfTargets) console.log(`    - ${t}`);
  console.log('  AA:');
  for (const t of aaTargets) console.log(`    - ${t}`);

  // benchmarks.json is one map keyed by either an HF base id or an
  // AA slug — they live in disjoint namespaces (HF uses provider/Camel-
  // Case-Model-Name; AA uses lowercase-kebab-slug). Union both target
  // sets for buildBenchmarks; the per-source fetchers query their own.
  const allTargets = new Set([...hfTargets, ...aaTargets]);
  const existing = await readExistingBenchmarks();
  const [aa, hf, arena] = await Promise.all([
    fetchAA(aaTargets),
    fetchHFLeaderboard(hfTargets),
    fetchArenaELO(allTargets),
  ]);
  const out = buildBenchmarks({ targets: allTargets, aa, hf, arena, existing });

  // Summary log: provenance distribution across the refreshed set.
  const sourceCount: Record<QualitySource, number> = { aa: 0, 'hf-blend': 0, editorial: 0, unknown: 0 };
  for (const entry of Object.values(out.models)) {
    sourceCount[entry.qualitySource]++;
  }
  console.log(
    `\nProvenance: aa=${sourceCount.aa}  hf-blend=${sourceCount['hf-blend']}  editorial=${sourceCount.editorial}  unknown=${sourceCount.unknown}`,
  );

  if (dryRun) {
    console.log('\n--- DRY RUN ---');
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  await writeFile(OUTPUT_PATH, `${JSON.stringify(out, null, 2)}\n`);
  console.log(`\nWrote ${OUTPUT_PATH}`);
  console.log(`  models: ${Object.keys(out.models).length}`);
}

if (import.meta.main) {
  main().catch((e: unknown) => {
    console.error(e);
    process.exit(1);
  });
}
