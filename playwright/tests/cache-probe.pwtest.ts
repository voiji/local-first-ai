/**
 * The cache probe of `probeBrowser()` for a transformers.js model, seen in a
 * real browser.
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
      if (window.__aiRouterError) throw new Error(`ai-router bundle failed: ${window.__aiRouterError}`);
      return Boolean(window.aiRouter);
    },
    { timeout: 15_000 },
  );
}

/** `probeBrowser()` and what a router built from its snapshot says. No model is loaded. */
function probe(page: Page): Promise<ProbeView> {
  return page.evaluate(async () => {
    const mod = window.aiRouter;
    if (!mod) throw new Error('ai-router bundle is not loaded');
    const snapshot = await mod.probeBrowser();
    // The cloud key is never used: no call is made on this router.
    const { control } = mod.aiRouter(
      { providers: { anthropic: 'sk-test', local: { transformersJs: true } } },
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
      const mod = window.aiRouter;
      if (!mod) throw new Error('ai-router bundle is not loaded');
      const snapshot = await mod.probeBrowser();
      const { model } = mod.aiRouter(
        { providers: { local: { transformersJs: true } }, pin },
        { availability: snapshot, prep: 'off' },
      );

      const t0 = performance.now();
      let settled = false;
      let polls = 0;
      let cachedWhileLoading: { atMs: number; cacheKeys: string[] } | null = null;
      const watch = (async () => {
        while (!settled) {
          const seen = await mod.probeBrowser({ webllmCandidates: [] });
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
      expect(after.current).toEqual({ id: PIN, provider: 'transformers-js', local: true, degraded: false });
    } finally {
      await context.close();
    }
  });
});
