/**
 * A background preparation that takes longer than `prep.budgetMs`, seen in a
 * real browser.
 *
 * The router has one cloud provider and WebLLM. The cloud endpoint is a route
 * handler of this spec: no request reaches a real provider. The preparation
 * target is SmolLM2-360M, the smallest WebLLM entry: a `quality` function puts
 * it above the `minLocalQuality` floor and every other local model below it.
 * The budget is 2 s and the profile is empty, so the download always takes
 * longer than the budget.
 *
 * What the spec checks, each with its time on one clock:
 *
 *   1. The first call is answered by the cloud.
 *   2. `prep-slow` fires once, at about the budget, and names the target.
 *      `control.status` stays `'preparing'`.
 *   3. No file of another model is requested, and no weight file is requested
 *      twice.
 *   4. When the load ends, `upgrade` fires once and `control.current` names
 *      the local model.
 *   5. A later call is answered by the local model. The cloud endpoint gets no
 *      request for it.
 *   6. `control.progress` shows the download: at least one value strictly
 *      between 0 and 1, and the values only rise.
 *
 * A second scenario does the same with one more step: right after the
 * preparation starts, the page leaves a promise rejected with no handler
 * (`Promise.reject(new Error('unrelated'))`), as an analytics request that
 * fails does. The page's own `unhandledrejection` listener shows that the event
 * fired while the preparation listened, before `prep-slow`. Everything above
 * must still hold: no `prep-error`, one download, and the `upgrade`.
 *
 * It downloads one model from huggingface.co (7 weight files). Run manually,
 * under the e2e lease:
 *
 *   . ./.lane-env   # in a lane
 *   E2E_LEASE_WATCHDOG_S=3000 bash scripts/e2e-lease.sh with <holder> -- env LOCAL_MODEL=1 \
 *     bunx playwright test playwright/tests/prep-slow.pwtest.ts
 *
 * Skipped unless LOCAL_MODEL=1 (CI does not run it: it downloads a model and
 * wants a GPU). It starts Google Chrome (`channel: 'chrome'`), because WebLLM
 * needs WebGPU and the bundled Chromium has none on a machine without a display.
 *
 * Switches:
 *   PREP_SLOW_BUDGET_MS=<n>  the budget (default 2000). `default` passes no
 *                            budget, so the router uses its own: 60 seconds.
 *   PREP_SLOW_DELAY_MS=<n>   hold the request for the first weight file this
 *                            long before it goes out (default 0). On a fast
 *                            link this makes the load longer than the budget.
 *                            No other request is touched.
 *   PREP_SLOW_OUT=<path>     write the full observation as JSON, one file per
 *                            scenario: the name of the scenario goes before
 *                            the extension.
 *
 * The spec records first and asserts last, so a failing run still prints what
 * the browser did. The subscription to `prep-slow` is guarded for the same
 * reason: on a bundle with no such event the run goes on, and the report says so.
 */
import { writeFileSync } from 'node:fs';
import { chromium, expect, type Page, type Request, test } from '@playwright/test';
import { e2eTempDir } from '../../tests/e2e/temp-dir';

const SUFFIX = 'SmolLM2-360M-Instruct-q4f16_1-MLC';
const TARGET = `webllm/${SUFFIX}`;
/** The budget the router is given. `null`: none, so the router's default applies. */
const GIVEN_BUDGET_MS =
  process.env.PREP_SLOW_BUDGET_MS === 'default' ? null : Number(process.env.PREP_SLOW_BUDGET_MS ?? 2_000);
/** The budget in force. 60 000 is the default the router documents. */
const BUDGET_MS = GIVEN_BUDGET_MS ?? 60_000;
const DELAY_MS = Number(process.env.PREP_SLOW_DELAY_MS ?? 0);
const OUT = process.env.PREP_SLOW_OUT;
/** The weight files of the target (`params_shard_*.bin` in its repository). One download requests each once. */
const WEIGHT_FILES = 7;
const POLL_MS = 2_000;
/** The longest wait for the load. A cold load of this model took 477 s on a slow link. */
const WAIT_CAP_MS = 25 * 60_000;
/** After the model is in the cache with no `upgrade`, wait this long for a late one. */
const GRACE_MS = 30_000;

interface Mark {
  /** Milliseconds since the router was built. */
  readonly t: number;
  readonly kind: string;
  readonly detail: string;
}

interface CallView {
  readonly ok: boolean;
  readonly startedAt: number;
  readonly ms: number;
  readonly text: string | null;
  readonly error: string | null;
}

interface StateView {
  readonly marks: Mark[];
  readonly status: string;
  readonly progress: number | null;
  readonly current: { id: string; provider: string; local: boolean };
}

interface PrepSlowPage {
  readonly marks: Mark[];
  call(): Promise<CallView>;
  /** Leave one promise rejected with no handler, as code that has nothing to do with the router does. */
  strayRejection(): void;
  view(): StateView;
  cachedModels(): Promise<string[]>;
}

declare global {
  interface Window {
    /** Set by `start`: the router of this spec and what it has said so far. */
    __prepSlow?: PrepSlowPage;
  }
}

interface StartView {
  /** `Date.now()` in the page when the router was built. Every time in the report counts from it. */
  readonly t0: number;
  readonly hasGPU: boolean;
  readonly cachedBefore: string[];
  readonly initialCurrent: { id: string; provider: string; local: boolean };
  readonly slowSubscribeError: string | null;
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

/** Build the router in the page and record everything it says. No call is made. */
function start(page: Page): Promise<StartView> {
  return page.evaluate(
    async ({ target, budgetMs }) => {
      const mod = window.createRouter;
      if (!mod) throw new Error('local-first-ai bundle is not loaded');
      const snapshot = await mod.probeBrowser({ local: [mod.webllm, mod.transformersJs, mod.promptApi] });
      const { model, control } = mod.createRouter(
        {
          // The key is never sent to a provider: the spec answers the endpoint.
          providers: { anthropic: 'sk-test', local: [mod.webllm] },
          // Only the target is above the floor, so it is the one preparation target.
          quality: (entry) => (entry.id === target ? 0.9 : entry.local ? 0 : null),
        },
        { availability: snapshot, prep: { ...(budgetMs !== null && { budgetMs }), respectsConnection: false } },
      );
      const t0 = Date.now();
      const marks: { t: number; kind: string; detail: string }[] = [];
      const mark = (kind: string, detail: string): void => {
        marks.push({ t: Date.now() - t0, kind, detail });
      };
      control.on('upgrade', (e) => mark('upgrade', `${e.from} -> ${e.to}`));
      control.on('prep-error', (e) => mark('prep-error', `${e.id} final=${e.final} ${e.error.kind}`));
      control.on('prep-deferred', (e) => mark('prep-deferred', `${e.target} ${e.reason}`));
      control.on('attempt', (e) => mark('attempt', `${e.id} ok=${e.ok}`));
      let slowSubscribeError: string | null = null;
      try {
        control.on('prep-slow', (e) => mark('prep-slow', JSON.stringify(e)));
      } catch (e) {
        slowSubscribeError = String(e);
      }
      control.status.subscribe((s) => mark('status', s));
      control.current.subscribe((c) => mark('current', c.id));
      control.progress.subscribe((p) => mark('progress', String(p)));
      // What the page itself sees. The preparation listens to the same event.
      window.addEventListener('unhandledrejection', (e) => mark('unhandledrejection', String(e.reason)));

      const describeCurrent = (): { id: string; provider: string; local: boolean } => {
        const c = control.current.get();
        return { id: c.id, provider: c.provider, local: c.local };
      };
      window.__prepSlow = {
        marks,
        async call() {
          const startedAt = Date.now() - t0;
          try {
            const res = await model.doGenerate({
              prompt: [{ role: 'user', content: [{ type: 'text', text: 'Name one colour.' }] }],
              maxOutputTokens: 8,
            });
            let text = '';
            for (const part of res.content) if (part.type === 'text') text += part.text;
            return { ok: true, startedAt, ms: Date.now() - t0 - startedAt, text, error: null };
          } catch (e) {
            const detail = e instanceof Error && 'detail' in e && typeof e.detail === 'string' ? ` | ${e.detail}` : '';
            return {
              ok: false,
              startedAt,
              ms: Date.now() - t0 - startedAt,
              text: null,
              error: `${String(e).slice(0, 300)}${detail.slice(0, 600)}`,
            };
          }
        },
        strayRejection() {
          // From a timer, so that no caller holds the promise: not this
          // function, and not the `evaluate` of the spec.
          setTimeout(() => {
            void Promise.reject(new Error('unrelated'));
          }, 0);
        },
        view: () => ({
          marks: [...marks],
          status: control.status.get(),
          progress: control.progress.get(),
          current: describeCurrent(),
        }),
        async cachedModels() {
          const seen = await mod.probeBrowser({ local: [mod.webllm, mod.transformersJs, mod.promptApi] });
          return [...seen.cachedModels].map((id) => String(id));
        },
      };
      return {
        t0,
        hasGPU: snapshot.device.hasGPU,
        cachedBefore: [...snapshot.cachedModels].map((id) => String(id)),
        initialCurrent: describeCurrent(),
        slowSubscribeError,
      };
    },
    { target: TARGET, budgetMs: GIVEN_BUDGET_MS },
  );
}

function call(page: Page): Promise<CallView> {
  return page.evaluate(() => {
    const state = window.__prepSlow;
    if (!state) throw new Error('the router of this spec is not built');
    return state.call();
  });
}

function strayRejection(page: Page): Promise<void> {
  return page.evaluate(() => {
    const state = window.__prepSlow;
    if (!state) throw new Error('the router of this spec is not built');
    state.strayRejection();
  });
}

function view(page: Page): Promise<StateView> {
  return page.evaluate(() => {
    const state = window.__prepSlow;
    if (!state) throw new Error('the router of this spec is not built');
    return state.view();
  });
}

function cachedModels(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const state = window.__prepSlow;
    if (!state) throw new Error('the router of this spec is not built');
    return state.cachedModels();
  });
}

const isModelHost = (url: string): boolean =>
  /huggingface\.co|hf\.co|githubusercontent\.com/.test(new URL(url).hostname);

/** The model repository a huggingface.co URL names, or null. */
function repoOf(url: string): string | null {
  const match = /^https:\/\/huggingface\.co\/([^/]+\/[^/]+)\/resolve\//.exec(url);
  return match?.[1] ?? null;
}

test.describe('a preparation slower than its budget (downloads SmolLM2-360M)', () => {
  test.skip(() => process.env.LOCAL_MODEL !== '1');

  test('the slow signal fires, the load is kept, and the local model takes over when it ends', async ({ baseURL }) => {
    test.setTimeout(WAIT_CAP_MS + 10 * 60_000);
    await scenario(baseURL, 'plain', false);
  });

  test('an unrelated unhandled rejection during the download changes nothing: one download, then the upgrade', async ({
    baseURL,
  }) => {
    test.setTimeout(WAIT_CAP_MS + 10 * 60_000);
    await scenario(baseURL, 'stray-rejection', true);
  });

  /** One run in a new empty profile. `stray`: the page leaves a rejection unhandled right after the first call. */
  async function scenario(baseURL: string | undefined, name: string, stray: boolean): Promise<void> {
    const context = await chromium.launchPersistentContext(e2eTempDir('prep-slow-profile-'), {
      channel: 'chrome',
      headless: true,
      ...(baseURL !== undefined && { baseURL }),
    });

    // The cloud endpoint. Every request is counted, and none leaves the machine.
    const cloud: { at: number; method: string; model: string }[] = [];
    const cors = {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': '*',
      'access-control-allow-methods': 'POST, OPTIONS',
    };
    await context.route('https://api.anthropic.com/**', async (route) => {
      const request = route.request();
      if (request.method() === 'OPTIONS') {
        await route.fulfill({ status: 204, headers: cors });
        return;
      }
      const body: unknown = request.postDataJSON();
      const model =
        typeof body === 'object' && body !== null && 'model' in body && typeof body.model === 'string'
          ? body.model
          : '';
      cloud.push({ at: Date.now(), method: request.method(), model });
      await route.fulfill({
        status: 200,
        headers: { ...cors, 'content-type': 'application/json' },
        body: JSON.stringify({
          id: 'msg_1',
          type: 'message',
          role: 'assistant',
          model,
          content: [{ type: 'text', text: `answer from ${model}` }],
          stop_reason: 'end_turn',
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 1 },
        }),
      });
    });

    // The model hosts are watched. One request is held back when the run asks
    // for it, and then goes out unchanged.
    if (DELAY_MS > 0) {
      await context.route('**/params_shard_0.bin', async (route) => {
        await new Promise((resolve) => setTimeout(resolve, DELAY_MS));
        await route.continue();
      });
    }
    const modelRequests: { at: number; url: string }[] = [];
    const inFlight = new Set<Request>();
    let lastModelEventAt = 0;
    context.on('request', (request) => {
      if (!isModelHost(request.url())) return;
      modelRequests.push({ at: Date.now(), url: request.url() });
      inFlight.add(request);
      lastModelEventAt = Date.now();
    });
    const settle = (request: Request): void => {
      if (inFlight.delete(request)) lastModelEventAt = Date.now();
    };
    context.on('requestfinished', settle);
    context.on('requestfailed', settle);

    try {
      const page = await context.newPage();
      await page.goto('/');
      await waitForReady(page);

      const started = await start(page);
      const rel = (at: number): number => at - started.t0;
      process.stdout.write(`${JSON.stringify({ started }, null, 2)}\n`);
      expect(started.hasGPU, 'this Chrome has no WebGPU: WebLLM cannot load').toBe(true);
      expect(started.cachedBefore, 'the profile is not empty: a cached model is no preparation target').toEqual([]);
      expect(started.initialCurrent.provider).toBe('anthropic');

      // 1. The first call. The preparation starts when it settles.
      const first = await call(page);
      const cloudAfterFirst = cloud.length;
      if (stray) await strayRejection(page);

      // Wait for the load to end. On a bundle that gives up at the budget no
      // `upgrade` comes: then wait until the model is in the browser cache, and
      // a little longer, to show that nothing notices.
      const waitStart = Date.now();
      let orphanCachedAt: number | null = null;
      let lastCacheCheck = 0;
      let state = await view(page);
      for (;;) {
        state = await view(page);
        if (state.marks.some((m) => m.kind === 'upgrade')) break;
        if (Date.now() - waitStart > WAIT_CAP_MS) break;
        const prepOver = state.status === 'ready' && state.marks.some((m) => m.kind === 'status');
        if (prepOver && orphanCachedAt === null && Date.now() - lastCacheCheck > 10_000) {
          lastCacheCheck = Date.now();
          if ((await cachedModels(page)).includes(TARGET)) orphanCachedAt = Date.now();
        }
        const quiet = inFlight.size === 0 && Date.now() - lastModelEventAt > GRACE_MS;
        if (orphanCachedAt !== null && Date.now() - orphanCachedAt > GRACE_MS && quiet) break;
        await page.waitForTimeout(POLL_MS);
      }
      const afterLoad = await view(page);
      const modelRequestsOfLoad = modelRequests.length;

      // 5. A later call.
      const later = await call(page);
      const end = await view(page);

      const weightRequests = modelRequests.filter((r) => /params_shard_\d+\.bin/.test(r.url) && repoOf(r.url) !== null);
      const weightUrls = weightRequests.map((r) => r.url);
      const repos = [...new Set(modelRequests.map((r) => repoOf(r.url)).filter((repo) => repo !== null))];
      const marksOf = (kind: string): Mark[] => end.marks.filter((m) => m.kind === kind);
      /** Every value `control.progress` took that is a number, in order. */
      const fractions = marksOf('progress')
        .map((m) => ({ t: m.t, p: Number(m.detail) }))
        .filter((m) => Number.isFinite(m.p));
      const partial = fractions.filter((m) => m.p > 0 && m.p < 1);
      const report = {
        scenario: name,
        target: TARGET,
        budgetMs: BUDGET_MS,
        budgetGiven: GIVEN_BUDGET_MS,
        delayMs: DELAY_MS,
        started,
        first,
        cloudRequests: cloud.map((c) => ({ at: rel(c.at), method: c.method, model: c.model })),
        cloudAfterFirst,
        cloudAfterLater: cloud.length,
        slow: marksOf('prep-slow'),
        upgrades: marksOf('upgrade'),
        prepErrors: marksOf('prep-error'),
        statuses: marksOf('status'),
        progress: marksOf('progress'),
        progressValues: fractions.length,
        progressPartial: {
          count: partial.length,
          first: partial[0] ?? null,
          middle: partial[Math.floor(partial.length / 2)] ?? null,
          last: partial.at(-1) ?? null,
        },
        unhandledRejections: marksOf('unhandledrejection'),
        currents: marksOf('current'),
        attempts: marksOf('attempt'),
        orphanCachedAt: orphanCachedAt === null ? null : rel(orphanCachedAt),
        afterLoad: { status: afterLoad.status, current: afterLoad.current, at: rel(Date.now()) },
        later,
        end: { status: end.status, current: end.current },
        model: {
          requests: modelRequests.length,
          requestsOfLoad: modelRequestsOfLoad,
          repos,
          weightFiles: new Set(weightUrls).size,
          weightRequests: weightUrls.length,
          firstRequestAt: modelRequests[0] === undefined ? null : rel(modelRequests[0].at),
          lastWeightRequestAt: weightRequests.length === 0 ? null : rel(Math.max(...weightRequests.map((r) => r.at))),
          stillInFlight: inFlight.size,
        },
      };
      if (OUT !== undefined) {
        const out = OUT.replace(/(\.[^./]+)?$/, (extension) => `-${name}${extension}`);
        writeFileSync(out, JSON.stringify({ ...report, marks: end.marks, modelRequests }, null, 2));
      }
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);

      // 1. The cloud answered the first call, with one request.
      expect(first.ok, first.error ?? '').toBe(true);
      expect(first.text).toMatch(/^answer from /);
      expect(cloudAfterFirst).toBe(1);

      // 2. The slow signal: once, at about the budget, with the target.
      expect(started.slowSubscribeError, 'this bundle has no prep-slow event').toBeNull();
      expect(report.slow.length).toBe(1);
      const slow = report.slow[0];
      const preparingAt = report.statuses.find((m) => m.detail === 'preparing')?.t;
      if (slow === undefined || preparingAt === undefined) throw new Error('no prep-slow mark or no preparing status');
      const slowPayload: unknown = JSON.parse(slow.detail);
      expect(slowPayload).toEqual({ target: TARGET, elapsedMs: expect.any(Number) });
      // The event says at least the budget: the router never reports less.
      const elapsedMs =
        typeof slowPayload === 'object' && slowPayload !== null && 'elapsedMs' in slowPayload
          ? Number(slowPayload.elapsedMs)
          : Number.NaN;
      expect(elapsedMs).toBeGreaterThanOrEqual(BUDGET_MS);
      // Two readings of a millisecond clock: allow a few milliseconds below the budget.
      expect(slow.t - preparingAt).toBeGreaterThanOrEqual(BUDGET_MS - 20);
      expect(slow.t - preparingAt).toBeLessThan(BUDGET_MS + 5_000);
      // The preparation was not given up: one 'preparing', then one 'ready', at the upgrade.
      expect(report.statuses.map((m) => m.detail)).toEqual(['preparing', 'ready']);
      expect(report.prepErrors).toEqual([]);

      // 3. One model, and each weight file once.
      expect(repos).toEqual([`mlc-ai/${SUFFIX}`]);
      expect(report.model.weightFiles).toBeGreaterThan(0);
      expect(report.model.weightRequests).toBe(report.model.weightFiles);
      // The requests of one download, and no more.
      expect(report.model.weightRequests).toBe(WEIGHT_FILES);

      // 4. The load ended after the budget, and the router moved to the local model.
      expect(report.upgrades.length).toBe(1);
      const upgrade = report.upgrades[0];
      if (upgrade === undefined) throw new Error('no upgrade mark');
      expect(upgrade.detail).toBe(`${started.initialCurrent.id} -> ${TARGET}`);
      expect(upgrade.t).toBeGreaterThan(slow.t);
      expect(afterLoad.current).toEqual({ id: TARGET, provider: 'webllm', local: true });

      // 5. The later call: the local model answered, and the cloud got nothing.
      expect(later.ok, later.error ?? '').toBe(true);
      expect(later.text).not.toMatch(/^answer from /);
      expect(report.attempts.at(-1)?.detail).toBe(`${TARGET} ok=true`);
      expect(cloud.length).toBe(cloudAfterFirst);

      // 6. `control.progress` showed the download: values between 0 and 1,
      // before the upgrade, and no value below the one before it.
      expect(partial.length, 'control.progress took no value strictly between 0 and 1').toBeGreaterThan(0);
      expect(partial.every((m) => m.t <= upgrade.t)).toBe(true);
      const values = fractions.map((m) => m.p);
      expect(values).toEqual([...values].sort((a, b) => a - b));
      expect(values[0]).toBe(0);
      expect(values.at(-1)).toBe(1);

      // The stray rejection. The page saw it while the preparation listened:
      // after `preparing` and before `prep-slow`. With no stray rejection the
      // page saw none at all, so the router leaves none of its own.
      const seenByPage = report.unhandledRejections;
      if (stray) {
        expect(seenByPage.map((m) => m.detail)).toEqual(['Error: unrelated']);
        const at = seenByPage[0]?.t ?? Number.NaN;
        expect(at).toBeGreaterThanOrEqual(preparingAt);
        expect(at).toBeLessThan(slow.t);
      } else {
        expect(seenByPage).toEqual([]);
      }
    } finally {
      await context.close();
    }
  }
});
