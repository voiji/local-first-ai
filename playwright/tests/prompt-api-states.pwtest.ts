import { expect, type Page, test } from '@playwright/test';

/**
 * The Prompt API states, driven in a real page with a stub `LanguageModel`.
 * The stub answers `availability()` with the state of the case and counts
 * `create()`, which in Chrome would start the download of about 4 GB. The
 * cloud is an Anthropic endpoint in the page (a `fetch` that answers). So
 * the spec runs the browser bundle (probe, router, ranking) with no model and
 * no network.
 *
 * Only Google Chrome gets the measured number of the built-in row (0.67).
 * The probe reads the brand list of `navigator.userAgentData`, and the user
 * agent only where there is no list. The Chromium of Playwright lists no
 * Google Chrome, so each Chrome case puts that brand into the list, and the
 * other cases put the list of their browser, or leave the list of Playwright's
 * Chromium as it is.
 */

const NANO = 'prompt-api/text';
const SONNET = 'anthropic/claude-sonnet-5-5';
const EDGE_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36 Edg/158.0.0.0';

const GOOGLE_CHROME = ['Google Chrome', 'Chromium', 'Not A(Brand'];

/** The page event that lets a held `create()` of the stub end with a session. */
const RELEASE_CREATE = 'local-first-ai-test:release-create';

/**
 * `brands`: the brand list the page reports, or `null` for the list of Playwright's Chromium.
 * `create`: `'never'` (the default) makes each `create()` wait forever, as a first
 * load that never ends. `'held'` makes each `create()` wait until the page fires
 * `RELEASE_CREATE`, and then answer with a session that answers each prompt.
 */
async function stubLanguageModel(
  page: Page,
  state: string,
  brands: readonly string[] | null,
  create: 'never' | 'held' = 'never',
): Promise<void> {
  await page.addInitScript(
    ({ answer, list, hold, release }) => {
      if (list !== null) {
        Object.defineProperty(navigator, 'userAgentData', {
          configurable: true,
          value: { brands: list.map((brand) => ({ brand, version: '158' })), mobile: false, platform: 'Windows' },
        });
      }
      const asked = { availability: 0, create: 0 };
      window.__promptApiAsked = asked;
      Object.defineProperty(window, 'LanguageModel', {
        configurable: true,
        value: {
          availability: () => {
            asked.availability++;
            return Promise.resolve(answer);
          },
          create: () => {
            asked.create++;
            if (!hold) return new Promise(() => undefined);
            const session = {
              prompt: () => Promise.resolve('answer from the built-in model'),
              promptStreaming: () =>
                new ReadableStream<string>({
                  start(controller) {
                    controller.enqueue('answer from the built-in model');
                    controller.close();
                  },
                }),
              addEventListener: () => undefined,
              destroy: () => undefined,
            };
            if (released) return Promise.resolve(session);
            return new Promise((resolve) => window.addEventListener(release, () => resolve(session), { once: true }));
          },
        },
      });
      let released = false;
      window.addEventListener(release, () => {
        released = true;
      });
    },
    { answer: state, list: brands, hold: create === 'held', release: RELEASE_CREATE },
  );
  await page.goto('/');
  await page.waitForFunction(
    () => {
      if (window.__routerError) throw new Error(`local-first-ai bundle failed: ${window.__routerError}`);
      return Boolean(window.createRouter);
    },
    { timeout: 15_000 },
  );
}

/**
 * Probes the page and builds a router with the Prompt API engine (and the
 * cloud when `cloud` is set). Returns a handle to the router in the page, the
 * probe's answer and the list of its `upgrade` events (`from -> to`), so a
 * case can read the router again later.
 */
async function buildRouter(page: Page, cloud: boolean) {
  return page.evaluateHandle(async (withCloud) => {
    const mod = window.createRouter;
    if (!mod) throw new Error('local-first-ai bundle is not loaded');
    const answer = (model: string): Response =>
      new Response(
        JSON.stringify({
          id: 'msg_1',
          type: 'message',
          role: 'assistant',
          model,
          content: [{ type: 'text', text: `answer from ${model}` }],
          stop_reason: 'end_turn',
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 1 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    const fetch: typeof globalThis.fetch = Object.assign(
      async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}');
        return answer(typeof body.model === 'string' ? body.model : '');
      },
      { preconnect: () => undefined },
    );
    const local = [mod.promptApi];
    const availability = await mod.probeBrowser({ local });
    const providers = withCloud ? { anthropic: { apiKey: 'sk-test', fetch }, local } : { local };
    const r = mod.createRouter({ providers }, { availability });
    const upgrades: string[] = [];
    r.control.on('upgrade', (e) => upgrades.push(`${e.from} -> ${e.to}`));
    return { r, availability, upgrades };
  }, cloud);
}

type RouterHandle = Awaited<ReturnType<typeof buildRouter>>;

/** Makes one call on the router and returns the id of each attempt it started. */
async function callOnce(router: RouterHandle): Promise<string[]> {
  return router.evaluate(async ({ r }) => {
    const starts: string[] = [];
    const off = r.control.on('attempt-start', (e) => starts.push(e.id));
    try {
      await r.model.doGenerate({ prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] });
    } finally {
      off();
    }
    return starts;
  });
}

/**
 * Probes the page, builds a router with the Prompt API engine (and the cloud
 * when `cloud` is set), makes one call when `call` is set, and reports what
 * the router said and what the stub was asked.
 */
async function route(page: Page, opts: { cloud: boolean; call: boolean }) {
  const router = await buildRouter(page, opts.cloud);
  const starts = opts.call ? await callOnce(router) : [];
  return router.evaluate(
    ({ r, availability }, startIds) => ({
      promptApi: availability.promptApi,
      browserBrand: availability.device.browserBrand ?? null,
      current: r.control.current.get(),
      nanoScore: r.control.candidates.get().find((c) => c.id === 'prompt-api/text')?.score ?? null,
      starts: startIds,
      create: window.__promptApiAsked?.create ?? null,
    }),
    starts,
  );
}

/** How many times the page's stub was asked to `create()` a session. */
async function createCount(page: Page): Promise<number | null> {
  return page.evaluate(() => window.__promptApiAsked?.create ?? null);
}

test.describe('Google Chrome', () => {
  test('`available` with a cloud key: the built-in model ranks at 0.67, its warm-up starts, and the cloud is current while it warms up', async ({
    page,
  }) => {
    await stubLanguageModel(page, 'available', GOOGLE_CHROME);
    const out = await route(page, { cloud: true, call: false });
    expect(out.promptApi).toBe(true);
    expect(out.browserBrand).toBe('chrome');
    // The stub's create() never resolves, so the warm-up never ends.
    expect([out.current.id, out.current.belowFloor]).toEqual([SONNET, false]);
    expect(out.nanoScore).toBe(0.67);
    // The adapter imports its package before it opens a session, so the count waits for it.
    await expect.poll(() => createCount(page), { timeout: 5_000 }).toBe(1);
  });

  test('`available` with a cloud key: when the warm-up ends, the built-in model takes over with one `upgrade`, and it answers the next call', async ({
    page,
  }) => {
    await stubLanguageModel(page, 'available', GOOGLE_CHROME, 'held');
    const router = await buildRouter(page, true);
    await expect.poll(() => createCount(page), { timeout: 5_000 }).toBe(1);
    // The session of the warm-up is asked for and not given yet: the cloud is current.
    const cold = await router.evaluate(({ r, upgrades }) => ({ current: r.control.current.get().id, upgrades }));
    expect(cold).toEqual({ current: SONNET, upgrades: [] });

    await page.evaluate((name) => window.dispatchEvent(new Event(name)), RELEASE_CREATE);
    await expect.poll(() => router.evaluate(({ r }) => r.control.current.get().id), { timeout: 5_000 }).toBe(NANO);
    expect(await router.evaluate(({ upgrades }) => upgrades)).toEqual([`${SONNET} -> ${NANO}`]);

    // The session of the warm-up stays open, and the call opens its own.
    expect(await callOnce(router)).toEqual([NANO]);
    expect(await router.evaluate(({ upgrades }) => upgrades)).toEqual([`${SONNET} -> ${NANO}`]);
    expect(await createCount(page)).toBe(2);
  });

  for (const state of ['downloadable', 'downloading']) {
    test(`\`${state}\`: the cloud answers the first call, and no session is opened`, async ({ page }) => {
      await stubLanguageModel(page, state, GOOGLE_CHROME);
      const out = await route(page, { cloud: true, call: true });
      expect(out.promptApi).toBe(false);
      expect(out.current.id).toBe(SONNET);
      expect(out.starts).toEqual([SONNET]);
      expect(out.create).toBe(0);
    });
  }

  test('`unavailable`: the probe does not count the built-in model', async ({ page }) => {
    await stubLanguageModel(page, 'unavailable', GOOGLE_CHROME);
    const out = await route(page, { cloud: true, call: true });
    expect(out.promptApi).toBe(false);
    expect(out.starts).toEqual([SONNET]);
    expect(out.create).toBe(0);
  });
});

test.describe('Edge', () => {
  test.use({ userAgent: EDGE_UA });

  test('`available` with a cloud key: the built-in row holds 0.4, and the cloud answers', async ({ page }) => {
    await stubLanguageModel(page, 'available', ['Microsoft Edge', 'Chromium', 'Not A(Brand']);
    const out = await route(page, { cloud: true, call: true });
    expect(out.promptApi).toBe(true);
    expect(out.browserBrand).toBeNull();
    expect(out.nanoScore).toBeNull();
    expect(out.current.id).toBe(SONNET);
    expect(out.starts).toEqual([SONNET]);
    expect(out.create).toBe(0);
  });

  test('`available` with no cloud provider: the built-in model serves, below the floor, at 0.4', async ({ page }) => {
    await stubLanguageModel(page, 'available', ['Microsoft Edge', 'Chromium', 'Not A(Brand']);
    const out = await route(page, { cloud: false, call: false });
    expect([out.current.id, out.current.belowFloor]).toEqual([NANO, true]);
    expect(out.nanoScore).toBe(0.4);
  });
});

test.describe('a Chromium browser that is not Google Chrome', () => {
  test('Brave: its list names Brave, and its user agent is that of Chrome: the built-in row holds 0.4', async ({
    page,
  }) => {
    await stubLanguageModel(page, 'available', ['Brave', 'Chromium', 'Not A(Brand']);
    const out = await route(page, { cloud: true, call: true });
    expect(out.promptApi).toBe(true);
    expect(out.browserBrand).toBeNull();
    expect(out.starts).toEqual([SONNET]);
  });

  test('the Chromium of Playwright, with its own list: the built-in row holds 0.4', async ({ page }) => {
    await stubLanguageModel(page, 'available', null);
    const out = await route(page, { cloud: false, call: false });
    expect(out.browserBrand).toBeNull();
    expect(out.nanoScore).toBe(0.4);
  });
});
