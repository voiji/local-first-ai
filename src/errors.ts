import type { LanguageModelV4FinishReason, LanguageModelV4GenerateResult } from '@ai-sdk/provider';
import * as v from 'valibot';
import type { WebllmGpuBlock } from './probes/device';
import { AnyNumberSchema } from './schemas';

export type ErrorClass =
  | 'auth'
  | 'network'
  | 'rate-limit'
  | 'capability'
  | 'resource'
  | 'permission'
  | 'timeout'
  | 'other';

export interface ClassifiedError {
  readonly kind: ErrorClass;
  readonly cause: unknown;
  readonly status?: number;
  /**
   * Milliseconds-from-now suggested by the server's `Retry-After`
   * header. Populated when the header is present and parseable as
   * either integer-seconds or an HTTP-date. Past dates clamp to 0.
   * Routed to `health.mark`'s `retryAfterMs` so daily free-tier
   * quotas cool down for their full duration instead of the default.
   */
  readonly retryAfterMs?: number;
}

export interface AttemptRecord {
  candidate: string;
  error: unknown;
  classification: ClassifiedError;
  durationMs: number;
}

/**
 * The local models that the `minLocalQuality` floor held back for one failed
 * call: how many, and the floor that applied. The count holds only the models
 * that a lower floor would have put in the pool of the call: the models that
 * are available now, or, when the call fell back to models that can load, those
 * (`routerFailure`). So a model that is not cached does not count for a call
 * that the cloud failed.
 */
export interface FloorHold {
  readonly count: number;
  readonly minLocalQuality: number;
}

export class RouterError extends Error {
  /**
   * Why each candidate failed: one line per attempt, `<candidate>: <cause>`, in
   * the order tried. Empty when no candidate was attempted. `message` carries
   * the reason and the count, and the floor when it held a model back (see the
   * constructor). It names no candidate, so a caller that logs `message` alone
   * should log this too. The full errors are in `attempts`; the last one is `cause`.
   */
  public readonly detail: string;

  /**
   * `heldBack` is set when the `minLocalQuality` floor kept at least one local
   * model out of the call. The message then ends with that count and the floor,
   * after the reason and the attempt count, so a caller that logs `message`
   * alone learns which setting to change.
   */
  constructor(
    public attempts: AttemptRecord[],
    public reason: 'all-exhausted' | 'no-eligible-candidates',
    public readonly heldBack?: FloorHold,
    /**
     * Set when the GPU adapter is below a limit that WebLLM needs, or lacks a
     * feature that it needs, and the router holds WebLLM models. The message
     * then ends with the limit, the value that WebLLM needs and the value of
     * the adapter, or with the feature that the adapter lacks.
     */
    public readonly gpuBlock?: WebllmGpuBlock,
    /**
     * Set when a local engine of the router is held by a call that a stall
     * limit gave up on. The models of that engine are not offered until that
     * call ends. The message then ends with the model whose call stalled. After
     * a stall in the queue, that is the model that waited, not the one that ran.
     */
    public readonly stalled?: LocalCallStalledError,
  ) {
    const lastError = attempts.length > 0 ? attempts[attempts.length - 1]?.error : undefined;
    const floorNote =
      heldBack === undefined
        ? ''
        : `; ${heldBack.count} local ${heldBack.count === 1 ? 'model' : 'models'} held back by minLocalQuality ${heldBack.minLocalQuality}`;
    const gpuNote =
      gpuBlock === undefined
        ? ''
        : 'feature' in gpuBlock
          ? `; WebLLM models not offered because the GPU adapter lacks the ${gpuBlock.feature} feature that WebLLM needs`
          : `; WebLLM models not offered because the GPU adapter reports ${gpuBlock.limit} ${gpuBlock.actual}, below the ${gpuBlock.required} that WebLLM needs`;
    const stallNote =
      stalled === undefined
        ? ''
        : `; a call on local model '${stalled.model}' stalled and its engine is still held by a call that has not ended, so the models of that engine are not offered until it ends`;
    super(
      `local-first-ai: ${reason} (${attempts.length} attempts)${floorNote}${gpuNote}${stallNote}`,
      lastError !== undefined ? { cause: lastError } : undefined,
    );
    this.name = 'RouterError';
    this.detail = attempts
      .map((a) => `${a.candidate}: ${a.error instanceof Error ? a.error.message : String(a.error)}`)
      .join('\n');
  }
}

export class NoProvidersError extends Error {
  constructor() {
    super('local-first-ai: no providers configured or no candidates derivable');
    this.name = 'NoProvidersError';
  }
}

/**
 * A configuration value that the router refuses at construction. `path` is the
 * dotted path of the value, for example `minLocalQuality`, `quality.<id>` or an
 * unknown key, and `<root>` for a configuration that is no object. The options
 * of `createRouter()` and of `probeBrowser()`, and the overrides of `with()`, throw
 * it too.
 *
 * An error inside `providers` (a provider key, a provider object, the engines of
 * `local`) is its subclass `InvalidProviderConfigError`. So one `catch` with
 * `instanceof InvalidConfigError` takes both.
 */
export class InvalidConfigError extends Error {
  constructor(path: string, message: string) {
    super(`local-first-ai: invalid config at '${path}': ${message}`);
    this.name = 'InvalidConfigError';
  }
}

/**
 * A value inside `providers` that the router refuses at construction: a key that
 * names no provider, a provider value or object, a placeholder API key, or the
 * engines of `local`. `provider` is the path of the value, for example
 * `providers.anthropic.baseUrl`. It is an `InvalidConfigError`, with its own message.
 */
export class InvalidProviderConfigError extends InvalidConfigError {
  constructor(provider: string, message: string) {
    super(provider, message);
    this.message = `local-first-ai: invalid config for provider '${provider}': ${message}`;
    this.name = 'InvalidProviderConfigError';
  }
}

export class MissingPinnedModelError extends Error {
  constructor(public id: string) {
    super(`local-first-ai: pinned model '${id}' not served by any configured provider`);
    this.name = 'MissingPinnedModelError';
  }
}

export class EmptyCandidatePoolError extends Error {
  constructor(public reason: string) {
    super(`local-first-ai: candidate pool is empty after filtering — ${reason}`);
    this.name = 'EmptyCandidatePoolError';
  }
}

/**
 * A local engine that cannot serve again until the page reloads. The adapter of
 * that engine throws it for every call after the failure that broke the engine,
 * without asking the provider, so nothing is downloaded and failover moves to the
 * next candidate at once. `engine` is the adapter id. `cause` is the first failure.
 */
export class LocalEngineUnusableError extends Error {
  constructor(
    public readonly engine: string,
    cause: unknown,
  ) {
    super(`local-first-ai: local engine '${engine}' is unusable until the page reloads`, { cause });
    this.name = 'LocalEngineUnusableError';
  }
}

/**
 * A call to the built-in model while Chrome does not report it `available`
 * for the inputs of the call. The router does not offer the model then, but
 * some calls still reach it: a call pinned to `prompt-api/text`, a call of a
 * router whose snapshot was built by hand with `promptApi: true`, the first
 * call after the model went away, and a call with an image or audio that
 * Chrome cannot take yet. Without this refusal, such a call waits in
 * `LanguageModel.create()` for a download of about 4 GB.
 *
 * `state` is what `LanguageModel.availability()` reported, or `unsupported`
 * and `unknown` when it reported nothing the adapter reads (see
 * `getBuiltInModelState`). It is a `LocalEngineUnusableError`, so
 * `isLocalRefusal` holds, the router marks no health for it, and failover
 * moves to the next candidate at once. For a call with text only, the engine
 * then answers `canLoadEntry` with `false` until Chrome reports the model
 * `available` again. Unlike its parent, a reload is not what clears it: the
 * router asks Chrome again before each call while the model is away.
 */
export class BuiltInModelNotReadyError extends LocalEngineUnusableError {
  constructor(public readonly state: string) {
    super('prompt-api', undefined);
    this.message = `local-first-ai: Chrome reports the built-in model '${state}', not 'available', so the call does not wait for it`;
    this.name = 'BuiltInModelNotReadyError';
  }
}

/**
 * A local engine that cannot serve because the import of its package failed.
 * The engine packages are optional peers, and an adapter imports its package
 * at the moment the engine is first needed. The usual reason is that the
 * package is not installed. `cause` is what the import rejected with, and it
 * tells that case from a package that is installed and threw while it loaded.
 *
 * The import is tried once for the page. The adapter throws this same error
 * for every call until the engine reads as not available, which is from the
 * first refused call on. `engine` is the adapter id. `packageName` is the
 * package whose import failed.
 *
 * It is a `LocalEngineUnusableError`, so `isLocalRefusal` holds and the router
 * marks no health for it. Unlike its parent, a reload does not clear it.
 */
export class LocalEnginePackageError extends LocalEngineUnusableError {
  constructor(
    engine: string,
    public readonly packageName: string,
    cause: unknown,
  ) {
    super(engine, cause);
    this.message = `local-first-ai: local engine '${engine}' cannot run, because the import of its package '${packageName}' failed. Install '${packageName}' to use this engine`;
    this.name = 'LocalEnginePackageError';
  }
}

/**
 * The peer range of `@mlc-ai/web-llm` that this library names in its
 * `package.json`. A test compares the two, so they cannot drift apart.
 */
export const WEBLLM_RUNTIME_RANGE = '^0.2.89';

/**
 * A WebLLM model whose library needs a function that the installed WebLLM
 * runtime does not have. The load fails with `Cannot find global function
 * runtime.<name>`. The usual reason is an `@mlc-ai/web-llm` below the peer
 * range, or two copies of it in one application: the list of models comes from
 * one copy and the runtime from the other. Every WebLLM model of the page then
 * fails the same way, so the adapter refuses the engine for the page.
 *
 * `missing` is the function that the runtime lacks. `modelLibrary` is the
 * library that the model record names, when the adapter knows it. It is a
 * `LocalEngineUnusableError`, so `isLocalRefusal` holds and the router marks
 * no health for it. A reload does not clear it.
 */
export class LocalEngineRuntimeError extends LocalEngineUnusableError {
  constructor(
    engine: string,
    public readonly missing: string,
    public readonly modelLibrary: string | undefined,
    cause: unknown,
  ) {
    super(engine, cause);
    const library = modelLibrary === undefined ? 'the model library' : `the model library ${modelLibrary}`;
    this.message = `local-first-ai: local engine '${engine}' cannot run its models, because the installed @mlc-ai/web-llm runtime has no ${missing}, which ${library} needs. Install @mlc-ai/web-llm ${WEBLLM_RUNTIME_RANGE}, and make sure that the application has one copy of it`;
    this.name = 'LocalEngineRuntimeError';
  }
}

/**
 * A model that cannot load because the Worker of its engine is held by another
 * model. A caller can give one Worker per local engine (`localWorkers`), and one
 * Worker runs ONE model: a second model on it broke the first (a call that never
 * ended on WebLLM, the other model's text on transformers.js). So the first model
 * whose load starts on a Worker holds it until the page reloads, and every other
 * model of that engine rejects with this error at once, without a load or a
 * download, so failover moves to the next candidate. `engine` is the adapter id,
 * `heldBy` is the id of the model that holds the Worker, `model` is the id of the
 * model that was refused.
 *
 * The hold is for the page, not for one Worker. On a page with two routers, a
 * router with no Worker, or with a second Worker for the same engine, gets this
 * error too for every model but the holder. The availability check is asked with
 * no Worker, so it answers for the page, and an attempt follows the same rule.
 */
export class LocalWorkerHeldError extends Error {
  constructor(
    public readonly engine: string,
    public readonly heldBy: string,
    public readonly model: string,
  ) {
    super(
      `local-first-ai: the '${engine}' Worker is held by model '${heldBy}' until the page reloads, so '${model}' cannot load on it`,
    );
    this.name = 'LocalWorkerHeldError';
  }
}

/** Where a local call was when its stall limit fired. See `LocalCallStalledError`. */
export type LocalCallPhase = 'queue' | 'load' | 'first-token' | 'generation';

const PHASE_TEXT: Readonly<Record<LocalCallPhase, string>> = {
  queue: 'while the call waited for its turn on the engine',
  load: 'during the load of the model',
  'first-token': 'before the first token',
  generation: 'between two tokens',
};

/**
 * A local call that the router gave up on for another model, because its engine
 * gave no sign of life for the stall limit (`localStallMs`). A sign of life is the grant of the
 * turn on the engine, a progress report of the load, the end of the load, or a
 * token. `model` is the id of the model of the call. `phase` says where the
 * call was. `silentMs` is the time since the last sign of life.
 *
 * The router cannot stop a local engine. It stops waiting. The call that it
 * left keeps its turn on the engine until it ends, and until then every model
 * of that engine reads as not available. A call that arrives in that time and
 * that another candidate can serve is refused at once with a
 * `LocalEngineHeldError`. A call that no other candidate can serve waits in
 * the queue. When the call that was left ends, its answer is dropped and the
 * models read as available again.
 *
 * The router gives up only when another model can serve the call and nothing
 * of the attempt reached the caller. The stall is then a failed attempt, the
 * router marks health with the kind `timeout`, and the next candidate answers.
 * In every other case the call keeps waiting and only the `call-stalled` event
 * fires, so no call fails with this error alone.
 *
 * Its name is not `AbortError`, and the router tests its own limit before the
 * abort rule (`isAbort`), so a stall is never read as an abort of the caller.
 */
export class LocalCallStalledError extends Error {
  constructor(
    public readonly model: string,
    public readonly phase: LocalCallPhase,
    public readonly silentMs: number,
  ) {
    super(
      `local-first-ai: local model '${model}' gave no sign of life for ${Math.round(silentMs / 1000)} s ${PHASE_TEXT[phase]}. The engine cannot be stopped, so its models are unavailable until the abandoned call ends`,
    );
    this.name = 'LocalCallStalledError';
  }
}

/**
 * A call that arrived at a local engine while a call that stalled still holds
 * it, and that another candidate can serve. The call is refused at once and
 * never reaches the engine. `stall` is the stall that holds the engine, and
 * `model`, `phase` and `silentMs` are those of that stall.
 *
 * It is a refusal (`isLocalRefusal`): the model of this call did not run, so
 * the router marks no health for it. A call that no other candidate can serve
 * is not refused. It waits in the queue of the engine and reports
 * `call-stalled`.
 */
export class LocalEngineHeldError extends LocalCallStalledError {
  constructor(public readonly stall: LocalCallStalledError) {
    super(stall.model, stall.phase, stall.silentMs);
    this.name = 'LocalEngineHeldError';
  }
}

/**
 * A `doGenerate` attempt on a local model that the router gave up on, because
 * the model wrote fewer tokens per second than the floor
 * (`minLocalTokensPerSecond`) and a later candidate was able to serve the
 * call. Nothing had reached the caller. `tokensPerSecond` is the estimated
 * speed, `floor` is the floor that applied.
 *
 * The model is not broken, so the router marks no health for it. It marks the
 * model slow, which ranks it after every model that is not slow.
 */
export class LocalCallSlowError extends Error {
  constructor(
    public readonly model: string,
    public readonly tokensPerSecond: number,
    public readonly floor: number,
  ) {
    super(
      `local-first-ai: local model '${model}' wrote ${tokensPerSecond} tokens per second, below the floor of ${floor}, so the call moved to the next candidate`,
    );
    this.name = 'LocalCallSlowError';
  }
}

/**
 * A local model that the router did not try, because the models that the page
 * loaded since the call began leave too little memory for it. The candidates of
 * a call pass the memory gate when the call begins (`pickCandidates`). An
 * earlier candidate of the same call can load a model and then fail. So the
 * router asks the gate again before each candidate after the first, and refuses
 * one that no longer fits. Nothing was loaded and nothing was downloaded.
 * `model` is the id of the model, `peakMemoryMB` its catalog peak memory.
 *
 * It is a refusal (`isLocalRefusal`): the model is not broken, so the router
 * marks no health for it.
 */
export class LocalMemoryBudgetError extends Error {
  constructor(
    public readonly model: string,
    public readonly peakMemoryMB: number | undefined,
  ) {
    super(
      `local-first-ai: local model '${model}' was not tried, because the models that the page loaded during this call leave too little memory for it`,
    );
    this.name = 'LocalMemoryBudgetError';
  }
}

/**
 * The one rule for "this failure is a refusal". These errors say that a
 * model cannot run in this page now. They do not say that the model is broken. A
 * page reload frees the Worker and the engine, and health is stored in
 * `sessionStorage`, which survives a reload. So the router records the attempt
 * and marks no health for a refusal, on `doGenerate` and on `doStream`. The
 * adapter that threw the error, or the memory gate for `LocalMemoryBudgetError`,
 * answers `canLoadEntry` with `false` from then on, which is what keeps the model
 * out of the next call.
 */
export function isLocalRefusal(err: unknown): boolean {
  return (
    err instanceof LocalWorkerHeldError ||
    err instanceof LocalEngineUnusableError ||
    err instanceof LocalEngineHeldError ||
    err instanceof LocalMemoryBudgetError
  );
}

/**
 * Reads response headers off a thrown error without type casts. Lookup
 * order matches `httpStatus`: `.responseHeaders` (ai-sdk APICallError)
 * → `.response.headers` (axios-shaped). Returns a case-insensitive
 * `get(name)` view; the underlying carrier is always a plain
 * `Record<string,string>` in the two shapes we support.
 */
function responseHeaders(err: Error): { get(name: string): string | undefined } | undefined {
  if (v.is(AiSdkHeadersCarrierSchema, err)) return caseInsensitive(err.responseHeaders);
  if (v.is(NestedHeadersCarrierSchema, err)) return caseInsensitive(err.response.headers);
  return undefined;
}

/**
 * Any non-null, non-function object: the acceptance set of
 * `x !== null && typeof x === 'object'`. Header values are read off the
 * original object (`v.is` narrows, it does not copy), so non-string
 * values are skipped at lookup time rather than rejected here.
 */
const HeaderBagSchema = v.looseObject({});
type HeaderBag = v.InferInput<typeof HeaderBagSchema>;
const AiSdkHeadersCarrierSchema = v.looseObject({ responseHeaders: HeaderBagSchema });
const NestedHeadersCarrierSchema = v.looseObject({ response: v.looseObject({ headers: HeaderBagSchema }) });

function caseInsensitive(headers: HeaderBag): { get(name: string): string | undefined } {
  return {
    get(name) {
      const target = name.toLowerCase();
      for (const [key, value] of Object.entries(headers)) {
        if (key.toLowerCase() === target && v.is(v.string(), value)) return value;
      }
      return undefined;
    },
  };
}

/**
 * Parses an HTTP `Retry-After` header value. Spec allows two shapes:
 *   - delta-seconds integer ("120" → 120000 ms)
 *   - HTTP-date ("Wed, 21 Oct 2025 07:28:00 GMT" → ms until that date,
 *     clamped to 0 when in the past)
 * Returns undefined for missing or unparseable values.
 */
function parseRetryAfter(raw: string | undefined, now: number): number | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (trimmed === '') return undefined;
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  const parsed = Date.parse(trimmed);
  if (Number.isNaN(parsed)) return undefined;
  return Math.max(0, parsed - now);
}

/**
 * Extracts a numeric HTTP status from a thrown error without type casts.
 * Lookup order: `.status` (generic SDKs) → `.statusCode` (ai-sdk
 * APICallError) → `.response.status` (axios-shaped).
 */
function httpStatus(err: Error): number | undefined {
  if (v.is(DirectStatusCarrierSchema, err)) return err.status;
  if (v.is(AiSdkStatusCarrierSchema, err)) return err.statusCode;
  if (v.is(NestedStatusCarrierSchema, err)) return err.response.status;
  return undefined;
}

const DirectStatusCarrierSchema = v.looseObject({ status: AnyNumberSchema });
const AiSdkStatusCarrierSchema = v.looseObject({ statusCode: AnyNumberSchema });
const NestedStatusCarrierSchema = v.looseObject({ response: v.looseObject({ status: AnyNumberSchema }) });

/**
 * The one rule for "what counts as an abort". An error from a candidate is an
 * abort when either holds:
 *   1. the caller's own `abortSignal` is aborted, whatever the error is (this
 *      covers `AbortSignal.timeout(...)` and any abort reason), or
 *   2. the error is named `AbortError`, whether a `DOMException` or a plain Error.
 * Anything else is a candidate failure, including a `DOMException` named
 * `TimeoutError` while the caller's signal is not aborted (the provider's own
 * timeout: mark health, fail over). The caller asked to stop, which is not a
 * candidate failure, so an abort propagates the original error, marks no
 * health and tries no further candidate.
 *
 * `err instanceof Error` covers `DOMException` in browsers, Node 22+ and Bun:
 * in all of them `DOMException` inherits from `Error`, so no separate check is used.
 */
export function isAbort(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted === true) return true;
  return err instanceof Error && err.name === 'AbortError';
}

/**
 * The one rule for "this finish reason is a failure". A finish reason of `error` or
 * `interrupted` says the candidate did not complete its answer. `interrupted` means
 * the provider stream ended without a completion signal. Every other reason is a
 * normal finish.
 *
 * Both paths use this rule. `doStream` applies it to a `finish` part that arrives
 * before any output chunk. `doGenerate` applies it to every result. In both, nothing
 * has reached the caller yet, so the candidate is a failed attempt.
 */
export function isFailedFinish(reason: LanguageModelV4FinishReason): boolean {
  return reason.unified === 'error' || reason.unified === 'interrupted';
}

/**
 * The attempt error for a failed finish. It carries the finish reason. On the
 * non-streaming path it also carries the dropped `result`, so a caller that has no
 * other candidate (a pinned model, for example) can still read a partial answer and
 * its usage from `RouterError.attempts`.
 */
export class FailedFinishError extends Error {
  constructor(
    message: string,
    public readonly finishReason: LanguageModelV4FinishReason,
    public readonly result?: LanguageModelV4GenerateResult,
  ) {
    super(message);
    this.name = 'FailedFinishError';
  }
}

/**
 * Builds the attempt error for a failed finish. The message names the unified
 * reason and the raw reason. `where` says which path saw the finish: a stream fails
 * this way only before any output, and the message says so.
 */
export function failedFinishError(
  where: 'stream' | 'generation',
  reason: LanguageModelV4FinishReason,
  result?: LanguageModelV4GenerateResult,
): FailedFinishError {
  const raw = reason.raw === undefined ? 'none' : `'${reason.raw}'`;
  const head = `${where} finished with reason '${reason.unified}' (raw: ${raw})`;
  return new FailedFinishError(where === 'stream' ? `${head} before any output` : head, reason, result);
}

/**
 * Maps a thrown provider error to a ClassifiedError. Total function: any
 * input — including non-Errors — returns a value rather than throwing.
 *
 * Heuristic precedence:
 *   1. AbortError (by name, see `isAbort`) → 'other' (caller-driven cancellation)
 *   2. Status code (.status, .statusCode, .response.status) → 'auth'/'rate-limit'/'network'
 *   3. Message substring → 'timeout'/'rate-limit'/'auth'
 *   4. Fallback → 'other'
 */
export function classifyError(err: unknown): ClassifiedError {
  if (isAbort(err)) {
    return { kind: 'other', cause: err };
  }
  if (!(err instanceof Error)) {
    return { kind: 'other', cause: err };
  }
  if (err instanceof LocalCallStalledError) return { kind: 'timeout', cause: err };

  const status = httpStatus(err);
  const msg = err.message.toLowerCase();
  const headers = responseHeaders(err);
  const retryAfterMs = parseRetryAfter(headers?.get('retry-after'), Date.now());

  // Status-driven paths set `status` on the returned shape because the
  // classification *was driven by* that status. Message-driven paths omit
  // `status` even when one is present — a 200-OK with message 'timeout'
  // shouldn't carry a misleading `status: 200` next to `kind: 'timeout'`.
  if (status === 401 || status === 403) return { kind: 'auth', cause: err, status };
  if (status === 429) return withRetry({ kind: 'rate-limit', cause: err, status }, retryAfterMs);
  if (status !== undefined && status >= 500) return withRetry({ kind: 'network', cause: err, status }, retryAfterMs);
  if (msg.includes('timeout') || msg.includes('timed out')) return { kind: 'timeout', cause: err };
  if (msg.includes('rate limit') || msg.includes('quota'))
    return withRetry({ kind: 'rate-limit', cause: err }, retryAfterMs);
  if (msg.includes('unauthorized') || msg.includes('forbidden')) return { kind: 'auth', cause: err };
  return { kind: 'other', cause: err };
}

function withRetry(base: ClassifiedError, retryAfterMs: number | undefined): ClassifiedError {
  if (retryAfterMs === undefined) return base;
  return { ...base, retryAfterMs };
}
