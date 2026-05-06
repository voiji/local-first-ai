import { createSignal, type Signal } from './signal';
import type { ModelId } from './types/branded';

export type DowngradeReason = 'budget' | 'aborted' | 'error';

export type PrepareStatus =
  | { readonly state: 'idle' }
  | { readonly state: 'preparing'; readonly target: ModelId; readonly progress: number }
  | { readonly state: 'ready'; readonly target: ModelId }
  | { readonly state: 'downgraded'; readonly target: ModelId; readonly reason: DowngradeReason };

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
  abort(): void;
  readonly status: Signal<PrepareStatus>;
}

const DEFAULT_BUDGET_MS = 60_000;

export function createPrepare(deps: PrepareDeps): Prepare {
  const status = createSignal<PrepareStatus>({ state: 'idle' });
  let abortCtrl: AbortController | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let abortReason: DowngradeReason | null = null;

  const cleanup = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    abortCtrl = null;
    abortReason = null;
  };

  const start = (target: ModelId): void => {
    if (status.get().state === 'preparing') return;
    abortCtrl = new AbortController();
    abortReason = null;
    status.set({ state: 'preparing', target, progress: 0 });

    const budgetMs = deps.budgetMs ?? DEFAULT_BUDGET_MS;
    timer = setTimeout(() => {
      abortReason = 'budget';
      abortCtrl?.abort();
    }, budgetMs);

    const signal = abortCtrl.signal;

    deps
      .loadEngine(target, signal, (p) => {
        const s = status.get();
        if (s.state === 'preparing' && s.target === target) {
          status.set({ state: 'preparing', target, progress: p });
        }
      })
      .then(() => {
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
      .catch(() => {
        const reason = abortReason;
        cleanup();
        const s = status.get();
        if (s.state !== 'preparing' || s.target !== target) return;
        status.set({ state: 'downgraded', target, reason: reason ?? 'error' });
      });
  };

  const abort = (): void => {
    if (status.get().state !== 'preparing') return;
    abortReason = 'aborted';
    abortCtrl?.abort();
  };

  return { start, abort, status };
}
