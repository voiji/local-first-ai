/**
 * Calls that share one local model instance, seen in a real browser.
 *
 * A sibling of `local-instance.pwtest.ts`. That spec counts model-file requests on
 * transformers.js. This one also runs WebLLM, which needs WebGPU, and asks what two
 * calls at once do to each other on the one shared instance. Run manually, under the
 * e2e lease, one scenario per run:
 *
 *   . ./.lane-env   # in a lane
 *   E2E_LEASE_WATCHDOG_S=3000 bash scripts/e2e-lease.sh with <holder> -- env LOCAL_MODEL=1 \
 *     LOCAL_SHARED_PROFILE=<dir> LOCAL_SHARED_BROWSER=chrome-headed LOCAL_SHARED_ENGINE=webllm \
 *     LOCAL_SHARED_SCENARIO=load bunx playwright test playwright/tests/local-shared.pwtest.ts
 *
 * Skipped unless LOCAL_MODEL=1 (CI does not run it: it downloads a model and wants a GPU).
 *
 * Switches:
 *   LOCAL_SHARED_PROFILE=<dir>   required. The browser profile. Its Cache API keeps the model.
 *   LOCAL_SHARED_BROWSER         chromium (default: the bundled headless Chromium, no WebGPU on
 *                                most machines), chrome-headed, chrome-headless (the installed
 *                                Google Chrome).
 *   LOCAL_SHARED_ARGS=<a,b>      extra browser arguments.
 *   LOCAL_SHARED_ENGINE          webllm (default) or transformers-js (device wasm).
 *   LOCAL_SHARED_SCENARIO        gpu        the WebGPU probe only, no model
 *                                load       two calls in sequence, then two at once
 *                                interfere  ten pairs at once with two different prompts, and
 *                                           the same prompts in sequence as the control
 *                                abort      two streams at once, one aborted on its first text
 *                                streams    two streams at once, neither aborted, three pairs
 *                                cancel     a consumer cancels a long stream after a few text parts.
 *                                           Then a short call at once, or a watch of the main thread
 *                                abort-generate  a stream that the caller aborts on its first text, then
 *                                           calls with no stream: do they still answer
 *                                facts      three questions of fact, the pass rule of the `dtype`
 *                                           scenario of `local-load.pwtest.ts`
 *                                worker-two two models on one Worker that the caller supplies
 *                                           (`localWorkers`): the second model is refused, and a
 *                                           call on the first model after that. Needs LOCAL_SHARED_WORKER
 *                                worker-release  a model whose load fails on the Worker (the network guard
 *                                           refuses its files), then the pinned model on the same Worker.
 *                                           webllm: the Worker is free again, so the pinned model loads
 *                                           and answers. transformers-js: the failed load turns the engine
 *                                           off for the page, so the pinned model is refused with no
 *                                           request. Needs LOCAL_SHARED_WORKER
 *                                abort-load a call on a model that has not loaded, aborted after
 *                                           LOCAL_SHARED_ABORT_MS. Then a second call, started when the
 *                                           first one rejects, so while the load still runs. Then a third.
 *                                           On an empty profile the load is a download. With
 *                                           LOCAL_SHARED_WORKER the engine runs in that Worker
 *   LOCAL_SHARED_WORKER=<path>   worker-two and worker-release. A built Worker script that runs the engine's worker
 *                                handler. The page loads it as a module Worker. The repository has no
 *                                such script. To make one, write this entry file and build it:
 *
 *                                  import { WebWorkerMLCEngineHandler } from '@browser-ai/web-llm';
 *                                  const handler = new WebWorkerMLCEngineHandler();
 *                                  self.onmessage = (msg) => handler.onmessage(msg);
 *
 *                                  bun build <entry> --target=browser --format=esm --outfile=<path>
 *
 *                                For transformers-js the class is `TransformersJSWorkerHandler` of
 *                                `@browser-ai/transformers-js`, used the same way. An entry file
 *                                outside the repository imports the package by its full path under
 *                                `node_modules`.
 *   LOCAL_SHARED_TJS_DEVICE      wasm (default) or webgpu. The device of the transformers.js engine.
 *   LOCAL_SHARED_LONG_TOKENS     the output limit of the long stream of `cancel` (default 300).
 *   LOCAL_SHARED_ABORT_MS        abort-load only. When `abort()` runs, counted from the start of the
 *                                call (default 2000).
 *   LOCAL_SHARED_NETWORK         allow (default) or block. block refuses every request that
 *                                leaves localhost, so a run from a warm cache cannot download.
 *   LOCAL_SHARED_BUNDLE=<path>   serve this file as the browser bundle (the control arm, a
 *                                bundle built without the instance map). Asserts nothing.
 *   LOCAL_SHARED_OUT=<path>      write the full observation as JSON.
 *
 * What separates "one shared instance" from "a new instance that loads from the cache":
 * a load from the Cache API sends no request, so the request count cannot tell. The page
 * counts what every engine load must do, whatever the cache holds: `requestDevice` on a
 * GPU adapter and `WebAssembly.instantiate` (WebLLM), and `Cache.match` for a model file.
 * The control arm proves the counters see a second load.
 */
import { writeFileSync } from 'node:fs';
import { type BrowserContext, chromium, expect, type Page, test } from '@playwright/test';

declare global {
  interface Window {
    /** Set by the init script: one row per counted browser call. */
    __sharedProbe?: { t: number; kind: string }[];
    /** Set by the init script: `navigator.gpu.requestAdapter()` as JSON. */
    __gpuProbe?: () => Promise<string>;
  }
}

const ENGINES = ['webllm', 'transformers-js'] as const;
type Engine = (typeof ENGINES)[number];
const SCENARIOS = [
  'gpu',
  'load',
  'interfere',
  'abort',
  'streams',
  'cancel',
  'abort-generate',
  'facts',
  'worker-two',
  'worker-release',
  'abort-load',
] as const;
type Scenario = (typeof SCENARIOS)[number];
const BROWSERS = ['chromium', 'chrome-headed', 'chrome-headless'] as const;
type BrowserChoice = (typeof BROWSERS)[number];

function pick<T extends string>(all: readonly T[], raw: string | undefined, fallback: T): T {
  return all.find((x) => x === raw) ?? fallback;
}

const ENGINE: Engine = pick(ENGINES, process.env.LOCAL_SHARED_ENGINE, 'webllm');
const SCENARIO: Scenario = pick(SCENARIOS, process.env.LOCAL_SHARED_SCENARIO, 'gpu');
const BROWSER: BrowserChoice = pick(BROWSERS, process.env.LOCAL_SHARED_BROWSER, 'chromium');
const EXTRA_ARGS = (process.env.LOCAL_SHARED_ARGS ?? '').split(',').filter((a) => a !== '');
const PROFILE = process.env.LOCAL_SHARED_PROFILE;
const BLOCK = process.env.LOCAL_SHARED_NETWORK === 'block';
const CONTROL_BUNDLE = process.env.LOCAL_SHARED_BUNDLE;
const OUT = process.env.LOCAL_SHARED_OUT;
const TJS_WEBGPU = process.env.LOCAL_SHARED_TJS_DEVICE === 'webgpu';
const LONG_TOKENS = Number(process.env.LOCAL_SHARED_LONG_TOKENS || 300);
const WORKER_SCRIPT = process.env.LOCAL_SHARED_WORKER;
const ABORT_MS = Number(process.env.LOCAL_SHARED_ABORT_MS || 2000);

const WEBLLM_ID = 'SmolLM2-360M-Instruct-q4f16_1-MLC';
const TJS_REPO = 'onnx-community/SmolLM2-360M-Instruct-ONNX';
const PIN = ENGINE === 'webllm' ? `webllm/${WEBLLM_ID}` : `transformers-js/${TJS_REPO}`;
/** The second model of `worker-two`: the next smallest of each catalog. */
const WEBLLM_SECOND_ID = 'Qwen3.5-0.8B-q4f16_1-MLC';
const TJS_SECOND_REPO = 'onnx-community/Qwen2.5-1.5B-Instruct';
const SECOND_PIN = ENGINE === 'webllm' ? `webllm/${WEBLLM_SECOND_ID}` : `transformers-js/${TJS_SECOND_REPO}`;
/** The model of `worker-release` that cannot load: its files are not in `ALLOWED`, so the guard refuses them. */
const FAILING_PIN =
  ENGINE === 'webllm' ? 'webllm/Qwen3.5-2B-q4f16_1-MLC' : 'transformers-js/onnx-community/Qwen2.5-1.5B-Instruct';
const WITH_WORKER =
  SCENARIO === 'worker-two' ||
  SCENARIO === 'worker-release' ||
  (SCENARIO === 'abort-load' && WORKER_SCRIPT !== undefined);
/** The path the page loads the Worker script from. The spec answers it with LOCAL_SHARED_WORKER. */
const WORKER_PATH = '/local-shared-worker.js';
/** The only model paths a run may fetch. Everything else that leaves localhost is refused. */
const ALLOWED = [
  `https://huggingface.co/mlc-ai/${WEBLLM_ID}/`,
  'https://raw.githubusercontent.com/mlc-ai/binary-mlc-llm-libs/main/web-llm-models/',
  `https://huggingface.co/${TJS_REPO}/`,
  ...(SCENARIO === 'worker-two'
    ? [`https://huggingface.co/mlc-ai/${WEBLLM_SECOND_ID}/`, `https://huggingface.co/${TJS_SECOND_REPO}/`]
    : []),
  // transformers.js fetches the ONNX runtime (a module and a wasm file) from this CDN at the first load.
  'https://cdn.jsdelivr.net/npm/onnxruntime-web@',
];

/** Counts, in the page, the browser calls an engine load cannot avoid. */
const INIT_SCRIPT = `
(() => {
  const rows = [];
  window.__sharedProbe = rows;
  const note = (kind) => rows.push({ t: Date.now(), kind });
  const wrap = (owner, name, kind, when) => {
    if (!owner || typeof owner[name] !== 'function') return;
    const original = owner[name];
    owner[name] = function (...args) {
      if (!when || when(args)) note(kind);
      return original.apply(this, args);
    };
  };
  const isModelUrl = (args) => {
    const first = args[0];
    const url = typeof first === 'string' ? first : first && first.url ? first.url : String(first);
    return /huggingface\\.co|binary-mlc-llm-libs/.test(url);
  };
  if (typeof GPUAdapter !== 'undefined') wrap(GPUAdapter.prototype, 'requestDevice', 'requestDevice');
  if (typeof GPUDevice !== 'undefined') wrap(GPUDevice.prototype, 'createShaderModule', 'createShaderModule');
  wrap(WebAssembly, 'instantiate', 'wasmInstantiate');
  wrap(WebAssembly, 'instantiateStreaming', 'wasmInstantiate');
  if (typeof Cache !== 'undefined') wrap(Cache.prototype, 'match', 'cacheMatchModelFile', isModelUrl);
  window.__gpuProbe = async () => {
    if (!('gpu' in navigator)) return JSON.stringify({ hasNavigatorGpu: false });
    try {
      const adapter = await navigator.gpu.requestAdapter();
      if (!adapter) return JSON.stringify({ hasNavigatorGpu: true, adapter: null });
      const info = adapter.info || {};
      return JSON.stringify({
        hasNavigatorGpu: true,
        adapter: {
          vendor: info.vendor, architecture: info.architecture, device: info.device,
          description: info.description, isFallbackAdapter: adapter.isFallbackAdapter === true,
          maxBufferSize: adapter.limits.maxBufferSize,
          shaderF16: adapter.features.has('shader-f16'),
        },
      });
    } catch (e) {
      return JSON.stringify({ hasNavigatorGpu: true, adapter: null, error: String(e) });
    }
  };
})();
`;

interface NetRow {
  readonly at: number;
  readonly url: string;
  readonly kind: 'shard' | 'wasm-lib' | 'onnx' | 'model-other' | 'other';
  readonly range: string | null;
  readonly refused: boolean;
}

interface CallRow {
  readonly label: string;
  readonly mode: 'generate' | 'stream';
  readonly prompt: string;
  readonly ok: boolean;
  readonly startedAt: number;
  readonly firstTextAt: number | null;
  readonly endedAt: number;
  readonly ms: number;
  readonly text: string | null;
  readonly finish: string | null;
  readonly outputTokens: number | null;
  /** When `abort()` ran, or when the consumer cancelled, counted from the start of the call or pair. */
  readonly abortedAtMs: number | null;
  readonly error: string | null;
}

/** How busy the main thread was over a stretch of time: a timer set for 10 ms, and how late it ran. */
interface LagRow {
  readonly label: string;
  readonly watchedMs: number;
  readonly ticks: number;
  /** Ticks that ran more than 50 ms late. */
  readonly lateTicks: number;
  readonly maxGapMs: number;
  /** The sum of the lateness of the late ticks. */
  readonly busyMs: number;
  /** The end of the last late tick, counted from the start of the watch. */
  readonly lastLateAtMs: number | null;
}

interface PageReport {
  readonly gpu: string;
  readonly probed: { hasGPU: boolean; gpuMaxBuffer: number };
  readonly calls: CallRow[];
  readonly lags: LagRow[];
  readonly probe: { t: number; kind: string }[];
  readonly cacheNames: string[];
  readonly cachedModelFiles: number;
}

async function runPage(page: Page): Promise<PageReport> {
  await page.goto('/');
  await page.waitForFunction(
    () => {
      if (window.__routerError) throw new Error(`local-first-ai bundle failed: ${window.__routerError}`);
      return Boolean(window.createRouter);
    },
    { timeout: 15_000 },
  );
  return page.evaluate(
    async ({
      pin,
      secondPin,
      failingPin,
      withWorker,
      workerPath,
      engine,
      scenario,
      tjsWebgpu,
      longTokens,
      abortMs,
    }) => {
      const mod = window.createRouter;
      if (!mod) throw new Error('local-first-ai bundle is not loaded');
      const gpu = window.__gpuProbe ? await window.__gpuProbe() : '{"initScript":false}';
      const probedDevice = await mod.probeDevice();
      const probed = { hasGPU: probedDevice.hasGPU, gpuMaxBuffer: probedDevice.gpuMaxBuffer };

      // transformers.js stays on wasm unless the run asks for webgpu: the device kind
      // decides the model file, so a change of device is a different download.
      const device =
        engine === 'webllm' || tjsWebgpu
          ? { hasGPU: probed.hasGPU, gpuMaxBuffer: probed.gpuMaxBuffer, memoryGB: 32, tabBudgetMB: 16384 }
          : { hasGPU: false, gpuMaxBuffer: 0, memoryGB: 32, tabBudgetMB: 16384 };
      // One Worker for the engine, given to every router of the page.
      const worker = withWorker ? new Worker(workerPath, { type: 'module' }) : undefined;
      const workerErrors: string[] = [];
      worker?.addEventListener('error', (e) => workerErrors.push(String(e.message)));
      const routerFor = (pinned: string) =>
        mod.createRouter(
          { providers: { local: [engine === 'webllm' ? mod.webllm : mod.transformersJs] }, pin: pinned },
          // prep off: with a GPU the prep loader would fetch its own target, a different and larger model.
          {
            prep: 'off',
            availability: { device, cachedModels: new Set(), promptApi: false, transformersJs: true },
            ...(worker !== undefined && { localWorkers: { [engine]: worker } }),
          },
        ).model;
      const model = routerFor(pin);

      const describe = (e: unknown): string => {
        if (!(e instanceof Error)) return String(e).slice(0, 600);
        const detail = 'detail' in e && typeof e.detail === 'string' ? ` | detail: ${e.detail}` : '';
        const cause = e.cause !== undefined ? ` | cause: ${String(e.cause)}` : '';
        return `${e.name}: ${e.message}${detail}${cause}`.slice(0, 900);
      };

      interface Row {
        label: string;
        mode: 'generate' | 'stream';
        prompt: string;
        ok: boolean;
        startedAt: number;
        firstTextAt: number | null;
        endedAt: number;
        ms: number;
        text: string | null;
        finish: string | null;
        outputTokens: number | null;
        abortedAtMs: number | null;
        error: string | null;
      }

      const generate = async (
        label: string,
        prompt: string,
        maxOutputTokens: number,
        on: typeof model = model,
      ): Promise<Row> => {
        const startedAt = Date.now();
        const base = { label, mode: 'generate' as const, prompt, startedAt, firstTextAt: null, abortedAtMs: null };
        try {
          const res = await on.doGenerate({
            prompt: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
            maxOutputTokens,
            temperature: 0,
          });
          let text = '';
          for (const part of res.content) if (part.type === 'text') text += part.text;
          const endedAt = Date.now();
          return {
            ...base,
            ok: true,
            endedAt,
            ms: endedAt - startedAt,
            text,
            finish: `${res.finishReason.unified}/${String(res.finishReason.raw)}`,
            outputTokens: res.usage.outputTokens.total ?? null,
            error: null,
          };
        } catch (e) {
          const endedAt = Date.now();
          return {
            ...base,
            ok: false,
            endedAt,
            ms: endedAt - startedAt,
            text: null,
            finish: null,
            outputTokens: null,
            error: describe(e),
          };
        }
      };

      /**
       * A streamed call. `onFirstText` runs inside the reader loop, on the first text
       * delta: a timer would starve while wasm holds the main thread.
       */
      const stream = async (
        label: string,
        prompt: string,
        maxOutputTokens: number,
        signal: AbortSignal | undefined,
        onFirstText: (() => void) | undefined,
      ): Promise<Row> => {
        const startedAt = Date.now();
        let text = '';
        let finish: string | null = null;
        let firstTextAt: number | null = null;
        let error: string | null = null;
        try {
          const res = await model.doStream({
            prompt: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
            maxOutputTokens,
            temperature: 0,
            ...(signal !== undefined && { abortSignal: signal }),
          });
          const reader = res.stream.getReader();
          for (;;) {
            const next = await reader.read();
            if (next.done) break;
            const part = next.value;
            if (part.type === 'text-delta') {
              text += part.delta;
              if (firstTextAt === null && part.delta !== '') {
                firstTextAt = Date.now();
                onFirstText?.();
              }
            } else if (part.type === 'finish') {
              finish = `${part.finishReason.unified}/${String(part.finishReason.raw)}`;
            } else if (part.type === 'error') {
              error = describe(part.error);
            }
          }
        } catch (e) {
          error = describe(e);
        }
        const endedAt = Date.now();
        return {
          label,
          mode: 'stream',
          prompt,
          ok: error === null,
          startedAt,
          firstTextAt,
          endedAt,
          ms: endedAt - startedAt,
          text,
          finish,
          outputTokens: null,
          abortedAtMs: null,
          error,
        };
      };

      /** A stream that the consumer cancels after `afterParts` text parts. */
      const streamThenCancel = async (label: string, prompt: string, afterParts: number): Promise<Row> => {
        const startedAt = Date.now();
        let text = '';
        let parts = 0;
        let firstTextAt: number | null = null;
        let cancelledAtMs: number | null = null;
        let finish: string | null = null;
        let error: string | null = null;
        try {
          const res = await model.doStream({
            prompt: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
            maxOutputTokens: longTokens,
            temperature: 0,
          });
          const reader = res.stream.getReader();
          for (;;) {
            const next = await reader.read();
            if (next.done) break;
            const part = next.value;
            if (part.type === 'finish') finish = `${part.finishReason.unified}/${String(part.finishReason.raw)}`;
            if (part.type === 'error') error = describe(part.error);
            if (part.type !== 'text-delta' || part.delta === '') continue;
            text += part.delta;
            parts++;
            if (firstTextAt === null) firstTextAt = Date.now();
            if (parts >= afterParts) {
              cancelledAtMs = Date.now() - startedAt;
              await reader.cancel('the consumer stopped reading');
              break;
            }
          }
        } catch (e) {
          error = describe(e);
        }
        const endedAt = Date.now();
        return {
          label,
          mode: 'stream',
          prompt,
          ok: error === null,
          startedAt,
          firstTextAt,
          endedAt,
          ms: endedAt - startedAt,
          text,
          finish,
          outputTokens: null,
          abortedAtMs: cancelledAtMs,
          error,
        };
      };

      /**
       * Watch the main thread. A generation on the main thread (wasm, or WebGPU work
       * between its waits) makes a 10 ms timer run late. Stops after 3 s with no late
       * tick, or after `maxMs`.
       */
      const watchLag = async (label: string, maxMs: number) => {
        const began = performance.now();
        let last = began;
        let ticks = 0;
        let lateTicks = 0;
        let maxGapMs = 0;
        let busyMs = 0;
        let lastLateAtMs: number | null = null;
        for (;;) {
          await new Promise((resolve) => setTimeout(resolve, 10));
          const now = performance.now();
          const gap = now - last;
          last = now;
          ticks++;
          if (gap > maxGapMs) maxGapMs = gap;
          if (gap > 60) {
            lateTicks++;
            busyMs += gap - 10;
            lastLateAtMs = now - began;
          }
          const quietSince = lastLateAtMs ?? 0;
          if (now - began - quietSince > 3000 || now - began > maxMs) break;
        }
        return {
          label,
          watchedMs: Math.round(performance.now() - began),
          ticks,
          lateTicks,
          maxGapMs: Math.round(maxGapMs),
          busyMs: Math.round(busyMs),
          lastLateAtMs: lastLateAtMs === null ? null : Math.round(lastLateAtMs),
        };
      };

      const calls: Row[] = [];
      const lags: Awaited<ReturnType<typeof watchLag>>[] = [];
      const APPLE = 'Reply with only the word APPLE.';
      const ZEBRA = 'Reply with only the word ZEBRA.';
      const COUNT = 'Count from 1 to 20. Write the numbers separated by commas.';
      const DAYS = 'List the seven days of the week, separated by commas.';

      if (scenario === 'load') {
        calls.push(await generate('sequential-1', 'Name one colour.', 16));
        calls.push(await generate('sequential-2', 'Name one colour.', 16));
        calls.push(
          ...(await Promise.all([
            generate('pair-a', 'Name one colour.', 16),
            generate('pair-b', 'Name one colour.', 16),
          ])),
        );
      } else if (scenario === 'interfere') {
        calls.push(await generate('warm-up', 'Name one colour.', 8));
        calls.push(await generate('baseline-apple', APPLE, 12));
        calls.push(await generate('baseline-zebra', ZEBRA, 12));
        for (let i = 1; i <= 10; i++) {
          calls.push(
            ...(await Promise.all([
              generate(`concurrent-${i}-apple`, APPLE, 12),
              generate(`concurrent-${i}-zebra`, ZEBRA, 12),
            ])),
          );
        }
        for (let i = 1; i <= 10; i++) {
          calls.push(await generate(`sequential-${i}-apple`, APPLE, 12));
          calls.push(await generate(`sequential-${i}-zebra`, ZEBRA, 12));
        }
      } else if (scenario === 'abort') {
        calls.push(await generate('warm-up', 'Name one colour.', 8));
        calls.push(await stream('baseline-count', COUNT, 70, undefined, undefined));
        calls.push(await stream('baseline-days', DAYS, 70, undefined, undefined));
        // The aborted call starts first and is aborted on its own first text.
        for (let i = 1; i <= 3; i++) {
          const ac = new AbortController();
          const began = Date.now();
          let firedAt: number | null = null;
          const victim = stream(`abort-own-${i}-aborted-days`, DAYS, 70, ac.signal, () => {
            firedAt = Date.now() - began;
            ac.abort();
          });
          const survivor = stream(`abort-own-${i}-survivor-count`, COUNT, 70, undefined, undefined);
          const [v, s] = await Promise.all([victim, survivor]);
          calls.push({ ...v, abortedAtMs: firedAt }, s);
        }
        // The aborted call starts second and is aborted on the FIRST call's first text,
        // so on an engine that queues its calls the aborted one has not started.
        for (let i = 1; i <= 3; i++) {
          const ac = new AbortController();
          const began = Date.now();
          let firedAt: number | null = null;
          const survivor = stream(`abort-other-${i}-survivor-count`, COUNT, 70, undefined, () => {
            firedAt = Date.now() - began;
            ac.abort();
          });
          const victim = stream(`abort-other-${i}-aborted-days`, DAYS, 70, ac.signal, undefined);
          const [s, v] = await Promise.all([survivor, victim]);
          calls.push(s, { ...v, abortedAtMs: firedAt });
        }
        calls.push(await stream('after-count', COUNT, 70, undefined, undefined));
      } else if (scenario === 'streams') {
        calls.push(await generate('warm-up', 'Name one colour.', 8));
        calls.push(await stream('baseline-count', COUNT, 70, undefined, undefined));
        calls.push(await stream('baseline-days', DAYS, 70, undefined, undefined));
        for (let i = 1; i <= 3; i++) {
          calls.push(
            ...(await Promise.all([
              stream(`streams-${i}-first-count`, COUNT, 70, undefined, undefined),
              stream(`streams-${i}-second-days`, DAYS, 70, undefined, undefined),
            ])),
          );
        }
      } else if (scenario === 'cancel') {
        const LONG = 'Write a very long story about a river and the people who live beside it.';
        calls.push(await generate('warm-up', 'Name one colour.', 8));
        for (let i = 1; i <= 3; i++) calls.push(await generate(`idle-short-${i}`, APPLE, 12));
        lags.push(await watchLag('idle', 5000));
        let fullMs = 0;
        for (let i = 1; i <= 2; i++) {
          const full = await stream(`long-full-${i}`, LONG, longTokens, undefined, undefined);
          calls.push(full);
          fullMs = Math.max(fullMs, full.ms);
        }
        // A cancel, then only a watch of the main thread: no later call shares the engine.
        for (let i = 1; i <= 3; i++) {
          calls.push(await streamThenCancel(`cancel-watch-${i}-long`, LONG, 5));
          lags.push(await watchLag(`after-cancel-${i}`, fullMs * 3 + 10_000));
        }
        // A cancel, then a short call at once. Then a wait, so a generation that did
        // not stop cannot reach the next repeat.
        for (let i = 1; i <= 3; i++) {
          calls.push(await streamThenCancel(`cancel-call-${i}-long`, LONG, 5));
          calls.push(await generate(`cancel-call-${i}-short-after`, APPLE, 12));
          lags.push(await watchLag(`after-cancel-call-${i}`, fullMs * 3 + 10_000));
        }
        calls.push(await generate('idle-short-end', APPLE, 12));
      } else if (scenario === 'abort-generate') {
        calls.push(await generate('warm-up', 'Name one colour.', 8));
        calls.push(await generate('baseline-apple', APPLE, 12));
        const ac = new AbortController();
        const began = Date.now();
        let firedAt: number | null = null;
        const aborted = await stream('aborted-days', DAYS, 70, ac.signal, () => {
          firedAt = Date.now() - began;
          ac.abort();
        });
        calls.push({ ...aborted, abortedAtMs: firedAt });
        calls.push(await generate('generate-after-abort-1', APPLE, 12));
        calls.push(await generate('generate-after-abort-2', APPLE, 12));
        calls.push(await stream('stream-after-abort', COUNT, 70, undefined, undefined));
        calls.push(await generate('generate-after-stream', APPLE, 12));
      } else if (scenario === 'facts') {
        calls.push(await generate('warm-up', 'Name one colour.', 8));
        calls.push(await generate('france', 'What is the capital of France? Answer in one word.', 12));
        calls.push(await generate('sky', 'What color is the sky on a clear day? Answer in one word.', 12));
        calls.push(await generate('hot', 'What is the opposite of hot? Answer in one word.', 12));
      } else if (scenario === 'abort-load') {
        // The first call starts the load and its caller aborts it. The second call starts
        // when the first one rejects, so it waits for the load that still runs.
        const ac = new AbortController();
        const startedAt = Date.now();
        let firedAt: number | null = null;
        setTimeout(() => {
          firedAt = Date.now() - startedAt;
          ac.abort();
        }, abortMs);
        let outcome: { ok: boolean; text: string | null; error: string | null };
        try {
          const res = await model.doGenerate({
            prompt: [{ role: 'user', content: [{ type: 'text', text: APPLE }] }],
            maxOutputTokens: 12,
            temperature: 0,
            abortSignal: ac.signal,
          });
          let text = '';
          for (const part of res.content) if (part.type === 'text') text += part.text;
          outcome = { ok: true, text, error: null };
        } catch (e) {
          // `isReason` is true when the rejection is the very reason of the caller's signal.
          outcome = { ok: false, text: null, error: `${describe(e)} | isReason: ${e === ac.signal.reason}` };
        }
        const endedAt = Date.now();
        calls.push({
          label: 'aborted',
          mode: 'generate',
          prompt: APPLE,
          startedAt,
          firstTextAt: null,
          endedAt,
          ms: endedAt - startedAt,
          finish: null,
          outputTokens: null,
          abortedAtMs: firedAt,
          ...outcome,
        });
        calls.push(await generate('second', APPLE, 12));
        calls.push(await generate('third', APPLE, 12));
      } else if (scenario === 'worker-two' || scenario === 'worker-release') {
        // A call that does not end is the suspected defect, so every call races a clock.
        // The call itself is not stopped: it keeps its place in the engine's queue.
        const timed = async (label: string, on: typeof model, limitMs: number): Promise<Row> => {
          const startedAt = Date.now();
          const late = new Promise<Row>((resolve) =>
            setTimeout(() => {
              const endedAt = Date.now();
              resolve({
                label,
                mode: 'generate',
                prompt: DAYS,
                ok: false,
                startedAt,
                firstTextAt: null,
                endedAt,
                ms: endedAt - startedAt,
                text: null,
                finish: null,
                outputTokens: null,
                abortedAtMs: null,
                error: `NOT ENDED after ${limitMs} ms`,
              });
            }, limitMs),
          );
          return Promise.race([generate(label, DAYS, 40, on), late]);
        };
        const LOAD_MS = 40 * 60_000;
        const CALL_MS = 120_000;
        if (scenario === 'worker-two') {
          const first = model;
          const second = routerFor(secondPin);
          calls.push(await timed('first-model-load', first, LOAD_MS));
          calls.push(await timed('first-model-again', first, CALL_MS));
          calls.push(await timed('second-model-load', second, LOAD_MS));
          calls.push(await timed('second-model-again', second, CALL_MS));
          calls.push(await timed('first-model-after-second', first, CALL_MS));
          calls.push(await timed('second-model-after-that', second, CALL_MS));
          calls.push(await timed('first-model-last', first, CALL_MS));
        } else {
          // The failed load gives the Worker back, so the pinned model can take it.
          const failing = routerFor(failingPin);
          calls.push(await timed('failing-model-load', failing, CALL_MS));
          calls.push(await timed('next-model-load', model, LOAD_MS));
          calls.push(await timed('next-model-again', model, CALL_MS));
          calls.push(await timed('failing-model-after', failing, CALL_MS));
          calls.push(await timed('next-model-last', model, CALL_MS));
        }
        for (const e of workerErrors) calls.push({ ...(await timed('worker-error', model, 1)), error: e });
      }

      let cachedModelFiles = 0;
      const cacheNames = typeof caches === 'undefined' ? [] : await caches.keys();
      for (const name of cacheNames) {
        const cache = await caches.open(name);
        for (const req of await cache.keys()) {
          if (/params_shard|\.wasm$|\/onnx\//.test(req.url)) cachedModelFiles++;
        }
      }
      return { gpu, probed, calls, lags, probe: window.__sharedProbe ?? [], cacheNames, cachedModelFiles };
    },
    {
      pin: PIN,
      secondPin: SECOND_PIN,
      failingPin: FAILING_PIN,
      withWorker: WITH_WORKER,
      workerPath: WORKER_PATH,
      engine: ENGINE,
      scenario: SCENARIO,
      tjsWebgpu: TJS_WEBGPU,
      longTokens: LONG_TOKENS,
      abortMs: ABORT_MS,
    },
  );
}

function classify(url: string): NetRow['kind'] {
  if (/params_shard_\d+\.bin/.test(url)) return 'shard';
  if (/binary-mlc-llm-libs.*\.wasm/.test(url)) return 'wasm-lib';
  if (url.includes('/onnx/')) return 'onnx';
  if (/huggingface\.co|hf\.co/.test(url)) return 'model-other';
  return 'other';
}

/** Log every request that leaves localhost. Refuse all of them (block) or all but the pinned model. */
async function watchNetwork(context: BrowserContext, net: NetRow[]): Promise<void> {
  await context.route(
    (url) => url.hostname !== 'localhost' && url.hostname !== '127.0.0.1',
    async (route) => {
      const req = route.request();
      const url = req.url();
      // The CDN hosts carry no repository name. They are reached only through a redirect
      // from a huggingface.co URL that passed this guard.
      const isCdn = /\.(hf|huggingface)\.co$/.test(new URL(url).hostname);
      const refused = BLOCK || !(isCdn || ALLOWED.some((prefix) => url.startsWith(prefix)));
      net.push({ at: Date.now(), url, kind: classify(url), range: req.headers().range ?? null, refused });
      if (refused) await route.abort();
      else await route.continue();
    },
  );
}

const within = (t: number, c: CallRow): boolean => t >= c.startedAt && t <= c.endedAt;

test.describe(`calls that share one local model instance (${ENGINE}, SmolLM2-360M)`, () => {
  test.skip(() => process.env.LOCAL_MODEL !== '1');

  test(`${SCENARIO} on ${BROWSER}`, async ({ baseURL }) => {
    test.setTimeout(45 * 60_000);
    if (PROFILE === undefined) throw new Error('LOCAL_SHARED_PROFILE is required');
    const context = await chromium.launchPersistentContext(PROFILE, {
      headless: BROWSER !== 'chrome-headed',
      ...(BROWSER !== 'chromium' && { channel: 'chrome' }),
      args: EXTRA_ARGS,
      ...(baseURL !== undefined && { baseURL }),
    });
    const net: NetRow[] = [];
    const consoleLines: string[] = [];
    let report: PageReport;
    try {
      await context.addInitScript({ content: INIT_SCRIPT });
      await watchNetwork(context, net);
      context.on('console', (msg) => {
        // Long runs on a kept profile log lines of a `[vite]` client. Where they come from was
        // not found. The fixture page has no such client, so they are not this page's.
        if (msg.text().includes('[vite]')) return;
        if (consoleLines.length < 400) consoleLines.push(`${msg.type()}: ${msg.text().slice(0, 300)}`);
      });
      if (CONTROL_BUNDLE !== undefined) {
        await context.route('**/playwright-dist/local-first-ai.js', (route) =>
          route.fulfill({ path: CONTROL_BUNDLE, contentType: 'text/javascript' }),
        );
      }
      if (WITH_WORKER) {
        if (WORKER_SCRIPT === undefined) throw new Error(`${SCENARIO} needs LOCAL_SHARED_WORKER`);
        await context.route(`**${WORKER_PATH}`, (route) =>
          route.fulfill({ path: WORKER_SCRIPT, contentType: 'text/javascript' }),
        );
      }
      report = await runPage(await context.newPage());
    } finally {
      await context.close();
    }

    const summary = report.calls.map((c) => {
      const reqs = net.filter((r) => within(r.at, c));
      const events = report.probe.filter((p) => within(p.t, c));
      const count = (kind: string) => events.filter((p) => p.kind === kind).length;
      return {
        call: c.label,
        ok: c.ok,
        ms: c.ms,
        firstTextMs: c.firstTextAt === null ? null : c.firstTextAt - c.startedAt,
        // Wall clock from the start of the first call of the page, so two calls can be put in order.
        startedAtS: (c.startedAt - (report.calls[0]?.startedAt ?? c.startedAt)) / 1000,
        firstTextAtS:
          c.firstTextAt === null ? null : (c.firstTextAt - (report.calls[0]?.startedAt ?? c.startedAt)) / 1000,
        endedAtS: (c.endedAt - (report.calls[0]?.startedAt ?? c.startedAt)) / 1000,
        abortedAtMs: c.abortedAtMs,
        finish: c.finish,
        outputTokens: c.outputTokens,
        text: c.text,
        shardRequests: reqs.filter((r) => r.kind === 'shard').length,
        wasmLibRequests: reqs.filter((r) => r.kind === 'wasm-lib').length,
        onnxRequests: reqs.filter((r) => r.kind === 'onnx').length,
        otherModelRequests: reqs.filter((r) => r.kind === 'model-other').length,
        refusedRequests: reqs.filter((r) => r.refused).length,
        requestDevice: count('requestDevice'),
        wasmInstantiate: count('wasmInstantiate'),
        createShaderModule: count('createShaderModule'),
        cacheMatchModelFile: count('cacheMatchModelFile'),
        error: c.error,
      };
    });
    const head = {
      engine: ENGINE,
      tjsDevice: ENGINE === 'transformers-js' ? (TJS_WEBGPU ? 'webgpu' : 'wasm') : null,
      scenario: SCENARIO,
      browser: BROWSER,
      args: EXTRA_ARGS,
      network: BLOCK ? 'block' : 'allow',
      mode: CONTROL_BUNDLE !== undefined ? 'control' : 'fixed',
      gpu: report.gpu,
      probed: report.probed,
      cacheNames: report.cacheNames,
      cachedModelFiles: report.cachedModelFiles,
      requestsTotal: net.length,
      requestsRefused: net.filter((r) => r.refused).length,
    };
    if (OUT !== undefined) {
      writeFileSync(
        OUT,
        JSON.stringify(
          { head, summary, lags: report.lags, calls: report.calls, net, probe: report.probe, consoleLines },
          null,
          2,
        ),
      );
    }
    process.stdout.write(`${JSON.stringify({ head, summary, lags: report.lags }, null, 2)}\n`);

    if (SCENARIO === 'gpu') return;
    expect(report.calls.length).toBeGreaterThan(0);
    if (CONTROL_BUNDLE !== undefined || BLOCK) return;

    const byLabel = (label: string) => {
      const row = summary.find((c) => c.call === label);
      if (row === undefined) throw new Error(`the page returned no call ${label}`);
      return row;
    };
    if (SCENARIO === 'abort-generate') {
      // A call with no stream still answers after an aborted stream.
      const baseline = byLabel('baseline-apple');
      expect(baseline.text ?? '').not.toBe('');
      for (const label of ['generate-after-abort-1', 'generate-after-abort-2', 'generate-after-stream']) {
        expect(byLabel(label).text, label).toBe(baseline.text);
      }
      return;
    }
    if (SCENARIO === 'cancel') {
      // A call with no stream still answers after a stream that its consumer cancelled.
      const idle = byLabel('idle-short-1');
      expect(idle.text ?? '').not.toBe('');
      for (const label of ['cancel-call-1-short-after', 'cancel-call-2-short-after', 'cancel-call-3-short-after']) {
        expect(byLabel(label).text, label).toBe(idle.text);
      }
      expect(byLabel('idle-short-end').text).toBe(idle.text);
      return;
    }
    if (SCENARIO === 'facts') {
      expect((byLabel('france').text ?? '').toLowerCase()).toContain('paris');
      expect((byLabel('sky').text ?? '').toLowerCase()).toContain('blue');
      expect((byLabel('hot').text ?? '').toLowerCase()).toContain('cold');
      return;
    }
    if (SCENARIO === 'worker-two') {
      // A Worker runs one model. The first model holds it: every call on it ends
      // and answers with its own text, before and after the attempts on the second
      // model. Every attempt on the second model is refused at once, with the
      // error that names the holder, and no request is sent for it.
      for (const label of ['first-model-load', 'first-model-again', 'first-model-after-second', 'first-model-last']) {
        expect(byLabel(label).ok, `${label}: ${byLabel(label).error ?? ''}`).toBe(true);
      }
      const firstOwn = byLabel('first-model-again').text;
      expect(firstOwn ?? '').not.toBe('');
      expect(byLabel('first-model-after-second').text, 'the first model answered with other text').toBe(firstOwn);
      expect(byLabel('first-model-last').text, 'the first model answered with other text').toBe(firstOwn);
      for (const label of ['second-model-load', 'second-model-again', 'second-model-after-that']) {
        const refused = byLabel(label);
        expect(refused.ok, label).toBe(false);
        expect(refused.error ?? '', label).toContain('LocalWorkerHeldError');
        expect(refused.error ?? '', label).toContain(`held by model '${PIN}' until the page reloads`);
        expect(refused.ms, label).toBeLessThan(1000);
      }
      const secondRepo = ENGINE === 'webllm' ? WEBLLM_SECOND_ID : TJS_SECOND_REPO;
      expect(net.filter((r) => r.url.includes(secondRepo)).map((r) => r.url)).toEqual([]);
      expect(summary.filter((c) => c.call === 'worker-error').map((c) => c.error)).toEqual([]);
      return;
    }
    if (SCENARIO === 'abort-load') {
      // The caller is answered when it aborts, with the reason of its own signal, not when the load ends.
      const aborted = byLabel('aborted');
      expect(aborted.abortedAtMs, 'abort() did not run before the call ended').not.toBeNull();
      expect(aborted.ok, `the aborted call returned ${JSON.stringify(aborted.text)}`).toBe(false);
      expect(aborted.error ?? '').toContain('AbortError');
      expect(aborted.error ?? '').toContain('isReason: true');
      expect(aborted.ms - (aborted.abortedAtMs ?? 0), 'the caller waited for the load').toBeLessThan(500);
      // The load went on after the caller left: the next call waited for it and took longer than the third.
      const second = byLabel('second');
      const third = byLabel('third');
      expect(second.ok, second.error ?? '').toBe(true);
      expect(third.ok, third.error ?? '').toBe(true);
      expect(second.text ?? '').not.toBe('');
      expect(third.text).toBe(second.text);
      expect(second.ms, 'the second call did not wait for a load').toBeGreaterThan(third.ms);
      // One load for the page: no model file is fetched twice, and one GPU device is made.
      // A Worker makes its device outside the page, so the page counts none there.
      const fetched = net.filter((r) => !r.refused && (r.kind === 'shard' || r.kind === 'wasm-lib')).map((r) => r.url);
      expect(fetched.length, 'a model file was fetched twice').toBe(new Set(fetched).size);
      if (ENGINE === 'webllm' && !WITH_WORKER) {
        expect(report.probe.filter((p) => p.kind === 'requestDevice').length).toBe(1);
      }
      return;
    }
    if (SCENARIO === 'worker-release' && ENGINE === 'transformers-js') {
      // A failed transformers.js load does not free the Worker. It turns the engine off
      // for the page: the load fails with the provider's own error, and every later call
      // on any model is refused at once with the engine error and sends no request.
      const failed = byLabel('failing-model-load');
      expect(failed.ok).toBe(false);
      expect(failed.error ?? '').not.toContain('NOT ENDED');
      expect(failed.error ?? '').not.toContain('LocalWorkerHeldError');
      expect(failed.error ?? '').not.toContain('LocalEngineUnusableError');
      for (const label of ['next-model-load', 'next-model-again', 'failing-model-after', 'next-model-last']) {
        const refused = byLabel(label);
        expect(refused.ok, label).toBe(false);
        expect(refused.error ?? '', label).toContain('LocalEngineUnusableError');
        expect(refused.ms, label).toBeLessThan(1000);
      }
      expect(net.filter((r) => r.url.includes(TJS_REPO)).map((r) => r.url)).toEqual([]);
      return;
    }
    if (SCENARIO === 'worker-release') {
      // The load of the first model fails with the provider's own error, and the
      // Worker is free again: the pinned model loads on it and answers. From then
      // on the pinned model holds the Worker, and the first model is refused.
      const failed = byLabel('failing-model-load');
      expect(failed.ok).toBe(false);
      expect(failed.error ?? '').not.toContain('NOT ENDED');
      expect(failed.error ?? '').not.toContain('LocalWorkerHeldError');
      for (const label of ['next-model-load', 'next-model-again', 'next-model-last']) {
        expect(byLabel(label).ok, `${label}: ${byLabel(label).error ?? ''}`).toBe(true);
      }
      const own = byLabel('next-model-again').text;
      expect(own ?? '').not.toBe('');
      expect(byLabel('next-model-last').text).toBe(own);
      const refused = byLabel('failing-model-after');
      expect(refused.ok).toBe(false);
      expect(refused.error ?? '').toContain(`held by model '${PIN}' until the page reloads`);
      expect(refused.ms).toBeLessThan(1000);
      return;
    }
    if (SCENARIO !== 'load' || ENGINE !== 'webllm') return;

    // The fix, on WebLLM: the first call creates the engine, no later call on the page does.
    const [first, ...later] = summary;
    if (first === undefined) throw new Error('the load page returned no call');
    expect(first.ok, first.error ?? '').toBe(true);
    expect(first.requestDevice).toBeGreaterThan(0);
    for (const c of later) {
      expect(c.ok, c.error ?? '').toBe(true);
      expect(c.requestDevice).toBe(0);
      expect(c.wasmInstantiate).toBe(0);
      expect(c.shardRequests + c.wasmLibRequests).toBe(0);
    }
  });
});
