/**
 * Reads the JSON files that `scripts/measure/peak.ts` writes and prints every number of
 * `docs/lanes/measure-peak.md`. A throwaway, like the driver.
 *
 *   node scripts/measure/analyze.ts <directory of run JSON files>
 *
 * Every MB number is the memory above the browser before the load (`baselineMB`).
 *
 * - load floor: the lifetime peak of the page process (`phys_footprint_peak`), plus the
 *   other processes at the sample where that peak first shows and at the sample before it.
 *   The smaller sum is a floor for the top of the load spike, as long as the other
 *   processes do not fall during the load (`gpuFalls` counts the samples where the GPU
 *   process fell by more than 20 MB). The larger sum is NOT a ceiling.
 * - ceiling: the sum of the lifetime peaks of every process. The processes need not peak
 *   at the same instant, so the true peak is at most this number.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as v from 'valibot';
import { promptOf } from './prompt.mjs';

const SampleSchema = v.object({
  t: v.number(),
  totalMB: v.number(),
  byType: v.record(v.string(), v.number()),
  peaks: v.record(v.string(), v.number()),
});
const RunSchema = v.object({
  summary: v.object({
    label: v.string(),
    mode: v.string(),
    model: v.string(),
    ctx: v.number(),
    results: v.array(v.unknown()),
    baselineMB: v.number(),
    peakMinusBaselineMB: v.number(),
    marks: v.array(v.object({ name: v.string(), s: v.number() })),
  }),
  samples: v.array(SampleSchema),
});
type Sample = v.InferOutput<typeof SampleSchema>;
type Run = v.InferOutput<typeof RunSchema>;

const MlcResult = v.object({ promptTokens: v.number() });
const RouterResult = v.object({ usage: v.object({ inputTokens: v.object({ total: v.number() }) }) });

function promptTokens(r: unknown): number {
  if (v.is(MlcResult, r)) return r.promptTokens;
  if (typeof r === 'string') {
    const parsed: unknown = JSON.parse(r);
    if (v.is(RouterResult, parsed)) return parsed.usage.inputTokens.total;
  }
  return Number.NaN;
}

const dir = process.argv[2];
if (dir === undefined) throw new Error('usage: node scripts/measure/analyze.ts <directory>');
const runs: Run[] = readdirSync(dir)
  .filter((f) => f.endsWith('.json'))
  .map((f) => v.parse(RunSchema, JSON.parse(readFileSync(join(dir, f), 'utf8'))));

const short = (m: string): string => m.replace('webllm/', '').replace('-q4f16_1-MLC', '');
const gpu = (x: Sample): number => x.byType['gpu-process'] ?? 0;
const page = (x: Sample): number => x.byType.renderer ?? 0;
const split = (x: Sample, base: number): string =>
  `${Math.round(x.totalMB - base)} (${Math.round(gpu(x))} / ${Math.round(page(x))})`;
const top = (xs: Sample[]): Sample | undefined =>
  xs.reduce<Sample | undefined>((a, x) => (a === undefined || x.totalMB > a.totalMB ? x : a), undefined);

interface Row {
  readonly run: Run;
  readonly tokens: number[];
  readonly loadPeak: number;
  readonly floor: number;
  readonly ceiling: number;
  readonly gpuFalls: number;
  readonly afterCalls: Sample[];
  readonly line: string;
}

function analyze(run: Run): Row {
  const s = run.summary;
  const xs = run.samples;
  const base = s.baselineMB;
  const t0 = xs[0]?.t ?? 0;
  const at = (name: string): number[] => s.marks.filter((m) => m.name === name).map((m) => t0 + m.s * 1000);
  const loadStart = at('load-start')[0] ?? 0;
  const genEnds = at('gen-end');
  const loadEnd = at('load-end')[0] ?? genEnds[0] ?? 0;
  const genStart = at('gen-start')[0];
  const tailEnd = at('tail-end')[0] ?? 0;
  const inLoad = xs.filter((x) => x.t >= loadStart && x.t <= loadEnd);
  const load = top(inLoad);
  const prompt = top(xs.filter((x) => x.t >= (genStart ?? loadStart) && x.t <= tailEnd));
  const after = xs.filter((x) => x.t <= tailEnd).at(-1);
  const afterCalls = genEnds.map((g) => xs.filter((x) => x.t <= g + 400).at(-1)).filter((x) => x !== undefined);

  let gpuFalls = 0;
  for (let i = 1; i < inLoad.length; i++) {
    const a = inLoad[i - 1];
    const b = inLoad[i];
    if (a !== undefined && b !== undefined && gpu(b) < gpu(a) - 20) gpuFalls++;
  }

  const withPeaks = xs.filter((x) => Object.keys(x.peaks).length > 0);
  const last = withPeaks.at(-1);
  const pageKeys = Object.keys(last?.peaks ?? {}).filter((k) => k.startsWith('renderer'));
  const pageKey = pageKeys.reduce((a, k) => ((last?.peaks[k] ?? 0) > (last?.peaks[a] ?? 0) ? k : a), pageKeys[0] ?? '');
  const pagePeak = last?.peaks[pageKey] ?? 0;
  const i = withPeaks.findIndex((x) => Math.abs((x.peaks[pageKey] ?? 0) - pagePeak) < 1);
  const others = (x: Sample | undefined): number => (x === undefined ? 0 : x.totalMB - page(x));
  const floor = pagePeak + Math.min(others(withPeaks[i]), others(withPeaks[i - 1] ?? withPeaks[i])) - base;
  const ceiling = Object.values(last?.peaks ?? {}).reduce((a, b) => a + b, 0) - base;

  const tokens = s.results.map(promptTokens);
  const name = `\`${s.label}\`${s.mode === 'router' ? ' (router)' : ''}`;
  const line = `| ${name} | ${short(s.model)} | ${s.ctx} | ${tokens.join(' + ')} | ${s.peakMinusBaselineMB} | ${
    s.mode === 'router' || load === undefined ? 'one step' : split(load, base)
  } | ${prompt === undefined ? '-' : split(prompt, base)} | ${after === undefined ? '-' : split(after, base)} | ${Math.round(
    floor,
  )} | ${Math.round(ceiling)} |`;
  return {
    run,
    tokens,
    loadPeak:
      (top(s.mode === 'router' ? xs.filter((x) => x.t >= loadStart && x.t <= tailEnd) : inLoad)?.totalMB ?? 0) - base,
    floor,
    ceiling,
    gpuFalls,
    afterCalls,
    line,
  };
}

const rows = runs.map(analyze).sort((a, b) => a.run.summary.label.localeCompare(b.run.summary.label));

console.log('## Every run\n');
console.log(
  '| Run | Model | Window | Prompt tokens | Peak MB | Load peak MB (GPU / page) | Prompt peak MB (GPU / page) | After the answer MB (GPU / page) | Load floor MB | Ceiling MB |',
);
console.log('|---|---|---|---|---|---|---|---|---|---|');
for (const r of rows) console.log(r.line);

const cached2b = rows.filter((r) => r.run.summary.model.includes('2B') && !r.run.summary.label.startsWith('dl-'));
const over = (xs: number[]): string => `${xs.filter((x) => x > 4096).length} of ${xs.length}`;
console.log('\n## Load spike, cached loads of the 2B model\n');
console.log(`loads: ${cached2b.length}`);
console.log(
  `highest load-phase sample: ${Math.round(Math.min(...cached2b.map((r) => r.loadPeak)))} to ${Math.round(
    Math.max(...cached2b.map((r) => r.loadPeak)),
  )} MB, above 4096 MB in ${over(cached2b.map((r) => r.loadPeak))}`,
);
console.log(
  `floor: ${Math.round(Math.min(...cached2b.map((r) => r.floor)))} to ${Math.round(Math.max(...cached2b.map((r) => r.floor)))} MB, above 4096 MB in ${over(cached2b.map((r) => r.floor))}`,
);
console.log(
  `runs where the GPU process fell by more than 20 MB during the load: ${
    rows
      .filter((r) => r.gpuFalls > 0)
      .map((r) => r.run.summary.label)
      .join(', ') || 'none'
  }`,
);

const small = rows.filter((r) => r.run.summary.model.includes('0.8B'));
console.log('\n## Ceiling of the 0.8B runs\n');
for (const r of small)
  console.log(
    `${r.run.summary.label}: sampled ${r.run.summary.peakMinusBaselineMB} MB, ceiling ${Math.round(r.ceiling)} MB`,
  );
console.log(`highest ceiling: ${Math.round(Math.max(...small.map((r) => r.ceiling)))} MB`);

// The fit: one call per load, MLC direct, 2B, window 8192.
const single = cached2b.filter(
  (r) => r.run.summary.mode === 'mlc' && r.run.summary.ctx === 8192 && r.tokens.length === 1,
);
function leastSquares(points: [number, number][]): { k: number; c: number; res: [number, number][] } {
  const n = points.length;
  const mx = points.reduce((a, [x]) => a + x, 0) / n;
  const my = points.reduce((a, [, y]) => a + y, 0) / n;
  const k = points.reduce((a, [x, y]) => a + (x - mx) * (y - my), 0) / points.reduce((a, [x]) => a + (x - mx) ** 2, 0);
  const c = my - k * mx;
  return { k, c, res: points.map(([x, y]) => [x, Math.round(y - (c + k * x))]) };
}
const afterOne = (r: Row): Sample | undefined => r.afterCalls[0];
const total = leastSquares(
  single.map((r) => [r.tokens[0] ?? 0, (afterOne(r)?.totalMB ?? 0) - r.run.summary.baselineMB]),
);
const gpuFit = leastSquares(
  single.map((r) => [r.tokens[0] ?? 0, gpu(afterOne(r) ?? { t: 0, totalMB: 0, byType: {}, peaks: {} })]),
);
console.log('\n## Growth with the prompt, 2B, window 8192, one call per load\n');
const fits: { name: string; f: ReturnType<typeof leastSquares> }[] = [
  { name: 'sum', f: total },
  { name: 'GPU process', f: gpuFit },
];
for (const { name, f } of fits) {
  console.log(
    `${name}: ${(f.k * 1000).toFixed(1)} MB per 1000 tokens, ${Math.round(f.c)} MB at 0, ${Math.round(f.c + f.k * 4096)} MB at 4096, residuals ${f.res
      .map(([x, y]) => `${x}:${y}`)
      .join(' ')}`,
  );
}

// The row today: the `peakMemoryMB` of the 2B row in the WebLLM catalog. The report of
// 2026-12-09 printed 4324 here, the row of that day. The row now holds the load spike.
const QWEN_2B = 'webllm/Qwen3.5-2B-q4f16_1-MLC';
const CatalogSchema = v.array(v.looseObject({ id: v.string(), peakMemoryMB: v.optional(v.number()) }));
function catalogPeakMB(id: string): number {
  const path = new URL('../../src/adapters/webllm-catalog.json', import.meta.url);
  const rows = v.parse(CatalogSchema, JSON.parse(readFileSync(path, 'utf8')));
  const peak = rows.find((r) => r.id === id)?.peakMemoryMB;
  if (peak === undefined) throw new Error(`the WebLLM catalog states no peakMemoryMB for ${id}`);
  return peak;
}

// The gate as the router calls it: ctxTokens = ceil(prompt chars / 4) + maxOutputTokens (src/router.ts).
const KV = 12288 / 1024 / 1024;
const sentencesFor = (t: number): number => Math.max(0, Math.round((t - 47) / 18));
const estimate = (t: number, out: number): number => Math.ceil(promptOf(sentencesFor(t)).length / 4) + out;
const gateMB = (row: number, ctx: number): number => row + KV * Math.max(0, ctx - 4096);
const measuredMB = (t: number): number => total.c + total.k * t;
console.log('\n## The gate as the router calls it\n');
for (const t of [496, 2044, 4096, 6004]) {
  console.log(
    `prompt ${t} tokens: router estimate ${estimate(t, 16)} (maxOutputTokens 16), ${estimate(t, 1024)} (default 1024)`,
  );
}
for (const row of [catalogPeakMB(QWEN_2B), Math.round(measuredMB(4096))]) {
  for (const out of [16, 1024]) {
    let cross: number | null = null;
    for (let t = 100; t <= 8192; t += 1) {
      if (measuredMB(t) > gateMB(row, estimate(t, out))) {
        cross = t;
        break;
      }
    }
    const at6004 = gateMB(row, estimate(6004, out));
    const at8192 = gateMB(row, estimate(8192, out));
    console.log(
      `row ${row}, maxOutputTokens ${out}: the gate is lower than the fit from ${cross ?? 'never (up to 8192)'} prompt tokens; at 6004 tokens the gate says ${Math.round(at6004)} MB; at 8192 tokens the gate says ${Math.round(at8192)} MB and the fit ${Math.round(measuredMB(8192))} MB`,
    );
  }
}

console.log('\n## Several calls in one load\n');
for (const r of rows.filter((x) => x.tokens.length > 1)) {
  console.log(
    `${r.run.summary.label}${r.run.summary.mode === 'router' ? ' (router)' : ''}: ${r.tokens.join(', ')} -> ${r.afterCalls
      .map((x) => `${Math.round(x.totalMB - r.run.summary.baselineMB)} (${Math.round(gpu(x))})`)
      .join(', ')}`,
  );
}
