/**
 * One model instance per local model, seen in a real browser.
 *
 * The adapters keep one model instance per model id, so repeated calls on a
 * router share one load. This spec loads the smallest transformers.js model
 * (SmolLM2-360M, about 370 MB on wasm) from huggingface.co and counts the
 * `/onnx/` requests each call makes. Run manually, under the e2e lease:
 *
 *   . ./.lane-env   # in a lane
 *   bash scripts/e2e-lease.sh with <holder> -- env LOCAL_MODEL=1 bunx playwright test playwright/tests/local-instance.pwtest.ts
 *
 * Skipped unless LOCAL_MODEL=1 (CI does not run it: it downloads a model).
 *
 * Other switches:
 *   LOCAL_MODEL_DRY=1          block every huggingface.co request. No download. Proves the
 *                              script (pin, call shape, request log) and asserts nothing else.
 *   LOCAL_MODEL_BUNDLE=<path>  serve this file as the browser bundle. Used for the control arm,
 *                              a bundle built without the instance map. Asserts nothing.
 *   LOCAL_MODEL_OUT=<path>     write the full observation as JSON.
 *   LOCAL_MODEL_ABORT_MS=<n>   when the abort check aborts its first call (default 5000).
 *   LOCAL_MODEL_SCENARIOS=<a,b> which pages to run, in order (default: all three, as listed below).
 *   LOCAL_MODEL_PROFILE=<dir>  use a browser profile kept in this directory, so its caches
 *                              outlive the run.
 *
 * Each page has an empty instance map. The pages share one browser context:
 *   sequence-then-pair  two calls in sequence, then two at once, on one router
 *   cold-pair           two calls at once on a model that has not loaded, so the load is shared
 *   abort-first         three calls at once, the first one aborted while the model loads,
 *                       then one more call
 *
 * A page after the first runs only if the Cache API holds the model file. Without that
 * copy a new page downloads the model again, so the run stops there and says so.
 */
import { writeFileSync } from 'node:fs';
import { type BrowserContext, chromium, expect, type Page, test } from '@playwright/test';

const MODEL_REPO = 'onnx-community/SmolLM2-360M-Instruct-ONNX';
const PIN = `transformers-js/${MODEL_REPO}`;
const DRY = process.env.LOCAL_MODEL_DRY === '1';
const CONTROL_BUNDLE = process.env.LOCAL_MODEL_BUNDLE;
const OUT = process.env.LOCAL_MODEL_OUT;
const ABORT_MS = Number(process.env.LOCAL_MODEL_ABORT_MS || 5000);
const PROFILE = process.env.LOCAL_MODEL_PROFILE;

interface OnnxRequest {
  readonly at: number;
  readonly method: string;
  readonly url: string;
  readonly range: string | null;
  status: number | null;
  contentLength: string | null;
  failure: string | null;
}

interface CallResult {
  readonly label: string;
  readonly ok: boolean;
  readonly startedAt: number;
  readonly endedAt: number;
  readonly ms: number;
  readonly textLength: number | null;
  readonly text: string | null;
  readonly error: { name: string; message: string; detail: string | null; cause: string | null } | null;
}

interface PageResult {
  readonly gpu: { hasNavigatorGpu: boolean; probedHasGPU: boolean };
  readonly calls: CallResult[];
  readonly cachedOnnx: string[];
  /** The abort check only: when `abort()` ran, counted from the start of the calls. */
  readonly abort: { firedAtMs: number; signalAborted: boolean } | null;
}

const SCENARIOS = ['sequence-then-pair', 'cold-pair', 'abort-first'] as const;
type Scenario = (typeof SCENARIOS)[number];
const isScenario = (name: string): name is Scenario => SCENARIOS.some((s) => s === name);
const PLAN: readonly Scenario[] = (process.env.LOCAL_MODEL_SCENARIOS ?? SCENARIOS.join(','))
  .split(',')
  .filter(isScenario);

async function runScenario(page: Page, scenario: Scenario): Promise<PageResult> {
  await page.goto('/');
  await page.waitForFunction(
    () => {
      if (window.__aiRouterError) throw new Error(`ai-router bundle failed: ${window.__aiRouterError}`);
      return Boolean(window.aiRouter);
    },
    { timeout: 15_000 },
  );
  return page.evaluate(
    async ({ pin, scenario, abortMs }) => {
      const mod = window.aiRouter;
      if (!mod) throw new Error('ai-router bundle is not loaded');

      // The library's own probe: it calls navigator.gpu.requestAdapter() when navigator.gpu exists.
      const probed = await mod.probeDevice();

      // An explicit snapshot, not probeBrowser(): the device must be wasm whatever
      // this Chromium says about WebGPU, or the files and their sizes change.
      const { model } = mod.aiRouter(
        { providers: { local: [mod.webllm, mod.transformersJs, mod.promptApi] }, pin },
        {
          availability: {
            device: { hasGPU: false, gpuMaxBuffer: 0, memoryGB: 32, tabBudgetMB: 16384 },
            cachedModels: new Set(),
            promptApi: false,
            transformersJs: true,
          },
        },
      );

      const call = async (label: string, signal?: AbortSignal) => {
        const startedAt = Date.now();
        const t0 = performance.now();
        try {
          const res = await model.doGenerate({
            prompt: [{ role: 'user', content: [{ type: 'text', text: 'Name one colour.' }] }],
            maxOutputTokens: 16,
            ...(signal !== undefined && { abortSignal: signal }),
          });
          let text = '';
          for (const part of res.content) if (part.type === 'text') text += part.text;
          return {
            label,
            ok: true,
            startedAt,
            endedAt: Date.now(),
            ms: Math.round(performance.now() - t0),
            textLength: text.length,
            text: text.slice(0, 120),
            error: null,
          };
        } catch (e) {
          const isError = e instanceof Error;
          const detail = isError && 'detail' in e && typeof e.detail === 'string' ? e.detail : null;
          const cause = isError && e.cause !== undefined ? String(e.cause).slice(0, 400) : null;
          return {
            label,
            ok: false,
            startedAt,
            endedAt: Date.now(),
            ms: Math.round(performance.now() - t0),
            textLength: null,
            text: null,
            error: {
              name: isError ? e.name : typeof e,
              message: (isError ? e.message : String(e)).slice(0, 400),
              detail,
              cause,
            },
          };
        }
      };

      const calls = [];
      let abort: { firedAtMs: number; signalAborted: boolean } | null = null;
      if (scenario === 'sequence-then-pair') {
        calls.push(await call('sequential-1'));
        calls.push(await call('sequential-2'));
        calls.push(...(await Promise.all([call('pair-a'), call('pair-b')])));
      } else if (scenario === 'cold-pair') {
        calls.push(...(await Promise.all([call('cold-pair-a'), call('cold-pair-b')])));
      } else {
        const ac = new AbortController();
        const began = performance.now();
        const first = call('aborted-first', ac.signal);
        const second = call('not-aborted-second');
        const third = call('not-aborted-third');
        setTimeout(() => {
          ac.abort();
          abort = { firedAtMs: Math.round(performance.now() - began), signalAborted: ac.signal.aborted };
        }, abortMs);
        calls.push(...(await Promise.all([first, second, third])));
        calls.push(await call('after-abort'));
      }

      const cachedOnnx: string[] = [];
      if (typeof caches !== 'undefined' && (await caches.has('transformers-cache'))) {
        const cache = await caches.open('transformers-cache');
        for (const req of await cache.keys()) if (req.url.includes('/onnx/')) cachedOnnx.push(req.url);
      }

      return { gpu: { hasNavigatorGpu: 'gpu' in navigator, probedHasGPU: probed.hasGPU }, calls, cachedOnnx, abort };
    },
    { pin: PIN, scenario, abortMs: ABORT_MS },
  );
}

/** Log every `/onnx/` request of the context. Refuse any huggingface.co request for another model. */
async function watchNetwork(context: BrowserContext, log: OnnxRequest[], refused: string[]): Promise<void> {
  const byRequest = new Map<unknown, OnnxRequest>();
  context.on('request', (req) => {
    if (!req.url().includes('/onnx/')) return;
    const row: OnnxRequest = {
      at: Date.now(),
      method: req.method(),
      url: req.url(),
      range: req.headers().range ?? null,
      status: null,
      contentLength: null,
      failure: null,
    };
    byRequest.set(req, row);
    log.push(row);
  });
  context.on('response', (res) => {
    const row = byRequest.get(res.request());
    if (row === undefined) return;
    row.status = res.status();
    row.contentLength = res.headers()['content-length'] ?? null;
  });
  context.on('requestfailed', (req) => {
    const row = byRequest.get(req);
    if (row !== undefined) row.failure = req.failure()?.errorText ?? 'failed';
  });
  await context.route(/^https:\/\/([^/]+\.)?(huggingface\.co|hf\.co)\//, async (route) => {
    const url = route.request().url();
    const host = new URL(url).hostname;
    // The CDN hosts carry no repository name in the path. They are reached only
    // through a redirect from a huggingface.co URL that passed this guard.
    const isModelHost = host === 'huggingface.co';
    if (DRY || (isModelHost && !url.includes(MODEL_REPO))) {
      refused.push(url);
      await route.abort();
      return;
    }
    await route.continue();
  });
}

/** The requests a call made: those that started inside its time window. */
function requestsOf(call: CallResult, log: readonly OnnxRequest[]): OnnxRequest[] {
  return log.filter((r) => r.at >= call.startedAt && r.at <= call.endedAt);
}

const isProbe = (r: OnnxRequest): boolean => r.range === 'bytes=0-0';

test.describe('one model instance per local model (downloads SmolLM2-360M)', () => {
  test.skip(() => process.env.LOCAL_MODEL !== '1');

  test('repeat and concurrent calls on one router share one load', async ({ context: freshContext, baseURL }) => {
    test.setTimeout(30 * 60_000);
    const context =
      PROFILE === undefined
        ? freshContext
        : await chromium.launchPersistentContext(PROFILE, {
            headless: true,
            ...(baseURL !== undefined && { baseURL }),
          });
    const log: OnnxRequest[] = [];
    const refused: string[] = [];
    const consoleLines: string[] = [];
    let stopped: string | null = null;
    await watchNetwork(context, log, refused);
    context.on('console', (msg) => {
      if (msg.type() === 'warning' || msg.type() === 'error')
        consoleLines.push(`${msg.type()}: ${msg.text().slice(0, 300)}`);
    });
    if (CONTROL_BUNDLE !== undefined) {
      await context.route('**/playwright-dist/ai-router.js', (route) =>
        route.fulfill({ path: CONTROL_BUNDLE, contentType: 'text/javascript' }),
      );
    }

    const pages: { scenario: Scenario; result: PageResult }[] = [];
    const save = () => {
      const summary = pages.flatMap((p) =>
        p.result.calls.map((c) => {
          const reqs = requestsOf(c, log);
          return {
            scenario: p.scenario,
            call: c.label,
            ok: c.ok,
            ms: c.ms,
            textLength: c.textLength,
            onnxRequests: reqs.length,
            probes: reqs.filter(isProbe).length,
            fullRequests: reqs.filter((r) => !isProbe(r)).length,
            error: c.error,
          };
        }),
      );
      const mode = DRY ? 'dry' : CONTROL_BUNDLE !== undefined ? 'control' : 'fixed';
      const report = { mode, plan: PLAN, stopped, summary, pages, log, refused, consoleLines };
      if (OUT !== undefined) writeFileSync(OUT, JSON.stringify(report, null, 2));
      process.stdout.write(`${JSON.stringify({ mode, stopped, summary, refused: refused.length }, null, 2)}\n`);
    };

    try {
      for (const scenario of PLAN) {
        const last = pages.at(-1);
        if (!DRY && last !== undefined && last.result.cachedOnnx.length === 0) {
          stopped = `not run: ${scenario}. The Cache API does not hold the model file, so a new page would download it again.`;
          test.info().annotations.push({ type: 'stopped', description: stopped });
          break;
        }
        const result = await runScenario(await context.newPage(), scenario);
        pages.push({ scenario, result });
        save();
      }
      save();
    } finally {
      if (PROFILE !== undefined) await context.close();
    }

    expect(pages.length).toBeGreaterThan(0);
    if (DRY) {
      // No model can load. The script ran, the pin resolved and the guard saw the requests.
      expect(refused.length).toBeGreaterThan(0);
      return;
    }
    if (CONTROL_BUNDLE !== undefined) return;

    const sequence = pages.find((p) => p.scenario === 'sequence-then-pair')?.result;
    if (sequence !== undefined) {
      const [seq1, seq2, pairA, pairB] = sequence.calls;
      if (seq1 === undefined || seq2 === undefined || pairA === undefined || pairB === undefined) {
        throw new Error('the sequence page did not return four calls');
      }
      expect(seq1.ok, JSON.stringify(seq1.error)).toBe(true);
      // From a warm Cache API no call sends an `onnx/` request, with or without the
      // instance map, so the count below would prove nothing. Say so, do not pass.
      test.skip(
        requestsOf(seq1, log).filter((r) => !isProbe(r)).length === 0,
        'the first call fetched no model file (warm cache): this run cannot show the instance map',
      );
      // The fix: once the instance has loaded, no later call on the page asks for a model file.
      for (const later of [seq2, pairA, pairB]) {
        expect(later.ok, JSON.stringify(later.error)).toBe(true);
        expect(requestsOf(later, log)).toHaveLength(0);
      }
      expect(seq2.ms).toBeLessThan(seq1.ms);
    }
    for (const c of pages.find((p) => p.scenario === 'cold-pair')?.result.calls ?? []) {
      expect(c.ok, JSON.stringify(c.error)).toBe(true);
    }
    // The abort check asserts nothing: it records what one aborted call does to the others.
  });
});
