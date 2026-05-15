#!/usr/bin/env bun
/**
 * Diagnostic: does per-capability scoring shift smart-llm's rankings
 * vs the current scalar `quality`? Pulls per-benchmark scores from HF
 * Open LLM Leaderboard v2, buckets them into smart-llm's capability
 * dimensions, simulates rankings under realistic call shapes, and
 * reports top-1 / top-3 shift rates plus example shifts.
 *
 * Scope: LOCAL models only. The 8 local base models in the registry
 * are the only ones with uniform per-benchmark public data. Cloud
 * frontier scores are hand-curated scalars; per-capability cloud
 * data would require multi-day hand-curation. This test answers
 * "would per-capability matter for local-only routing?" — which is
 * where capability gaps are real (small models vary widely).
 *
 * NOT shipped with the library. Pure decision-support output.
 *
 * Capability buckets (mapped to smart-llm's inferred capabilities):
 *
 *   base        — composite (Average ⬆️). Applies when no specific
 *                 capability is required.
 *   tools       — proxy: BBH (multi-step instruction following with
 *                 structured outputs). Used when call has tools.
 *   json        — proxy: IFEval (strict format/instruction adherence).
 *                 Used when call has responseFormat: 'json'.
 *   reasoning   — composite: avg(BBH, GPQA, MUSR, MATH Lvl 5). Not
 *                 currently a smart-llm capability bit, included as
 *                 a "would this matter if we added it?" signal.
 *
 * vision / longContext skipped — no local model in the registry is
 * vision-capable, and HF v2 has no long-context benchmark.
 *
 * Usage:
 *   bun run scripts/per-capability-shift.ts
 */
import * as v from 'valibot';
import { ADAPTERS } from '../src/adapters';
import type { RegistryEntry } from '../src/registry';

const HF_DATASETS_API = 'https://datasets-server.huggingface.co/rows';
const HF_DATASET = 'open-llm-leaderboard/contents';
const HF_PAGE_SIZE = 100;
const HF_MAX_PAGES = 100;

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

interface BenchmarkRow {
  average?: number;
  ifeval?: number;
  bbh?: number;
  math?: number;
  gpqa?: number;
  musr?: number;
  mmluPro?: number;
}

async function fetchHFPage(
  offset: number,
): Promise<{ rows: ReadonlyArray<{ fullname?: string; data: BenchmarkRow }> }> {
  const url = `${HF_DATASETS_API}?dataset=${encodeURIComponent(HF_DATASET)}&config=default&split=train&offset=${offset}&length=${HF_PAGE_SIZE}`;
  for (let attempt = 0; attempt < 4; attempt++) {
    const resp = await fetch(url);
    if (resp.ok) {
      const json = await resp.json();
      const parsed = v.parse(HFPageSchema, json);
      return {
        rows: parsed.rows.map((r) => ({
          ...(r.row.fullname !== undefined && { fullname: r.row.fullname }),
          data: {
            ...(r.row['Average ⬆️'] !== undefined && { average: r.row['Average ⬆️'] }),
            ...(r.row.IFEval !== undefined && { ifeval: r.row.IFEval }),
            ...(r.row.BBH !== undefined && { bbh: r.row.BBH }),
            ...(r.row['MATH Lvl 5'] !== undefined && { math: r.row['MATH Lvl 5'] }),
            ...(r.row.GPQA !== undefined && { gpqa: r.row.GPQA }),
            ...(r.row.MUSR !== undefined && { musr: r.row.MUSR }),
            ...(r.row['MMLU-PRO'] !== undefined && { mmluPro: r.row['MMLU-PRO'] }),
          },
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

async function fetchAll(targets: ReadonlySet<string>): Promise<Map<string, BenchmarkRow>> {
  const out = new Map<string, BenchmarkRow>();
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
      if (row.fullname === undefined) continue;
      if (!remaining.has(row.fullname)) continue;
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

/** Map raw HF v2 benchmark scores (0–100) to smart-llm capability slots in [0,1]. */
const HF_TOP_SCORE = 50; // HF v2 ceiling is ~50; same convention as refresh-benchmarks.ts
function clamp01(x: number): number {
  return Math.max(0, Math.min(1, x));
}
function norm(score: number | undefined): number | null {
  return score === undefined ? null : clamp01(score / HF_TOP_SCORE);
}
function avgDefined(...xs: Array<number | null>): number | null {
  const present = xs.filter((x): x is number => x !== null);
  if (present.length === 0) return null;
  return present.reduce((a, b) => a + b, 0) / present.length;
}

interface CapScores {
  base: number;
  tools: number;
  json: number;
  reasoning: number;
}

function mapToCapabilities(row: BenchmarkRow, fallback: number): CapScores {
  const base = norm(row.average) ?? fallback;
  const tools = norm(row.bbh) ?? base;
  const json = norm(row.ifeval) ?? base;
  const reasoning = avgDefined(norm(row.bbh), norm(row.gpqa), norm(row.musr), norm(row.math)) ?? base;
  return { base, tools, json, reasoning };
}

/** Per-call required capabilities — matches src/pipeline/capability.ts shape. */
interface RequiredCaps {
  tools: boolean;
  json: boolean;
}

/** Score a model for a call given inferred caps. avg of applicable bits + base. */
function scoreFor(caps: CapScores, required: RequiredCaps): number {
  const dims: number[] = [caps.base];
  if (required.tools) dims.push(caps.tools);
  if (required.json) dims.push(caps.json);
  return dims.reduce((a, b) => a + b, 0) / dims.length;
}

function collectLocalEntries(): readonly (RegistryEntry & { baseModelId: string })[] {
  const out: (RegistryEntry & { baseModelId: string })[] = [];
  for (const adapter of ADAPTERS) {
    if (adapter.kind !== 'local') continue;
    for (const entry of adapter.catalog) {
      const baseModelId = adapter.baseModelIdFor(entry.id);
      if (baseModelId === null) continue;
      out.push({ ...entry, baseModelId });
    }
  }
  return out;
}

function topNIds(entries: readonly { id: string }[], n: number): string[] {
  return entries.slice(0, n).map((e) => e.id);
}
function setsEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const s = new Set(a);
  return b.every((x) => s.has(x));
}

interface ShiftCase {
  callShape: string;
  was: string;
  now: string;
  scalarTop3: string[];
  capTop3: string[];
}

const CALL_SHAPES: ReadonlyArray<{ name: string; required: RequiredCaps }> = [
  { name: 'bare', required: { tools: false, json: false } },
  { name: 'tools-only', required: { tools: true, json: false } },
  { name: 'json-only', required: { tools: false, json: true } },
  { name: 'tools+json', required: { tools: true, json: true } },
];

async function main(): Promise<void> {
  const entries = collectLocalEntries();
  console.log(`\n=== Per-capability shift analysis ===`);
  console.log(`Local models in registry: ${entries.length}\n`);

  const targets = new Set(entries.map((e) => e.baseModelId));
  console.log(`Fetching HF Open LLM v2 per-benchmark for ${targets.size} base models…`);
  const hf = await fetchAll(targets);

  // Build capability scores for each model. Fallback is the scalar
  // quality already in the registry, used when HF data is sparse.
  type CapsEntry = CapScores & { scalar: number; baseModelId: string };
  const modelCaps = new Map<string, CapsEntry>();
  for (const entry of entries) {
    const row = hf.get(entry.baseModelId) ?? {};
    const caps = mapToCapabilities(row, entry.quality);
    modelCaps.set(entry.id, { ...caps, scalar: entry.quality, baseModelId: entry.baseModelId });
  }
  const lookupCaps = (id: string): CapsEntry => {
    const result = modelCaps.get(id);
    if (!result) throw new Error(`Missing capability scores for ${id}`);
    return result;
  };

  const BENCHMARK_KEY_COUNT = 7; // BenchmarkRow optional fields; kept in sync manually
  console.log(`\nCoverage per model:`);
  for (const entry of entries) {
    const row = hf.get(entry.baseModelId) ?? {};
    const have = Object.entries(row)
      .filter(([, v]) => v !== undefined)
      .map(([k]) => k);
    console.log(
      `  ${entry.id.padEnd(45)} scalar=${entry.quality.toFixed(3)} hf=${have.length}/${BENCHMARK_KEY_COUNT} (${have.join(',')})`,
    );
  }

  // Three rankings per call shape:
  //   A. stale-scalar  — current benchmarks.json `quality` (marked
  //      "baseline before HF refresh" in notes; intuition-curated)
  //   B. fresh-scalar  — HF Average (what refresh-benchmarks.ts would
  //      write — the apples-to-apples comparison for "would a scalar
  //      refresh fix this without per-capability complexity?")
  //   C. per-capability — applicable-bits composite from HF v2 columns
  //
  // The honest question is B vs C: does per-cap add signal beyond a
  // properly-refreshed composite scalar? A vs C inflates the result by
  // counting stale-data bugs as architectural wins.
  let totalCases = 0;
  let aVsCShifts = 0;
  let bVsCShifts = 0;
  let bVsCTop3Shifts = 0;
  const exampleAvsC: ShiftCase[] = [];
  const exampleBvsC: ShiftCase[] = [];

  for (const shape of CALL_SHAPES) {
    const eligible = entries.filter((e) => {
      if (shape.required.tools && !e.capabilities.tools) return false;
      if (shape.required.json && !e.capabilities.json) return false;
      return true;
    });
    if (eligible.length < 2) continue;
    totalCases++;

    const rankedA = [...eligible].sort((a, b) => b.quality - a.quality);
    const rankedB = [...eligible].sort((a, b) => lookupCaps(b.id).base - lookupCaps(a.id).base);
    const rankedC = [...eligible].sort(
      (a, b) => scoreFor(lookupCaps(b.id), shape.required) - scoreFor(lookupCaps(a.id), shape.required),
    );

    const aTop1 = rankedA[0]?.id ?? '';
    const bTop1 = rankedB[0]?.id ?? '';
    const cTop1 = rankedC[0]?.id ?? '';
    const bTop3 = topNIds(rankedB, 3);
    const cTop3 = topNIds(rankedC, 3);

    if (aTop1 !== cTop1) {
      aVsCShifts++;
      exampleAvsC.push({
        callShape: shape.name,
        was: aTop1,
        now: cTop1,
        scalarTop3: topNIds(rankedA, 3),
        capTop3: cTop3,
      });
    }
    if (bTop1 !== cTop1) {
      bVsCShifts++;
      exampleBvsC.push({
        callShape: shape.name,
        was: bTop1,
        now: cTop1,
        scalarTop3: bTop3,
        capTop3: cTop3,
      });
    }
    if (!setsEqual(bTop3, cTop3)) bVsCTop3Shifts++;
  }

  console.log(`\n=== Results ===`);
  console.log(`Call shapes simulated: ${totalCases}`);
  console.log(`\n(A) stale-scalar vs (C) per-capability:`);
  console.log(
    `  top-1 shifts: ${aVsCShifts}/${totalCases} (${((100 * aVsCShifts) / totalCases).toFixed(0)}%) ← inflated by stale benchmarks.json`,
  );
  console.log(`\n(B) fresh-scalar (HF Average) vs (C) per-capability:`);
  console.log(
    `  top-1 shifts: ${bVsCShifts}/${totalCases} (${((100 * bVsCShifts) / totalCases).toFixed(0)}%) ← the honest signal`,
  );
  console.log(`  top-3 shifts: ${bVsCTop3Shifts}/${totalCases} (${((100 * bVsCTop3Shifts) / totalCases).toFixed(0)}%)`);

  if (exampleAvsC.length > 0) {
    console.log(`\n--- (A vs C) shift examples (stale-scalar bugs) ---`);
    for (const s of exampleAvsC) {
      console.log(`  ${s.callShape.padEnd(12)} was=${s.was}  →  now=${s.now}`);
    }
  }
  if (exampleBvsC.length > 0) {
    console.log(`\n--- (B vs C) shift examples (per-capability signal) ---`);
    for (const s of exampleBvsC) {
      console.log(`  ${s.callShape.padEnd(12)} was=${s.was}  →  now=${s.now}`);
      console.log(`    fresh-scalar top-3:  ${s.scalarTop3.join(', ')}`);
      console.log(`    per-cap top-3:       ${s.capTop3.join(', ')}`);
    }
  } else {
    console.log(`\n--- (B vs C): no top-1 shifts between fresh-scalar and per-capability ---`);
  }

  // Also print per-model capability profiles for eyeball check.
  console.log(`\n--- Per-model capability profiles ---`);
  const header = ['model'.padEnd(45), 'scalar', 'base', 'tools(BBH)', 'json(IFEval)', 'reasoning'].join('  ');
  console.log(header);
  for (const entry of entries) {
    const c = lookupCaps(entry.id);
    console.log(
      [
        entry.id.padEnd(45),
        c.scalar.toFixed(3),
        c.base.toFixed(3),
        c.tools.toFixed(3),
        c.json.toFixed(3),
        c.reasoning.toFixed(3),
      ].join('  '),
    );
  }

  // Decision hint — uses B vs C (the honest signal).
  const rate = (100 * bVsCShifts) / totalCases;
  console.log(`\n=== Decision hint ===`);
  if (rate < 5) {
    console.log(`B vs C top-1 shift rate < 5% — fresh scalar is sufficient.`);
    console.log(`Action: refresh benchmarks.json, skip per-capability architecture.`);
  } else if (rate < 15) {
    console.log(`B vs C top-1 shift rate 5-15% — inspect examples qualitatively.`);
  } else {
    console.log(`B vs C top-1 shift rate >= 15% — per-capability earns its surface.`);
  }
  if (aVsCShifts > bVsCShifts) {
    console.log(`\nNote: A-vs-C (${aVsCShifts}) > B-vs-C (${bVsCShifts}) — some shifts are stale-scalar bugs`);
    console.log(`fixable by \`bun run scripts/refresh-benchmarks.ts\` alone.`);
  }
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
