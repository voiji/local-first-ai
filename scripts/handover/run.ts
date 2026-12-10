/**
 * The handover check: the main case of 1.0 in a real Google Chrome, with a real
 * cloud provider and a real model download. The cloud answers the first call, a
 * local model downloads in the background, and a later call is answered on the
 * device. `lane/handover:docs/lanes/handover.md` holds the runs of 2026-12-10.
 *
 * It is not part of `bun run ci` or of the sweep (`*.pwtest.ts`), and it skips
 * unless `HANDOVER_E2E=1` is set and the env file holds the key of the provider.
 * The `probe` case reads no key: with `HANDOVER_E2E=1` it starts Chrome without
 * an env file. A run downloads gigabytes and makes paid or rate-limited cloud calls.
 *
 *   HANDOVER_E2E=1 E2E_PORT=<port> HANDOVER_PROFILE=<new dir> HANDOVER_ENV_FILE=<path of .env> \
 *     E2E_LEASE_WATCHDOG_S=3600 bash scripts/e2e-lease.sh with handover -- bun scripts/handover/run.ts <case>
 *
 * Cases:
 *   probe          the snapshot of `probeBrowser` and the raw values behind it. No cloud call.
 *   cloud-first    the built-in model off (`promptApi: false`). Call 1 from the cloud, the
 *                  background download, `upgrade`, call 2 on the device.
 *   nano           the built-in model on. Call 1 from the cloud while the built-in model
 *                  warms up, `upgrade` at the end of the warm-up, call 2 from the built-in
 *                  model after an idle time, no download.
 *   nano-quality   as `nano`, with `localPreference: 'quality'`: call 1 from the cloud, the
 *                  warm-up, then a WebLLM model above the built-in model downloads and
 *                  answers call 2.
 *   small-device   the device set to 8 GB, the built-in model off. The cloud answers both
 *                  calls and nothing downloads.
 *
 * Switches:
 *   HANDOVER_E2E=1            required. Without it the script prints why it skips and exits 0.
 *   HANDOVER_PROFILE=<dir>    required. A Chrome user data directory that does not exist yet:
 *                             a fresh profile, so no model is in the cache at the start.
 *   HANDOVER_PROFILE_FROM=<dir>  clone this profile into HANDOVER_PROFILE first (`cp -c`, an
 *                             APFS clone that takes no space). For `nano`: a profile that holds
 *                             Gemini Nano already. The clone is checked to have no model of
 *                             this origin in the cache.
 *   HANDOVER_ENV_FILE=<file>  the env file with the provider key. The SERVER of this script
 *                             reads it; the page never sees the key (pattern C of
 *                             docs/DEPLOYMENT.md). The key is never printed.
 *   HANDOVER_PROVIDER=<name>  groq (default), cerebras or openrouter.
 *   HANDOVER_HEADED=1         headed Chrome. Headless Chrome 158 names `Google Chrome` in its
 *                             brand list, and the probe reads the list first, so headless runs
 *                             read `browserBrand: 'chrome'` (every run of 2026-12-10 was
 *                             headless). This switch matters only where the probe falls back to
 *                             the user agent, which says `HeadlessChrome` in headless mode.
 *   HANDOVER_OUT=<file>       also append the report as one JSON line.
 *   HANDOVER_DOWNLOAD_TIMEOUT_S  the longest wait for the download (default 1800).
 *   HANDOVER_IDLE_S           the wait that shows that no download starts (default 30).
 *   HANDOVER_WARM_IDLE_S      for `nano`: the idle time between the end of the warm-up and
 *                             call 2 (default 90). Chrome unloads the built-in model between
 *                             15 s and 75 s after its last session closes
 *                             (`docs/lanes/nano-warm.md`), so call 2 shows whether the router
 *                             keeps it loaded.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, normalize } from 'node:path';
import { type BrowserContext, chromium, type Page } from '@playwright/test';
import * as v from 'valibot';
import type { CallReport, ProbeReport, SetupOptions, StateReport } from './page';

const ROOT = normalize(join(import.meta.dir, '..', '..'));
type Case = 'probe' | 'cloud-first' | 'nano' | 'nano-quality' | 'small-device';
const CASES: readonly Case[] = ['probe', 'cloud-first', 'nano', 'nano-quality', 'small-device'];

/** The providers this check can proxy: OpenAI wire, a bearer key. */
const PROVIDERS: Record<string, { readonly envName: string; readonly upstream: string }> = {
  groq: { envName: 'GROQ_API_KEY', upstream: 'https://api.groq.com/openai/v1' },
  cerebras: { envName: 'CEREBRAS_API_KEY', upstream: 'https://api.cerebras.ai/v1' },
  openrouter: { envName: 'OPENROUTER_API_KEY', upstream: 'https://openrouter.ai/api/v1' },
};

function skip(reason: string): never {
  console.log(`handover: skipped: ${reason}`);
  process.exit(0);
}

// Before the argument check: without `HANDOVER_E2E=1` the script exits 0, with or without a case.
if (process.env.HANDOVER_E2E !== '1') skip('HANDOVER_E2E=1 is not set');
const caseArg = process.argv[2];
const isCase = (s: string | undefined): s is Case => CASES.some((c) => c === s);
if (!isCase(caseArg)) throw new Error(`usage: bun scripts/handover/run.ts <${CASES.join('|')}>`);
const CASE: Case = caseArg;
const providerName = process.env.HANDOVER_PROVIDER ?? 'groq';
const provider = PROVIDERS[providerName];
if (provider === undefined) throw new Error(`HANDOVER_PROVIDER: one of ${Object.keys(PROVIDERS).join(', ')}`);
const key = CASE === 'probe' ? '' : readKey(process.env.HANDOVER_ENV_FILE, provider.envName);
const PORT = Number(process.env.E2E_PORT);
if (!Number.isInteger(PORT) || PORT <= 0) throw new Error('E2E_PORT is required');
const PROFILE = process.env.HANDOVER_PROFILE ?? '';
if (PROFILE === '') throw new Error('HANDOVER_PROFILE is required');
if (existsSync(PROFILE)) throw new Error(`HANDOVER_PROFILE exists: ${PROFILE}. A run starts from a new profile.`);
const HEADED = process.env.HANDOVER_HEADED === '1';
const DOWNLOAD_TIMEOUT_MS = Number(process.env.HANDOVER_DOWNLOAD_TIMEOUT_S ?? 1800) * 1000;
const IDLE_MS = Number(process.env.HANDOVER_IDLE_S ?? 30) * 1000;
const WARM_IDLE_MS = Number(process.env.HANDOVER_WARM_IDLE_S ?? 90) * 1000;
/** The limit of the second `waitForPrep`. A kept outcome comes back far sooner; a lost one is `timeout`. */
const KEPT_WAIT_MS = 5000;
const ORIGIN = `http://localhost:${PORT}`;
/** The session token of the page. The proxy accepts it and nothing else. */
const TOKEN = `handover-session-${crypto.randomUUID()}`;

/** The key from the env file, or a skip. The value is never printed. */
function readKey(file: string | undefined, name: string): string {
  if (file === undefined || file === '') skip('HANDOVER_ENV_FILE is not set');
  if (!existsSync(file)) skip(`HANDOVER_ENV_FILE does not exist: ${file}`);
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (m?.[1] !== name) continue;
    const value = (m[2] ?? '').trim().replace(/^(['"])(.*)\1$/, '$2');
    if (value !== '') return value;
  }
  return skip(`${name} is not set in HANDOVER_ENV_FILE`);
}

// ---------- the Chrome switches ----------

/**
 * Playwright's switches, from Playwright itself. Two of them stop Chrome from
 * fetching components, and its `--disable-features` list holds `OptimizationHints`,
 * which Gemini Nano needs (`docs/lanes/nano-eval.md`). The run drops those and
 * passes the same feature list without `OptimizationHints`.
 */
function chromeSwitches(): { ignoreDefaultArgs: string[]; args: string[] } {
  const pkg = createRequire(import.meta.url).resolve('playwright-core/package.json');
  const mod = v.parse(
    v.object({ chromiumSwitches: v.function() }),
    createRequire(import.meta.url)(join(dirname(pkg), 'lib/server/chromium/chromiumSwitches.js')),
  );
  const switches = v.parse(v.array(v.string()), mod.chromiumSwitches(false, 'chrome', false));
  const disable = switches.find((s) => s.startsWith('--disable-features='));
  if (disable === undefined) throw new Error('Playwright passes no --disable-features: check chromeSwitches()');
  const features = disable
    .slice('--disable-features='.length)
    .split(',')
    .filter((f) => f !== 'OptimizationHints');
  return {
    ignoreDefaultArgs: ['--disable-component-update', '--disable-background-networking', disable],
    args: [`--disable-features=${features.join(',')}`],
  };
}

// ---------- the server: the page, its bundle, and the proxy ----------

const proxied: { t: number; path: string; status: number }[] = [];
const started = Date.now();

function buildBundle(): string {
  const dir = mkdtempSync(join(tmpdir(), 'handover-'));
  const out = join(dir, 'handover.js');
  const r = spawnSync(
    'bun',
    ['build', join(ROOT, 'scripts/handover/page.ts'), '--target=browser', '--format=esm', `--outfile=${out}`],
    { stdio: ['ignore', 'ignore', 'inherit'] },
  );
  if (r.status !== 0) throw new Error('bun build of scripts/handover/page.ts failed');
  return out;
}

const HTML = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>handover</title></head>
<body><script type="module">
  try { await import('/handover.js'); } catch (e) { window.__handoverError = String(e?.stack ?? e); }
</script></body></html>`;

function serve(bundle: string, upstream: string): { stop(): void } {
  const server = Bun.serve({
    port: PORT,
    idleTimeout: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === '/') return new Response(HTML, { headers: { 'content-type': 'text/html' } });
      if (url.pathname === '/handover.js') {
        return new Response(Bun.file(bundle), { headers: { 'content-type': 'text/javascript' } });
      }
      const prefix = `/proxy/${providerName}/`;
      if (!url.pathname.startsWith(prefix)) return new Response('not found', { status: 404 });
      if (req.headers.get('authorization') !== `Bearer ${TOKEN}`) {
        return new Response('unauthorized', { status: 401 });
      }
      const target = `${upstream}/${url.pathname.slice(prefix.length)}${url.search}`;
      const res = await fetch(target, {
        method: req.method,
        headers: {
          'content-type': req.headers.get('content-type') ?? 'application/json',
          authorization: `Bearer ${key}`,
        },
        body: req.method === 'GET' ? null : await req.arrayBuffer(),
      });
      proxied.push({ t: Date.now() - started, path: url.pathname, status: res.status });
      // `fetch` has decoded the body, so the length and encoding of the upstream do not hold.
      const headers = new Headers(res.headers);
      headers.delete('content-encoding');
      headers.delete('content-length');
      return new Response(res.body, { status: res.status, headers });
    },
  });
  return { stop: () => server.stop(true) };
}

// ---------- the browser ----------

function prepareProfile(): void {
  const from = process.env.HANDOVER_PROFILE_FROM;
  if (from === undefined || from === '') return;
  if (!existsSync(from)) throw new Error(`HANDOVER_PROFILE_FROM does not exist: ${from}`);
  const r = spawnSync('cp', ['-c', '-R', from, PROFILE], { stdio: 'inherit' });
  if (r.status !== 0) throw new Error('cp -c of HANDOVER_PROFILE_FROM failed');
  // The lock of the browser that wrote the profile.
  for (const f of readdirSync(PROFILE)) if (f.startsWith('Singleton')) rmSync(join(PROFILE, f), { force: true });
}

async function launch(): Promise<{ context: BrowserContext; page: Page; consoleLines: string[] }> {
  const { ignoreDefaultArgs, args } = chromeSwitches();
  const context = await chromium.launchPersistentContext(PROFILE, {
    channel: 'chrome',
    headless: !HEADED,
    ignoreDefaultArgs,
    args,
  });
  const page = context.pages()[0] ?? (await context.newPage());
  const consoleLines: string[] = [];
  page.on('console', (m) => consoleLines.push(`${Date.now() - started} ${m.type()}: ${m.text()}`));
  page.on('pageerror', (e) => consoleLines.push(`${Date.now() - started} pageerror: ${e.message}`));
  await page.goto(`${ORIGIN}/`);
  await page.waitForFunction(() => window.__handover !== undefined || window.__handoverError !== undefined);
  const loadError = await page.evaluate(() => window.__handoverError ?? null);
  if (typeof loadError === 'string') throw new Error(`the page failed to load: ${loadError}`);
  return { context, page, consoleLines };
}

// ---------- the case ----------

interface Check {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
}

const LOCAL = /^(webllm|transformers-js|prompt-api)\//;
const BUILT_IN_UPGRADE = /"to":"prompt-api\//;
const isLocal = (id: string | null): boolean => id !== null && LOCAL.test(id);

function setupFor(c: Case): Omit<SetupOptions, 'provider' | 'token' | 'baseURL'> {
  switch (c) {
    case 'cloud-first':
      return { promptApi: false };
    case 'nano':
      return {};
    case 'nano-quality':
      return { localPreference: 'quality' };
    case 'small-device':
      return { promptApi: false, memoryGB: 8 };
    case 'probe':
      return {};
  }
}

async function main(): Promise<void> {
  prepareProfile();
  const bundle = buildBundle();
  const server = serve(bundle, provider?.upstream ?? '');
  const { context, page, consoleLines } = await launch();
  const report: Record<string, unknown> = {
    case: CASE,
    provider: providerName,
    headed: HEADED,
    chrome: context.browser()?.version() ?? null,
  };
  const checks: Check[] = [];
  const check = (name: string, ok: boolean, detail: string): void => {
    checks.push({ name, ok, detail });
  };
  try {
    const probe: ProbeReport = await page.evaluate(() => {
      const h = window.__handover;
      if (h === undefined) throw new Error('no __handover');
      return h.probe();
    });
    report.probe = probe;
    if (CASE === 'probe') return;

    check(
      'no model of this origin is cached at the start',
      probe.snapshot.cachedModels.length === 0,
      probe.snapshot.cachedModels.join(', '),
    );
    const opts: SetupOptions = {
      ...setupFor(CASE),
      provider: providerName,
      token: TOKEN,
      baseURL: `${ORIGIN}/proxy/${providerName}`,
    };
    const before: StateReport = await page.evaluate((o) => {
      const h = window.__handover;
      if (h === undefined) throw new Error('no __handover');
      return h.setup(o);
    }, opts);
    report.setup = {
      opts: { ...opts, token: '<session token>' },
      current: before.current,
      candidates: before.candidates,
    };
    const storageBefore = await page.evaluate(() => window.__handover?.storage() ?? null);

    const call = (prompt: string): Promise<CallReport> =>
      page.evaluate((p) => {
        const h = window.__handover;
        if (h === undefined) throw new Error('no __handover');
        return h.call(p);
      }, prompt);
    const state = (): Promise<StateReport> =>
      page.evaluate(() => {
        const h = window.__handover;
        if (h === undefined) throw new Error('no __handover');
        return h.state();
      });

    const call1 = await call('In one sentence: what does a router do?');
    const afterCall1 = await state();
    report.call1 = { ...call1, currentAfter: afterCall1.current, statusAfter: afterCall1.status };

    // With the built-in model on and a cloud key, the router warms it up when it
    // is made, and the cloud answers until then (`docs/lanes/nano-warm.md`).
    const warms = CASE === 'nano' || CASE === 'nano-quality';
    const warm = warms
      ? await page.evaluate((ms) => window.__handover?.waitForWarm(ms) ?? 'no page', DOWNLOAD_TIMEOUT_MS)
      : 'not waited';
    const afterWarm = await state();
    const warmEvent = afterWarm.log.find((e) => e.kind === 'upgrade' && BUILT_IN_UPGRADE.test(JSON.stringify(e.data)));
    report.warm = { outcome: warm, atMs: warmEvent?.t ?? null, current: afterWarm.current };
    if (CASE === 'nano') await new Promise((resolve) => setTimeout(resolve, WARM_IDLE_MS));
    report.warmIdleMs = CASE === 'nano' ? WARM_IDLE_MS : 0;

    const expectsDownload = CASE === 'cloud-first' || CASE === 'nano-quality';
    const prepStarted = Date.now();
    const outcome = expectsDownload
      ? await page.evaluate((ms) => window.__handover?.waitForPrep(ms) ?? 'no page', DOWNLOAD_TIMEOUT_MS)
      : await page.evaluate((ms) => window.__handover?.waitForPrep(ms) ?? 'no page', IDLE_MS);
    const prepMs = Date.now() - prepStarted;
    // A second wait after the outcome: the page keeps the first outcome, so this resolves at once.
    const againStarted = Date.now();
    const again = await page.evaluate((ms) => window.__handover?.waitForPrep(ms) ?? 'no page', KEPT_WAIT_MS);
    const againMs = Date.now() - againStarted;
    const storageAfter = await page.evaluate(() => window.__handover?.storage() ?? null);
    const afterPrep = await state();
    report.prep = {
      outcome,
      waitedMs: prepMs,
      again: { outcome: again, waitedMs: againMs },
      storageBefore,
      storageAfter,
      downloadedMB:
        storageBefore !== null && storageAfter !== null
          ? Math.round((storageAfter.usage - storageBefore.usage) / 1024 / 1024)
          : null,
      current: afterPrep.current,
      status: afterPrep.status,
    };

    const call2 = await call('In one sentence: why run a model on the device?');
    const afterCall2 = await state();
    report.call2 = { ...call2, currentAfter: afterCall2.current, statusAfter: afterCall2.status };
    report.log = afterCall2.log;

    const deferred = afterCall2.log.filter((e) => e.kind === 'prep-deferred');
    const upgrades = afterCall2.log.filter((e) => e.kind === 'upgrade');
    switch (CASE) {
      case 'cloud-first':
        check(
          'call 1 is answered by the cloud',
          call1.answeredBy !== null && !isLocal(call1.answeredBy),
          String(call1.answeredBy),
        );
        check('a download starts after call 1', deferred.length === 1, JSON.stringify(deferred));
        check('upgrade fires', outcome.startsWith('upgrade'), outcome);
        check(
          'a later waitForPrep returns the kept outcome at once',
          again === outcome && againMs < KEPT_WAIT_MS / 5,
          `${again} after ${againMs} ms`,
        );
        check('call 2 is answered on the device', isLocal(call2.answeredBy), String(call2.answeredBy));
        break;
      case 'nano':
        check(
          'call 1 is answered by the cloud while the built-in model warms up',
          call1.answeredBy !== null && !isLocal(call1.answeredBy),
          String(call1.answeredBy),
        );
        check('call 1 ends within 1 s', call1.totalMs < 1000, `${call1.totalMs} ms`);
        check('the warm-up ends with upgrade to the built-in model', warm.endsWith('-> prompt-api/text'), warm);
        check(
          'no download starts, and upgrade fires once',
          deferred.length === 0 && upgrades.length === 1 && afterPrep.status === 'ready',
          JSON.stringify({ deferred, upgrades }),
        );
        check(
          'call 2 is answered by the built-in model',
          call2.answeredBy === 'prompt-api/text',
          String(call2.answeredBy),
        );
        check(
          'call 2, after the idle time, gets its first text within 5 s',
          call2.firstChunkMs !== null && call2.firstChunkMs < 5000,
          `${call2.firstChunkMs} ms after ${WARM_IDLE_MS / 1000} s idle`,
        );
        break;
      case 'nano-quality':
        check(
          'call 1 is answered by the cloud while the built-in model warms up',
          call1.answeredBy !== null && !isLocal(call1.answeredBy),
          String(call1.answeredBy),
        );
        check('a download starts after call 1', deferred.length === 1, JSON.stringify(deferred));
        check('upgrade fires', outcome.startsWith('upgrade'), outcome);
        check(
          'a later waitForPrep returns the kept outcome at once',
          again === outcome && againMs < KEPT_WAIT_MS / 5,
          `${again} after ${againMs} ms`,
        );
        check(
          'call 2 is answered by a WebLLM model',
          call2.answeredBy?.startsWith('webllm/') === true,
          String(call2.answeredBy),
        );
        break;
      case 'small-device': {
        const snap = v.safeParse(
          v.object({ device: v.looseObject({ memoryGB: v.number(), tabBudgetMB: v.number() }) }),
          afterCall2.log.find((e) => e.kind === 'snapshot')?.data,
        );
        check(
          'the snapshot holds 8 GB and the budget the probe derives from it',
          snap.success && snap.output.device.memoryGB === 8 && snap.output.device.tabBudgetMB === 4096,
          snap.success ? JSON.stringify(snap.output.device) : 'no snapshot',
        );
        check(
          'call 1 is answered by the cloud',
          call1.answeredBy !== null && !isLocal(call1.answeredBy),
          String(call1.answeredBy),
        );
        check(
          'no download starts',
          deferred.length === 0 && upgrades.length === 0 && afterPrep.status === 'ready',
          JSON.stringify(deferred),
        );
        check(
          'call 2 is answered by the cloud',
          call2.answeredBy !== null && !isLocal(call2.answeredBy),
          String(call2.answeredBy),
        );
        break;
      }
    }
  } finally {
    report.checks = checks;
    report.proxied = proxied;
    report.console = consoleLines;
    await context.close();
    server.stop();
    // The scratch directory of the bundle. The profile stays: it holds the evidence of the run.
    rmSync(dirname(bundle), { recursive: true, force: true });
    const line = JSON.stringify(report);
    console.log(JSON.stringify(report, null, 2));
    const out = process.env.HANDOVER_OUT;
    if (out !== undefined && out !== '') appendFileSync(out, `${line}\n`);
    for (const c of checks) console.log(`${c.ok ? 'PASS' : 'FAIL'} ${c.name}: ${c.detail}`);
  }
  if (checks.some((c) => !c.ok)) process.exitCode = 1;
}

await main();
