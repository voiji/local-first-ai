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

/** `brands`: the brand list the page reports, or `null` for the list of Playwright's Chromium. */
async function stubLanguageModel(page: Page, state: string, brands: readonly string[] | null): Promise<void> {
  await page.addInitScript(
    ({ answer, list }) => {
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
            return new Promise(() => undefined);
          },
        },
      });
    },
    { answer: state, list: brands },
  );
  await page.goto('/');
  await page.waitForFunction(
    () => {
      if (window.__aiRouterError) throw new Error(`ai-router bundle failed: ${window.__aiRouterError}`);
      return Boolean(window.aiRouter);
    },
    { timeout: 15_000 },
  );
}

/**
 * Probes the page, builds a router with the Prompt API engine (and the cloud
 * when `cloud` is set), makes one call when `call` is set, and reports what
 * the router said and what the stub was asked.
 */
async function route(page: Page, opts: { cloud: boolean; call: boolean }) {
  return page.evaluate(async ({ cloud, call }) => {
    const mod = window.aiRouter;
    if (!mod) throw new Error('ai-router bundle is not loaded');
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
    const providers = cloud ? { anthropic: { apiKey: 'sk-test', fetch }, local } : { local };
    const r = mod.aiRouter({ providers }, { availability, prep: 'off' });
    const starts: string[] = [];
    r.control.on('attempt-start', (e) => starts.push(e.id));
    if (call) {
      await r.model.doGenerate({ prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] });
    }
    return {
      promptApi: availability.promptApi,
      browserBrand: availability.device.browserBrand ?? null,
      current: r.control.current.get(),
      nanoScore: r.control.candidates.get().find((c) => c.id === 'prompt-api/text')?.score ?? null,
      starts,
      create: window.__promptApiAsked?.create ?? null,
    };
  }, opts);
}

test.describe('Google Chrome', () => {
  test('`available`: the probe counts the built-in model, and it is the first candidate', async ({ page }) => {
    await stubLanguageModel(page, 'available', GOOGLE_CHROME);
    const out = await route(page, { cloud: true, call: false });
    expect(out.promptApi).toBe(true);
    expect(out.browserBrand).toBe('chrome');
    expect([out.current.id, out.current.belowFloor]).toEqual([NANO, false]);
    expect(out.nanoScore).toBe(0.67);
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
