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
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import * as v from 'valibot';
import type { QualitySource } from '../src/registry';

const REPO_ROOT = resolve(import.meta.dir, '..');
const OUTPUT_PATH = resolve(REPO_ROOT, 'data/benchmarks.json');
const LOCK_PATH = resolve(REPO_ROOT, 'data/benchmarks.lock');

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

async function fetchHFPage(
  offset: number,
): Promise<{ rows: ReadonlyArray<{ fullname?: string; data: HFRow }>; bodyText: string }> {
  const url = `${HF_DATASETS_API}?dataset=${encodeURIComponent(HF_DATASET)}&config=default&split=train&offset=${offset}&length=${HF_PAGE_SIZE}`;
  // HF datasets-server rate-limits aggressively; widen the retry budget
  // so a transient 429 doesn't bail the whole refresh. 7 attempts with
  // exponential backoff (1s, 2s, 4s, 8s, 16s, 32s, 64s) = ~127s ceiling
  // per offset — long enough to wait out most rate-limit windows.
  for (let attempt = 0; attempt < 7; attempt++) {
    const resp = await fetch(url);
    if (resp.ok) {
      const bodyText = await resp.text();
      const json = JSON.parse(bodyText);
      const parsed = v.parse(HFPageSchema, json);
      return {
        bodyText,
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

/**
 * Walk every page of HF v2. No target filter — benchmarks.json is the
 * full HF leaderboard universe. Returns a map keyed by HF's `fullname`
 * (e.g. `meta-llama/Llama-3.2-1B-Instruct`), plus a sha256 over the
 * concatenated raw page bodies for the benchmarks.lock drift trail.
 */
export async function fetchHFLeaderboard(): Promise<{
  readonly rows: Map<string, HFRow>;
  readonly responseChecksum?: string;
  readonly fetchedAt?: string;
}> {
  const out = new Map<string, HFRow>();
  const fetchedAt = new Date().toISOString();
  const bodyChunks: string[] = [];
  for (let page = 0; page < HF_MAX_PAGES; page++) {
    let result: Awaited<ReturnType<typeof fetchHFPage>>;
    try {
      result = await fetchHFPage(page * HF_PAGE_SIZE);
    } catch (e) {
      console.warn(`[hf] page ${page} fetch failed: ${e instanceof Error ? e.message : String(e)}`);
      // Bail on the lock checksum too — a partial crawl would write a
      // checksum that doesn't represent any reproducible snapshot.
      return { rows: out };
    }
    bodyChunks.push(result.bodyText);
    if (result.rows.length === 0) break;
    for (const row of result.rows) {
      if (row.fullname === undefined) continue;
      out.set(row.fullname, row.data);
    }
    if (page % 10 === 9) {
      console.log(`[hf] page ${page}: cumulative ${out.size} rows`);
    }
  }
  console.log(`[hf] fetched ${out.size} rows total`);
  const responseChecksum = await sha256(bodyChunks.join('\n'));
  return { rows: out, responseChecksum, fetchedAt };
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

/**
 * Pull every model AA covers. No target filter — benchmarks.json is
 * the full AA universe. Keys are AA's `slug` (preferred — kebab-case,
 * canonical) with a fallback to `name` when slug is absent. Consumers
 * can look up by either.
 */
export async function fetchAA(fetchFn: typeof fetch = fetch): Promise<{
  readonly rows: Map<string, AARow>;
  readonly responseChecksum?: string;
  readonly fetchedAt?: string;
}> {
  const apiKey = process.env.AA_API_KEY;
  if (apiKey === undefined || apiKey === '') {
    console.log('[aa] skipped (no AA_API_KEY env var)');
    return { rows: new Map() };
  }

  const out = new Map<string, AARow>();
  try {
    const fetchedAt = new Date().toISOString();
    const resp = await fetchFn(AA_BASE_URL, { headers: { 'x-api-key': apiKey } });
    if (!resp.ok) {
      console.warn(`[aa] ${resp.status} ${resp.statusText} — falling back to HF only`);
      return { rows: out };
    }
    const bodyText = await resp.text();
    const responseChecksum = await sha256(bodyText);
    const json = JSON.parse(bodyText);
    const parsed = v.parse(AAResponseSchema, json);
    const models = Array.isArray(parsed) ? parsed : parsed.data;

    for (const model of models) {
      const row = extractAARow(model);
      if (row === null) continue;
      const key = model.slug ?? model.name;
      if (key === undefined) continue;
      out.set(key, row);
    }
    console.log(`[aa] fetched ${out.size} of ${models.length} models with intelligence scores`);
    return { rows: out, responseChecksum, fetchedAt };
  } catch (e) {
    console.warn(`[aa] fetch failed: ${e instanceof Error ? e.message : String(e)}`);
    return { rows: out };
  }
}

async function sha256(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// --------------------------------------------------------------------------
// Arena ELO (stubbed — DESIGN.md§Deferred).
// --------------------------------------------------------------------------
async function fetchArenaELO(): Promise<Map<string, number>> {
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
  readonly aa: ReadonlyMap<string, AARow>;
  readonly hf: ReadonlyMap<string, HFRow>;
  readonly arena: ReadonlyMap<string, number>;
  readonly existing: Record<string, BenchmarkEntry>;
}

export function buildBenchmarks(inputs: BuildInputs): BenchmarksFile {
  const { aa, hf, arena, existing } = inputs;
  const models: Record<string, BenchmarkEntry> = {};
  // Universe = union of every id AA returned, every id HF returned, and
  // every existing entry (to preserve editorial fallbacks). No external
  // target list — benchmarks.json IS the universe.
  const ids = new Set<string>([...aa.keys(), ...hf.keys(), ...arena.keys(), ...Object.keys(existing)]);
  for (const id of ids) {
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
  console.log('Refreshing benchmarks (full crawl: every AA model + every HF v2 row)…');

  const existing = await readExistingBenchmarks();
  const startedAt = new Date().toISOString();
  const [aaResult, hfResult, arena] = await Promise.all([fetchAA(), fetchHFLeaderboard(), fetchArenaELO()]);
  const out = buildBenchmarks({ aa: aaResult.rows, hf: hfResult.rows, arena, existing });

  // Summary log: provenance distribution across the refreshed set.
  const sourceCount: Record<QualitySource, number> = { aa: 0, 'hf-blend': 0, editorial: 0, unknown: 0 };
  for (const entry of Object.values(out.models)) {
    sourceCount[entry.qualitySource]++;
  }
  console.log(
    `\nProvenance: aa=${sourceCount.aa}  hf-blend=${sourceCount['hf-blend']}  editorial=${sourceCount.editorial}  unknown=${sourceCount.unknown}  total=${Object.keys(out.models).length}`,
  );

  const outputJson = `${JSON.stringify(out, null, 2)}\n`;
  const outputChecksum = await sha256(outputJson);

  const lock = {
    version: 1,
    generatedAt: out.generatedAt,
    startedAt,
    sources: {
      aa: {
        endpoint: AA_BASE_URL,
        modelCount: aaResult.rows.size,
        ...(aaResult.responseChecksum !== undefined && { responseChecksum: aaResult.responseChecksum }),
        ...(aaResult.fetchedAt !== undefined && { fetchedAt: aaResult.fetchedAt }),
      },
      hf: {
        dataset: HF_DATASET,
        endpoint: HF_DATASETS_API,
        rowCount: hfResult.rows.size,
        ...(hfResult.responseChecksum !== undefined && { responseChecksum: hfResult.responseChecksum }),
        ...(hfResult.fetchedAt !== undefined && { fetchedAt: hfResult.fetchedAt }),
      },
    },
    outputChecksum,
  };
  const lockJson = `${JSON.stringify(lock, null, 2)}\n`;

  if (dryRun) {
    console.log('\n--- DRY RUN [benchmarks.json head] ---');
    console.log(outputJson.slice(0, 2000));
    console.log('\n--- DRY RUN [benchmarks.lock] ---');
    console.log(lockJson);
    return;
  }

  await writeFile(OUTPUT_PATH, outputJson);
  console.log(`\nWrote ${OUTPUT_PATH}`);
  console.log(`  models: ${Object.keys(out.models).length}`);
  await writeFile(LOCK_PATH, lockJson);
  console.log(`Wrote ${LOCK_PATH}`);
  console.log(`  outputChecksum: ${outputChecksum.slice(0, 16)}…`);
}

if (import.meta.main) {
  main().catch((e: unknown) => {
    console.error(e);
    process.exit(1);
  });
}
