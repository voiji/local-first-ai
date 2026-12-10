/**
 * The page side of the handover check (`scripts/handover/run.ts`). The driver
 * builds this file into a scratch directory and serves it.
 *
 * The page uses the library as an application does: `probeBrowser`, then
 * `createRouter` with one cloud provider and the three local engines, then
 * `streamText` from `ai`. The cloud provider goes through the proxy of the
 * driver (pattern C of docs/DEPLOYMENT.md): the page holds a session token and
 * the `baseURL` of the proxy, never a provider key.
 *
 * Every event of `control`, every change of `control.current` and
 * `control.status`, and each tenth of `control.progress` go into a log with the
 * time since `setup`.
 */

import type { LanguageModelV4 } from '@ai-sdk/provider';
import { streamText } from 'ai';
import * as v from 'valibot';
import { promptApi } from '../../src/engines/prompt-api';
import { transformersJs } from '../../src/engines/transformers-js';
import { webllm } from '../../src/engines/webllm';
import { type AvailabilitySnapshot, type Control, createRouter, probeBrowser } from '../../src/index';
import { classifyTabBudgetMB } from '../../src/probes/device';

const local = [webllm, transformersJs, promptApi];

/** The snapshot as JSON: the sets become arrays. */
export interface SnapshotJson {
  readonly device: AvailabilitySnapshot['device'];
  readonly cachedModels: readonly string[];
  readonly promptApi: boolean | undefined;
  readonly transformersJs: boolean | undefined;
}

export interface ProbeReport {
  readonly snapshot: SnapshotJson;
  /** `navigator.deviceMemory` as the page reads it. */
  readonly deviceMemory: number | null;
  readonly brands: readonly string[] | null;
  readonly userAgent: string;
  /** `LanguageModel.availability()`, or null when the page has no `LanguageModel`. */
  readonly languageModel: string | null;
  readonly storage: { readonly usage: number; readonly quota: number } | null;
}

export interface SetupOptions {
  /** The provider name in `providers`, for example `groq`. */
  readonly provider: string;
  /** The session token of the page. The proxy swaps it for the key. */
  readonly token: string;
  /** The proxy route, for example `http://localhost:3242/proxy/groq`. */
  readonly baseURL: string;
  /** `false` turns the built-in model off, as in a browser without it. */
  readonly promptApi?: false;
  /** A device of another size: `memoryGB` and the budget that the probe derives from it. */
  readonly memoryGB?: number;
  readonly localPreference?: 'latency' | 'quality';
}

export interface LogEntry {
  readonly t: number;
  readonly kind: string;
  readonly data: unknown;
}

export interface CallReport {
  /** The model of the attempt that answered (`attempt` with `ok: true`). */
  readonly answeredBy: string | null;
  readonly attempts: readonly { readonly id: string; readonly ok: boolean; readonly error?: string }[];
  readonly firstChunkMs: number | null;
  readonly totalMs: number;
  readonly text: string;
  readonly error: string | null;
}

export interface StateReport {
  readonly current: unknown;
  readonly status: string;
  readonly progress: number | null;
  readonly candidates: readonly string[];
  readonly log: readonly LogEntry[];
}

/** The Prompt API global, where the page has it. */
const LanguageModelGlobalSchema = v.looseObject({ LanguageModel: v.looseObject({ availability: v.function() }) });

interface Handover {
  probe(): Promise<ProbeReport>;
  setup(opts: SetupOptions): Promise<StateReport>;
  call(prompt: string): Promise<CallReport>;
  /**
   * Resolves with the first of `upgrade`, a final `prep-error`, or the time limit.
   * An outcome that fired before the call is kept, and the call resolves with it at once.
   */
  waitForPrep(timeoutMs: number): Promise<string>;
  /**
   * Resolves with the end of the warm-up of the built-in model: the `upgrade` to
   * it, or a final `prep-error` for it. A kept outcome comes back at once, as
   * for `waitForPrep`. An `upgrade` to the built-in model does not settle
   * `waitForPrep`, which waits for a download.
   */
  waitForWarm(timeoutMs: number): Promise<string>;
  state(): StateReport;
  storage(): Promise<{ readonly usage: number; readonly quota: number } | null>;
}

declare global {
  interface Window {
    __handover?: Handover;
    /** Set by the HTML of the driver when the bundle fails to load. */
    __handoverError?: string;
  }
}

let t0 = performance.now();
const log: LogEntry[] = [];
let router: { model: LanguageModelV4; control: Control } | undefined;
let lastAttempts: { id: string; ok: boolean; error?: string }[] = [];
const prepWaiters: ((outcome: string) => void)[] = [];
/** The first `upgrade` or final `prep-error` since `setup`. A later `waitForPrep` resolves with it at once. */
let prepOutcome: string | undefined;

function now(): number {
  return Math.round(performance.now() - t0);
}

function record(kind: string, data: unknown): void {
  log.push({ t: now(), kind, data });
}

function message(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

function toJson(s: AvailabilitySnapshot): SnapshotJson {
  return {
    device: s.device,
    cachedModels: [...s.cachedModels],
    promptApi: s.promptApi,
    transformersJs: s.transformersJs,
  };
}

async function storageEstimate(): Promise<{ usage: number; quota: number } | null> {
  if (navigator.storage === undefined) return null;
  const e = await navigator.storage.estimate();
  return { usage: e.usage ?? 0, quota: e.quota ?? 0 };
}

function routerOrThrow(): { model: LanguageModelV4; control: Control } {
  if (router === undefined) throw new Error('call setup() first');
  return router;
}

const warmWaiters: ((outcome: string) => void)[] = [];
let warmOutcome: string | undefined;

function settleWarm(outcome: string): void {
  warmOutcome ??= outcome;
  const first = warmOutcome;
  for (const w of warmWaiters.splice(0)) w(first);
}

const BUILT_IN = /^prompt-api\//;

function settlePrep(outcome: string): void {
  prepOutcome ??= outcome;
  const first = prepOutcome;
  for (const w of prepWaiters.splice(0)) w(first);
}

window.__handover = {
  async probe() {
    const snapshot = await probeBrowser({ local });
    const nav: Navigator & { deviceMemory?: unknown; userAgentData?: { brands?: { brand: string }[] } } = navigator;
    const lm = v.safeParse(LanguageModelGlobalSchema, globalThis);
    return {
      snapshot: toJson(snapshot),
      deviceMemory: typeof nav.deviceMemory === 'number' ? nav.deviceMemory : null,
      brands: nav.userAgentData?.brands?.map((b) => b.brand) ?? null,
      userAgent: navigator.userAgent,
      languageModel: lm.success ? v.parse(v.string(), await lm.output.LanguageModel.availability()) : null,
      storage: await storageEstimate(),
    };
  },

  async setup(opts) {
    t0 = performance.now();
    prepOutcome = undefined;
    const probed = await probeBrowser({ local });
    const device =
      opts.memoryGB === undefined
        ? probed.device
        : // The gate reads the budget first, so derive it from `memoryGB` with the function the probe uses.
          {
            ...probed.device,
            memoryGB: opts.memoryGB,
            tabBudgetMB: classifyTabBudgetMB(navigator.userAgent, navigator.maxTouchPoints, opts.memoryGB),
          };
    const availability: AvailabilitySnapshot = {
      ...probed,
      device,
      ...(opts.promptApi === false && { promptApi: false }),
    };
    record('snapshot', toJson(availability));
    const made = createRouter(
      {
        providers: { [opts.provider]: { apiKey: opts.token, baseURL: opts.baseURL }, local },
        ...(opts.localPreference !== undefined && { localPreference: opts.localPreference }),
      },
      { availability },
    );
    router = made;
    const { control } = made;
    record('current', control.current.get());
    record('status', control.status.get());
    control.current.subscribe((c) => record('current', c));
    control.status.subscribe((s) => record('status', s));
    let lastTenth = -1;
    control.progress.subscribe((p) => {
      if (p === null) {
        record('progress', null);
        return;
      }
      const tenth = Math.floor(p * 10);
      if (tenth === lastTenth) return;
      lastTenth = tenth;
      record('progress', Math.round(p * 1000) / 1000);
    });
    control.on('upgrade', (e) => {
      record('upgrade', e);
      if (BUILT_IN.test(e.to)) settleWarm(`upgrade ${e.from} -> ${e.to}`);
      else settlePrep(`upgrade ${e.from} -> ${e.to}`);
    });
    control.on('attempt-start', (e) => record('attempt-start', e));
    control.on('attempt', (e) => {
      const entry = { id: e.id, ok: e.ok, ...(e.error !== undefined && { error: message(e.error) }) };
      lastAttempts.push(entry);
      record('attempt', entry);
    });
    control.on('attempt-aborted', (e) => record('attempt-aborted', { id: e.id, reason: message(e.reason) }));
    control.on('prep-deferred', (e) => record('prep-deferred', e));
    control.on('prep-slow', (e) => record('prep-slow', e));
    control.on('prep-error', (e) => {
      record('prep-error', { id: e.id, final: e.final, error: message(e.error.cause ?? e.error) });
      if (BUILT_IN.test(e.id)) settleWarm(`prep-error ${e.id}`);
      else if (e.final) settlePrep(`prep-error ${e.id}`);
    });
    control.on('call-stalled', (e) => record('call-stalled', e));
    control.on('call-slow', (e) => record('call-slow', e));
    control.on('capability-mismatch', (e) => record('capability-mismatch', e));
    return this.state();
  },

  async call(prompt) {
    const { model } = routerOrThrow();
    lastAttempts = [];
    const started = performance.now();
    let firstChunkMs: number | null = null;
    let text = '';
    let error: string | null = null;
    record('call-start', { prompt });
    const result = streamText({
      model,
      prompt,
      maxOutputTokens: 200,
      onError: ({ error: e }) => {
        error = message(e);
      },
    });
    for await (const chunk of result.textStream) {
      if (firstChunkMs === null) firstChunkMs = Math.round(performance.now() - started);
      text += chunk;
    }
    const totalMs = Math.round(performance.now() - started);
    const answeredBy = lastAttempts.find((a) => a.ok)?.id ?? null;
    record('call-end', { answeredBy, firstChunkMs, totalMs, error });
    return { answeredBy, attempts: [...lastAttempts], firstChunkMs, totalMs, text, error };
  },

  waitForPrep(timeoutMs) {
    if (prepOutcome !== undefined) return Promise.resolve(prepOutcome);
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve('timeout'), timeoutMs);
      prepWaiters.push((outcome) => {
        clearTimeout(timer);
        resolve(outcome);
      });
    });
  },

  waitForWarm(timeoutMs) {
    if (warmOutcome !== undefined) return Promise.resolve(warmOutcome);
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve('timeout'), timeoutMs);
      warmWaiters.push((outcome) => {
        clearTimeout(timer);
        resolve(outcome);
      });
    });
  },

  state() {
    const { control } = routerOrThrow();
    return {
      current: control.current.get(),
      status: control.status.get(),
      progress: control.progress.get(),
      candidates: control.candidates.get().map((c) => c.id),
      log: [...log],
    };
  },

  storage: storageEstimate,
};
