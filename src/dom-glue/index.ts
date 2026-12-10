/**
 * The single place where DOM globals get type-asserted into shape.
 * Every accessor returns a Result; consumers never cast.
 *
 * Adding a new DOM accessor: define a return type, do the narrowing
 * with `as` here (allowed only in this directory), and return Ok/Err.
 */
import { Result } from 'better-result';
import * as v from 'valibot';
import { AnyNumberSchema } from '../schemas';

const NonEmptyStringSchema = v.pipe(v.string(), v.minLength(1));

/**
 * The adapter limits the router reads. `maxBufferSize` is always read. The
 * rest are optional: a browser that does not implement a getter leaves it
 * absent, and the probe reads an absent or throwing limit as unknown.
 *
 * `features` is the adapter's `GPUSupportedFeatures`, a set-like object. It is
 * `unknown` here because the probe parses it: a browser that leaves it absent,
 * gives something with no `has`, or throws on the read is unknown and blocks
 * nothing.
 */
interface MinimalGPUAdapter {
  limits: {
    maxBufferSize: number;
    maxStorageBuffersPerShaderStage?: number;
    maxComputeWorkgroupStorageSize?: number;
    maxStorageBufferBindingSize?: number;
  };
  readonly features?: unknown;
}

interface MinimalGPU {
  requestAdapter(): Promise<MinimalGPUAdapter | null>;
}

export type { MinimalGPU, MinimalGPUAdapter };

export function getGPU(): Result<MinimalGPU, 'unsupported'> {
  if (typeof navigator === 'undefined') return Result.err('unsupported');
  const gpu = (navigator as Navigator & { gpu?: MinimalGPU }).gpu;
  return gpu ? Result.ok(gpu) : Result.err('unsupported');
}

export function getNavigatorMemoryGB(): Result<number, 'unavailable'> {
  if (typeof navigator === 'undefined') return Result.err('unavailable');
  const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  return v.is(AnyNumberSchema, mem) ? Result.ok(mem) : Result.err('unavailable');
}

export function getNavigatorUserAgent(): Result<string, 'unavailable'> {
  if (typeof navigator === 'undefined') return Result.err('unavailable');
  const ua = navigator.userAgent;
  return v.is(NonEmptyStringSchema, ua) ? Result.ok(ua) : Result.err('unavailable');
}

const UserAgentBrandsSchema = v.array(v.looseObject({ brand: v.string() }));

/**
 * The brand names of `navigator.userAgentData.brands`, in their order. Chromium
 * browsers have it in a secure context. Firefox and Safari do not. Each brand
 * names itself here (Google Chrome, Microsoft Edge, Opera, Brave), where the
 * user agent of most of them reads as Chrome. `'unavailable'`: no
 * `userAgentData`, or a `brands` that is no list of brands.
 */
export function getUserAgentBrands(): Result<readonly string[], 'unavailable'> {
  if (typeof navigator === 'undefined') return Result.err('unavailable');
  const data = (navigator as Navigator & { userAgentData?: { brands?: unknown } | null }).userAgentData;
  const parsed = v.safeParse(UserAgentBrandsSchema, data?.brands);
  return parsed.success ? Result.ok(parsed.output.map((b) => b.brand)) : Result.err('unavailable');
}

export function getNavigatorMaxTouchPoints(): Result<number, 'unavailable'> {
  if (typeof navigator === 'undefined') return Result.err('unavailable');
  const tp = navigator.maxTouchPoints;
  return v.is(AnyNumberSchema, tp) ? Result.ok(tp) : Result.err('unavailable');
}

export function getNavigatorConcurrency(): Result<number, 'unavailable'> {
  if (typeof navigator === 'undefined') return Result.err('unavailable');
  const n = navigator.hardwareConcurrency;
  return v.is(AnyNumberSchema, n) && n > 0 ? Result.ok(n) : Result.err('unavailable');
}

const BuiltInModelStateSchema = v.picklist(['available', 'downloadable', 'downloading', 'unavailable']);

/**
 * The states of `LanguageModel.availability()` in Chrome. Only `available`
 * means that a session opens with no download.
 */
export type BuiltInModelState = v.InferOutput<typeof BuiltInModelStateSchema>;

/**
 * The options of `LanguageModel.availability()` that the router passes.
 * Chrome answers per kind of input: text can be `available` while images are
 * still `downloadable`. `{}` asks about text.
 */
export interface BuiltInModelAvailabilityOptions {
  readonly temperature?: number;
  readonly topK?: number;
  readonly expectedInputs?: readonly { readonly type: 'image' | 'audio' }[];
}

/**
 * What Chrome says about the built-in model of the Prompt API. It calls the
 * static `availability()` of the `LanguageModel` global with `options`.
 * Chrome makes the global a class, so it is a function, not an object.
 *
 * `'unsupported'`: the page has no `LanguageModel` global with an
 * `availability()`. `'unknown'`: the call rejects, or its answer is no known
 * state.
 */
export async function getBuiltInModelState(
  options: BuiltInModelAvailabilityOptions = {},
): Promise<Result<BuiltInModelState, 'unsupported' | 'unknown'>> {
  if (typeof navigator === 'undefined') return Result.err('unsupported');
  const lm = (globalThis as { LanguageModel?: { availability?: unknown } | null }).LanguageModel;
  const availability = lm?.availability;
  if (!v.is(v.function(), availability)) return Result.err('unsupported');
  try {
    // Called on the global: a host method throws when it runs with no receiver.
    const parsed = v.safeParse(BuiltInModelStateSchema, await availability.call(lm, options));
    return parsed.success ? Result.ok(parsed.output) : Result.err('unknown');
  } catch {
    return Result.err('unknown');
  }
}

interface MinimalStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function getSessionStorage(): Result<MinimalStorage, 'unavailable'> {
  if (typeof globalThis === 'undefined') return Result.err('unavailable');
  const s = (globalThis as { sessionStorage?: MinimalStorage }).sessionStorage;
  return s ? Result.ok(s) : Result.err('unavailable');
}

interface MinimalLockManager {
  request<T>(name: string, callback: () => Promise<T>): Promise<T>;
}

export function getNavigatorLocks(): Result<MinimalLockManager, 'unavailable'> {
  if (typeof navigator === 'undefined') return Result.err('unavailable');
  const locks = (navigator as Navigator & { locks?: MinimalLockManager }).locks;
  return locks ? Result.ok(locks) : Result.err('unavailable');
}

interface MinimalBroadcastChannel {
  postMessage(message: unknown): void;
  addEventListener(type: 'message', listener: (e: { data: unknown }) => void): void;
  removeEventListener(type: 'message', listener: (e: { data: unknown }) => void): void;
  close(): void;
}

interface MinimalBroadcastChannelCtor {
  new (name: string): MinimalBroadcastChannel;
}

export function getBroadcastChannelCtor(): Result<MinimalBroadcastChannelCtor, 'unavailable'> {
  if (typeof globalThis === 'undefined') return Result.err('unavailable');
  const Ctor = (globalThis as { BroadcastChannel?: MinimalBroadcastChannelCtor }).BroadcastChannel;
  return Ctor ? Result.ok(Ctor) : Result.err('unavailable');
}

export type { MinimalBroadcastChannel, MinimalBroadcastChannelCtor, MinimalLockManager };

/**
 * Minimal shape of a `PromiseRejectionEvent`. Enough for local-first-ai's
 * prep loop to read `.reason` — we don't need `.promise` or DOM
 * event-target identity.
 */
export interface MinimalUnhandledRejectionEvent {
  readonly reason: unknown;
}

interface UnhandledRejectionTarget {
  addEventListener(type: 'unhandledrejection', listener: (e: MinimalUnhandledRejectionEvent) => void): void;
  removeEventListener(type: 'unhandledrejection', listener: (e: MinimalUnhandledRejectionEvent) => void): void;
}

/**
 * Attaches an `unhandledrejection` listener to `globalThis` (browser
 * window or Node's `process`-equivalent global). Returns a removal
 * function on success; `'unavailable'` on runtimes without the global
 * EventTarget surface (some Node versions, edge runtimes).
 *
 * Used by the prep loop, which asks its `ownsRejection` whether a
 * rejection is a load error of a local engine. Any other rejection
 * in the page changes nothing there. The listener does not call `event.preventDefault()` — the rejection
 * still surfaces to other handlers and the dev console.
 */
/**
 * Subset of `NetworkInformation` we read. Both fields are
 * widely supported in Chromium browsers; absent in Safari/Firefox
 * (those return Result.err('unavailable')).
 *
 *   `effectiveType` — 'slow-2g' | '2g' | '3g' | '4g'. Real-time
 *     estimate of round-trip time + downlink, normalized to
 *     legacy cellular tiers regardless of underlying link type.
 *   `saveData`      — user-toggled Data Saver flag. When true,
 *     consumer apps should defer non-essential downloads.
 */
export interface MinimalConnection {
  readonly effectiveType?: 'slow-2g' | '2g' | '3g' | '4g';
  readonly saveData?: boolean;
}

/**
 * `NetworkInformation` extends `EventTarget` and emits `'change'`
 * when the underlying connection metrics shift. We pluck only the
 * EventTarget surface; calls to `addEventListener` are delegated.
 */
interface ConnectionEventTarget {
  addEventListener(type: 'change', listener: (e: Event) => void): void;
  removeEventListener(type: 'change', listener: (e: Event) => void): void;
}

export function getNavigatorConnection(): Result<MinimalConnection, 'unavailable'> {
  if (typeof navigator === 'undefined') return Result.err('unavailable');
  const conn = (navigator as Navigator & { connection?: MinimalConnection }).connection;
  return conn ? Result.ok(conn) : Result.err('unavailable');
}

/**
 * Attach a listener for `navigator.connection`'s `'change'` event.
 * Used by the prep gate to react to mid-session network downgrades
 * (e.g. user toggles Data Saver while a download is in flight).
 *
 * Returns a removal function on success; `'unavailable'` on browsers
 * without `navigator.connection` (Safari, Firefox) or when the object
 * lacks the EventTarget surface.
 */
export function addConnectionChangeListener(handler: (ev: Event) => void): Result<() => void, 'unavailable'> {
  if (typeof navigator === 'undefined') return Result.err('unavailable');
  const conn = (navigator as Navigator & { connection?: MinimalConnection }).connection;
  if (!conn) return Result.err('unavailable');
  const target = conn as MinimalConnection & Partial<ConnectionEventTarget>;
  const add = target.addEventListener;
  const remove = target.removeEventListener;
  if (!v.is(v.function(), add) || !v.is(v.function(), remove)) return Result.err('unavailable');
  add.call(target, 'change', handler);
  return Result.ok(() => {
    remove.call(target, 'change', handler);
  });
}

export function addUnhandledRejectionListener(
  handler: (ev: MinimalUnhandledRejectionEvent) => void,
): Result<() => void, 'unavailable'> {
  if (typeof globalThis === 'undefined') return Result.err('unavailable');
  const target = globalThis as Partial<UnhandledRejectionTarget>;
  const add = target.addEventListener;
  const remove = target.removeEventListener;
  if (!v.is(v.function(), add) || !v.is(v.function(), remove)) return Result.err('unavailable');
  add.call(globalThis, 'unhandledrejection', handler);
  return Result.ok(() => {
    remove.call(globalThis, 'unhandledrejection', handler);
  });
}

/**
 * The globals that `getPageReportError` reads: `globalThis`, or the plain
 * object of a test. Each one is unknown until it is read through `v.is`.
 */
export interface ReportErrorScope {
  readonly document?: unknown;
  readonly reportError?: unknown;
  readonly Bun?: unknown;
  readonly Deno?: unknown;
  readonly process?: unknown;
}

/** A global of a server runtime, such as `Bun` or `Deno`: an object or a function. */
const RuntimeGlobalSchema = v.union([v.object({}), v.function()]);
/** The `process` of Node, and of Bun, which also sets `versions.node`. */
const NodeProcessSchema = v.object({ versions: v.object({ node: v.string() }) });

/**
 * The `reportError` of a browser page: it fires the `error` event of the page
 * and writes the error to the console, and the code that called it goes on.
 *
 * Bun 1.4 and Deno 2.1 also have a global `reportError`, but there it ends
 * the process with exit code 1, also with an `error` listener in Bun. Node 24
 * has none. So this returns `reportError` only where a `document` exists and
 * no server runtime is present. The signs of a server runtime are a global
 * `Bun`, a global `Deno` or a `process.versions.node`. A `document` stub on a
 * server (happy-dom, or a test setup) thus gets `'unavailable'`. A Web Worker
 * gets `'unavailable'` too: no run showed that a worker of each runtime
 * survives the call.
 *
 * `scope` is `globalThis`. A test gives a plain object, because Bun's own
 * `Bun` global cannot be removed.
 */
export function getPageReportError(
  scope: ReportErrorScope = globalThis,
): Result<(err: unknown) => void, 'unavailable'> {
  const report = scope.reportError;
  if (scope.document === undefined || !v.is(v.function(), report)) return Result.err('unavailable');
  const serverRuntime =
    v.is(RuntimeGlobalSchema, scope.Bun) ||
    v.is(RuntimeGlobalSchema, scope.Deno) ||
    v.is(NodeProcessSchema, scope.process);
  if (serverRuntime) return Result.err('unavailable');
  return Result.ok((err: unknown) => {
    report.call(scope, err);
  });
}
