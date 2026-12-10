import { expect, test } from '@playwright/test';

async function waitForReady(page: import('@playwright/test').Page): Promise<void> {
  await page.waitForFunction(
    () => {
      if (window.__routerError) throw new Error(`local-first-ai bundle failed: ${window.__routerError}`);
      return Boolean(window.createRouter);
    },
    { timeout: 15_000 },
  );
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await waitForReady(page);
});

test('probeDevice in Chromium returns the DeviceCapabilities shape without throwing', async ({ page }) => {
  // Headless Chromium WebGPU varies by host (no GPU in CI / Linux headless;
  // sometimes available on macOS via Metal). The smoke check is that probe
  // returns the right shape and doesn't reject — semantic content
  // (`hasGPU: true`) is validated by the real-browser consumer dogfood.
  const result = await page.evaluate(async () => {
    const mod = window.createRouter;
    if (!mod) throw new Error('local-first-ai bundle is not loaded');
    return mod.probeDevice();
  });
  expect(result).toMatchObject({
    hasGPU: expect.any(Boolean),
    gpuMaxBuffer: expect.any(Number),
  });
});

test('createBrowserCrossTab.withLock executes the callback and returns its value', async ({ page }) => {
  const result = await page.evaluate(async () => {
    type LockResult = string;
    const mod = window.createRouter;
    if (!mod) throw new Error('local-first-ai bundle is not loaded');
    const ct = mod.createBrowserCrossTab();
    const out: LockResult = await ct.withLock('local-first-ai-test:basic', async () => 'inside');
    return out;
  });
  expect(result).toBe('inside');
});

test('two pages racing on the same lock: only one runs at a time (mutual exclusion)', async ({ context }) => {
  const pageA = await context.newPage();
  const pageB = await context.newPage();
  await pageA.goto('/');
  await pageB.goto('/');
  await waitForReady(pageA);
  await waitForReady(pageB);

  const [aResult, bResult] = await Promise.all([
    pageA.evaluate(async () => {
      const mod = window.createRouter;
      if (!mod) throw new Error('local-first-ai bundle is not loaded');
      const ct = mod.createBrowserCrossTab();
      const start = performance.now();
      await ct.withLock('local-first-ai-test:race', async () => {
        await new Promise((r) => setTimeout(r, 100));
      });
      return performance.now() - start;
    }),
    pageB.evaluate(async () => {
      const mod = window.createRouter;
      if (!mod) throw new Error('local-first-ai bundle is not loaded');
      const ct = mod.createBrowserCrossTab();
      // Start slightly after A so A acquires first
      await new Promise((r) => setTimeout(r, 10));
      const start = performance.now();
      await ct.withLock('local-first-ai-test:race', async () => {
        await new Promise((r) => setTimeout(r, 50));
      });
      return performance.now() - start;
    }),
  ]);

  // B waited at least most of A's lock duration before getting its own.
  expect(bResult).toBeGreaterThan(80);
  expect(aResult).toBeGreaterThanOrEqual(100);
});

test('BroadcastChannel publish reaches subscribers in another page (not sender itself)', async ({ context }) => {
  const pageA = await context.newPage();
  const pageB = await context.newPage();
  await pageA.goto('/');
  await pageB.goto('/');
  await waitForReady(pageA);
  await waitForReady(pageB);

  // B subscribes
  const bReceived = pageB.evaluate(async () => {
    const mod = window.createRouter;
    if (!mod) throw new Error('local-first-ai bundle is not loaded');
    const ct = mod.createBrowserCrossTab();
    const received: unknown[] = [];
    ct.subscribe('local-first-ai-test:broadcast', (msg) => received.push(msg));
    await new Promise((r) => setTimeout(r, 200));
    return received;
  });

  // A publishes after a short delay (B has time to subscribe first)
  await pageA.evaluate(async () => {
    const mod = window.createRouter;
    if (!mod) throw new Error('local-first-ai bundle is not loaded');
    const ct = mod.createBrowserCrossTab();
    await new Promise((r) => setTimeout(r, 50));
    ct.publish('local-first-ai-test:broadcast', { hello: 'from-a' });
  });

  const received = await bReceived;
  expect(received).toContainEqual({ hello: 'from-a' });
});

test('createRouter() constructs in browser with every local engine passed', async ({ page }) => {
  // Force a synthetic device with hasGPU: true so the test doesn't depend
  // on headless WebGPU availability — we're validating the construction
  // path, not the probe.
  const result = await page.evaluate(async () => {
    const mod = window.createRouter;
    if (!mod) throw new Error('local-first-ai bundle is not loaded');
    const r = mod.createRouter(
      { providers: { local: [mod.webllm, mod.transformersJs, mod.promptApi] } },
      { availability: { device: { hasGPU: true, gpuMaxBuffer: 8_000_000_000 }, cachedModels: new Set() } },
    );
    return r.control.current.get();
  });
  expect(result).toMatchObject({ provider: 'webllm', local: true });
});

test('createRouter() in the browser refuses the old local: true by name', async ({ page }) => {
  const refused = await page.evaluate(() => {
    const mod = window.createRouter;
    if (!mod) throw new Error('local-first-ai bundle is not loaded');
    try {
      // The old shape of `local`, from JavaScript, where the type check does not reach.
      mod.createRouter(JSON.parse('{ "providers": { "local": true } }'));
      return { threw: false, invalidConfig: false, message: '' };
    } catch (err) {
      return {
        threw: true,
        invalidConfig: err instanceof mod.InvalidProviderConfigError,
        message: err instanceof Error ? err.message : String(err),
      };
    }
  });
  expect(refused.threw).toBe(true);
  expect(refused.invalidConfig).toBe(true);
  expect(refused.message).toContain('local-first-ai/webllm');
});
