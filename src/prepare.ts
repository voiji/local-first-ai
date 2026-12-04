import { addUnhandledRejectionListener } from './dom-glue';
import { type ClassifiedError, classifyError } from './errors';
import { createSignal, type Signal } from './signal';
import type { ModelId } from './types/branded';

export type DowngradeReason = 'budget' | 'aborted' | 'error' | 'all-exhausted';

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
       * driver to call `health.mark()`. Absent for `budget` / `aborted`
       * / `all-exhausted` — those are operational, not error states.
       */
      readonly error?: ClassifiedError;
    };

export interface PrepareDeps {
  /**
   * Engine load function. Receives target model id, an abort signal,
   * and an onProgress callback (0..1). Resolves on success; rejects on
   * abort or load error.
   */
  loadEngine(target: ModelId, signal: AbortSignal, onProgress: (p: number) => void): Promise<void>;
  /** Wall-clock budget in ms before forcing 'downgraded'. Default 60_000. */
  readonly budgetMs?: number;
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

const DEFAULT_BUDGET_MS = 60_000;

export function createPrepare(deps: PrepareDeps): Prepare {
  const status = createSignal<PrepareStatus>({ state: 'idle' });
  let abortCtrl: AbortController | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let abortReason: DowngradeReason | null = null;
  let rejectionUnsub: (() => void) | null = null;

  const cleanup = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (rejectionUnsub !== null) {
      rejectionUnsub();
      rejectionUnsub = null;
    }
    abortCtrl = null;
    abortReason = null;
  };

  // `ctrl` is the identity of one run. The timer, the listener and `abortCtrl`
  // belong to the CURRENT run only, so a result that arrives from an earlier run
  // (its loader settled after the next `start`) must touch none of them.
  const fail = (target: ModelId, ctrl: AbortController, err: unknown): void => {
    if (abortCtrl !== ctrl) return;
    const reason = abortReason;
    const wasAborted = ctrl.signal.aborted;
    cleanup();
    const s = status.get();
    if (s.state !== 'preparing' || s.target !== target) return;
    if (wasAborted) {
      status.set({ state: 'downgraded', target, reason: reason ?? 'aborted' });
      return;
    }
    const classified = classifyError(err);
    status.set({ state: 'downgraded', target, reason: 'error', error: classified });
  };

  const start = (target: ModelId): void => {
    if (status.get().state === 'preparing') return;
    const ctrl = new AbortController();
    abortCtrl = ctrl;
    abortReason = null;
    status.set({ state: 'preparing', target, progress: 0 });

    const budgetMs = deps.budgetMs ?? DEFAULT_BUDGET_MS;
    timer = setTimeout(() => {
      abortReason = 'budget';
      ctrl.abort();
    }, budgetMs);

    const signal = ctrl.signal;

    // Catch fire-and-forget rejections that escape the provider's
    // awaited promise chain. Scoped to the in-flight target — once
    // cleanup runs, the listener detaches.
    const rejectionResult = addUnhandledRejectionListener((ev) => {
      const cur = status.get();
      if (cur.state !== 'preparing' || cur.target !== target) return;
      fail(target, ctrl, ev.reason);
    });
    if (rejectionResult.isOk()) rejectionUnsub = rejectionResult.value;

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
      fail(target, ctrl, err);
      return;
    }

    chain
      .then(() => {
        if (abortCtrl !== ctrl) return;
        const reason = abortReason;
        const wasAborted = signal.aborted;
        cleanup();
        if (wasAborted) {
          status.set({ state: 'downgraded', target, reason: reason ?? 'aborted' });
          return;
        }
        const s = status.get();
        if (s.state === 'preparing' && s.target === target) {
          status.set({ state: 'ready', target });
        }
      })
      .catch((err) => fail(target, ctrl, err));
  };

  const exhaust = (): void => {
    const s = status.get();
    if (s.state !== 'downgraded') return;
    status.set({ state: 'downgraded', target: s.target, reason: 'all-exhausted' });
  };

  const abort = (): void => {
    if (status.get().state !== 'preparing') return;
    abortReason = 'aborted';
    abortCtrl?.abort();
  };

  return { start, exhaust, abort, status };
}
