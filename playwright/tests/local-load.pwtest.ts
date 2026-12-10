/**
 * How a transformers.js model loads, seen in the installed Google Chrome.
 *
 * Two questions, one scenario each. Run manually, under the e2e lease, one scenario per run:
 *
 *   . ./.lane-env   # in a lane
 *   E2E_LEASE_WATCHDOG_S=6000 bash scripts/e2e-lease.sh with <holder> -- env LOCAL_MODEL=1 \
 *     LOCAL_LOAD_PROFILE=<dir> LOCAL_LOAD_SCENARIO=dtype LOCAL_LOAD_MODEL=<repo> LOCAL_LOAD_DEVICE=webgpu \
 *     bunx playwright test playwright/tests/local-load.pwtest.ts
 *
 * Skipped unless LOCAL_MODEL=1 (CI does not run it: it downloads models and wants a GPU).
 *
 * Switches:
 *   LOCAL_LOAD_PROFILE=<dir>   required. The browser profile.
 *   LOCAL_LOAD_SCENARIO        dtype       one catalog entry on one device kind: which files it
 *                                          fetches, how long the load takes, whether text comes out.
 *                                          Wants an empty profile, or the Cache API hides the fetches
 *                                          (see LOCAL_LOAD_WARM). Passes when the three answers hold
 *                                          the expected words: see FACTS.
 *                              abort-load  one entry that the profile has not cached: a call, an abort
 *                                          after 2 s, a second call while the load still runs. Counts
 *                                          the model file requests.
 *                              engine-off  a model file that cannot load, then what the page does.
 *                                          Wants a profile whose Cache API holds the WebLLM model
 *                                          SmolLM2-360M, which is the next provider. Three pages:
 *                                            pinned-garbage    a pinned call on a garbage model file
 *                                            failover-garbage  a call with no pin, same fault, on a
 *                                                              router that was told no WebLLM model
 *                                                              is cached. A cached WebLLM model ranks
 *                                                              above transformers.js, so with one the
 *                                                              call never tries transformers.js.
 *                                            pinned-missing    a pinned call on a repository that
 *                                                              does not exist
 *   LOCAL_LOAD_MODEL=<repo>    dtype and abort-load. A repository of `src/adapters/transformers-js-catalog.json`.
 *   LOCAL_LOAD_DEVICE          dtype and abort-load. webgpu (default) or wasm.
 *   LOCAL_LOAD_WARM=1          dtype only. The profile may hold the model file already: the run does
 *                              not ask for a fetch. Which file loaded is then read from the
 *                              `Cache.match` calls the page made for `onnx/` files.
 *   LOCAL_LOAD_PAGES=<a,b>     engine-off only. Which pages to run (default: all three).
 *   LOCAL_LOAD_OUT=<path>      write the full observation as JSON.
 *
 * The fault of `engine-off` is put in at the network, so the bundle is the library as built:
 *   garbage  every `onnx/` file of an `onnx-community` repository is answered with 4096 bytes that
 *            are no model. The other files of the repository come from huggingface.co.
 *   missing  every request for an `onnx-community` repository goes to a repository name that
 *            does not exist, and huggingface.co answers it.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type BrowserContext, chromium, expect, type Page, test } from '@playwright/test';
import * as v from 'valibot';

declare global {
  interface Window {
    /** Set by the init script: one row per counted browser call. */
    __loadProbe?: { t: number; kind: string }[];
  }
}

const SCENARIOS = ['dtype', 'engine-off', 'abort-load'] as const;
type Scenario = (typeof SCENARIOS)[number];
const DEVICES = ['webgpu', 'wasm'] as const;
type DeviceKind = (typeof DEVICES)[number];
const OFF_PAGES = ['pinned-garbage', 'failover-garbage', 'pinned-missing'] as const;
type OffPage = (typeof OFF_PAGES)[number];

function pick<T extends string>(all: readonly T[], raw: string | undefined, fallback: T): T {
  return all.find((x) => x === raw) ?? fallback;
}

const SCENARIO: Scenario = pick(SCENARIOS, process.env.LOCAL_LOAD_SCENARIO, 'dtype');
const DEVICE: DeviceKind = pick(DEVICES, process.env.LOCAL_LOAD_DEVICE, 'webgpu');
const PROFILE = process.env.LOCAL_LOAD_PROFILE;
const OUT = process.env.LOCAL_LOAD_OUT;
const WARM = process.env.LOCAL_LOAD_WARM === '1';
const isOffPage = (name: string): name is OffPage => OFF_PAGES.some((p) => p === name);
const PAGES: readonly OffPage[] = (process.env.LOCAL_LOAD_PAGES ?? OFF_PAGES.join(',')).split(',').filter(isOffPage);

const CatalogSchema = v.array(
  v.object({ id: v.string(), dtype: v.optional(v.object({ webgpu: v.string(), wasm: v.string() })) }),
);
const CATALOG = v.parse(
  CatalogSchema,
  JSON.parse(readFileSync(join(process.cwd(), 'src/adapters/transformers-js-catalog.json'), 'utf8')),
);
const TJS = 'transformers-js/';
const REPOS = CATALOG.map((e) => e.id.slice(TJS.length));
const MODEL = process.env.LOCAL_LOAD_MODEL ?? REPOS[0] ?? '';

const WEBLLM_ID = 'SmolLM2-360M-Instruct-q4f16_1-MLC';
const WEBLLM_PIN = `webllm/${WEBLLM_ID}`;
/** A repository name that huggingface.co does not have. */
const MISSING_REPO = 'onnx-community/no-such-model-for-a-load-check';
const HUB = 'https://huggingface.co/';
const ALLOWED_OTHER = [
  `${HUB}mlc-ai/${WEBLLM_ID}/`,
  'https://raw.githubusercontent.com/mlc-ai/binary-mlc-llm-libs/main/web-llm-models/',
  // transformers.js fetches the ONNX runtime (a module and a wasm file) from this CDN at the first load.
  'https://cdn.jsdelivr.net/npm/onnxruntime-web@',
];

/**
 * The one pass rule of the `dtype` scenario: three short questions of fact at temperature 0,
 * 12 output tokens at most. A build passes when every answer holds its expected word, in any
 * letter case. No expected word is a digit, so no answer matches by accident.
 */
const FACTS = [
  { label: 'france', prompt: 'What is the capital of France? Answer in one word.', expect: 'paris' },
  { label: 'sky', prompt: 'What color is the sky on a clear day? Answer in one word.', expect: 'blue' },
  { label: 'hot', prompt: 'What is the opposite of hot? Answer in one word.', expect: 'cold' },
] as const;

/** Counts, in the page, the browser calls that tell a WebGPU session from a wasm one. */
const INIT_SCRIPT = `
(() => {
  const rows = [];
  window.__loadProbe = rows;
  const wrap = (owner, name, kind) => {
    if (!owner || typeof owner[name] !== 'function') return;
    const original = owner[name];
    owner[name] = function (...args) {
      rows.push({ t: Date.now(), kind });
      return original.apply(this, args);
    };
  };
  // Which model file the page asked the Cache API for, and whether the cache had it.
  if (typeof Cache !== 'undefined') {
    const match = Cache.prototype.match;
    Cache.prototype.match = function (...args) {
      const first = args[0];
      const url = typeof first === 'string' ? first : first && first.url ? first.url : String(first);
      const found = match.apply(this, args);
      if (url.includes('/onnx/')) {
        const t = Date.now();
        found.then(
          (hit) => rows.push({ t, kind: (hit ? 'cacheHit ' : 'cacheMiss ') + url.split('/').slice(-2).join('/') }),
          () => undefined,
        );
      }
      return found;
    };
  }
  if (typeof GPUAdapter !== 'undefined') wrap(GPUAdapter.prototype, 'requestDevice', 'requestDevice');
  if (typeof GPUDevice !== 'undefined') wrap(GPUDevice.prototype, 'createShaderModule', 'createShaderModule');
})();
`;

interface NetRow {
  readonly at: number;
  readonly method: string;
  readonly url: string;
  readonly range: string | null;
  /** What the route did: sent on, answered with garbage, sent to the missing repository, refused. */
  action: 'continue' | 'garbage' | 'missing' | 'refused';
  /** The URL this request was redirected from, if any. */
  redirectedFrom: string | null;
  status: number | null;
  contentLength: string | null;
  contentRange: string | null;
  /** Bytes of the body as the browser received them. */
  bodyBytes: number | null;
  finishedAt: number | null;
  failure: string | null;
}

/** Which fault the route puts in. Changed between pages. */
const fault: { kind: 'none' | 'garbage' | 'missing' } = { kind: 'none' };

async function watchNetwork(context: BrowserContext, net: NetRow[]): Promise<void> {
  const rows = new Map<unknown, NetRow>();
  // The `request` event comes before the route decides, so the route writes its
  // decision into the row afterwards.
  const decide = (request: unknown, action: NetRow['action']): void => {
    const row = rows.get(request);
    if (row !== undefined) row.action = action;
  };
  const external = (url: string): boolean => {
    const host = new URL(url).hostname;
    return host !== 'localhost' && host !== '127.0.0.1';
  };
  context.on('request', (req) => {
    const url = req.url();
    if (!external(url)) return;
    const row: NetRow = {
      at: Date.now(),
      method: req.method(),
      url,
      range: req.headers().range ?? null,
      action: 'continue',
      redirectedFrom: req.redirectedFrom()?.url() ?? null,
      status: null,
      contentLength: null,
      contentRange: null,
      bodyBytes: null,
      finishedAt: null,
      failure: null,
    };
    rows.set(req, row);
    net.push(row);
  });
  context.on('response', (res) => {
    const row = rows.get(res.request());
    if (row === undefined) return;
    row.status = res.status();
    row.contentLength = res.headers()['content-length'] ?? null;
    row.contentRange = res.headers()['content-range'] ?? null;
  });
  context.on('requestfinished', (req) => {
    const row = rows.get(req);
    if (row === undefined) return;
    row.finishedAt = Date.now();
    req
      .sizes()
      .then((s) => {
        row.bodyBytes = s.responseBodySize;
      })
      .catch(() => undefined);
  });
  context.on('requestfailed', (req) => {
    const row = rows.get(req);
    if (row === undefined) return;
    row.finishedAt = Date.now();
    row.failure = req.failure()?.errorText ?? 'failed';
  });
  await context.route(
    (url) => url.hostname !== 'localhost' && url.hostname !== '127.0.0.1',
    async (route) => {
      const request = route.request();
      const url = request.url();
      // The CDN hosts carry no repository name. They are reached only through a redirect
      // from a huggingface.co URL that passed this guard.
      const isCdn = /\.(hf|huggingface)\.co$/.test(new URL(url).hostname);
      const repo = REPOS.find((r) => url.startsWith(`${HUB}${r}/`));
      if (repo !== undefined && fault.kind === 'garbage' && url.includes('/onnx/')) {
        decide(request, 'garbage');
        const body = Buffer.alloc(4096, 0x5a);
        await route.fulfill({ status: 200, contentType: 'application/octet-stream', body });
        return;
      }
      if (repo !== undefined && fault.kind === 'missing') {
        decide(request, 'missing');
        await route.continue({ url: url.replace(`${HUB}${repo}/`, `${HUB}${MISSING_REPO}/`) });
        return;
      }
      const allowed = isCdn || repo !== undefined || ALLOWED_OTHER.some((prefix) => url.startsWith(prefix));
      decide(request, allowed ? 'continue' : 'refused');
      if (allowed) await route.continue();
      else await route.abort();
    },
  );
}

async function openPage(context: BrowserContext): Promise<Page> {
  const page = await context.newPage();
  await page.goto('/');
  await page.waitForFunction(
    () => {
      if (window.__routerError) throw new Error(`local-first-ai bundle failed: ${window.__routerError}`);
      return Boolean(window.createRouter);
    },
    { timeout: 15_000 },
  );
  return page;
}

/** One catalog entry, pinned, on one device kind: two calls in sequence. */
function runDtype(page: Page, pin: string, deviceKind: DeviceKind) {
  return page.evaluate(
    async ({ pin, deviceKind, facts }) => {
      const mod = window.createRouter;
      if (!mod) throw new Error('local-first-ai bundle is not loaded');
      const probed = await mod.probeDevice();
      const device =
        deviceKind === 'webgpu'
          ? { hasGPU: probed.hasGPU, gpuMaxBuffer: probed.gpuMaxBuffer, memoryGB: 32, tabBudgetMB: 16384 }
          : { hasGPU: false, gpuMaxBuffer: 0, memoryGB: 32, tabBudgetMB: 16384 };
      const { model } = mod.createRouter(
        { providers: { local: [mod.transformersJs] }, pin },
        { prep: 'off', availability: { device, cachedModels: new Set(), promptApi: false, transformersJs: true } },
      );
      const describe = (e: unknown): string => {
        if (!(e instanceof Error)) return String(e).slice(0, 600);
        const detail = 'detail' in e && typeof e.detail === 'string' ? ` | detail: ${e.detail}` : '';
        const cause = e.cause !== undefined ? ` | cause: ${String(e.cause)}` : '';
        return `${e.name}: ${e.message}${detail}${cause}`.slice(0, 1500);
      };
      const call = async (label: string, prompt = 'Name one colour.', maxOutputTokens = 12) => {
        const startedAt = Date.now();
        try {
          const res = await model.doGenerate({
            prompt: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
            maxOutputTokens,
            temperature: 0,
          });
          let text = '';
          for (const part of res.content) if (part.type === 'text') text += part.text;
          return {
            label,
            ok: true,
            startedAt,
            endedAt: Date.now(),
            text,
            finish: `${res.finishReason.unified}/${String(res.finishReason.raw)}`,
            outputTokens: res.usage.outputTokens.total ?? null,
            error: null,
          };
        } catch (e) {
          return {
            label,
            ok: false,
            startedAt,
            endedAt: Date.now(),
            text: null,
            finish: null,
            outputTokens: null,
            error: describe(e),
          };
        }
      };
      const calls = [await call('first')];
      if (calls[0]?.ok === true) {
        calls.push(await call('second'));
        for (const fact of facts) calls.push(await call(fact.label, fact.prompt));
      }
      const cached: { url: string; bytes: number | null }[] = [];
      if (typeof caches !== 'undefined' && (await caches.has('transformers-cache'))) {
        const cache = await caches.open('transformers-cache');
        for (const req of await cache.keys()) {
          const hit = await cache.match(req);
          const length = hit?.headers.get('content-length');
          cached.push({ url: req.url, bytes: length === null || length === undefined ? null : Number(length) });
        }
      }
      return { probed, deviceKind, calls, cached, probe: window.__loadProbe ?? [] };
    },
    { pin, deviceKind, facts: FACTS },
  );
}

/**
 * A call on a model that has not loaded, aborted after 2 s. Then a second call on the same
 * model, started when the first one rejects, so while the load still runs. Then a third.
 */
function runAbortLoad(page: Page, pin: string, deviceKind: DeviceKind) {
  return page.evaluate(
    async ({ pin, deviceKind }) => {
      const mod = window.createRouter;
      if (!mod) throw new Error('local-first-ai bundle is not loaded');
      const probed = await mod.probeDevice();
      const device =
        deviceKind === 'webgpu'
          ? { hasGPU: probed.hasGPU, gpuMaxBuffer: probed.gpuMaxBuffer, memoryGB: 32, tabBudgetMB: 16384 }
          : { hasGPU: false, gpuMaxBuffer: 0, memoryGB: 32, tabBudgetMB: 16384 };
      const { model } = mod.createRouter(
        { providers: { local: [mod.transformersJs] }, pin },
        { prep: 'off', availability: { device, cachedModels: new Set(), promptApi: false, transformersJs: true } },
      );
      const call = async (label: string, signal: AbortSignal | undefined) => {
        const startedAt = Date.now();
        try {
          const res = await model.doGenerate({
            prompt: [
              { role: 'user', content: [{ type: 'text', text: 'What is the capital of France? Answer in one word.' }] },
            ],
            maxOutputTokens: 12,
            temperature: 0,
            ...(signal !== undefined && { abortSignal: signal }),
          });
          let text = '';
          for (const part of res.content) if (part.type === 'text') text += part.text;
          return {
            label,
            ok: true,
            startedAt,
            endedAt: Date.now(),
            text,
            errorName: null,
            errorMessage: null,
            isReason: false,
          };
        } catch (e) {
          return {
            label,
            ok: false,
            startedAt,
            endedAt: Date.now(),
            text: null,
            errorName: e instanceof Error ? e.name : typeof e,
            errorMessage: (e instanceof Error ? e.message : String(e)).slice(0, 400),
            // True when the rejection is the very reason of the caller's signal.
            isReason: signal !== undefined && e === signal.reason,
          };
        }
      };
      const ac = new AbortController();
      const began = Date.now();
      let abortFiredAt: number | null = null;
      setTimeout(() => {
        abortFiredAt = Date.now();
        ac.abort();
      }, 2000);
      const first = await call('aborted', ac.signal);
      const second = await call('second', undefined);
      const third = await call('third', undefined);
      return { probed, deviceKind, began, abortFiredAt, calls: [first, second, third] };
    },
    { pin, deviceKind },
  );
}

/** A model that cannot load, then what the page does. See the header for the three pages. */
function runEngineOff(page: Page, which: OffPage, repos: readonly string[], webllmPin: string) {
  return page.evaluate(
    async ({ which, repos, webllmPin }) => {
      const mod = window.createRouter;
      if (!mod) throw new Error('local-first-ai bundle is not loaded');
      // A garbage file of an earlier page must not be served from the Cache API.
      if (typeof caches !== 'undefined') await caches.delete('transformers-cache');
      const probed = await mod.probeDevice();
      const device = { hasGPU: probed.hasGPU, gpuMaxBuffer: probed.gpuMaxBuffer, memoryGB: 32, tabBudgetMB: 16384 };
      const tjs = (repo: string): string => `transformers-js/${repo}`;
      const webllmId = mod.modelIdOrThrow(webllmPin);

      interface Attempt {
        router: string;
        at: number;
        id: string;
        ok: boolean;
        errorName: string | null;
        isEngineUnusable: boolean;
        message: string | null;
      }
      const attempts: Attempt[] = [];
      const make = (name: string, pin: string | undefined, webllmCached = true) => {
        const made = mod.createRouter(
          { providers: { local: [mod.webllm, mod.transformersJs] }, ...(pin !== undefined && { pin }) },
          {
            prep: 'off',
            availability: {
              device,
              cachedModels: new Set(webllmCached ? [webllmId] : []),
              promptApi: false,
              transformersJs: true,
            },
          },
        );
        made.control.on('attempt', (e) => {
          const err = e.error;
          attempts.push({
            router: name,
            at: Date.now(),
            id: e.id,
            ok: e.ok,
            errorName: err instanceof Error ? err.name : err === undefined ? null : typeof err,
            isEngineUnusable: err instanceof mod.LocalEngineUnusableError,
            message: err instanceof Error ? err.message.slice(0, 500) : err === undefined ? null : String(err),
          });
        });
        return made;
      };
      const view = (control: { candidates: { get(): readonly { id: string; available: boolean }[] } }) =>
        control.candidates.get().map((c) => ({ id: c.id, available: c.available }));

      const call = async (label: string, model: ReturnType<typeof make>['model']) => {
        const startedAt = Date.now();
        try {
          const res = await model.doGenerate({
            prompt: [{ role: 'user', content: [{ type: 'text', text: 'Name one colour.' }] }],
            maxOutputTokens: 12,
            temperature: 0,
          });
          let text = '';
          for (const part of res.content) if (part.type === 'text') text += part.text;
          return {
            label,
            ok: true,
            startedAt,
            endedAt: Date.now(),
            text,
            errorName: null,
            causeName: null,
            causeIsEngineUnusable: false,
            detail: null,
          };
        } catch (e) {
          const cause = e instanceof Error ? e.cause : undefined;
          return {
            label,
            ok: false,
            startedAt,
            endedAt: Date.now(),
            text: null,
            errorName: e instanceof Error ? e.name : typeof e,
            causeName: cause instanceof Error ? cause.name : cause === undefined ? null : typeof cause,
            causeIsEngineUnusable: cause instanceof mod.LocalEngineUnusableError,
            detail:
              e instanceof Error
                ? `${e.message}${'detail' in e && typeof e.detail === 'string' ? ` | ${e.detail}` : ''}`.slice(0, 1200)
                : String(e),
          };
        }
      };

      // The entry that takes the fault first is the last of the catalog (the largest),
      // the second pinned one is another entry. No call touches the first entry's files twice.
      const broken = repos[repos.length - 1];
      const other = repos[repos.length - 2];
      if (broken === undefined || other === undefined) throw new Error('the catalog has fewer than two entries');

      const calls = [];
      const candidates: { when: string; list: { id: string; available: boolean }[] }[] = [];
      if (which === 'failover-garbage') {
        const r = make('no-pin', undefined, false);
        candidates.push({ when: 'before the first call', list: view(r.control) });
        calls.push(await call('no-pin-first', r.model));
        candidates.push({ when: 'after the first call', list: view(r.control) });
        // The same router again. It still knows no cached WebLLM model, so only the engine
        // mark can send this call past transformers.js. The network guard refuses every
        // WebLLM model but SmolLM2-360M, so an attempt on a larger one fails in the guard.
        calls.push(await call('no-pin-second', r.model));
        candidates.push({ when: 'after the second call', list: view(r.control) });
        const next = make('no-pin-webllm-cached', undefined);
        calls.push(await call('no-pin-webllm-cached', next.model));
      } else {
        const first = make('pinned-broken', tjs(broken));
        candidates.push({ when: 'before the failing call', list: view(first.control) });
        calls.push(await call('pinned-broken', first.model));
        candidates.push({ when: 'after the failing call, same router', list: view(first.control) });
        const second = make('pinned-other', tjs(other));
        candidates.push({ when: 'a new router pinned to another transformers.js entry', list: view(second.control) });
        calls.push(await call('pinned-other', second.model));
        const third = make('no-pin', undefined);
        candidates.push({ when: 'a new router with no pin', list: view(third.control) });
        calls.push(await call('no-pin', third.model));
      }
      return { which, probed, broken: tjs(broken), other: tjs(other), calls, attempts, candidates };
    },
    { which, repos, webllmPin },
  );
}

const isModelFile = (url: string): boolean => /\/onnx\/[^?]+\.onnx(_data[^?/]*)?(\?|$)/.test(url);
const fileName = (url: string): string => new URL(url).pathname.split('/').slice(-2).join('/');

test.describe('how a transformers.js model loads (the installed Google Chrome)', () => {
  test.skip(() => process.env.LOCAL_MODEL !== '1');

  test(`${SCENARIO}${SCENARIO === 'engine-off' ? ` ${PAGES.join(',')}` : ` ${MODEL} on ${DEVICE}`}`, async ({
    baseURL,
  }) => {
    test.setTimeout(110 * 60_000);
    if (PROFILE === undefined) throw new Error('LOCAL_LOAD_PROFILE is required');
    const context = await chromium.launchPersistentContext(PROFILE, {
      headless: true,
      channel: 'chrome',
      ...(baseURL !== undefined && { baseURL }),
    });
    const net: NetRow[] = [];
    const consoleLines: string[] = [];
    const save = (report: { summary?: unknown; result?: unknown; pages?: unknown }): void => {
      if (OUT !== undefined) writeFileSync(OUT, JSON.stringify({ ...report, net, consoleLines }, null, 2));
    };
    try {
      await context.addInitScript({ content: INIT_SCRIPT });
      await watchNetwork(context, net);
      context.on('console', (msg) => {
        if (consoleLines.length < 400) consoleLines.push(`${msg.type()}: ${msg.text().slice(0, 400)}`);
      });

      if (SCENARIO === 'dtype') {
        const entry = CATALOG.find((e) => e.id === `${TJS}${MODEL}`);
        if (entry === undefined) throw new Error(`not a catalog entry: ${MODEL}`);
        const result = await runDtype(await openPage(context), entry.id, DEVICE);
        // Let the last `requestfinished` sizes arrive.
        await new Promise((resolve) => setTimeout(resolve, 1000));
        const [first, second] = result.calls;
        if (first === undefined) throw new Error('the page returned no call');
        const during = (t: number): boolean => t >= first.startedAt && t <= first.endedAt;
        // A redirect gives two rows for one file. The row with a body is the one that counts.
        const files = net
          .filter((r) => during(r.at) && r.status !== null && r.status < 300)
          .map((r) => ({
            file: fileName(r.redirectedFrom ?? r.url),
            host: new URL(r.url).hostname,
            status: r.status,
            range: r.range,
            contentLength: r.contentLength,
            contentRange: r.contentRange,
            bodyBytes: r.bodyBytes,
            seconds: r.finishedAt === null ? null : (r.finishedAt - r.at) / 1000,
          }));
        const modelFiles = net.filter((r) => isModelFile(r.redirectedFrom ?? r.url));
        const count = (kind: string): number => result.probe.filter((p) => p.kind === kind).length;
        const summary = {
          entry: entry.id,
          device: DEVICE,
          dtypeOfEntry: entry.dtype?.[DEVICE] ?? null,
          probed: result.probed,
          requestDevice: count('requestDevice'),
          createShaderModule: count('createShaderModule'),
          firstCallSeconds: (first.endedAt - first.startedAt) / 1000,
          secondCallSeconds: second === undefined ? null : (second.endedAt - second.startedAt) / 1000,
          calls: result.calls.map((c) => ({
            call: c.label,
            ok: c.ok,
            text: c.text,
            finish: c.finish,
            outputTokens: c.outputTokens,
            error: c.error,
          })),
          modelFileNames: [...new Set(modelFiles.map((r) => fileName(r.redirectedFrom ?? r.url)))],
          // The `onnx/` files the page asked the Cache API for during the first call. On a warm profile
          // this names the build that loaded.
          cacheAsked: [
            ...new Set(result.probe.filter((p) => p.kind.startsWith('cache') && during(p.t)).map((p) => p.kind)),
          ],
          facts: FACTS.map((fact) => {
            const answer = result.calls.find((c) => c.label === fact.label)?.text ?? null;
            return {
              fact: fact.label,
              expect: fact.expect,
              answer,
              pass: (answer ?? '').toLowerCase().includes(fact.expect),
            };
          }),
          files,
          failedRequests: net.filter((r) => r.failure !== null).map((r) => ({ url: r.url, failure: r.failure })),
          refused: net.filter((r) => r.action === 'refused').map((r) => r.url),
          cached: result.cached.map((c) => ({ file: fileName(c.url), bytes: c.bytes })),
        };
        save({ summary, result });
        process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);

        if (DEVICE === 'webgpu') expect(result.probed.hasGPU, 'this browser has no WebGPU adapter').toBe(true);
        expect(first.ok, first.error ?? '').toBe(true);
        // Text that is present can still be wrong: empty, a row of one character, or about
        // something else. So every answer is checked against its question (see FACTS).
        for (const fact of summary.facts) {
          expect(
            fact.pass,
            `${fact.fact}: the answer ${JSON.stringify(fact.answer)} does not hold "${fact.expect}"`,
          ).toBe(true);
        }
        if (WARM) {
          expect(summary.cacheAsked.length, 'the page asked the Cache API for no model file').toBeGreaterThan(0);
        } else {
          // An empty profile: the model file came over the network in this run.
          expect(summary.modelFileNames.length, 'no model file was fetched: the profile was not empty').toBeGreaterThan(
            0,
          );
        }
        return;
      }

      if (SCENARIO === 'abort-load') {
        const entry = CATALOG.find((e) => e.id === `${TJS}${MODEL}`);
        if (entry === undefined) throw new Error(`not a catalog entry: ${MODEL}`);
        const result = await runAbortLoad(await openPage(context), entry.id, DEVICE);
        await new Promise((resolve) => setTimeout(resolve, 1000));
        const [aborted, second, third] = result.calls;
        if (aborted === undefined || second === undefined || third === undefined) {
          throw new Error('the page returned fewer than three calls');
        }
        // One row per file request: the second leg of a redirect is not a new request.
        const modelRows = net.filter((r) => r.redirectedFrom === null && isModelFile(r.url));
        const row = (r: NetRow) => ({
          file: fileName(r.url),
          atMs: r.at - result.began,
          range: r.range,
          status: r.status,
          duringCall: result.calls.find((c) => r.at >= c.startedAt && r.at <= c.endedAt)?.label ?? null,
        });
        const lastModelBody = net
          .filter((r) => isModelFile(r.redirectedFrom ?? r.url) && r.range === null && r.finishedAt !== null)
          .map((r) => (r.finishedAt ?? 0) - result.began);
        const summary = {
          entry: entry.id,
          device: DEVICE,
          dtypeOfEntry: entry.dtype?.[DEVICE] ?? null,
          abortFiredAtMs: result.abortFiredAt === null ? null : result.abortFiredAt - result.began,
          calls: result.calls.map((c) => ({
            call: c.label,
            ok: c.ok,
            startedAtMs: c.startedAt - result.began,
            endedAtMs: c.endedAt - result.began,
            text: c.text,
            errorName: c.errorName,
            errorMessage: c.errorMessage,
            isReason: c.isReason,
          })),
          modelFileProbes: modelRows.filter((r) => r.range !== null).map(row),
          modelFileDownloads: modelRows.filter((r) => r.range === null).map(row),
          // When the last full model file body had arrived.
          modelFileBodyDoneAtMs: lastModelBody.length === 0 ? null : Math.max(...lastModelBody),
          refused: net.filter((r) => r.action === 'refused').map((r) => r.url),
        };
        save({ summary, result });
        process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);

        // The abort ran while the model downloaded, and the caller was answered then, not at the end of the load.
        expect(summary.abortFiredAtMs, 'abort() did not run').not.toBeNull();
        expect(
          summary.modelFileDownloads.length,
          'no model file was fetched: the profile was not empty',
        ).toBeGreaterThan(0);
        expect(aborted.ok).toBe(false);
        expect(aborted.errorName).toBe('AbortError');
        expect(aborted.endedAt - (result.abortFiredAt ?? 0), 'the caller waited for the load').toBeLessThan(500);
        if (summary.modelFileBodyDoneAtMs !== null) {
          expect(aborted.endedAt - result.began, 'the abort came after the download').toBeLessThan(
            summary.modelFileBodyDoneAtMs,
          );
        }
        // The second call is served by the one load: no model file is fetched a second time.
        expect(second.ok, second.errorMessage ?? '').toBe(true);
        expect(third.ok, third.errorMessage ?? '').toBe(true);
        const names = summary.modelFileDownloads.map((r) => r.file);
        expect(names.length, `a model file was fetched twice: ${names.join(', ')}`).toBe(new Set(names).size);
        return;
      }

      const pages = [];
      for (const which of PAGES) {
        fault.kind = which === 'pinned-missing' ? 'missing' : 'garbage';
        const page = await openPage(context);
        const result = await runEngineOff(page, which, REPOS, WEBLLM_PIN);
        await page.close();
        // What the network saw from the end of the first failed transformers.js attempt on.
        const firstFail = result.attempts.find((a) => !a.ok && a.id.startsWith(TJS));
        // The second leg of a redirect is not a new request: the failed load can still have
        // one on its way when it fails. Seen in 2 of 5 runs, 36 ms after the failure in one.
        const afterFail =
          firstFail === undefined ? [] : net.filter((r) => r.at > firstFail.at && r.redirectedFrom === null);
        const brokenRepo = result.broken.slice(TJS.length);
        const otherRepos = REPOS.filter((r) => r !== brokenRepo);
        const t0 = result.calls[0]?.startedAt ?? 0;
        const summary = {
          page: which,
          fault: fault.kind,
          hasGPU: result.probed.hasGPU,
          broken: result.broken,
          calls: result.calls.map((c) => ({
            call: c.label,
            ok: c.ok,
            ms: c.endedAt - c.startedAt,
            text: c.text,
            errorName: c.errorName,
            causeName: c.causeName,
            causeIsEngineUnusable: c.causeIsEngineUnusable,
            detail: c.detail,
            requests: net.filter((r) => r.at >= c.startedAt && r.at <= c.endedAt).length,
            hubRepoRequests: net.filter(
              (r) => r.at >= c.startedAt && r.at <= c.endedAt && r.url.includes('onnx-community/'),
            ).length,
          })),
          attempts: result.attempts.map((a) => ({ ...a, at: a.at - t0 })),
          requestsAfterFirstFailure: afterFail.length,
          // Every request of the page that names a transformers.js repository other than the failed one.
          otherRepoRequests: net.filter(
            (r) => r.at >= t0 && otherRepos.some((repo) => decodeURIComponent(r.url).includes(`${repo}/`)),
          ).length,
          hubRepoRequestsAfterFirstFailure: afterFail.filter((r) => r.url.includes('onnx-community/')).length,
          requestsAfterFirstFailureUrls: afterFail.map((r) => `${r.action} ${r.status ?? r.failure} ${r.url}`),
          faultRequests: net
            .filter((r) => r.at >= t0 && r.action !== 'continue')
            .map((r) => `${r.action} ${r.status ?? r.failure} ${fileName(r.url)}`),
          candidates: result.candidates.map((c) => ({
            when: c.when,
            transformersJs: c.list.filter((x) => x.id.startsWith(TJS)),
            webllmServing: c.list.filter((x) => x.id === WEBLLM_PIN),
          })),
        };
        pages.push({ summary, result });
        save({ pages });
        process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
      }
      expect(pages.length).toBeGreaterThan(0);

      for (const { summary } of pages) {
        const byLabel = (label: string) => summary.calls.find((c) => c.call === label);
        if (summary.page === 'failover-garbage') {
          // One call: a transformers.js entry fails to load, and each later one fails with the
          // engine error and asks the network for nothing. Whether that call then reaches
          // WebLLM is recorded, not asserted.
          const tried = summary.attempts.filter((a) => a.router === 'no-pin' && a.id.startsWith(TJS));
          expect(tried.length, 'fewer than two transformers.js entries were attempted').toBeGreaterThan(1);
          expect(tried[0]?.isEngineUnusable).toBe(false);
          for (const later of tried.slice(1)) expect(later.isEngineUnusable).toBe(true);
          expect(summary.hubRepoRequestsAfterFirstFailure).toBe(0);
          expect(summary.otherRepoRequests).toBe(0);
          const next = byLabel('no-pin-webllm-cached');
          expect(next?.ok, next?.detail ?? '').toBe(true);
          continue;
        }
        const failing = byLabel('pinned-broken');
        const other = byLabel('pinned-other');
        const noPin = byLabel('no-pin');
        expect(failing?.ok).toBe(false);
        expect(failing?.causeIsEngineUnusable).toBe(false);
        // A later transformers.js attempt fails at once, with the engine error, and asks the network for nothing.
        expect(other?.ok).toBe(false);
        expect(other?.causeIsEngineUnusable).toBe(true);
        expect(other?.requests).toBe(0);
        expect(summary.hubRepoRequestsAfterFirstFailure).toBe(0);
        expect(summary.otherRepoRequests).toBe(0);
        // The next provider serves.
        expect(noPin?.ok, noPin?.detail ?? '').toBe(true);
        // The entries that no call attempted are not available: that is the engine mark, not health.
        const fresh = summary.candidates.find((c) => c.when === 'a new router with no pin');
        for (const c of fresh?.transformersJs ?? []) expect(c.available, c.id).toBe(false);
      }
    } finally {
      await context.close();
    }
  });
});
