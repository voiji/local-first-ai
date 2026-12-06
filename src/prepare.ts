import { addUnhandledRejectionListener } from './dom-glue';
import { type ClassifiedError, classifyError } from './errors';
import { DEFAULT_LOCAL_STALL_MS } from './router';
import { createSignal, type Signal } from './signal';
import type { ModelId } from './types/branded';

export type DowngradeReason = 'aborted' | 'error' | 'all-exhausted';

export type PrepareStatus =
  | { readonly state: 'idle' }
  | { readonly state: 'preparing'; readonly target: ModelId; readonly progress: number }
  | { readonly state: 'ready'; readonly target: ModelId }
  | {
      readonly state: 'downgraded';
      readonly target: ModelId;
      readonly reason: DowngradeReason;
      /**
       * Set when `reason === 'error'` (the loader rejected or a sync
       * throw escaped). Carries the classification used by the rotation
       * driver to call `health.mark()`. Absent for `aborted` /
       * `all-exhausted` — those are operational, not error states.
       */
      readonly error?: ClassifiedError;
    };

export interface PrepareDeps {
  /**
   * Engine load function. Receives target model id, an abort signal,
   * and an onProgress callback (0..1). Resolves on success; rejects on
   * abort or load error. The signal aborts on `abort()` only. The budget
   * never aborts it.
   */
  loadEngine(target: ModelId, signal: AbortSignal, onProgress: (p: number) => void): Promise<void>;
  /**
   * Time in ms after which a run that still loads is reported through
   * `onSlow`. Default 60_000. The run is not stopped: a load cannot be
   * stopped, so a run that gave up here would leave a download that goes
   * on with nobody to notice its end.
   */
  readonly budgetMs?: number;
  /**
   * The clock for `elapsedMs`, in milliseconds. Default: `Date.now`. A test
   * passes a clock that it moves by hand.
   */
  now?(): number;
  /**
   * Run `run` once after `ms` milliseconds. Returns the function that cancels
   * it. The budget uses it. Default: `setTimeout`. A test passes a timer that
   * it moves by hand, with `now` as its clock.
   */
  setTimer?(run: () => void, ms: number): () => void;
  /**
   * Called at most once per run, when the run still loads after `budgetMs`.
   * `elapsedMs` is the time since `start`, never less than `budgetMs`.
   */
  onSlow?(target: ModelId, elapsedMs: number): void;
  /**
   * Says whether the reason of an unhandled rejection in the page is a failure
   * of a local engine. A run ends as `error` on such a rejection, and on no
   * other. With no `ownsRejection` no rejection ends a run: only the result of
   * `loadEngine` does.
   *
   * A page has one `unhandledrejection` event for all of its code, and the
   * event does not say which code the rejection came from. A load lasts
   * minutes, and an analytics request that rejects in that time is not a
   * failure of the load. So the default is "not mine".
   *
   * The reason alone cannot say that THIS load failed. So the run listens only
   * until the budget passes, and then stops (see `start`).
   */
  ownsRejection?(reason: unknown): boolean;
}

export interface Prepare {
  start(target: ModelId): void;
  /**
   * Mark the current `downgraded`/`error` state as terminal — the
   * rotation driver has exhausted its candidate list. No-op outside
   * `downgraded` state.
   */
  exhaust(): void;
  abort(): void;
  readonly status: Signal<PrepareStatus>;
}

export function createPrepare(deps: PrepareDeps): Prepare {
  const status = createSignal<PrepareStatus>({ state: 'idle' });
  let abortCtrl: AbortController | null = null;
  let cancelTimer: (() => void) | null = null;
  let rejectionUnsub: (() => void) | null = null;
  // One loader at a time. A run can end while its loader still runs: an owned
  // rejection ends it. The loader of the next run starts when that loader has
  // settled. So no load starts beside a loader that has not settled.
  /** True from the call of `loadEngine` until its promise settles. */
  let loading = false;
  /** The start of the loader of the run that waits for that. */
  let waiting: (() => void) | null = null;

  const detach = (): void => {
    if (rejectionUnsub === null) return;
    rejectionUnsub();
    rejectionUnsub = null;
  };

  const cleanup = (): void => {
    if (cancelTimer !== null) {
      cancelTimer();
      cancelTimer = null;
    }
    detach();
    abortCtrl = null;
  };

  // `ctrl` is the identity of one run. The timer, the listener and `abortCtrl`
  // belong to the CURRENT run only, so a result that arrives from an earlier run
  // (its loader settled after the next `start`) must touch none of them.
  //
  // INVARIANT: `abortCtrl === ctrl` holds exactly while the status is `preparing`
  // for that run. `start` sets both, and `cleanup` clears `abortCtrl` before any
  // status change. So one identity check replaces every state-and-target check.
  const fail = (target: ModelId, ctrl: AbortController, err: unknown): void => {
    if (abortCtrl !== ctrl) return;
    const wasAborted = ctrl.signal.aborted;
    cleanup();
    if (wasAborted) {
      status.set({ state: 'downgraded', target, reason: 'aborted' });
      return;
    }
    const classified = classifyError(err);
    status.set({ state: 'downgraded', target, reason: 'error', error: classified });
  };

  const start = (target: ModelId): void => {
    if (status.get().state === 'preparing') return;
    const ctrl = new AbortController();
    abortCtrl = ctrl;
    status.set({ state: 'preparing', target, progress: 0 });

    // The budget ends nothing. When it has passed and this run still loads,
    // the run is reported as slow, once, and goes on to `ready` or to a
    // failure like any other run. A timer of a run that is over reports nothing.
    // Nor does the timer of a run that was aborted: the abort was reported
    // already, and a loader that ignores it keeps the run in `preparing`.
    const budgetMs = deps.budgetMs ?? DEFAULT_LOCAL_STALL_MS;
    const setBudgetTimer =
      deps.setTimer ??
      ((run: () => void, ms: number): (() => void) => {
        const id = setTimeout(run, ms);
        return () => clearTimeout(id);
      });
    const now = (): number => deps.now?.() ?? Date.now();
    const startedAt = now();
    cancelTimer = setBudgetTimer(() => {
      if (abortCtrl !== ctrl) return;
      // From here on only the loader ends the run. The listener has had the
      // whole budget, and a longer time only gives a rejection of other code
      // more time to arrive.
      detach();
      if (ctrl.signal.aborted) return;
      // The wall clock can be set back while the timer waits. The timer
      // itself says that at least the budget has passed.
      deps.onSlow?.(target, Math.max(budgetMs, now() - startedAt));
    }, budgetMs);

    const signal = ctrl.signal;

    // A provider can leave a promise of its load with no handler. Its rejection
    // never reaches the promise of `loadEngine`, and the page reports it as an
    // unhandled rejection. Every other unhandled rejection of the page arrives
    // here too, so `ownsRejection` decides. The listener does not cancel the
    // event: other handlers and the console still see the rejection.
    const owns = deps.ownsRejection;
    if (owns !== undefined) {
      const rejectionResult = addUnhandledRejectionListener((ev) => {
        if (owns(ev.reason)) fail(target, ctrl, ev.reason);
      });
      if (rejectionResult.isOk()) rejectionUnsub = rejectionResult.value;
    }

    const launch = (): void => {
      // The run ended while it waited for the loader of an earlier run.
      if (abortCtrl !== ctrl) return;
      // It was aborted while it waited. No loader runs for it.
      if (signal.aborted) {
        fail(target, ctrl, signal.reason);
        return;
      }
      loading = true;
      // Called once per loader: at its sync throw, or when its promise settles.
      const loaderOver = (): void => {
        loading = false;
        const next = waiting;
        waiting = null;
        next?.();
      };

      // Defensive: a non-`async` loadEngine that synchronously throws
      // during invocation would otherwise blow past .then/.catch.
      let chain: Promise<void>;
      try {
        chain = deps.loadEngine(target, signal, (p) => {
          // While `abortCtrl` is this run's controller, the status is `preparing`
          // for this run's target. Progress from an earlier run is dropped.
          if (abortCtrl !== ctrl) return;
          status.set({ state: 'preparing', target, progress: p });
        });
      } catch (err) {
        loaderOver();
        fail(target, ctrl, err);
        return;
      }

      chain
        .finally(loaderOver)
        .then(() => {
          if (abortCtrl !== ctrl) return;
          const wasAborted = signal.aborted;
          cleanup();
          if (wasAborted) {
            status.set({ state: 'downgraded', target, reason: 'aborted' });
            return;
          }
          status.set({ state: 'ready', target });
        })
        .catch((err) => fail(target, ctrl, err));
    };

    if (loading) waiting = launch;
    else launch();
  };

  const exhaust = (): void => {
    const s = status.get();
    if (s.state !== 'downgraded') return;
    status.set({ state: 'downgraded', target: s.target, reason: 'all-exhausted' });
  };

  const abort = (): void => {
    if (abortCtrl === null) return;
    abortCtrl.abort();
    // A run that waits for its turn has no loader that can answer the abort.
    // Its start runs now, finds the signal aborted, and ends the run.
    const launch = waiting;
    waiting = null;
    launch?.();
  };

  return { start, exhaust, abort, status };
}
