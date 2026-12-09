/**
 * Peak memory of one WebLLM load in Google Chrome on macOS. A throwaway measurement
 * driver for `docs/lanes/measure-peak.md`; nothing in `src/` or the gates uses it.
 *
 * Method (`docs/LADDER.md`, "Which device gets a local model above the floor"):
 * the sum of `footprint` (phys_footprint) over every process of the browser under
 * test, the GPU process included, sampled every SAMPLE_MS. The browser is found by
 * its own `--user-data-dir`, and its process tree is walked again on every sample.
 * The result is the highest sample minus the browser before the load.
 *
 * Build the page first, then run one load per browser, under the lease:
 *
 *   . ./.lane-env
 *   bun build scripts/measure/page-entry.ts --target=browser --format=esm --outfile=$MEASURE_DIST/page.js
 *   bash scripts/e2e-lease.sh with measure-peak -- env MEASURE_DIST=<dir> MEASURE_PROFILE=<dir> \
 *     node scripts/measure/peak.ts <label> <mlc|router> <model> <ctx> <sentences[,sentences]> [overflowSentences]
 *
 * `sentences` is the length of the filler in the prompt. Several values, comma-separated,
 * send several prompts in one load (used for the token calibration). The prompt token count
 * in the output comes from MLC (`usage.prompt_tokens`): the model's own tokenizer and chat template.
 */
import { execFile } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { chromium } from '@playwright/test';

const run = promisify(execFile);
const SAMPLE_MS = 500;

const [labelArg, mode, modelArg, ctxRaw, sentencesRaw, overflowRaw] = process.argv.slice(2);
const label = labelArg ?? '';
const model = modelArg ?? '';
const PORT = Number(process.env.E2E_PORT);
const DIST = process.env.MEASURE_DIST;
const PROFILE = process.env.MEASURE_PROFILE;
const OUT_DIR = process.env.MEASURE_OUT ?? DIST;
if (
  label === '' ||
  (mode !== 'mlc' && mode !== 'router') ||
  model === '' ||
  ctxRaw === undefined ||
  sentencesRaw === undefined ||
  DIST === undefined ||
  PROFILE === undefined ||
  OUT_DIR === undefined ||
  !Number.isInteger(PORT)
) {
  throw new Error('usage: see the header of scripts/measure/peak.ts (E2E_PORT, MEASURE_DIST, MEASURE_PROFILE)');
}
const CTX = Number(ctxRaw);
const SENTENCES = sentencesRaw.split(',').map(Number);
const MAX_TOKENS = 16;

/** Twenty distinct sentences with no digits, cycled. Qwen splits digits one by one, so digits would make the count uneven. */
const FILLER = [
  'The river town keeps a careful record of every bridge, ferry and boat that crosses the water.',
  'In spring the market opens early, and the bakers sell warm bread before the sun is high.',
  'A narrow road climbs from the harbor to the old library on the hill above the square.',
  'The library holds maps of the coast drawn by sailors who came back from long voyages.',
  'Children learn to swim in the shallow bay where the sand is soft and the waves are small.',
  'Every autumn the farmers bring apples, pears and plums to the fair beside the town hall.',
  'The lighthouse keeper writes a short note about the weather each evening in a thick book.',
  'Fishermen mend their nets on the pier and talk about the tides and the price of salt.',
  'A choir sings in the stone church on winter nights, and the sound carries over the roofs.',
  'The school teaches history through the letters that families kept in wooden chests.',
  'Merchants once traded wool and timber here, and their warehouses still line the quay.',
  'A small museum shows tools that the shipbuilders used before engines replaced the sails.',
  'Gardens behind the houses grow herbs, beans and flowers in long neat rows.',
  'The town council meets in a hall whose walls carry paintings of storms and rescues.',
  'Travelers rest at an inn where the cook serves fish soup with thick slices of bread.',
  'On clear days one can see the islands from the cliff path that runs along the coast.',
  'The clock in the square was repaired by a watchmaker who learned the craft from his aunt.',
  'Musicians gather in the tavern on weekends and play old songs about the sea.',
  'A canal joins the river to the bay, and barges carry grain along it in the summer.',
  'When fog rolls in, the ferry waits at the dock until the captain can see the far shore.',
];

function promptOf(sentences: number): string {
  const body: string[] = [];
  for (let i = 0; i < sentences; i++) body.push(FILLER[i % FILLER.length] ?? '');
  return `Read the notes below. Then answer in one short sentence: what place do the notes describe?\n\n${body.join(' ')}`;
}

interface Proc {
  readonly pid: number;
  readonly type: string;
}

/** Every process of the browser whose `--user-data-dir` is PROFILE: the main process and its descendants. */
async function browserTree(): Promise<Proc[]> {
  const { stdout } = await run('ps', ['-A', '-o', 'pid=,ppid=,command='], { maxBuffer: 64 * 1024 * 1024 });
  const rows = stdout
    .split('\n')
    .map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), command: m[3] ?? '' }));
  const main = rows.find((r) => r.command.includes(`--user-data-dir=${PROFILE}`) && !r.command.includes('--type='));
  if (main === undefined) return [];
  const out: Proc[] = [];
  const queue = [main.pid];
  while (queue.length > 0) {
    const pid = queue.shift();
    if (pid === undefined) break;
    const row = rows.find((r) => r.pid === pid);
    if (row === undefined) continue;
    const type = /--type=([\w-]+)/.exec(row.command)?.[1] ?? (pid === main.pid ? 'browser' : 'other');
    const sub = /--utility-sub-type=([\w.-]+)/.exec(row.command)?.[1];
    out.push({ pid, type: sub === undefined ? type : `${type}:${sub}` });
    for (const r of rows) if (r.ppid === pid) queue.push(r.pid);
  }
  return out;
}

interface Sample {
  readonly t: number;
  readonly totalMB: number;
  readonly byType: Record<string, number>;
  /** phys_footprint_peak per pid: the lifetime peak of each process, an upper bound between samples. */
  readonly peaks: Record<string, number>;
}

const MB = 1024 * 1024;

const CATEGORIES = process.env.MEASURE_CATEGORIES === '1';
const categoryDumps: { t: number; rendererMB: number; text: string }[] = [];

async function sample(): Promise<Sample | null> {
  const procs = await browserTree();
  if (procs.length === 0) return null;
  const args = ['--noCategories', '-f', 'bytes'];
  for (const p of procs) args.push('--pid', String(p.pid));
  let stdout = '';
  try {
    stdout = (await run('footprint', args, { maxBuffer: 64 * 1024 * 1024 })).stdout;
  } catch (e) {
    // A process that exits between `ps` and `footprint` fails the call. Keep what it printed.
    stdout = typeof e === 'object' && e !== null && 'stdout' in e && typeof e.stdout === 'string' ? e.stdout : '';
  }
  const want = new Map(procs.map((p) => [p.pid, p.type]));
  const byType: Record<string, number> = {};
  const peaks: Record<string, number> = {};
  let totalMB = 0;
  let current: number | undefined;
  for (const line of stdout.split('\n')) {
    const head = /\[(\d+)\]: .*Footprint: (\d+) B/.exec(line);
    if (head !== null) {
      const pid = Number(head[1]);
      const type = want.get(pid);
      current = type === undefined ? undefined : pid;
      if (type !== undefined) {
        const mb = Number(head[2]) / MB;
        totalMB += mb;
        byType[type] = (byType[type] ?? 0) + mb;
      }
      continue;
    }
    const peak = /phys_footprint_peak: (\d+) B/.exec(line);
    if (peak !== null && current !== undefined) peaks[`${want.get(current)}#${current}`] = Number(peak[1]) / MB;
  }
  if (CATEGORIES && categoryDumps.length < 4 && (byType.renderer ?? 0) > 2500) {
    // The renderer is in the load spike. Its categories say whether the memory is private
    // to it, or shared memory that the GPU process may count too.
    const pids = procs.filter((p) => p.type === 'renderer' || p.type === 'gpu-process');
    const cat = ['-f', 'bytes', ...pids.flatMap((p) => ['--pid', String(p.pid)])];
    const text = await run('footprint', cat, { maxBuffer: 64 * 1024 * 1024 }).then(
      (r) => r.stdout,
      () => '',
    );
    categoryDumps.push({ t: Date.now(), rendererMB: Math.round(byType.renderer ?? 0), text });
  }
  return { t: Date.now(), totalMB, byType, peaks };
}

const DEDUP = process.env.MEASURE_DEDUP === '1';

/**
 * The `Summary Footprint` of a full `footprint` run (with categories) over the browser.
 * It walks the regions, so memory that two processes share (the transfer buffers
 * between the renderer and the GPU process) is counted once. The plain sum of the
 * per-process footprints counts it in both. Slower than `sample`, so it runs in a loop of its own.
 */
async function dedupSample(): Promise<{ t: number; MB: number; ms: number } | null> {
  const procs = await browserTree();
  if (procs.length === 0) return null;
  const started = Date.now();
  const args = ['-f', 'bytes', ...procs.flatMap((p) => ['--pid', String(p.pid)])];
  const stdout = await run('footprint', args, { maxBuffer: 256 * 1024 * 1024 }).then(
    (r) => r.stdout,
    (e: unknown) =>
      typeof e === 'object' && e !== null && 'stdout' in e && typeof e.stdout === 'string' ? e.stdout : '',
  );
  const m = /Summary Footprint: (\d+) B/.exec(stdout);
  if (m === null) return null;
  return { t: started, MB: Number(m[1]) / MB, ms: Date.now() - started };
}

async function otherHeavyProcesses(): Promise<string[]> {
  const { stdout } = await run('ps', ['-A', '-o', 'pid=,rss=,%cpu=,comm='], { maxBuffer: 64 * 1024 * 1024 });
  return stdout
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '')
    .map((l) => l.split(/\s+/))
    .filter((f) => Number(f[1]) > 500 * 1024 || Number(f[2]) > 50)
    .map((f) => `${f[0]} rss=${Math.round(Number(f[1]) / 1024)}MB cpu=${f[2]}% ${f.slice(3).join(' ').slice(-90)}`);
}

const HTML = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>measure-peak</title></head>
<body><script type="module">import '/page.js'; window.__ready = true;</script></body></html>`;

async function main(): Promise<void> {
  const page_js = readFileSync(join(DIST ?? '', 'page.js'));
  const server = createServer((req, res) => {
    if (req.url === '/' || req.url === '/index.html') {
      res.writeHead(200, { 'content-type': 'text/html' }).end(HTML);
    } else if (req.url === '/page.js') {
      res.writeHead(200, { 'content-type': 'text/javascript' }).end(page_js);
    } else {
      res.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve) => server.listen(PORT, '127.0.0.1', resolve));

  const before = await otherHeavyProcesses();
  const marks: { name: string; t: number }[] = [];
  const samples: Sample[] = [];
  let sampling = true;
  const context = await chromium.launchPersistentContext(PROFILE ?? '', { channel: 'chrome', headless: true });
  const chromeVersion = context.browser()?.version() ?? (await run('ps', ['-o', 'command=', '-p', '1'])).stdout;
  const dedupSamples: { t: number; MB: number; ms: number }[] = [];
  const dedupSampler = (async () => {
    while (DEDUP && sampling) {
      const d = await dedupSample();
      if (d !== null) dedupSamples.push(d);
      await new Promise((r) => setTimeout(r, 250));
    }
  })();
  const sampler = (async () => {
    while (sampling) {
      const started = Date.now();
      const s = await sample();
      if (s !== null) samples.push(s);
      await new Promise((r) => setTimeout(r, Math.max(0, SAMPLE_MS - (Date.now() - started))));
    }
  })();

  const results: unknown[] = [];
  let gpu = '';
  let overflow: string | null = null;
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    page.on('console', (m) => {
      if (m.type() === 'error') console.error(`[page] ${m.text().slice(0, 300)}`);
    });
    await page.exposeFunction('__mark', (name: string) => {
      marks.push({ name, t: Date.now() });
    });
    await page.goto(`http://127.0.0.1:${PORT}/`);
    await page.waitForFunction(() => window.__measure !== undefined, null, { timeout: 30_000 });
    // A string, so the page's WebGPU types (absent from this project's lib) are not needed.
    gpu = String(
      await page.evaluate(
        `navigator.gpu ? navigator.gpu.requestAdapter().then((a) => a ? JSON.stringify({ vendor: a.info.vendor, architecture: a.info.architecture, description: a.info.description, isFallbackAdapter: a.info.isFallbackAdapter, maxBufferSize: a.limits.maxBufferSize }) : 'no adapter') : 'no navigator.gpu'`,
      ),
    );
    // The baseline: the browser with the page open and the GPU adapter taken, before the load.
    await new Promise((r) => setTimeout(r, 4000));
    marks.push({ name: 'baseline-end', t: Date.now() });
    if (mode === 'router') {
      const first = SENTENCES[0] ?? 0;
      results.push(
        await page.evaluate((a) => window.__measure?.routerGenerate(a.m, a.p, a.n) ?? Promise.resolve('no page'), {
          m: model,
          p: promptOf(first),
          n: MAX_TOKENS,
        }),
      );
    } else {
      await page.evaluate((a) => window.__measure?.load(a.m, a.c), { m: model, c: CTX });
      for (const n of SENTENCES) {
        results.push(
          await page.evaluate((a) => window.__measure?.generate(a.p, a.k), { p: promptOf(n), k: MAX_TOKENS }),
        );
      }
    }
    // The tail: memory that the prompt processing frees late is still sampled.
    await new Promise((r) => setTimeout(r, 2000));
    marks.push({ name: 'tail-end', t: Date.now() });
    if (overflowRaw !== undefined && mode === 'mlc') {
      overflow = await page.evaluate(
        (p) => window.__measure?.overflow(p) ?? Promise.resolve('no page'),
        promptOf(Number(overflowRaw)),
      );
    }
  } finally {
    sampling = false;
    await sampler;
    await dedupSampler;
    await context.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  const at = (name: string): number => marks.find((m) => m.name === name)?.t ?? Number.NaN;
  const baseEnd = at('baseline-end');
  const loadStart = at('load-start');
  const tailEnd = at('tail-end');
  const base = samples.filter((s) => s.t <= baseEnd && s.t >= baseEnd - 3000).map((s) => s.totalMB);
  base.sort((a, b) => a - b);
  const baselineMB = base[Math.floor(base.length / 2)] ?? Number.NaN;
  const inRun = samples.filter((s) => s.t >= loadStart && s.t <= tailEnd);
  const top = inRun.reduce<Sample | undefined>((a, s) => (a === undefined || s.totalMB > a.totalMB ? s : a), undefined);
  const phaseOf = (t: number): string => {
    const passed = marks.filter((m) => m.t <= t).map((m) => m.name);
    return passed.at(-1) ?? 'before';
  };
  const peakIn = (from: string, to: string): number =>
    Math.max(...samples.filter((s) => s.t >= at(from) && s.t <= at(to)).map((s) => s.totalMB));
  const gaps = samples.slice(1).map((s, i) => s.t - (samples[i]?.t ?? s.t));
  const last = samples.at(-1);
  const summary = {
    label,
    mode,
    model,
    ctx: CTX,
    sentences: SENTENCES,
    chromeVersion,
    gpu,
    results,
    overflow,
    baselineMB: Math.round(baselineMB),
    peakTotalMB: Math.round(top?.totalMB ?? Number.NaN),
    peakMinusBaselineMB: Math.round((top?.totalMB ?? Number.NaN) - baselineMB),
    peakPhase: top === undefined ? null : phaseOf(top.t),
    peakByTypeMB: Object.fromEntries(Object.entries(top?.byType ?? {}).map(([k, v]) => [k, Math.round(v)])),
    peakInLoadMB: mode === 'mlc' ? Math.round(peakIn('load-start', 'load-end') - baselineMB) : null,
    peakInGenMB: mode === 'mlc' ? Math.round(peakIn('gen-start', 'tail-end') - baselineMB) : null,
    sumOfProcessLifetimePeaksMB: Math.round(Object.values(last?.peaks ?? {}).reduce((a, b) => a + b, 0)),
    samples: samples.length,
    maxGapMs: Math.max(...gaps),
    medianGapMs: gaps.sort((a, b) => a - b)[Math.floor(gaps.length / 2)],
    marks: marks.map((m) => ({ name: m.name, s: Math.round((m.t - (samples[0]?.t ?? m.t)) / 100) / 10 })),
    otherHeavyProcessesBefore: before,
  };
  const file = join(OUT_DIR ?? '', `${label}.json`);
  writeFileSync(file, JSON.stringify({ summary, samples, categoryDumps, dedupSamples }, null, 1));
  const { samples: _n, otherHeavyProcessesBefore: _o, ...brief } = summary;
  console.log(JSON.stringify(brief, null, 1));
  console.log(`written: ${file}`);
}

await main();
