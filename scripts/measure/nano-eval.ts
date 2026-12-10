/**
 * The MMLU-Pro eval of Gemini Nano (Chrome Prompt API) and of the WebLLM
 * calibration model, in the installed Google Chrome. Board row `ai-router-8gu`,
 * report `docs/lanes/nano-eval.md`.
 *
 * Run every mode under the e2e lease, from the lane:
 *
 *   . ./.lane-env
 *   bash scripts/e2e-lease.sh with nano-eval -- env NANO_EVAL_PROFILE=<dir> \
 *     bun scripts/measure/nano-eval.ts <mode>
 *
 * Modes:
 *   probe     The Chrome version, whether the page has `LanguageModel`, its
 *             availability, and its params. With NANO_EVAL_DOWNLOAD=1 it calls
 *             `LanguageModel.create()` once, which starts the model download, and
 *             waits until the availability is `available`.
 *   sampling  The first question of the subset, asked of Nano three times with the
 *             browser's default sampling and three times with NANO_EVAL_NANO_OPTIONS
 *             (default `{"topK":1,"temperature":0}`), to see whether greedy sampling is
 *             accepted and gives one answer.
 *   adapter   Two calls through the router's Prompt API adapter, to see whether
 *             the second call sees the first (the adapter keeps one session).
 *   run       The eval. NANO_EVAL_MODEL=nano|qwen|phi, NANO_EVAL_SUBSET=<subset.json>
 *             (written by `nano-eval-subset.py`), NANO_EVAL_OUT=<results.jsonl>.
 *             A result file that exists is resumed: an id it holds is not asked again.
 *             A call that fails (an error, not an answer) goes to <out>.errors.jsonl and
 *             is asked again by the next run, so an error never counts as a wrong answer.
 *
 * Switches:
 *   NANO_EVAL_PROFILE=<dir>  required. The Chrome profile. Gemini Nano downloads into it.
 *   NANO_EVAL_HEADED=1       headed Chrome (default: headless).
 *   NANO_EVAL_LIMIT=<n>      run mode: ask only the first n questions of the subset.
 *   NANO_EVAL_ARGS=<args>    extra Chrome switches, separated by spaces, after the
 *                            script's own (see PLAYWRIGHT_DISABLED_FEATURES).
 *   NANO_EVAL_NANO_OPTIONS=<json>  the options of `LanguageModel.create()` for each
 *                            Nano question (default `{}`: the browser's sampling).
 *   NANO_EVAL_INTERNALS=1    probe mode: also print the text of chrome://on-device-internals.
 *   NANO_EVAL_IDS=<a,b,...>  run mode: ask only these question ids (a sensitivity re-run).
 *   NANO_EVAL_MAX_TOKENS=<n> run mode: the output budget of the WebLLM models (default 16).
 *                            Only for a sensitivity re-run: the eval itself uses 16.
 *
 * The page is served by `page.route` from this checkout, so no server starts.
 * The origin is http://localhost:$E2E_PORT, a secure context.
 *
 * Nano is asked through `LanguageModel` directly, with a NEW session per
 * question: `@browser-ai/core` (the package of the adapter) keeps one session
 * for every call and appends each prompt to it, so the questions would see each
 * other. Qwen is asked through the router, pinned, so the WebLLM adapter loads it
 * as the library does: thinking off, the empty think block removed.
 */
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import type { LanguageModelV4 } from '@ai-sdk/provider';
import { type BrowserContext, chromium, type Page } from '@playwright/test';
import * as v from 'valibot';
import { DEFAULT_PORT } from '../app-identity.mjs';

declare global {
  interface Window {
    /** The router pinned to the WebLLM model of the run, made by the first question of a page. */
    __evalWebllm?: Promise<LanguageModelV4>;
  }
}

const ROOT = normalize(join(import.meta.dir, '..', '..'));
const PORT = Number(process.env.E2E_PORT || DEFAULT_PORT);
const ORIGIN = `http://localhost:${PORT}`;
const PROFILE = process.env.NANO_EVAL_PROFILE;
const HEADED = process.env.NANO_EVAL_HEADED === '1';
const EXTRA_ARGS = (process.env.NANO_EVAL_ARGS ?? '').split(' ').filter((arg) => arg !== '');
const NANO_OPTIONS_TEXT = process.env.NANO_EVAL_NANO_OPTIONS ?? '{}';
const QWEN_PIN = 'webllm/Qwen3.5-2B-q4f16_1-MLC';
/** The second calibration model: no thinking mode, vendor MMLU-Pro 0.528. */
const PHI_PIN = 'webllm/Phi-4-mini-instruct-q4f16_1-MLC';
const NANO_PIN = 'prompt-api/text';
/** Output budget of the WebLLM models. A letter is one token; the rest is slack. */
const QWEN_MAX_OUTPUT_TOKENS = Number(process.env.NANO_EVAL_MAX_TOKENS ?? 16);
/** Per-question limit, so one stuck answer does not stall the run. */
const QUESTION_TIMEOUT_MS = 120_000;

/**
 * Playwright's default switches that stop Chrome from fetching components.
 * Gemini Nano is delivered as a component, so these must go.
 */
const IGNORED_DEFAULT_ARGS = ['--disable-component-update', '--disable-background-networking'];

/**
 * Playwright 1.59.1 also passes `--disable-features=` with the list below, and
 * `NANO_FEATURE` is in it. With it, Chrome 158 answers `unavailable` to
 * `LanguageModel.availability()`; without it, `downloadable` (seen on
 * 2026-12-09). Chrome keeps the last value of a switch, so the runner passes
 * this list without `NANO_FEATURE`, and it replaces Playwright's.
 */
const PLAYWRIGHT_DISABLED_FEATURES = [
  'AvoidUnnecessaryBeforeUnloadCheckSync',
  'BoundaryEventDispatchTracksNodeRemoval',
  'DestroyProfileOnBrowserClose',
  'DialMediaRouteProvider',
  'GlobalMediaControls',
  'HttpsUpgrades',
  'LensOverlay',
  'MediaRouter',
  'PaintHolding',
  'ThirdPartyStoragePartitioning',
  'Translate',
  'AutoDeElevate',
  'RenderDocument',
  'OptimizationHints',
];
/** The feature that the optimization guide, and with it Gemini Nano, needs. */
const NANO_FEATURE = 'OptimizationHints';
const DISABLE_FEATURES = PLAYWRIGHT_DISABLED_FEATURES.filter((feature) => feature !== NANO_FEATURE);
const CHROME_ARGS = [`--disable-features=${DISABLE_FEATURES.join(',')}`, ...EXTRA_ARGS];

const HTML = `<!DOCTYPE html>
<html>
  <head><meta charset="utf-8"><title>nano-eval</title></head>
  <body>
    <script type="module">
      try {
        window.createRouter = await import('/playwright-dist/local-first-ai.js');
      } catch (e) {
        window.__routerError = String(e?.stack ?? e);
      }
    </script>
  </body>
</html>`;

const CONTENT_TYPES: Record<string, string> = {
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.wasm': 'application/wasm',
  '.json': 'application/json',
};

// ---------- the prompt and the parse (one place for both models) ----------

const LETTERS = 'ABCDEFGHIJ';

const Question = v.object({
  question_id: v.number(),
  category: v.string(),
  question: v.string(),
  options: v.pipe(v.array(v.string()), v.minLength(2), v.maxLength(LETTERS.length)),
  answer: v.pipe(v.string(), v.length(1)),
});
type Question = v.InferOutput<typeof Question>;
const Subset = v.object({ seed: v.number(), perCategory: v.number(), questions: v.array(Question) });

/** The one prompt: the question, the lettered options, the letter-only instruction. Zero-shot. */
export function promptFor(q: Question): string {
  const options = q.options.map((text, i) => `${LETTERS[i]}. ${text}`).join('\n');
  return [
    'Answer the following multiple choice question. Reply with the letter of the correct option only.',
    '',
    `Question: ${q.question}`,
    '',
    'Options:',
    options,
    '',
    'Answer:',
  ].join('\n');
}

/**
 * The first option letter of the answer: a capital letter that stands alone
 * (not inside a word) and names one of the question's options. `null` when the
 * answer holds none.
 */
export function parseLetter(answer: string, optionCount: number): string | null {
  const valid = LETTERS.slice(0, optionCount);
  for (const match of answer.matchAll(/(?<![A-Za-z])([A-J])(?![A-Za-z])/g)) {
    const letter = match[1];
    if (letter !== undefined && valid.includes(letter)) return letter;
  }
  return null;
}

// ---------- the browser ----------

async function launch(): Promise<BrowserContext> {
  if (PROFILE === undefined || PROFILE === '') throw new Error('NANO_EVAL_PROFILE is required');
  const context = await chromium.launchPersistentContext(PROFILE, {
    channel: 'chrome',
    headless: !HEADED,
    ignoreDefaultArgs: IGNORED_DEFAULT_ARGS,
    args: CHROME_ARGS,
  });
  await context.route(`${ORIGIN}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/' || path === '/index.html') {
      await route.fulfill({ status: 200, contentType: 'text/html', body: HTML });
      return;
    }
    const file = normalize(join(ROOT, path));
    if (!file.startsWith(ROOT) || !existsSync(file)) {
      await route.fulfill({ status: 404, body: 'not found' });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: CONTENT_TYPES[extname(file)] ?? 'application/octet-stream',
      body: readFileSync(file),
    });
  });
  return context;
}

async function openPage(context: BrowserContext): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`${ORIGIN}/`);
  return page;
}

async function waitForBundle(page: Page): Promise<void> {
  await page.waitForFunction(() => window.createRouter !== undefined || window.__routerError !== undefined);
  const error = await page.evaluate(() => window.__routerError);
  if (error !== undefined) throw new Error(`the bundle did not load: ${error}`);
}

function buildBundle(): void {
  const built = Bun.spawnSync(
    [
      'bun',
      'build',
      'playwright/bundle-entry.ts',
      '--target=browser',
      '--format=esm',
      '--outfile=playwright-dist/local-first-ai.js',
    ],
    { cwd: ROOT, stdout: 'inherit', stderr: 'inherit' },
  );
  if (built.exitCode !== 0) throw new Error(`bun build exited with ${built.exitCode}`);
}

// ---------- probe ----------

const ProbeView = v.object({
  userAgent: v.string(),
  hasLanguageModel: v.boolean(),
  availability: v.nullable(v.string()),
  availabilityError: v.nullable(v.string()),
  params: v.nullable(v.unknown()),
  paramsError: v.nullable(v.string()),
  hasGPU: v.boolean(),
});

/** Runs in the page, as a string: TypeScript's DOM types do not hold `LanguageModel`. */
const PROBE_EXPRESSION = `(async () => {
  const out = { userAgent: navigator.userAgent, hasLanguageModel: 'LanguageModel' in globalThis,
    availability: null, availabilityError: null, params: null, paramsError: null,
    hasGPU: 'gpu' in navigator && (await navigator.gpu.requestAdapter()) !== null };
  if (!out.hasLanguageModel) return out;
  try { out.availability = await LanguageModel.availability(); } catch (e) { out.availabilityError = String(e); }
  try { out.params = typeof LanguageModel.params === 'function' ? await LanguageModel.params() : 'no params()'; }
  catch (e) { out.paramsError = String(e); }
  return out;
})()`;

const DownloadView = v.object({ ok: v.boolean(), error: v.nullable(v.string()), progress: v.array(v.number()) });

const DOWNLOAD_EXPRESSION = `(async () => {
  const progress = [];
  try {
    const session = await LanguageModel.create({
      monitor(m) { m.addEventListener('downloadprogress', (e) => { progress.push(e.loaded); }); },
    });
    session.destroy();
    return { ok: true, error: null, progress };
  } catch (e) {
    return { ok: false, error: String(e), progress };
  }
})()`;

async function probe(): Promise<void> {
  const context = await launch();
  try {
    const page = await openPage(context);
    const version = context.browser()?.version() ?? null;
    const before = v.parse(ProbeView, await page.evaluate(PROBE_EXPRESSION));
    log({ step: 'probe', chrome: version, headed: HEADED, args: CHROME_ARGS, ...before });
    if (process.env.NANO_EVAL_INTERNALS === '1') await internals(context);
    if (process.env.NANO_EVAL_DOWNLOAD !== '1' || !before.hasLanguageModel) return;
    if (before.availability === 'downloadable' || before.availability === 'downloading') {
      const t0 = Date.now();
      const download = v.parse(DownloadView, await page.evaluate(DOWNLOAD_EXPRESSION));
      log({
        step: 'download',
        ms: Date.now() - t0,
        ok: download.ok,
        error: download.error,
        events: download.progress.length,
        last: download.progress.at(-1) ?? null,
      });
    }
    const after = v.parse(ProbeView, await page.evaluate(PROBE_EXPRESSION));
    log({
      step: 'after',
      availability: after.availability,
      availabilityError: after.availabilityError,
      params: after.params,
    });
  } finally {
    await context.close();
  }
}

/** The text of chrome://on-device-internals: the model state and why it is not ready. */
async function internals(context: BrowserContext): Promise<void> {
  const page = await context.newPage();
  try {
    await page.goto('chrome://on-device-internals');
    await page.waitForTimeout(3000);
    const text = await page.evaluate(() => document.body.innerText);
    log({ step: 'internals', text: text.slice(0, 6000) });
    for (const tab of ['Model Status', 'Event Logs']) {
      const button = page.getByText(tab, { exact: true });
      if ((await button.count()) === 0) continue;
      await button.first().click();
      await page.waitForTimeout(1500);
      log({ step: `internals:${tab}`, text: (await page.evaluate(() => document.body.innerText)).slice(0, 6000) });
    }
  } finally {
    await page.close();
  }
}

// ---------- adapter: does the second call see the first? ----------

const AdapterView = v.object({ first: v.string(), second: v.string() });

/** The control of the adapter check: the same two prompts on ONE raw session. */
const SAME_SESSION_EXPRESSION = `(async () => {
  const session = await LanguageModel.create();
  try {
    const first = await session.prompt('Remember this code word: PELICAN-42. Reply with OK only.');
    const second = await session.prompt('What code word did I give you earlier? If none, reply NONE.');
    return { first, second };
  } finally {
    session.destroy();
  }
})()`;

/** An open question whose answer varies under sampling: does the greedy option hold it still? */
const OPEN_PROMPT = 'Name one animal at random. Reply with the name only.';

async function adapterCheck(): Promise<void> {
  buildBundle();
  const context = await launch();
  try {
    const page = await openPage(context);
    await waitForBundle(page);
    const view = await page.evaluate(
      async ({ pin }) => {
        const mod = window.createRouter;
        if (!mod) throw new Error('local-first-ai bundle is not loaded');
        const snapshot = await mod.probeBrowser({ local: [mod.promptApi] });
        const { model } = mod.createRouter(
          { providers: { local: [mod.promptApi] }, pin },
          { availability: snapshot, prep: 'off' },
        );
        const ask = async (text: string): Promise<string> => {
          const res = await model.doGenerate({ prompt: [{ role: 'user', content: [{ type: 'text', text }] }] });
          return res.content.map((part) => (part.type === 'text' ? part.text : '')).join('');
        };
        const first = await ask('Remember this code word: PELICAN-42. Reply with OK only.');
        const second = await ask('What code word did I give you earlier? If none, reply NONE.');
        return { first, second };
      },
      { pin: NANO_PIN },
    );
    log({ step: 'adapter', ...v.parse(AdapterView, view) });
    log({ step: 'same-session control', ...v.parse(AdapterView, await page.evaluate(SAME_SESSION_EXPRESSION)) });
  } finally {
    await context.close();
  }
}

// ---------- run ----------

const Answer = v.object({ text: v.nullable(v.string()), error: v.nullable(v.string()), ms: v.number() });
type Answer = v.InferOutput<typeof Answer>;

/** One Nano question in a session of its own. In the page, as a string (see PROBE_EXPRESSION). */
function nanoExpression(prompt: string, optionsJson: string): string {
  return `(async () => {
    const t0 = performance.now();
    let session = null;
    try {
      session = await LanguageModel.create(${optionsJson});
      const text = await session.prompt(${JSON.stringify(prompt)}, { signal: AbortSignal.timeout(${QUESTION_TIMEOUT_MS}) });
      return { text, error: null, ms: Math.round(performance.now() - t0) };
    } catch (e) {
      return { text: null, error: String(e).slice(0, 500), ms: Math.round(performance.now() - t0) };
    } finally {
      session?.destroy();
    }
  })()`;
}

async function askNano(page: Page, prompt: string, optionsJson = NANO_OPTIONS_TEXT): Promise<Answer> {
  return v.parse(Answer, await page.evaluate(nanoExpression(prompt, optionsJson)));
}

/** The options of `LanguageModel.create()`, checked to be a JSON object before they reach the page. */
function nanoOptionsJson(text: string): string {
  return JSON.stringify(v.parse(v.record(v.string(), v.unknown()), JSON.parse(text)));
}

async function sampling(): Promise<void> {
  const subset = readSubset();
  const first = subset.questions[0];
  if (first === undefined) throw new Error('the subset is empty');
  const greedy = nanoOptionsJson(process.env.NANO_EVAL_NANO_OPTIONS ?? '{"topK":1,"temperature":0}');
  const context = await launch();
  try {
    const page = await openPage(context);
    for (const options of ['{}', greedy]) {
      const answers: Answer[] = [];
      for (let i = 0; i < 3; i += 1) answers.push(await askNano(page, promptFor(first), options));
      log({ step: 'sampling', question_id: first.question_id, expected: first.answer, options, answers });
      const open: Answer[] = [];
      for (let i = 0; i < 5; i += 1) open.push(await askNano(page, OPEN_PROMPT, options));
      log({ step: 'sampling:open', options, answers: open.map((a) => a.text ?? a.error) });
    }
  } finally {
    await context.close();
  }
}

/** One question to a WebLLM model, through the router pinned to `pin`, as the library loads it. */
async function askWebllm(page: Page, pin: string, prompt: string): Promise<Answer> {
  const answer = await page.evaluate(
    async ({ pin, prompt, maxOutputTokens, timeoutMs }) => {
      const mod = window.createRouter;
      if (!mod) throw new Error('local-first-ai bundle is not loaded');
      const t0 = performance.now();
      try {
        window.__evalWebllm ??= mod
          .probeBrowser({ local: [mod.webllm] })
          .then(
            (snapshot) =>
              mod.createRouter({ providers: { local: [mod.webllm] }, pin }, { availability: snapshot, prep: 'off' })
                .model,
          );
        const model = await window.__evalWebllm;
        const res = await model.doGenerate({
          prompt: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
          maxOutputTokens,
          temperature: 0,
          abortSignal: AbortSignal.timeout(timeoutMs),
        });
        const text = res.content.map((part) => (part.type === 'text' ? part.text : '')).join('');
        return { text, error: null, ms: Math.round(performance.now() - t0) };
      } catch (e) {
        return { text: null, error: String(e).slice(0, 500), ms: Math.round(performance.now() - t0) };
      }
    },
    { pin, prompt, maxOutputTokens: QWEN_MAX_OUTPUT_TOKENS, timeoutMs: QUESTION_TIMEOUT_MS * 10 },
  );
  return v.parse(Answer, answer);
}

const DoneRow = v.object({ question_id: v.number() });

function doneIds(out: string): Set<number> {
  if (!existsSync(out)) return new Set();
  const ids = new Set<number>();
  for (const line of readFileSync(out, 'utf8').split('\n')) {
    if (line.trim() === '') continue;
    ids.add(v.parse(DoneRow, JSON.parse(line)).question_id);
  }
  return ids;
}

function readSubset(): v.InferOutput<typeof Subset> {
  const subsetPath = process.env.NANO_EVAL_SUBSET;
  if (subsetPath === undefined) throw new Error('NANO_EVAL_SUBSET is required');
  return v.parse(Subset, JSON.parse(readFileSync(subsetPath, 'utf8')));
}

async function run(): Promise<void> {
  const model = process.env.NANO_EVAL_MODEL;
  if (model !== 'nano' && model !== 'qwen' && model !== 'phi')
    throw new Error('NANO_EVAL_MODEL must be nano, qwen or phi');
  const webllmPin = model === 'phi' ? PHI_PIN : QWEN_PIN;
  const out = process.env.NANO_EVAL_OUT;
  if (out === undefined) throw new Error('NANO_EVAL_OUT is required');
  const subset = readSubset();
  const nanoOptions = nanoOptionsJson(NANO_OPTIONS_TEXT);
  const limit = Number(process.env.NANO_EVAL_LIMIT ?? subset.questions.length);
  const done = doneIds(out);
  const only =
    process.env.NANO_EVAL_IDS === undefined ? null : new Set(process.env.NANO_EVAL_IDS.split(',').map(Number));
  const todo = subset.questions
    .slice(0, limit)
    .filter((q) => !done.has(q.question_id) && (only === null || only.has(q.question_id)));
  log({ step: 'run', model, questions: subset.questions.length, limit, done: done.size, todo: todo.length });
  if (model !== 'nano') buildBundle();

  const context = await launch();
  try {
    const page = await openPage(context);
    if (model !== 'nano') await waitForBundle(page);
    const chrome = context.browser()?.version() ?? null;
    let n = 0;
    for (const q of todo) {
      const answer =
        model === 'nano'
          ? await askNano(page, promptFor(q), nanoOptions)
          : await askWebllm(page, webllmPin, promptFor(q));
      const parsed = answer.text === null ? null : parseLetter(answer.text, q.options.length);
      const row = {
        model: model === 'nano' ? NANO_PIN : webllmPin,
        chrome,
        sampling: model === 'nano' ? nanoOptions : `temperature 0, maxOutputTokens ${QWEN_MAX_OUTPUT_TOKENS}`,
        question_id: q.question_id,
        category: q.category,
        expected: q.answer,
        parsed,
        correct: parsed === q.answer,
        ...answer,
      };
      appendFileSync(answer.error === null ? out : `${out}.errors.jsonl`, `${JSON.stringify(row)}\n`);
      n += 1;
      if (n % 10 === 0 || answer.error !== null) log({ step: 'progress', n, of: todo.length, last: row });
    }
  } finally {
    await context.close();
  }
}

function log(entry: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(entry)}\n`);
}

const mode = process.argv[2];
if (mode === 'probe') await probe();
else if (mode === 'sampling') await sampling();
else if (mode === 'adapter') await adapterCheck();
else if (mode === 'run') await run();
else throw new Error('mode must be probe, sampling, adapter or run');
