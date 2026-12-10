/**
 * The cache probe of `probeBrowser()` for a transformers.js model and for a
 * WebLLM model, seen in a real browser. One test each. The WebLLM test is
 * described at its `test.describe`.
 *
 * The transformers.js test:
 *
 * `probeBrowser()` asks each local adapter's `isCached` about each model of
 * its catalog. This spec starts from an empty browser profile and checks:
 *
 *   1. `probeBrowser()` does not report SmolLM2-360M as cached, and a router
 *      built from that snapshot ranks it below the cloud models.
 *   2. After one real load of the model through the router and a page RELOAD,
 *      a new `probeBrowser()` reports it as cached.
 *   3. A router built after the reload ranks it first, in the cached tier
 *      (`tierOf` in src/pipeline/ranking.ts), and names it as `current`.
 *
 * It also RECORDS, and asserts nothing about, what the probe says while the
 * model is still downloading: the adapter's `isCached` looks for `config.json`
 * only, which arrives long before the model file.
 *
 * It downloads one model from huggingface.co: with WebGPU the file is
 * `onnx/model.onnx`, 1.45 GB, and the load took 164 s on the first run. Run
 * manually, under the e2e lease:
 *
 *   . ./.lane-env   # in a lane
 *   bash scripts/e2e-lease.sh with <holder> -- env LOCAL_MODEL=1 bunx playwright test playwright/tests/cache-probe.pwtest.ts
 *
 * Skipped unless LOCAL_MODEL=1 (CI does not run it: it downloads a model).
 * It starts Google Chrome (`channel: 'chrome'`), because the cached tier needs
 * WebGPU and the bundled Chromium has none on a machine without a display.
 *
 * To run one of the two tests, add `-g transformers.js` or `-g WebLLM`.
 *
 * Other switch:
 *   CACHE_PROBE_OUT=<path>  write the full observation as JSON.
 */
import { writeFileSync } from 'node:fs';
import { chromium, expect, type Page, test } from '@playwright/test';
import { e2eTempDir } from '../../tests/e2e/temp-dir';

const MODEL_REPO = 'onnx-community/SmolLM2-360M-Instruct-ONNX';
const PIN = `transformers-js/${MODEL_REPO}`;
const OUT = process.env.CACHE_PROBE_OUT;
const POLL_MS = 2_000;

interface ProbeView {
  readonly hasGPU: boolean;
  readonly transformersJs: boolean;
  readonly cachedModels: string[];
  /** The ranked candidates of a router with one cloud provider and transformers.js. */
  readonly candidateIds: string[];
  readonly current: { id: string; provider: string; local: boolean; degraded: boolean };
  /** The request URLs the Cache API holds in `transformers-cache`. */
  readonly cacheKeys: string[];
}

interface LoadView {
  readonly ok: boolean;
  readonly ms: number;
  readonly textLength: number | null;
  readonly error: string | null;
  /** One probe every POLL_MS while the call was pending. */
  readonly polls: number;
  /** The first poll that said "cached", if one did before the call settled. */
  readonly cachedWhileLoading: { atMs: number; cacheKeys: string[] } | null;
}

async function waitForReady(page: Page): Promise<void> {
  await page.waitForFunction(
    () => {
      if (window.__routerError) throw new Error(`local-first-ai bundle failed: ${window.__routerError}`);
      return Boolean(window.createRouter);
    },
    { timeout: 15_000 },
  );
}

/** `probeBrowser()` and what a router built from its snapshot says. No model is loaded. */
function probe(page: Page): Promise<ProbeView> {
  return page.evaluate(async () => {
    const mod = window.createRouter;
    if (!mod) throw new Error('local-first-ai bundle is not loaded');
    const snapshot = await mod.probeBrowser({ local: [mod.webllm, mod.transformersJs, mod.promptApi] });
    // The cloud key is never used: no call is made on this router.
    const { control } = mod.createRouter(
      { providers: { anthropic: 'sk-test', local: [mod.transformersJs] }, minLocalQuality: 0 },
      { availability: snapshot, prep: 'off' },
    );
    const cache = await caches.open('transformers-cache');
    return {
      hasGPU: snapshot.device.hasGPU,
      transformersJs: snapshot.transformersJs === true,
      cachedModels: [...snapshot.cachedModels].map((id) => String(id)),
      candidateIds: control.candidates.get().map((c) => c.id),
      current: control.current.get(),
      cacheKeys: (await cache.keys()).map((request) => request.url),
    };
  });
}

/** One real call on a router pinned to the model, with a probe every `pollMs` while it runs. */
function loadThroughRouter(page: Page): Promise<LoadView> {
  return page.evaluate(
    async ({ pin, pollMs }) => {
      const mod = window.createRouter;
      if (!mod) throw new Error('local-first-ai bundle is not loaded');
      const snapshot = await mod.probeBrowser({ local: [mod.webllm, mod.transformersJs, mod.promptApi] });
      const { model } = mod.createRouter(
        { providers: { local: [mod.transformersJs] }, pin },
        { availability: snapshot, prep: 'off' },
      );

      const t0 = performance.now();
      let settled = false;
      let polls = 0;
      let cachedWhileLoading: { atMs: number; cacheKeys: string[] } | null = null;
      const watch = (async () => {
        while (!settled) {
          const seen = await mod.probeBrowser({
            local: [mod.webllm, mod.transformersJs, mod.promptApi],
            webllmCandidates: [],
          });
          if (settled) return;
          polls += 1;
          if (cachedWhileLoading === null && [...seen.cachedModels].some((id) => id === pin)) {
            const cache = await caches.open('transformers-cache');
            cachedWhileLoading = {
              atMs: Math.round(performance.now() - t0),
              cacheKeys: (await cache.keys()).map((request) => request.url),
            };
          }
          await new Promise((resolve) => setTimeout(resolve, pollMs));
        }
      })();

      let ok = false;
      let textLength: number | null = null;
      let error: string | null = null;
      try {
        const res = await model.doGenerate({
          prompt: [{ role: 'user', content: [{ type: 'text', text: 'Name one colour.' }] }],
          maxOutputTokens: 8,
        });
        let text = '';
        for (const part of res.content) if (part.type === 'text') text += part.text;
        textLength = text.length;
        ok = true;
      } catch (e) {
        const cause = e instanceof Error && e.cause !== undefined ? ` (cause: ${String(e.cause).slice(0, 300)})` : '';
        error = `${String(e).slice(0, 300)}${cause}`;
      }
      const ms = Math.round(performance.now() - t0);
      settled = true;
      await watch;
      return { ok, ms, textLength, error, polls, cachedWhileLoading };
    },
    { pin: PIN, pollMs: POLL_MS },
  );
}

test.describe('probeBrowser() and a downloaded transformers.js model (downloads SmolLM2-360M)', () => {
  test.skip(() => process.env.LOCAL_MODEL !== '1');

  test('not cached in a fresh profile; cached, and ranked in the cached tier, after a load and a reload', async ({
    baseURL,
  }) => {
    test.setTimeout(30 * 60_000);
    const context = await chromium.launchPersistentContext(e2eTempDir('cache-probe-profile-'), {
      channel: 'chrome',
      headless: true,
      ...(baseURL !== undefined && { baseURL }),
    });
    try {
      const page = await context.newPage();
      await page.goto('/');
      await waitForReady(page);

      const before = await probe(page);
      process.stdout.write(`${JSON.stringify({ before }, null, 2)}\n`);
      // The cached tier is "downloaded AND runs on WebGPU". Without WebGPU the
      // model would rank below cloud whatever the probe says, so say so before
      // anything is downloaded.
      expect(before.hasGPU, 'this Chrome has no WebGPU: the cached tier cannot be shown').toBe(true);
      expect(before.transformersJs).toBe(true);

      // 1. A fresh profile: nothing is cached, and cloud ranks above the model.
      expect(before.cacheKeys).toEqual([]);
      expect(before.cachedModels).toEqual([]);
      expect(before.current.provider).toBe('anthropic');
      const cloudIds = before.candidateIds.filter((id) => id.startsWith('anthropic/'));
      expect(cloudIds.length).toBeGreaterThan(0);
      expect(before.candidateIds.slice(0, cloudIds.length)).toEqual(cloudIds);
      expect(before.candidateIds).toContain(PIN);

      const load = await loadThroughRouter(page);
      const sameLoad = await probe(page);

      await page.reload();
      await waitForReady(page);
      const after = await probe(page);

      const report = { model: PIN, before, load, sameLoad, after };
      if (OUT !== undefined) writeFileSync(OUT, JSON.stringify(report, null, 2));
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);

      expect(load.ok, load.error ?? '').toBe(true);

      // 2. After the load and a reload the probe reports the model, and only it.
      expect(after.cachedModels).toEqual([PIN]);

      // 3. A router built after the reload ranks it first and serves it.
      expect(after.candidateIds[0]).toBe(PIN);
      expect(after.current).toEqual({
        id: PIN,
        provider: 'transformers-js',
        local: true,
        degraded: false,
        belowFloor: false,
      });
    } finally {
      await context.close();
    }
  });
});

const WEBLLM_SUFFIX = 'SmolLM2-360M-Instruct-q4f16_1-MLC';
const WEBLLM_PIN = `webllm/${WEBLLM_SUFFIX}`;

interface WebllmProbeView {
  readonly hasGPU: boolean;
  readonly cachedModels: string[];
  /** Each cache of the Cache API, and how many entries it holds. */
  readonly caches: { name: string; entries: number }[];
  readonly indexedDbNames: string[];
}

/** `probeBrowser()` with its defaults, and what the browser stores. No model is loaded. */
function probeWebllm(page: Page): Promise<WebllmProbeView> {
  return page.evaluate(async () => {
    const mod = window.createRouter;
    if (!mod) throw new Error('local-first-ai bundle is not loaded');
    const snapshot = await mod.probeBrowser({ local: [mod.webllm, mod.transformersJs, mod.promptApi] });
    const stored: { name: string; entries: number }[] = [];
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      stored.push({ name, entries: (await cache.keys()).length });
    }
    const databases = await indexedDB.databases();
    return {
      hasGPU: snapshot.device.hasGPU,
      cachedModels: [...snapshot.cachedModels].map((id) => String(id)),
      caches: stored,
      indexedDbNames: databases.map((d) => d.name ?? ''),
    };
  });
}

/** One real call on a router pinned to the WebLLM model. */
function loadWebllm(page: Page): Promise<{ ok: boolean; ms: number; text: string | null; error: string | null }> {
  return page.evaluate(
    async ({ pin }) => {
      const mod = window.createRouter;
      if (!mod) throw new Error('local-first-ai bundle is not loaded');
      const snapshot = await mod.probeBrowser({ local: [mod.webllm, mod.transformersJs, mod.promptApi] });
      const { model } = mod.createRouter(
        { providers: { local: [mod.webllm] }, pin },
        { availability: snapshot, prep: 'off' },
      );
      const t0 = performance.now();
      try {
        const res = await model.doGenerate({
          prompt: [{ role: 'user', content: [{ type: 'text', text: 'Name one colour.' }] }],
          maxOutputTokens: 8,
        });
        let text = '';
        for (const part of res.content) if (part.type === 'text') text += part.text;
        return { ok: true, ms: Math.round(performance.now() - t0), text, error: null };
      } catch (e) {
        const detail = e instanceof Error && 'detail' in e && typeof e.detail === 'string' ? ` | ${e.detail}` : '';
        const cause = e instanceof Error && e.cause !== undefined ? ` (cause: ${String(e.cause).slice(0, 300)})` : '';
        return {
          ok: false,
          ms: Math.round(performance.now() - t0),
          text: null,
          error: `${String(e).slice(0, 300)}${detail.slice(0, 600)}${cause}`,
        };
      }
    },
    { pin: WEBLLM_PIN },
  );
}

/**
 * The WebLLM half. `probeBrowser()` asks the WebLLM adapter's `isCached` about
 * each WebLLM model of the catalog. From an empty profile:
 *
 *   1. `probeBrowser()` reports no cached model.
 *   2. After one real load of SmolLM2-360M (the smallest WebLLM entry, 7 weight
 *      files from huggingface.co) through the router, a NEW page reports that id
 *      in `cachedModels`, and no other.
 */
test.describe('probeBrowser() and a downloaded WebLLM model (downloads SmolLM2-360M)', () => {
  test.skip(() => process.env.LOCAL_MODEL !== '1');

  test('WebLLM: not cached in a fresh profile; cached on a new page after a load', async ({ baseURL }) => {
    test.setTimeout(30 * 60_000);
    const context = await chromium.launchPersistentContext(e2eTempDir('cache-probe-webllm-profile-'), {
      channel: 'chrome',
      headless: true,
      ...(baseURL !== undefined && { baseURL }),
    });
    const modelRequests: string[] = [];
    context.on('request', (req) => {
      const url = req.url();
      if (/huggingface\.co|hf\.co|githubusercontent\.com/.test(new URL(url).hostname)) modelRequests.push(url);
    });
    try {
      const page = await context.newPage();
      await page.goto('/');
      await waitForReady(page);

      const before = await probeWebllm(page);
      process.stdout.write(`${JSON.stringify({ before }, null, 2)}\n`);
      expect(before.hasGPU, 'this Chrome has no WebGPU: WebLLM cannot load').toBe(true);
      // 1. A fresh profile: nothing is cached.
      expect(before.cachedModels).toEqual([]);

      const load = await loadWebllm(page);
      const requestsOfLoad = modelRequests.length;
      const samePage = await probeWebllm(page);
      await page.close();

      const fresh = await context.newPage();
      await fresh.goto('/');
      await waitForReady(fresh);
      const after = await probeWebllm(fresh);

      const report = {
        model: WEBLLM_PIN,
        before,
        load,
        requestsOfLoad,
        weightFileRequests: modelRequests.filter((url) => /params_shard_\d+\.bin/.test(url)).length,
        samePage,
        after,
        requestsOfTheNewPage: modelRequests.length - requestsOfLoad,
      };
      if (OUT !== undefined) writeFileSync(OUT, JSON.stringify({ ...report, modelRequests }, null, 2));
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);

      expect(load.ok, load.error ?? '').toBe(true);
      // 2. A new page reports the model, and only it.
      expect(after.cachedModels).toEqual([WEBLLM_PIN]);
    } finally {
      await context.close();
    }
  });
});
