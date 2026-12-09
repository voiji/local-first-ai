/**
 * Scores the Nano eval (board row ai-router-8gu) and prints the tables of
 * `docs/lanes/nano-eval.md` as Markdown.
 *
 *   bun scripts/measure/nano-eval-score.ts <ids.json> <nano.jsonl> <qwen.jsonl> [<nano-run-2.jsonl>]
 *
 * The arithmetic was fixed before any score was seen (2026-12-09):
 *
 *   n, q   the accuracy of Nano and of Qwen3.5-2B on the subset
 *   V      0.553, the vendor MMLU-Pro score of Qwen3.5-2B
 *   c_s    the chance score of the subset, c_f the chance score of the full test split
 *          (the mean of 1 / number of options; both in ids.json)
 *
 *   ratio            n * V / q
 *   offset           n + (V - q)
 *   chance-corrected c_f + (n - c_s) * (V - c_f) / (q - c_s)     <- the suggested number
 *
 * The margin of the suggested number is a bootstrap: 10000 resamples of the 280
 * questions, within each category (20 of 20), the same questions for both models,
 * seed 20261209. It reports the 2.5 and 97.5 percentiles and the share of resamples
 * at or above the default floor 0.5.
 */
import { readFileSync } from 'node:fs';
import * as v from 'valibot';

const VENDOR_QWEN = 0.553;
const FLOOR = 0.5;
const RESAMPLES = 10_000;
const SEED = 20261209;

const Ids = v.object({
  chanceFull: v.number(),
  chanceSubset: v.number(),
  seed: v.number(),
  ids: v.record(v.string(), v.array(v.number())),
});

const Row = v.object({
  model: v.string(),
  question_id: v.number(),
  category: v.string(),
  expected: v.string(),
  parsed: v.nullable(v.string()),
  correct: v.boolean(),
  text: v.nullable(v.string()),
  error: v.nullable(v.string()),
  ms: v.number(),
});
type Row = v.InferOutput<typeof Row>;

function readRows(path: string): Map<number, Row> {
  const rows = new Map<number, Row>();
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (line.trim() === '') continue;
    const row = v.parse(Row, JSON.parse(line));
    if (row.error === null) rows.set(row.question_id, row);
  }
  return rows;
}

/** A small seeded generator (mulberry32), so the bootstrap prints the same numbers each run. */
function generator(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The exact two-sided binomial test of a against b at one half (McNemar's exact test). */
function signTest(a: number, b: number): number {
  const total = a + b;
  const k = Math.min(a, b);
  let logChoose = 0;
  let tail = 0;
  for (let i = 0; i <= k; i += 1) {
    if (i > 0) logChoose += Math.log(total - i + 1) - Math.log(i);
    tail += Math.exp(logChoose - total * Math.LN2);
  }
  return Math.min(1, 2 * tail);
}

const pct = (x: number): string => `${(100 * x).toFixed(1)}%`;
const num = (x: number): string => x.toFixed(3);

function mappings(n: number, q: number, cs: number, cf: number): { ratio: number; offset: number; chance: number } {
  return {
    ratio: (n * VENDOR_QWEN) / q,
    offset: n + (VENDOR_QWEN - q),
    chance: cf + ((n - cs) * (VENDOR_QWEN - cf)) / (q - cs),
  };
}

function percentile(sorted: readonly number[], p: number): number {
  const i = Math.min(sorted.length - 1, Math.max(0, Math.round(p * (sorted.length - 1))));
  return sorted[i] ?? Number.NaN;
}

function main(): void {
  const [idsPath, nanoPath, qwenPath, nano2Path] = process.argv.slice(2);
  if (idsPath === undefined || nanoPath === undefined || qwenPath === undefined) {
    throw new Error('usage: nano-eval-score.ts <ids.json> <nano.jsonl> <qwen.jsonl> [<nano-run-2.jsonl>]');
  }
  const ids = v.parse(Ids, JSON.parse(readFileSync(idsPath, 'utf8')));
  const categories = Object.keys(ids.ids).sort();
  const all = categories.flatMap((c) => ids.ids[c] ?? []);
  const runs: { label: string; rows: Map<number, Row> }[] = [
    { label: 'Gemini Nano', rows: readRows(nanoPath) },
    { label: 'Qwen3.5-2B', rows: readRows(qwenPath) },
  ];
  if (nano2Path !== undefined) runs.push({ label: 'Gemini Nano, run 2', rows: readRows(nano2Path) });

  const out: string[] = [];
  for (const run of runs) {
    const missing = all.filter((id) => !run.rows.has(id));
    if (missing.length > 0) out.push(`**${run.label}: ${missing.length} of ${all.length} questions have no answer.**`);
  }

  const correct = (rows: Map<number, Row>, id: number): boolean => rows.get(id)?.correct === true;
  const acc = (rows: Map<number, Row>, list: readonly number[]): number =>
    list.filter((id) => correct(rows, id)).length / list.length;

  // Per category and overall.
  out.push('', `| Category | ${runs.map((r) => r.label).join(' | ')} |`, `|---|${runs.map(() => '---:').join('|')}|`);
  for (const c of categories) {
    const list = ids.ids[c] ?? [];
    out.push(
      `| ${c} | ${runs.map((r) => `${list.filter((id) => correct(r.rows, id)).length}/${list.length}`).join(' | ')} |`,
    );
  }
  out.push(
    `| **overall** | ${runs.map((r) => `**${all.filter((id) => correct(r.rows, id)).length}/${all.length} = ${pct(acc(r.rows, all))}**`).join(' | ')} |`,
  );

  // Parse audit.
  const bare = /^\s*\(?[A-J]\)?[.):]?\s*$/;
  out.push('', '| | unparsed (no letter) | answer is not a bare letter | median ms |', '|---|---:|---:|---:|');
  for (const r of runs) {
    const rows = all.map((id) => r.rows.get(id)).filter((row) => row !== undefined);
    const unparsed = rows.filter((row) => row.parsed === null).length;
    const notBare = rows.filter((row) => !bare.test(row.text ?? '')).length;
    const ms = rows.map((row) => row.ms).sort((a, b) => a - b);
    out.push(`| ${r.label} | ${unparsed} | ${notBare} | ${percentile(ms, 0.5)} |`);
  }

  const nano = runs[0]?.rows ?? new Map<number, Row>();
  const qwen = runs[1]?.rows ?? new Map<number, Row>();
  const n = acc(nano, all);
  const q = acc(qwen, all);

  // Paired counts, for each Nano run against Qwen, with an exact two-sided sign test
  // (McNemar) on the questions where exactly one of the two is right.
  for (const run of runs.filter((r) => r.label !== 'Qwen3.5-2B')) {
    const both = all.filter((id) => correct(run.rows, id) && correct(qwen, id)).length;
    const nanoOnly = all.filter((id) => correct(run.rows, id) && !correct(qwen, id)).length;
    const qwenOnly = all.filter((id) => !correct(run.rows, id) && correct(qwen, id)).length;
    out.push(
      '',
      `Paired, ${run.label} against Qwen3.5-2B: both right ${both}, only Nano right ${nanoOnly}, only Qwen right ${qwenOnly}, both wrong ${all.length - both - nanoOnly - qwenOnly}. Exact two-sided sign test on ${nanoOnly} against ${qwenOnly}: p = ${signTest(nanoOnly, qwenOnly).toFixed(4)}.`,
    );
  }

  // Mappings.
  const m = mappings(n, q, ids.chanceSubset, ids.chanceFull);
  out.push(
    '',
    `n = ${num(n)}, q = ${num(q)}, V = ${VENDOR_QWEN}, c_s = ${ids.chanceSubset}, c_f = ${ids.chanceFull}`,
    '',
    '| Mapping | Formula | Nano on the vendor scale |',
    '|---|---|---:|',
    `| ratio | n × V / q | ${num(m.ratio)} |`,
    `| offset | n + (V − q) | ${num(m.offset)} |`,
    `| chance-corrected (suggested) | c_f + (n − c_s) × (V − c_f) / (q − c_s) | ${num(m.chance)} |`,
  );

  // Stratified paired bootstrap.
  const random = generator(SEED);
  const samples: { chance: number; ratio: number; offset: number; n: number; q: number }[] = [];
  for (let i = 0; i < RESAMPLES; i += 1) {
    let nc = 0;
    let qc = 0;
    for (const c of categories) {
      const list = ids.ids[c] ?? [];
      for (let k = 0; k < list.length; k += 1) {
        const id = list[Math.floor(random() * list.length)];
        if (id === undefined) continue;
        if (correct(nano, id)) nc += 1;
        if (correct(qwen, id)) qc += 1;
      }
    }
    const bn = nc / all.length;
    const bq = qc / all.length;
    samples.push({ ...mappings(bn, bq, ids.chanceSubset, ids.chanceFull), n: bn, q: bq });
  }
  out.push('', '| Bootstrap (10000, stratified, paired) | 2.5% | 97.5% | share ≥ 0.5 |', '|---|---:|---:|---:|');
  const keys: readonly ('n' | 'q' | 'ratio' | 'offset' | 'chance')[] = ['n', 'q', 'ratio', 'offset', 'chance'];
  for (const key of keys) {
    const sorted = samples.map((s) => s[key]).sort((a, b) => a - b);
    const above = sorted.filter((x) => x >= FLOOR).length / sorted.length;
    out.push(`| ${key} | ${num(percentile(sorted, 0.025))} | ${num(percentile(sorted, 0.975))} | ${pct(above)} |`);
  }
  const diff = samples.map((s) => s.n - s.q).sort((a, b) => a - b);
  out.push(
    '',
    `n − q: ${num(n - q)}, bootstrap 95% from ${num(percentile(diff, 0.025))} to ${num(percentile(diff, 0.975))}.`,
  );

  if (nano2Path !== undefined) {
    const second = runs[2]?.rows ?? new Map<number, Row>();
    const same = all.filter((id) => nano.get(id)?.parsed === second.get(id)?.parsed).length;
    out.push('', `Nano run 1 and run 2 give the same letter on ${same} of ${all.length} questions.`);
  }
  process.stdout.write(`${out.join('\n')}\n`);
}

main();
