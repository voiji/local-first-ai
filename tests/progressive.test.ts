import { describe, expect, it } from 'bun:test';
import { LoadSettingError } from '@ai-sdk/provider';
import * as v from 'valibot';
import { createRouter } from '../src';
import { CatalogJsonSchema, toRegistryEntry } from '../src/adapters/catalog';
import transformersJsCatalogJson from '../src/adapters/transformers-js-catalog.json';
import webllmCatalogJson from '../src/adapters/webllm-catalog.json';
import type { AvailabilitySnapshot } from '../src/availability';
import type { PrepErrorEvent, PrepSlowEvent, UpgradeEvent } from '../src/events';
import { pickPrepTargets } from '../src/prep-targets';
import { type ModelId, modelIdOrThrow } from '../src/types/branded';
import { untilEvent, untilSignal } from './helpers/await-signal';
import { type HeldBudgetTimer, holdBudgetTimer } from './helpers/budget-timer';
import { settle } from './helpers/fake-clock';
import { ALL_ENGINES, ALL_LOCAL } from './helpers/local-engines';
import { offlineAnthropic } from './helpers/offline-provider';

const ALL_WEBLLM_IDS = new Set<ModelId>(webllmCatalogJson.map((e) => modelIdOrThrow(e.id)));
const ALL_LOCAL_IDS = new Set<ModelId>([
  ...ALL_WEBLLM_IDS,
  ...transformersJsCatalogJson.map((e) => modelIdOrThrow(e.id)),
]);

const callOptions = () => ({
  prompt: [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'hi' }] }],
});

const fullDevice: AvailabilitySnapshot = {
  // memoryGB explicit so the fitsMemoryBudget heuristic doesn't fall
  // back to FALLBACK_DEVICE_MEMORY_GB (4 GB × 0.5 = 2 GB budget) —
  // tests that depend on multiple prep targets passing the memory
  // gate need headroom regardless of what the edited catalog
  // contains. 16 GB matches a typical dev desktop.
  device: { hasGPU: true, gpuMaxBuffer: 8_000_000_000, memoryGB: 16 },
  cachedModels: new Set<ModelId>(),
};

// TARGET derives from production's selection rule — pickPrepTargets[0]
// against our fullDevice fixture. This is what the router will actually
// pick on first call; identical to the rule used by createRouter.
// Previously TARGET picked the highest-quality WEBLLM entry, which
// worked accidentally (transformers-js entries exceeded the memory
// gate today). A future catalog edit shrinking a transformers-js peak would
// have flipped production but left the fixture stale — fragile.
const allEntries = [
  ...v.parse(CatalogJsonSchema, webllmCatalogJson).map((e) => toRegistryEntry(e, 'webllm')),
  ...v.parse(CatalogJsonSchema, transformersJsCatalogJson).map((e) => toRegistryEntry(e, 'transformers-js')),
];
const byId = new Map(allEntries.map((e) => [e.id, e]));
const prodPrepTargets = pickPrepTargets(
  byId,
  fullDevice,
  { privacy: 'any', costCeiling: 'standard', minLocalQuality: 0 },
  (e) => e.quality,
  ALL_ENGINES,
);
const firstPrepTarget = prodPrepTargets[0];
if (firstPrepTarget === undefined) throw new Error('no prep target for fullDevice — edit the catalog by hand');
const TARGET = firstPrepTarget.id;
// The tests below are about how preparation runs, not about which model is
// good enough to prepare. The models that fit `fullDevice` sit below the
// default `minLocalQuality`, so a router here that has a cloud provider and
// expects a preparation turns the floor off.

/**
 * Run `body` with the preparation budget timer held by hand (see
 * `tests/helpers/budget-timer.ts`). The budget is a `setTimeout` of the page
 * and `createRouter` has no timer seam, so the test fires it itself. No test here
 * waits on real time, and machine load cannot move the budget past a read.
 */
const withHeldBudget =
  (delayMs: number, body: (budget: HeldBudgetTimer) => Promise<void>) => async (): Promise<void> => {
    const budget = holdBudgetTimer(delayMs);
    try {
      await body(budget);
    } finally {
      budget.restore();
    }
  };

interface LoadCall {
  readonly id: ModelId;
  readonly signal: AbortSignal;
  readonly onProgress: (p: number) => void;
  readonly resolve: () => void;
  readonly reject: (err: unknown) => void;
}

/** A loader the test settles by hand. It ignores its signal, as a real load does. */
function manualLoader(): {
  readonly calls: LoadCall[];
  readonly loadEngine: (id: ModelId, signal: AbortSignal, onProgress: (p: number) => void) => Promise<void>;
} {
  const calls: LoadCall[] = [];
  return {
    calls,
    loadEngine: (id, signal, onProgress) =>
      new Promise<void>((resolve, reject) => {
        calls.push({ id, signal, onProgress, resolve, reject });
      }),
  };
}

function firstCall(calls: readonly LoadCall[]): LoadCall {
  const call = calls[0];
  if (call === undefined) throw new Error('the loader was not called');
  return call;
}

/**
 * The budget timer is held and fired by the test. A test that must show that
 * something does NOT happen after the budget lets the ready promises run and
 * reads the state.
 */
describe('a preparation that outlasts its budget', () => {
  // A delay that only these routers use, so the held timer is theirs alone.
  const BUDGET_MS = 20_017;
  const slowRouter = (loadEngine: ReturnType<typeof manualLoader>['loadEngine']) =>
    createRouter(
      { providers: { anthropic: offlineAnthropic, local: ALL_LOCAL }, minLocalQuality: 0 },
      { availability: fullDevice, loadEngine, prep: { budgetMs: BUDGET_MS } },
    );

  it(
    'says so once, keeps the load, and moves to the local model when the load ends',
    withHeldBudget(BUDGET_MS, async (budget) => {
      const loader = manualLoader();
      const r = slowRouter(loader.loadEngine);
      const initialCurrent = r.control.current.get();
      const upgrades: UpgradeEvent[] = [];
      const slow: PrepSlowEvent[] = [];
      const prepErrors: PrepErrorEvent[] = [];
      r.control.on('upgrade', (e) => upgrades.push(e));
      r.control.on('prep-slow', (e) => slow.push(e));
      r.control.on('prep-error', (e) => prepErrors.push(e));
      const statusTrace: ('ready' | 'preparing')[] = [];
      r.control.status.subscribe((s) => statusTrace.push(s));
      const becameSlow = untilEvent(r.control, 'prep-slow');

      try {
        await r.model.doGenerate(callOptions());
      } catch {
        /* the offline provider rejects the call */
      }
      expect(r.control.status.get()).toBe('preparing');
      expect(slow).toEqual([]);
      expect(budget.pending()).toBe(1);
      expect(budget.fire()).toBe(1);
      await becameSlow;
      await settle();

      // The budget passed long ago. One event, and the preparation still runs.
      expect(slow.length).toBe(1);
      expect(slow[0]?.target).toBe(TARGET);
      expect(slow[0]?.elapsedMs).toBeGreaterThanOrEqual(BUDGET_MS);
      expect(r.control.status.get()).toBe('preparing');
      expect(r.control.progress.get()).toBe(0);
      expect(r.control.current.get().id).toBe(initialCurrent.id);
      expect(firstCall(loader.calls).signal.aborted).toBe(false);
      expect(upgrades).toEqual([]);

      // The load ends, long after the budget: exactly what a fast load does.
      const upgraded = untilEvent(r.control, 'upgrade');
      firstCall(loader.calls).resolve();
      await upgraded;

      expect(upgrades).toEqual([{ from: initialCurrent.id, to: TARGET }]);
      expect(r.control.current.get().id).toBe(TARGET);
      expect(r.control.current.get().local).toBe(true);
      expect(r.control.status.get()).toBe('ready');
      expect(r.control.progress.get()).toBeNull();
      expect(statusTrace).toEqual(['preparing', 'ready']);
      expect(slow.length).toBe(1);
      expect(prepErrors).toEqual([]);
      expect(loader.calls.length).toBe(1);
    }),
  );

  it(
    'starts no other load while the slow one runs: not the next target, not warm(), not a call',
    withHeldBudget(BUDGET_MS, async (budget) => {
      const loader = manualLoader();
      const r = slowRouter(loader.loadEngine);
      // More than one target exists, so a rotation would have somewhere to go.
      expect(prodPrepTargets.length).toBeGreaterThan(1);
      const becameSlow = untilEvent(r.control, 'prep-slow');
      r.control.warm();
      expect(budget.fire()).toBe(1);
      await becameSlow;

      r.control.warm();
      r.control.warm();
      try {
        await r.model.doGenerate(callOptions());
      } catch {
        /* the offline provider rejects the call */
      }
      await settle();

      expect(loader.calls.map((c) => c.id)).toEqual([TARGET]);
      expect(r.control.status.get()).toBe('preparing');
    }),
  );

  it(
    'a load that fails after the budget is a preparation error, and the next target is tried',
    withHeldBudget(BUDGET_MS, async (budget) => {
      const loader = manualLoader();
      const r = slowRouter(loader.loadEngine);
      const prepErrors: PrepErrorEvent[] = [];
      const upgrades: UpgradeEvent[] = [];
      r.control.on('prep-error', (e) => prepErrors.push(e));
      r.control.on('upgrade', (e) => upgrades.push(e));
      const becameSlow = untilEvent(r.control, 'prep-slow');
      r.control.warm();
      expect(budget.fire()).toBe(1);
      await becameSlow;
      expect(prepErrors).toEqual([]);

      const failed = untilEvent(r.control, 'prep-error');
      const cause = new Error('out of memory');
      firstCall(loader.calls).reject(cause);
      await failed;

      expect(prepErrors.length).toBe(1);
      expect(prepErrors[0]?.id).toBe(TARGET);
      expect(prepErrors[0]?.error.cause).toBe(cause);
      expect(prepErrors[0]?.final).toBe(false);
      // The failed load is over, so the next target starts now and not before.
      expect(loader.calls.map((c) => c.id)).toEqual([TARGET, prodPrepTargets[1]?.id ?? TARGET]);
      expect(upgrades).toEqual([]);
      loader.calls[1]?.resolve();
    }),
  );

  it(
    'fractions the loader reports reach control.progress, after the budget too',
    withHeldBudget(BUDGET_MS, async (budget) => {
      const loader = manualLoader();
      const r = slowRouter(loader.loadEngine);
      const becameSlow = untilEvent(r.control, 'prep-slow');
      r.control.warm();
      firstCall(loader.calls).onProgress(0.125);
      expect(r.control.progress.get()).toBe(0.125);
      expect(budget.fire()).toBe(1);
      await becameSlow;
      firstCall(loader.calls).onProgress(0.625);
      expect(r.control.progress.get()).toBe(0.625);
      firstCall(loader.calls).resolve();
      await untilSignal(r.control.progress, (p) => p === null);
    }),
  );

  it(
    'a load that ends inside the budget fires no prep-slow',
    withHeldBudget(BUDGET_MS, async (budget) => {
      const r = createRouter(
        { providers: { anthropic: offlineAnthropic, local: ALL_LOCAL }, minLocalQuality: 0 },
        { availability: fullDevice, loadEngine: async () => {}, prep: { budgetMs: BUDGET_MS } },
      );
      const slow: PrepSlowEvent[] = [];
      r.control.on('prep-slow', (e) => slow.push(e));
      const upgraded = untilEvent(r.control, 'upgrade');
      r.control.warm();
      await upgraded;
      // The run ended, so its budget timer was cleared and nothing is left to fire.
      expect(budget.pending()).toBe(0);
      expect(budget.fire()).toBe(0);
      await settle();
      expect(slow).toEqual([]);
    }),
  );
});

/**
 * A page has one `unhandledrejection` event for all of its code. These tests
 * dispatch the real event while a load is pending. The router has the default
 * budget of 60 seconds unless a test says otherwise, so the listener of the
 * preparation is attached for the whole test.
 */
describe('an unhandled rejection in the page during a preparation', () => {
  const dispatchRejection = (reason: unknown): void => {
    globalThis.dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason }));
  };
  const routerWith = (loadEngine: ReturnType<typeof manualLoader>['loadEngine'], budgetMs?: number) =>
    createRouter(
      { providers: { anthropic: offlineAnthropic, local: ALL_LOCAL }, minLocalQuality: 0 },
      { availability: fullDevice, loadEngine, ...(budgetMs !== undefined && { prep: { budgetMs } }) },
    );
  /**
   * The errors that the two provider packages throw when a load fails: a
   * `LoadSettingError` with their own message. `tests/local-engine-pins.test.ts`
   * holds the two messages against the sources of the packages.
   */
  const loadErrors = (): readonly Error[] => [
    new LoadSettingError({ message: 'Failed to initialize WebLLM engine: device lost' }),
    new LoadSettingError({ message: 'Failed to initialize TransformersJS model: protobuf parsing failed' }),
  ];
  /** The same class from other code: the AI SDK throws it for a missing setting of a cloud package. */
  const otherSettingErrors = (): readonly Error[] => [
    new LoadSettingError({ message: 'OpenAI API key is missing. Pass it using the apiKey parameter.' }),
    new LoadSettingError({ message: 'Failed to initialize WebLLM embedding engine: device lost' }),
    new LoadSettingError({ message: '' }),
    new Error('Failed to initialize WebLLM engine: device lost'),
  ];

  it('a rejection of other code changes nothing: no error, no second load, and the load later upgrades', async () => {
    const loader = manualLoader();
    const r = routerWith(loader.loadEngine);
    const initialCurrent = r.control.current.get();
    expect(prodPrepTargets.length).toBeGreaterThan(1);
    const prepErrors: PrepErrorEvent[] = [];
    const upgrades: UpgradeEvent[] = [];
    r.control.on('prep-error', (e) => prepErrors.push(e));
    r.control.on('upgrade', (e) => upgrades.push(e));
    const statusTrace: ('ready' | 'preparing')[] = [];
    r.control.status.subscribe((s) => statusTrace.push(s));
    r.control.warm();
    expect(loader.calls.map((c) => c.id)).toEqual([TARGET]);

    dispatchRejection(new Error('unrelated'));
    dispatchRejection(new TypeError('Failed to fetch'));
    dispatchRejection(new DOMException('The quota has been exceeded.', 'QuotaExceededError'));
    dispatchRejection('analytics beacon failed');
    dispatchRejection(undefined);
    for (const reason of otherSettingErrors()) dispatchRejection(reason);
    await settle();

    expect(prepErrors).toEqual([]);
    expect(loader.calls.map((c) => c.id)).toEqual([TARGET]);
    expect(firstCall(loader.calls).signal.aborted).toBe(false);
    expect(r.control.status.get()).toBe('preparing');

    const upgraded = untilEvent(r.control, 'upgrade');
    firstCall(loader.calls).resolve();
    await upgraded;
    expect(upgrades).toEqual([{ from: initialCurrent.id, to: TARGET }]);
    expect(r.control.current.get().id).toBe(TARGET);
    expect(statusTrace).toEqual(['preparing', 'ready']);
    expect(prepErrors).toEqual([]);
    expect(loader.calls.length).toBe(1);
  });

  for (const reason of loadErrors()) {
    it(`"${reason.message}" with no handler ends the run, and the next target waits for the first loader`, async () => {
      const loader = manualLoader();
      const r = routerWith(loader.loadEngine);
      const prepErrors: PrepErrorEvent[] = [];
      r.control.on('prep-error', (e) => prepErrors.push(e));
      r.control.warm();

      dispatchRejection(reason);
      expect(prepErrors.length).toBe(1);
      expect(prepErrors[0]?.id).toBe(TARGET);
      expect(prepErrors[0]?.error.cause).toBe(reason);
      expect(prepErrors[0]?.final).toBe(false);
      // The first loader has not settled. No second load starts beside it.
      await settle();
      expect(loader.calls.map((c) => c.id)).toEqual([TARGET]);
      expect(r.control.status.get()).toBe('preparing');

      firstCall(loader.calls).reject(new Error('the load is over'));
      await settle();
      expect(loader.calls.map((c) => c.id)).toEqual([TARGET, prodPrepTargets[1]?.id ?? TARGET]);
      expect(prepErrors.length).toBe(1);
      const upgraded = untilEvent(r.control, 'upgrade');
      loader.calls[1]?.resolve();
      await upgraded;
      expect(r.control.current.get().id).toBe(prodPrepTargets[1]?.id ?? TARGET);
    });
  }

  it(
    'after the budget no rejection ends the preparation, an engine error included',
    withHeldBudget(20_017, async (budget) => {
      const loader = manualLoader();
      const r = routerWith(loader.loadEngine, 20_017);
      const prepErrors: PrepErrorEvent[] = [];
      r.control.on('prep-error', (e) => prepErrors.push(e));
      const becameSlow = untilEvent(r.control, 'prep-slow');
      r.control.warm();
      expect(budget.fire()).toBe(1);
      await becameSlow;

      for (const reason of loadErrors()) dispatchRejection(reason);
      dispatchRejection(new Error('unrelated'));
      await settle();
      expect(prepErrors).toEqual([]);
      expect(loader.calls.map((c) => c.id)).toEqual([TARGET]);
      expect(r.control.status.get()).toBe('preparing');

      const upgraded = untilEvent(r.control, 'upgrade');
      firstCall(loader.calls).resolve();
      await upgraded;
      expect(r.control.current.get().id).toBe(TARGET);
      expect(loader.calls.length).toBe(1);
    }),
  );
});

describe('createRouter progressive enhancement', () => {
  it('cold start → fallback serves first call → prep ready → upgrade fires → current swaps', async () => {
    const upgrades: UpgradeEvent[] = [];
    const r = createRouter(
      { providers: { anthropic: offlineAnthropic, local: ALL_LOCAL }, minLocalQuality: 0 },
      {
        availability: fullDevice,
        loadEngine: async (_id, _signal, onProgress) => {
          await Promise.resolve();
          onProgress(0.5);
          await Promise.resolve();
          onProgress(1);
        },
      },
    );

    const initialCurrent = r.control.current.get();
    expect(initialCurrent.provider).toBe('anthropic');
    expect(initialCurrent.local).toBe(false);

    r.control.on('upgrade', (e) => upgrades.push(e));
    const upgraded = untilEvent(r.control, 'upgrade');

    // Trigger prep. doGenerate will fail (offlineAnthropic rejects every fetch) but
    // wrapWithPrepTrigger fires prepare.start() synchronously before the
    // failover loop runs.
    try {
      await r.model.doGenerate(callOptions());
    } catch {
      /* ignored */
    }
    await upgraded;

    expect(upgrades).toHaveLength(1);
    expect(upgrades[0]?.from).toBe(initialCurrent.id);
    expect(upgrades[0]?.to).toBe(TARGET);
    expect(r.control.current.get().id).toBe(TARGET);
    expect(r.control.current.get().local).toBe(true);
  });

  it('prep ready with target ranked BELOW current does not swap or emit upgrade', async () => {
    // Bug regression: previously the prep-ready handler unconditionally
    // swapped current to s.target and emitted upgrade — even when the
    // prepped target ranked lower than the existing pick. Concrete case:
    // a consumer with built-in (prompt-api, q=0.4, tier 0) currently
    // active sees prep complete a cached webllm entry (tier 1, q<0.4
    // after eligible-by-memory candidates above were filtered out).
    // Compare-and-swap now refuses the downgrade.
    //
    // Fixture: promptApi=true so prompt-api/text is currently selected;
    // prep target ends up being some webllm entry (lower tier).
    const builtInDevice: AvailabilitySnapshot = {
      device: { hasGPU: true, gpuMaxBuffer: 8_000_000_000, memoryGB: 16 },
      cachedModels: new Set<ModelId>(),
      promptApi: true,
    };
    const upgrades: UpgradeEvent[] = [];
    const r = createRouter(
      { providers: { local: ALL_LOCAL } },
      {
        availability: builtInDevice,
        loadEngine: async (_id, _signal, onProgress) => {
          await Promise.resolve();
          onProgress(0.5);
          await Promise.resolve();
          onProgress(1);
        },
      },
    );

    const initialCurrent = r.control.current.get();
    expect(initialCurrent.provider).toBe('prompt-api');

    r.control.on('upgrade', (e) => upgrades.push(e));
    r.control.warm();
    // warm() starts prep synchronously; wait for it to settle back to 'ready'.
    await untilSignal(r.control.status, (s) => s === 'ready');

    expect(upgrades).toHaveLength(0);
    expect(r.control.current.get().id).toBe(initialCurrent.id);
    expect(r.control.current.get().provider).toBe('prompt-api');
  });

  it('progress signal cycles null → 0 → ... → null on success', async () => {
    const progressTrace: (number | null)[] = [];
    const r = createRouter(
      { providers: { anthropic: offlineAnthropic, local: ALL_LOCAL }, minLocalQuality: 0 },
      {
        availability: fullDevice,
        loadEngine: async (_id, _signal, onProgress) => {
          onProgress(0.25);
          await Promise.resolve();
          onProgress(1);
        },
      },
    );
    progressTrace.push(r.control.progress.get());
    r.control.progress.subscribe((p) => progressTrace.push(p));

    try {
      await r.model.doGenerate(callOptions());
    } catch {
      /* ignored */
    }
    // progress returns to null exactly when prep settles.
    await untilSignal(r.control.progress, (p) => p === null);

    expect(progressTrace[0]).toBeNull();
    expect(progressTrace).toContain(0);
    expect(progressTrace).toContain(0.25);
    expect(progressTrace).toContain(1);
    expect(progressTrace[progressTrace.length - 1]).toBeNull();
  });

  it("status signal cycles 'ready' → 'preparing' → 'ready' on success", async () => {
    const statusTrace: ('ready' | 'preparing')[] = [];
    const r = createRouter(
      { providers: { anthropic: offlineAnthropic, local: ALL_LOCAL }, minLocalQuality: 0 },
      {
        availability: fullDevice,
        loadEngine: async (_id, _signal, onProgress) => {
          await Promise.resolve();
          onProgress(1);
        },
      },
    );
    statusTrace.push(r.control.status.get());
    r.control.status.subscribe((s) => statusTrace.push(s));

    try {
      await r.model.doGenerate(callOptions());
    } catch {
      /* ignored */
    }
    await untilSignal(r.control.status, (s) => s === 'ready');

    expect(statusTrace).toEqual(['ready', 'preparing', 'ready']);
  });

  it('does not trigger prep when no GPU is available', async () => {
    const upgrades: UpgradeEvent[] = [];
    let loaderCalls = 0;
    const r = createRouter(
      { providers: { anthropic: offlineAnthropic, local: ALL_LOCAL }, minLocalQuality: 0 },
      {
        availability: { device: { hasGPU: false, gpuMaxBuffer: 0 }, cachedModels: new Set() },
        loadEngine: async () => {
          loaderCalls++;
        },
      },
    );
    r.control.on('upgrade', (e) => upgrades.push(e));

    try {
      await r.model.doGenerate(callOptions());
    } catch {
      /* ignored */
    }
    // prepare.start() runs inside doGenerate's finally and calls loadEngine
    // synchronously, so by the time doGenerate has settled the loader call
    // count is final; there is nothing left to wait for.
    expect(loaderCalls).toBe(0);
    expect(upgrades).toHaveLength(0);
  });

  it('does not trigger prep when every local entry is already cached', async () => {
    let loaderCalls = 0;
    const r = createRouter(
      { providers: { anthropic: offlineAnthropic, local: ALL_LOCAL }, minLocalQuality: 0 },
      {
        availability: { device: fullDevice.device, cachedModels: ALL_LOCAL_IDS },
        loadEngine: async () => {
          loaderCalls++;
        },
      },
    );
    try {
      await r.model.doGenerate(callOptions());
    } catch {
      /* ignored */
    }
    // prepare.start() runs inside doGenerate's finally and calls loadEngine
    // synchronously, so by the time doGenerate has settled the loader call
    // count is final; there is nothing left to wait for.
    expect(loaderCalls).toBe(0);
  });

  it('picks transformers-js entry as prep target when all webllm entries are cached', async () => {
    const preppedTargets: ModelId[] = [];
    // A target must rank above the model that answers now (`pickPrepTargets`),
    // here a cached WebLLM model. The quality function ranks every
    // transformers.js row above every WebLLM row and keeps the catalog order
    // among them, so the transformers.js rows are still the targets.
    const transformersFirst = (e: { provider: string; quality: number }): number | null =>
      e.provider === 'transformers-js' ? 0.9 + e.quality / 10 : null;
    const r = createRouter(
      {
        providers: { anthropic: offlineAnthropic, local: ALL_LOCAL },
        minLocalQuality: 0,
        quality: transformersFirst,
      },
      {
        availability: { device: fullDevice.device, cachedModels: ALL_WEBLLM_IDS, transformersJs: true },
        loadEngine: async (target) => {
          preppedTargets.push(target);
        },
      },
    );
    // warm() starts the preparation without a call. With `transformersJs: true`
    // a call would fail over to the transformers-js entries, which are servable
    // now, and the real engine would try to reach the network.
    r.control.warm();
    // loadEngine ran synchronously inside warm().

    // Production rule applied here too: highest-quality transformers-js
    // entry whose peakMemoryMB fits the fixture's memory budget
    // (memoryGB × MEMORY_HEADROOM = 16 × 0.5 = 8 GB). Whatever the
    // catalog holds, the highest-quality fitting entry wins.
    const TAB_BUDGET_MB = (fullDevice.device.memoryGB ?? 4) * 1024 * 0.5;
    const expected = [...transformersJsCatalogJson]
      .filter((e) => e.peakMemoryMB === undefined || e.peakMemoryMB <= TAB_BUDGET_MB)
      .sort((a, b) => b.quality - a.quality)[0];
    if (expected === undefined) throw new Error('no transformers-js entry fits 2GB budget — edit the catalog by hand');
    expect(preppedTargets).toEqual([modelIdOrThrow(expected.id)]);
  });

  it('repeated calls do not re-trigger prep (idempotent first-call wrapper)', async () => {
    let loaderCalls = 0;
    const r = createRouter(
      { providers: { anthropic: offlineAnthropic, local: ALL_LOCAL }, minLocalQuality: 0 },
      {
        availability: fullDevice,
        loadEngine: async (_id, _signal, onProgress) => {
          loaderCalls++;
          onProgress(1);
        },
      },
    );
    try {
      await r.model.doGenerate(callOptions());
    } catch {
      /* ignored */
    }
    try {
      await r.model.doGenerate(callOptions());
    } catch {
      /* ignored */
    }
    try {
      await r.model.doGenerate(callOptions());
    } catch {
      /* ignored */
    }
    // The trigger is a synchronous once-flag in doGenerate's finally, so a
    // second start could only happen during one of the three awaited calls.
    expect(loaderCalls).toBe(1);
  }, 10_000);

  it('control.warm() triggers prep before any doGenerate call', async () => {
    let loaderCalls = 0;
    const r = createRouter(
      { providers: { anthropic: offlineAnthropic, local: ALL_LOCAL }, minLocalQuality: 0 },
      {
        availability: fullDevice,
        loadEngine: async (_id, _signal, onProgress) => {
          loaderCalls++;
          onProgress(1);
        },
      },
    );

    expect(loaderCalls).toBe(0);
    r.control.warm();
    // warm() starts prep synchronously and loadEngine is called inside start().
    expect(loaderCalls).toBe(1);
  });

  it('control.warm() is idempotent — repeated calls do not re-prep', async () => {
    let loaderCalls = 0;
    const r = createRouter(
      { providers: { anthropic: offlineAnthropic, local: ALL_LOCAL }, minLocalQuality: 0 },
      {
        availability: fullDevice,
        loadEngine: async (_id, _signal, onProgress) => {
          loaderCalls++;
          onProgress(1);
        },
      },
    );

    r.control.warm();
    r.control.warm();
    // Every warm() runs start() synchronously; repeats hit the 'preparing' guard
    // because the loader settles on a later microtask.
    expect(loaderCalls).toBe(1);
  });

  it('rotates to next prep target after first fails; prep-error fires with final=false', async () => {
    const tried: ModelId[] = [];
    const prepErrors: PrepErrorEvent[] = [];
    const upgrades: UpgradeEvent[] = [];
    const r = createRouter(
      { providers: { anthropic: offlineAnthropic, local: ALL_LOCAL }, minLocalQuality: 0 },
      {
        availability: fullDevice,
        loadEngine: async (id, _signal, onProgress) => {
          tried.push(id);
          if (tried.length === 1) throw new Error('first target boom');
          onProgress(1);
        },
      },
    );
    r.control.on('prep-error', (e) => prepErrors.push(e));
    r.control.on('upgrade', (e) => upgrades.push(e));
    const upgraded = untilEvent(r.control, 'upgrade');

    try {
      await r.model.doGenerate(callOptions());
    } catch {
      /* ignored */
    }
    await upgraded;

    expect(tried.length).toBeGreaterThanOrEqual(2);
    expect(prepErrors).toHaveLength(1);
    expect(prepErrors[0]?.final).toBe(false);
    expect(prepErrors[0]?.id).toBe(tried[0] as string);
    expect(upgrades).toHaveLength(1);
    expect(upgrades[0]?.to).toBe(tried[1] as string);
  });

  it('emits prep-error with final=true after every candidate fails', async () => {
    const tried: ModelId[] = [];
    const prepErrors: PrepErrorEvent[] = [];
    const r = createRouter(
      { providers: { anthropic: offlineAnthropic, local: ALL_LOCAL }, minLocalQuality: 0 },
      {
        availability: fullDevice,
        loadEngine: async (id) => {
          tried.push(id);
          throw new Error(`${id} boom`);
        },
      },
    );
    r.control.on('prep-error', (e) => prepErrors.push(e));
    const exhausted = untilEvent(r.control, 'prep-error', (e) => e.final);

    try {
      await r.model.doGenerate(callOptions());
    } catch {
      /* ignored */
    }
    await exhausted;

    expect(prepErrors.length).toBeGreaterThanOrEqual(1);
    const last = prepErrors[prepErrors.length - 1];
    expect(last?.final).toBe(true);
    // No target was tried twice — health filter prevents re-selection.
    const uniqueTried = new Set(tried);
    expect(uniqueTried.size).toBe(tried.length);
    // Every non-final prep-error has final=false.
    for (let i = 0; i < prepErrors.length - 1; i++) {
      expect(prepErrors[i]?.final).toBe(false);
    }
  });

  it('control.warm() is a no-op when no prep target exists (everything cached)', async () => {
    let loaderCalls = 0;
    const r = createRouter(
      { providers: { anthropic: offlineAnthropic, local: ALL_LOCAL }, minLocalQuality: 0 },
      {
        availability: { device: fullDevice.device, cachedModels: ALL_LOCAL_IDS },
        loadEngine: async () => {
          loaderCalls++;
        },
      },
    );

    r.control.warm();
    // warm() with no prep target returns synchronously without calling loadEngine.
    expect(loaderCalls).toBe(0);
  });

  describe('connection-aware gate', () => {
    const setConnection = (conn: { saveData?: boolean; effectiveType?: string } | undefined): void => {
      // Bun exposes globalThis.navigator; override `connection` for the
      // duration of one test, restore after. defineProperty lets us
      // set a non-enumerable, configurable field so cleanup works.
      Object.defineProperty(globalThis.navigator, 'connection', {
        configurable: true,
        get: () => conn,
      });
    };
    const clearConnection = (): void => {
      Object.defineProperty(globalThis.navigator, 'connection', {
        configurable: true,
        get: () => undefined,
      });
    };

    it('saveData=true skips prep and emits prep-deferred with reason=network', async () => {
      setConnection({ saveData: true });
      const deferred: { target: string; reason: string }[] = [];
      let loaderCalls = 0;
      const r = createRouter(
        { providers: { anthropic: offlineAnthropic, local: ALL_LOCAL }, minLocalQuality: 0 },
        {
          availability: fullDevice,
          loadEngine: async () => {
            loaderCalls++;
          },
        },
      );
      r.control.on('prep-deferred', (e) => deferred.push({ target: e.target, reason: e.reason }));
      // The deferred event is delivered one microtask after createRouter()
      // returns, so this subscription receives it. Its payload is asserted
      // in tests/index-options.test.ts ('a connection that is slow at
      // construction says why to a listener attached in the same tick,
      // once'). This test checks the other half: no loader call fires.
      try {
        await r.model.doGenerate(callOptions());
      } catch {
        /* ignored */
      }
      // Gate decided at createRouter() init (prepMode 'off'); nothing to wait for.
      expect(loaderCalls).toBe(0);
      clearConnection();
    });

    it("effectiveType='2g' skips prep", async () => {
      setConnection({ effectiveType: '2g' });
      let loaderCalls = 0;
      const r = createRouter(
        { providers: { anthropic: offlineAnthropic, local: ALL_LOCAL }, minLocalQuality: 0 },
        {
          availability: fullDevice,
          loadEngine: async () => {
            loaderCalls++;
          },
        },
      );
      try {
        await r.model.doGenerate(callOptions());
      } catch {
        /* ignored */
      }
      // Gate decided at createRouter() init (prepMode 'off'); nothing to wait for.
      expect(loaderCalls).toBe(0);
      clearConnection();
    });

    it('prepRespectsConnection: false bypasses the gate; prep runs on slow connections', async () => {
      setConnection({ saveData: true });
      let loaderCalls = 0;
      const r = createRouter(
        { providers: { anthropic: offlineAnthropic, local: ALL_LOCAL }, minLocalQuality: 0 },
        {
          availability: fullDevice,
          prep: { respectsConnection: false },
          loadEngine: async (_id, _signal, onProgress) => {
            loaderCalls++;
            onProgress(1);
          },
        },
      );
      try {
        await r.model.doGenerate(callOptions());
      } catch {
        /* ignored */
      }
      // Trigger runs in doGenerate's finally and calls loadEngine synchronously.
      expect(loaderCalls).toBe(1);
      clearConnection();
    });

    it('mid-prep saveData flip aborts in-flight download and emits prep-deferred(reason=network)', async () => {
      const target = new EventTarget();
      let saveData = false;
      Object.defineProperty(target, 'saveData', {
        configurable: true,
        get: () => saveData,
      });
      const conn = target;
      Object.defineProperty(globalThis.navigator, 'connection', {
        configurable: true,
        get: () => conn,
      });
      let aborted = false;
      const r = createRouter(
        { providers: { anthropic: offlineAnthropic, local: ALL_LOCAL }, minLocalQuality: 0 },
        {
          availability: fullDevice,
          loadEngine: (_id, signal, onProgress) =>
            new Promise<void>((_resolve, reject) => {
              onProgress(0.1);
              signal.addEventListener('abort', () => {
                aborted = true;
                reject(new DOMException('aborted', 'AbortError'));
              });
            }),
        },
      );
      const deferred: { target: string; reason: string }[] = [];
      r.control.on('prep-deferred', (e) => deferred.push({ target: e.target, reason: e.reason }));
      r.control.warm();
      expect(r.control.status.get()).toBe('preparing');
      saveData = true;
      target.dispatchEvent(new Event('change'));
      // The abort rejects the loader; prep downgrades and status returns to 'ready'.
      await untilSignal(r.control.status, (s) => s === 'ready');
      expect(aborted).toBe(true);
      expect(deferred.some((e) => e.reason === 'network')).toBe(true);
      clearConnection();
    });

    it("effectiveType='4g' does not skip prep", async () => {
      setConnection({ effectiveType: '4g' });
      let loaderCalls = 0;
      const r = createRouter(
        { providers: { anthropic: offlineAnthropic, local: ALL_LOCAL }, minLocalQuality: 0 },
        {
          availability: fullDevice,
          loadEngine: async (_id, _signal, onProgress) => {
            loaderCalls++;
            onProgress(1);
          },
        },
      );
      try {
        await r.model.doGenerate(callOptions());
      } catch {
        /* ignored */
      }
      // Trigger runs in doGenerate's finally and calls loadEngine synchronously.
      expect(loaderCalls).toBe(1);
      clearConnection();
    });
  });

  describe('prepMode', () => {
    it("default 'sequential': prep status stays 'ready' synchronously after doGenerate is called", async () => {
      const r = createRouter(
        { providers: { anthropic: offlineAnthropic, local: ALL_LOCAL }, minLocalQuality: 0 },
        {
          availability: fullDevice,
          loadEngine: async (_id, _signal, onProgress) => {
            onProgress(1);
          },
        },
      );
      // Synchronous status snapshot after the call but before any await.
      // Sequential mode wires trigger into doGenerate's finally — it runs
      // AFTER the awaited base.doGenerate settles, not before. So status
      // is observed as still 'ready' between the call and the first
      // microtask.
      const callPromise = r.model.doGenerate(callOptions());
      expect(r.control.status.get()).toBe('ready');
      try {
        await callPromise;
      } catch {
        /* anthropic test key fails */
      }
      // After the await chain completes, prep has had its turn.
      await untilSignal(r.control.status, (s) => s === 'ready');
      expect(r.control.status.get()).toBe('ready'); // back to ready after upgrade
    });

    it("'concurrent' mode: prep status flips to 'preparing' synchronously on doGenerate", async () => {
      const r = createRouter(
        { providers: { anthropic: offlineAnthropic, local: ALL_LOCAL }, minLocalQuality: 0 },
        {
          availability: fullDevice,
          prep: 'concurrent',
          loadEngine: (_id, _signal) => new Promise<void>(() => {}), // never resolves
        },
      );
      const callPromise = r.model.doGenerate(callOptions());
      // Concurrent: trigger fires before the await yields, so status
      // is 'preparing' before any microtask runs.
      expect(r.control.status.get()).toBe('preparing');
      try {
        await callPromise;
      } catch {
        /* ignored */
      }
    });

    it("'off' mode: prep never starts, control.warm() is a no-op", async () => {
      let loaderCalls = 0;
      const r = createRouter(
        { providers: { anthropic: offlineAnthropic, local: ALL_LOCAL }, minLocalQuality: 0 },
        {
          availability: fullDevice,
          prep: 'off',
          loadEngine: async () => {
            loaderCalls++;
          },
        },
      );
      try {
        await r.model.doGenerate(callOptions());
      } catch {
        /* ignored */
      }
      r.control.warm();
      // prepMode 'off' builds no Prepare; neither path can call loadEngine.
      expect(loaderCalls).toBe(0);
    });

    it('sequential streaming: prep fires only after the stream is fully consumed', async () => {
      const events: Array<'load-start' | 'stream-end'> = [];
      const r = createRouter(
        { providers: { local: ALL_LOCAL } },
        {
          availability: { ...fullDevice, cachedModels: new Set([TARGET]) },
          loadEngine: async (_id, _signal, onProgress) => {
            events.push('load-start');
            onProgress(1);
          },
        },
      );
      // Pin to a target whose doStream will succeed quickly via a fake
      // chain — actually, the easiest path: drive doStream with a model
      // that fails so the stream rejects; the finally hook should still
      // fire prep. Use the real router; anthropic isn't configured so
      // the call will throw before producing a stream. Sequential mode
      // should still defer prep to AFTER the rejection.
      try {
        await r.model.doStream(callOptions());
      } catch {
        /* ignored */
      }
      events.push('stream-end');
      // A trigger firing early would already have called loadEngine (synchronous
      // inside start()) before this line, so the ordering check below is final.
      const loadIdx = events.indexOf('load-start');
      const endIdx = events.indexOf('stream-end');
      // load-start either never fires (failed doStream before stream
      // exists, finally on doStream's await fires trigger AFTER stream-end)
      // OR fires after stream-end. Both satisfy "not during stream".
      if (loadIdx !== -1) expect(loadIdx).toBeGreaterThan(endIdx);
    });
  });
});
