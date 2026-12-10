/**
 * The mapping of Gemini Nano to the vendor MMLU-Pro scale with TWO calibration
 * models: Qwen3.5-2B and Phi-4-mini. Board row ai-router-8gu, report
 * `docs/lanes/nano-eval.md`, section "The second calibration model".
 *
 *   bun scripts/measure/nano-eval-calibrate.ts <ids.json> <nano.jsonl> <qwen.jsonl> <phi.jsonl> [<nano-run-2.jsonl>]
 *
 * The arithmetic below was fixed and committed on 2026-12-09, BEFORE the
 * Phi-4-mini run existed. The Nano and Qwen scores were known then; the Phi score was not.
 *
 *   n        the accuracy of Nano on the subset (run 1, strict parse)
 *   e_i      the accuracy of calibration model i on the subset (q for Qwen, p for Phi)
 *   V_i      its vendor MMLU-Pro score: 0.553 for Qwen3.5-2B, 0.528 for Phi-4-mini
 *   c_s, c_f the chance score of the subset and of the full test split (in ids.json)
 *
 * The model: on the chance-corrected line, every small model loses the same
 * share of its above-chance score in this eval:
 *
 *   V − c_f = k × (e − c_s)
 *
 *   k_i   = (V_i − c_f) / (e_i − c_s)                       one calibration model alone
 *   k     = Σ (V_i − c_f)(e_i − c_s) / Σ (e_i − c_s)²         least squares over both, through the chance point
 *   N_i   = c_f + k_i × (n − c_s)                           Nano with one calibration model alone
 *   N     = c_f + k × (n − c_s)                             Nano with both
 *
 * Whether the two calibration models agree comes from the share of Qwen's gap
 * that Phi also shows. With q = 83/280, the bands are also Phi counts out of 280:
 *
 *   f = (V_p − p) / (V_q − q)
 *   f ≥ 2/3      Phi ≤ 99/280      the gap is shared: the upper reading of the earlier bracket
 *   f ≤ 1/3      Phi ≥ 124/280     the gap is Qwen's own: the lower reading
 *   otherwise    Phi 100 to 123    partly shared: neither end of the bracket
 *
 * THE SUGGESTED NUMBER:
 *   upper band          N. The two models agree, so one slope fits both, and the fit uses both.
 *   middle, lower band  N_p. The models disagree, so one slope does not fit both, and N
 *                       would average two calibrations that cannot both hold. Phi-4-mini
 *                       is the one to keep: like Nano, it has no thinking mode, and its
 *                       vendor score was measured in the mode this eval serves it in.
 *                       N_q is printed, as the value that the rule sets aside.
 *
 * THE RANGE of the suggested number: its stratified paired bootstrap 95% interval
 * (10000 resamples of the 280 questions, within each category, the same questions
 * for all three models, seed 20261209, the formula of the band of the point
 * estimate), widened in the upper band to include N_q and N_p.
 *
 * The scores in the formula are the STRICT scores (the parse of `nano-eval.ts`).
 * A hand audit of the parse is reported beside them and does not enter the formula.
 */
import { readFileSync } from 'node:fs';
import * as v from 'valibot';

const VENDOR_QWEN = 0.553;
const VENDOR_PHI = 0.528;
const FLOOR = 0.5;
const RESAMPLES = 10_000;
const SEED = 20261209;

const Ids = v.object({
  chanceFull: v.number(),
  chanceSubset: v.number(),
  ids: v.record(v.string(), v.array(v.number())),
});

const Row = v.object({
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

/** The generator of `nano-eval-score.ts` (mulberry32), so the bootstrap repeats. */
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

function percentile(sorted: readonly number[], p: number): number {
  const i = Math.min(sorted.length - 1, Math.max(0, Math.round(p * (sorted.length - 1))));
  return sorted[i] ?? Number.NaN;
}

const pct = (x: number): string => `${(100 * x).toFixed(1)}%`;
const num = (x: number): string => x.toFixed(3);

type Mapping = { kq: number; kp: number; k: number; nq: number; np: number; pooled: number; f: number };

/** The fixed arithmetic of the header. */
function mapping(n: number, q: number, p: number, cs: number, cf: number): Mapping {
  const xq = q - cs;
  const xp = p - cs;
  const yq = VENDOR_QWEN - cf;
  const yp = VENDOR_PHI - cf;
  const kq = yq / xq;
  const kp = yp / xp;
  const k = (yq * xq + yp * xp) / (xq * xq + xp * xp);
  return {
    kq,
    kp,
    k,
    nq: cf + kq * (n - cs),
    np: cf + kp * (n - cs),
    pooled: cf + k * (n - cs),
    f: (VENDOR_PHI - p) / (VENDOR_QWEN - q),
  };
}

type Band = 'upper' | 'middle' | 'lower';

function band(f: number): Band {
  if (f >= 2 / 3) return 'upper';
  if (f <= 1 / 3) return 'lower';
  return 'middle';
}

const READING: Record<Band, string> = {
  upper: 'the gap is shared: the upper reading',
  middle: 'partly shared: neither end of the bracket',
  lower: "the gap is Qwen's own: the lower reading",
};

/** The suggested number of the header: N in the upper band, N_p otherwise. */
function suggested(m: Mapping, b: Band): number {
  return b === 'upper' ? m.pooled : m.np;
}

function main(): void {
  const [idsPath, nanoPath, qwenPath, phiPath, nano2Path] = process.argv.slice(2);
  if (idsPath === undefined || nanoPath === undefined || qwenPath === undefined || phiPath === undefined) {
    throw new Error(
      'usage: nano-eval-calibrate.ts <ids.json> <nano.jsonl> <qwen.jsonl> <phi.jsonl> [<nano-run-2.jsonl>]',
    );
  }
  const ids = v.parse(Ids, JSON.parse(readFileSync(idsPath, 'utf8')));
  const cs = ids.chanceSubset;
  const cf = ids.chanceFull;
  const categories = Object.keys(ids.ids).sort();
  const all = categories.flatMap((c) => ids.ids[c] ?? []);
  const nano = readRows(nanoPath);
  const qwen = readRows(qwenPath);
  const phi = readRows(phiPath);
  const nano2 = nano2Path === undefined ? undefined : readRows(nano2Path);

  const out: string[] = [];
  const runs: ReadonlyArray<readonly [string, typeof nano]> = [
    ['Gemini Nano', nano],
    ['Qwen3.5-2B', qwen],
    ['Phi-4-mini', phi],
  ];
  for (const [label, rows] of runs) {
    const missing = all.filter((id) => !rows.has(id));
    if (missing.length > 0) out.push(`**${label}: ${missing.length} of ${all.length} questions have no answer.**`);
  }

  const correct = (rows: Map<number, Row>, id: number): boolean => rows.get(id)?.correct === true;
  const count = (rows: Map<number, Row>, list: readonly number[]): number =>
    list.filter((id) => correct(rows, id)).length;

  // Phi-4-mini per category, beside the other two.
  out.push('', '| Category | Phi-4-mini | Qwen3.5-2B | Nano, run 1 |', '|---|---:|---:|---:|');
  for (const c of categories) {
    const list = ids.ids[c] ?? [];
    out.push(
      `| ${c} | ${count(phi, list)}/${list.length} | ${count(qwen, list)}/${list.length} | ${count(nano, list)}/${list.length} |`,
    );
  }
  out.push(
    `| overall | ${count(phi, all)}/${all.length} = ${pct(count(phi, all) / all.length)} | ${count(qwen, all)}/${all.length} = ${pct(count(qwen, all) / all.length)} | ${count(nano, all)}/${all.length} = ${pct(count(nano, all) / all.length)} |`,
  );

  // Parse audit of Phi-4-mini (the same bare-letter test as nano-eval-score.ts).
  const bare = /^\s*\(?[A-J]\)?[.):]?\s*$/;
  const phiRows = all.map((id) => phi.get(id)).filter((row) => row !== undefined);
  const ms = phiRows.map((row) => row.ms).sort((a, b) => a - b);
  out.push(
    '',
    `Phi-4-mini: unparsed ${phiRows.filter((row) => row.parsed === null).length}, not a bare letter ${phiRows.filter((row) => !bare.test(row.text ?? '')).length}, median ${percentile(ms, 0.5)} ms.`,
  );
  const letters = new Map<string, number>();
  for (const row of phiRows) letters.set(row.parsed ?? '-', (letters.get(row.parsed ?? '-') ?? 0) + 1);
  out.push(
    `Phi-4-mini letters: ${[...letters.entries()]
      .sort()
      .map(([l, c]) => `${l} ${c}`)
      .join(', ')}.`,
  );

  const n = count(nano, all) / all.length;
  const q = count(qwen, all) / all.length;
  const p = count(phi, all) / all.length;
  const m = mapping(n, q, p, cs, cf);
  out.push(
    '',
    `n = ${num(n)}, q = ${num(q)}, p = ${num(p)}, V_q = ${VENDOR_QWEN}, V_p = ${VENDOR_PHI}, c_s = ${cs}, c_f = ${cf}`,
    '',
    '| | Value |',
    '|---|---:|',
    `| k_q (Qwen alone) | ${num(m.kq)} |`,
    `| k_p (Phi alone) | ${num(m.kp)} |`,
    `| k (both, least squares) | ${num(m.k)} |`,
    `| N_q (Nano, Qwen alone) | ${num(m.nq)} |`,
    `| N_p (Nano, Phi alone) | ${num(m.np)} |`,
    `| N (Nano, both): the suggested number | ${num(m.pooled)} |`,
    `| f = (V_p − p) / (V_q − q) | ${num(m.f)} |`,
  );
  const b = band(m.f);
  const point = suggested(m, b);
  out.push(
    '',
    `Band: ${b} (${READING[b]}). Suggested number: ${b === 'upper' ? 'N' : 'N_p'} = ${num(point)}. Set aside: ${b === 'upper' ? 'none' : `N = ${num(m.pooled)}, N_q = ${num(m.nq)}`}.`,
  );
  if (nano2 !== undefined) {
    const n2 = count(nano2, all) / all.length;
    out.push('', `With Nano run 2 (n = ${num(n2)}): suggested ${num(suggested(mapping(n2, q, p, cs, cf), b))}.`);
  }

  // Stratified paired bootstrap over the three models.
  const random = generator(SEED);
  const samples: Mapping[] = [];
  for (let i = 0; i < RESAMPLES; i += 1) {
    let nc = 0;
    let qc = 0;
    let pc = 0;
    for (const c of categories) {
      const list = ids.ids[c] ?? [];
      for (let j = 0; j < list.length; j += 1) {
        const id = list[Math.floor(random() * list.length)];
        if (id === undefined) continue;
        if (correct(nano, id)) nc += 1;
        if (correct(qwen, id)) qc += 1;
        if (correct(phi, id)) pc += 1;
      }
    }
    samples.push(mapping(nc / all.length, qc / all.length, pc / all.length, cs, cf));
  }
  const sortedOf = (pick: (s: Mapping) => number): number[] => samples.map(pick).sort((x, y) => x - y);
  const row = (label: string, sorted: readonly number[]): string =>
    `| ${label} | ${num(percentile(sorted, 0.025))} | ${num(percentile(sorted, 0.975))} | ${pct(sorted.filter((x) => x >= FLOOR).length / sorted.length)} |`;
  const point95 = sortedOf((s) => suggested(s, b));
  out.push(
    '',
    '| Bootstrap (10000, stratified, paired) | 2.5% | 97.5% | share ≥ 0.5 |',
    '|---|---:|---:|---:|',
    row('suggested', point95),
    row(
      'N',
      sortedOf((s) => s.pooled),
    ),
    row(
      'N_q',
      sortedOf((s) => s.nq),
    ),
    row(
      'N_p',
      sortedOf((s) => s.np),
    ),
  );
  const bands = samples.map((s) => band(s.f));
  out.push(
    '',
    `Bands of f in the bootstrap: upper ${pct(bands.filter((x) => x === 'upper').length / RESAMPLES)}, middle ${pct(bands.filter((x) => x === 'middle').length / RESAMPLES)}, lower ${pct(bands.filter((x) => x === 'lower').length / RESAMPLES)}.`,
  );
  const ends = [percentile(point95, 0.025), percentile(point95, 0.975), ...(b === 'upper' ? [m.nq, m.np] : [])];
  out.push('', `Range of the suggested number: ${num(Math.min(...ends))} to ${num(Math.max(...ends))}.`);
  process.stdout.write(`${out.join('\n')}\n`);
}

main();
