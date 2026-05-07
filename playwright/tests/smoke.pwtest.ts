import { expect, test } from '@playwright/test';

async function waitForReady(page: import('@playwright/test').Page): Promise<void> {
  await page.waitForFunction(
    () => {
      const w = window as unknown as { smartLlm?: unknown; __smartLlmError?: string };
      if (w.__smartLlmError) throw new Error(`smart-llm bundle failed: ${w.__smartLlmError}`);
      return Boolean(w.smartLlm);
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
    const { probeDevice } = (window as unknown as Record<string, { probeDevice: () => Promise<unknown> }>).smartLlm;
    return probeDevice();
  });
  expect(result).toMatchObject({
    hasGPU: expect.any(Boolean),
    gpuMaxBuffer: expect.any(Number),
  });
});

test('createBrowserCrossTab.withLock executes the callback and returns its value', async ({ page }) => {
  const result = await page.evaluate(async () => {
    type LockResult = string;
    type CT = { withLock: <T>(name: string, fn: () => Promise<T>) => Promise<T> };
    const { createBrowserCrossTab } = (window as unknown as Record<string, { createBrowserCrossTab: () => CT }>)
      .smartLlm;
    const ct = createBrowserCrossTab();
    const out: LockResult = await ct.withLock('smart-llm-test:basic', async () => 'inside');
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
      type CT = { withLock: <T>(name: string, fn: () => Promise<T>) => Promise<T> };
      const { createBrowserCrossTab } = (window as unknown as Record<string, { createBrowserCrossTab: () => CT }>)
        .smartLlm;
      const ct = createBrowserCrossTab();
      const start = performance.now();
      await ct.withLock('smart-llm-test:race', async () => {
        await new Promise((r) => setTimeout(r, 100));
      });
      return performance.now() - start;
    }),
    pageB.evaluate(async () => {
      type CT = { withLock: <T>(name: string, fn: () => Promise<T>) => Promise<T> };
      const { createBrowserCrossTab } = (window as unknown as Record<string, { createBrowserCrossTab: () => CT }>)
        .smartLlm;
      const ct = createBrowserCrossTab();
      // Start slightly after A so A acquires first
      await new Promise((r) => setTimeout(r, 10));
      const start = performance.now();
      await ct.withLock('smart-llm-test:race', async () => {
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
    type CT = {
      subscribe: (channel: string, handler: (msg: unknown) => void) => () => void;
      publish: (channel: string, msg: unknown) => void;
    };
    const { createBrowserCrossTab } = (window as unknown as Record<string, { createBrowserCrossTab: () => CT }>)
      .smartLlm;
    const ct = createBrowserCrossTab();
    const received: unknown[] = [];
    ct.subscribe('smart-llm-test:broadcast', (msg) => received.push(msg));
    await new Promise((r) => setTimeout(r, 200));
    return received;
  });

  // A publishes after a short delay (B has time to subscribe first)
  await pageA.evaluate(async () => {
    type CT = { publish: (channel: string, msg: unknown) => void };
    const { createBrowserCrossTab } = (window as unknown as Record<string, { createBrowserCrossTab: () => CT }>)
      .smartLlm;
    const ct = createBrowserCrossTab();
    await new Promise((r) => setTimeout(r, 50));
    ct.publish('smart-llm-test:broadcast', { hello: 'from-a' });
  });

  const received = await bReceived;
  expect(received).toContainEqual({ hello: 'from-a' });
});

test('smartRouter() constructs in browser with local: true', async ({ page }) => {
  // Force a synthetic device with hasGPU: true so the test doesn't depend
  // on headless WebGPU availability — we're validating the construction
  // path, not the probe.
  const result = await page.evaluate(async () => {
    type SmartRouter = (input: unknown, opts?: unknown) => { control: { current: { get: () => unknown } } };
    const { smartRouter } = (window as unknown as Record<string, { smartRouter: SmartRouter }>).smartLlm;
    const r = smartRouter(
      { providers: { local: true } },
      { availability: { device: { hasGPU: true, gpuMaxBuffer: 8_000_000_000 }, cachedModels: new Set() } },
    );
    return r.control.current.get();
  });
  expect(result).toMatchObject({ provider: 'webllm', local: true });
});
