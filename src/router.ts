import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4GenerateResult } from '@ai-sdk/provider';
import { engineCallsOf } from './adapters/serial-model';
import type { LocalEngines } from './adapters/types';
import {
  type AvailabilitySnapshot,
  canLoad,
  fitsMemoryBudgetAtCtx,
  isAvailable,
  NO_AVAILABILITY,
} from './availability';
import {
  type AttemptRecord,
  classifyError,
  failedFinishError,
  isAbort,
  isFailedFinish,
  isLocalRefusal,
  LocalCallSlowError,
  LocalMemoryBudgetError,
  RouterError,
} from './errors';
import type { EventEmitter } from './events';
import type { Health, SlowMarks } from './health';
import { countPromptTextChars, inferCapabilities, type RequiredCapabilities } from './pipeline/capability';
import { CHARS_PER_TOKEN } from './pipeline/constants';
import { diagnoseEligibility, filterEligible, localFloorOf, type PolicyConfig, type ScoreFn } from './pipeline/policy';
import { rankByTier, slowLast } from './pipeline/ranking';
import { type QualityFn, resolveScore } from './quality';
import type { Registry, RegistryEntry } from './registry';
import { generateOnProvider, generateOnStream, heldEngineOf, streamWithFailover } from './streaming';
import type { ModelId } from './types/branded';

export interface RouterConfig extends PolicyConfig {
  readonly pin?: ModelId;
  /**
   * Consumer-supplied within-tier score override. Pre-normalized in
   * resolveConfig to a single function form; ranking calls it per
   * eligible entry per call. Errors propagate as call failures.
   */
  readonly quality?: QualityFn;
  /**
   * Latency-vs-quality knob for local-tier ranking. Omitted/`'latency'`
   * = current behavior (built-in wins over cached). `'quality'` collapses
   * tier 0 + tier 1 and lets entry.quality decide.
   */
  readonly localPreference?: 'latency' | 'quality';
  /**
   * Within-tier cost preference. `'free'` sorts free-tier candidates
   * above paid within the same tier (free-tier hopping across cloud
   * providers). Omitted/`'quality'` = quality-first (default).
   */
  readonly costPreference?: 'quality' | 'free';
  /**
   * The stall limit of a call on a local engine, in milliseconds. Omitted =
   * `DEFAULT_LOCAL_STALL_MS`. `0` = no limit.
   */
  readonly localStallMs?: number;
  /**
   * The speed floor of a local model, in tokens per second. Omitted =
   * `DEFAULT_MIN_LOCAL_TOKENS_PER_SECOND`. `0` = no floor.
   */
  readonly minLocalTokensPerSecond?: number;
}

/**
 * The time a local engine can give no sign of life before the router reports
 * a stall (`call-stalled`), and moves on if another model can serve. A preparation reports `prep-slow` after the same time unless
 * `prep.budgetMs` says otherwise. The longest silence measured on a healthy
 * engine is 16 seconds (`docs/lanes/call-time-limit.md`).
 */
export const DEFAULT_LOCAL_STALL_MS = 60_000;

/** The default speed floor of a local model, in tokens per second. */
export const DEFAULT_MIN_LOCAL_TOKENS_PER_SECOND = 1;

/**
 * The speed of a local model is measured over this time, from its first token.
 * An answer that ends sooner is not measured, so a short answer trips nothing.
 */
export const LOCAL_SPEED_WINDOW_MS = 10_000;

/**
 * The speed that is read after a call (`speedAfterCall`) includes the time
 * that the engine reads the prompt. The provider passes on no decode rate of
 * the engine. So an answer with fewer output tokens than this is not measured:
 * its time is mostly prompt reading, and an uncertain result marks nothing.
 */
export const LOCAL_SPEED_MIN_TOKENS = 64;

/**
 * A call that waits in the queue behind a generation that shows no token is
 * not silent while that generation is younger than this many stall limits. After that the
 * queued call follows the stall rule like any other.
 */
export const OPAQUE_QUEUE_STALL_LIMITS = 5;

/**
 * The rule of the token estimate for the speed of a local model on its stream.
 * The engines report no token count during a stream, and the size of a stream
 * part differs per engine. So the router counts text: each Han, Hiragana,
 * Katakana or Hangul character is one token, and every four other characters
 * are one token. Chinese, Japanese and Korean text has about one token per
 * character, and four characters per token is the rule of thumb for the rest
 * (`estimateRequestedTokens`). This constant is the four.
 */
export const LOCAL_CHARS_PER_TOKEN = 4;

const ONE_TOKEN_CHARACTER = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/** The estimated token count of generated text. The rule is at `LOCAL_CHARS_PER_TOKEN`. */
export function estimateTokens(text: string): number {
  let whole = 0;
  let others = 0;
  for (const character of text) {
    if (ONE_TOKEN_CHARACTER.test(character)) whole++;
    else others += character.length;
  }
  return whole + others / LOCAL_CHARS_PER_TOKEN;
}

export interface RouterDeps {
  readonly registry: Registry;
  readonly health: Health;
  /**
   * The slow marks of the local models. The speed floor writes them, and
   * ranking reads them. Optional; with none, no mark is kept and no model
   * ranks as slow.
   */
  readonly slow?: SlowMarks;
  readonly config: RouterConfig;
  /** Local-engine availability snapshot. Defaults to NO_AVAILABILITY (no GPU, no cache). */
  readonly availability?: AvailabilitySnapshot;
  /** The local engines of this router: the gates ask them about their entries. */
  readonly local: LocalEngines;
  /** Event emitter for `'attempt'` events. Optional; tests omit. */
  readonly events?: EventEmitter;
  resolveModel(entry: RegistryEntry): LanguageModelV4;
  now(): number;
  /**
   * Run `run` once after `ms` milliseconds. Returns the function that cancels
   * it. The stall limit and the speed floor use it, with `now` as their clock.
   * Default: `setTimeout`. A test passes a timer that it moves by hand.
   */
  setTimer?(run: () => void, ms: number): () => void;
  /**
   * Whether a model can serve at this moment, apart from its health. Default:
   * the adapters of the page (`isAvailable` or `canLoad`), which is what
   * `pickCandidates` asks. A test passes the answer of its own adapter.
   */
  canServe?(entry: RegistryEntry, availability: AvailabilitySnapshot): boolean;
  /**
   * Whether a model serves now but is cold: a built-in model whose warm-up
   * has not ended, well or not. `pickCandidates` puts it after every other model
   * that serves now, so a cloud model answers while it warms up. Default:
   * no model is cold.
   */
  cold?(entry: RegistryEntry): boolean;
}

export function createRoutingModel(deps: RouterDeps): LanguageModelV4 {
  return {
    specificationVersion: 'v4',
    provider: 'local-first-ai',
    modelId: 'router',
    supportedUrls: {},
    doGenerate: (options) => runFailover(deps, options),
    doStream: (options) => streamWithFailover(deps, options),
  };
}

async function runFailover(
  deps: RouterDeps,
  options: LanguageModelV4CallOptions,
): Promise<LanguageModelV4GenerateResult> {
  const pool = pickPool(deps, options);
  const { candidates } = pool;
  const attempts: AttemptRecord[] = [];
  for (const [index, entry] of candidates.entries()) {
    const start = deps.now();
    deps.events?.emit('attempt-start', { id: entry.id });
    const refused = memoryRefusal(deps, entry, index, options);
    if (refused !== undefined) {
      attempts.push(refused);
      deps.events?.emitAttempt({ id: entry.id, ok: false, error: refused.error });
      continue;
    }
    let onStream: Awaited<ReturnType<typeof generateOnStream>> | undefined;
    try {
      const model = deps.resolveModel(entry);
      // A model of a local engine that says `generateOn: 'stream'`
      // (transformers.js) runs on the stream of the engine, so that each token
      // is visible to the stall limit and the speed floor. WebLLM says
      // `'provider'`: its stream gives a poorer result.
      const engine = engineCallsOf(model);
      // A slow attempt is left only if a later candidate serves at that moment.
      const canMoveOn = (after: 'slow' | 'stall'): boolean => laterServes(deps, candidates, index, after);
      // A call with tools stays on the provider's `doGenerate` (`generateOnProvider`),
      // and so does every call on an engine whose stream gives a poorer result.
      const hasTools = (options.tools?.length ?? 0) > 0;
      if (engine !== undefined && !hasTools && engine.generateOn === 'stream') {
        onStream = await generateOnStream(deps, entry, model, options, canMoveOn);
        if (onStream.kind === 'generated') {
          deps.events?.emitAttempt({ id: entry.id, ok: true });
          return onStream.result;
        }
        // The catch below is the one path for an abort, as for the plain call.
        if (onStream.kind === 'aborted') throw onStream.error;
        attempts.push(onStream.attempt);
        deps.events?.emitAttempt({ id: entry.id, ok: false, error: onStream.attempt.error });
        continue;
      }
      const result =
        engine === undefined
          ? await model.doGenerate(options)
          : await generateOnProvider(deps, entry, model, engine, options, canMoveOn);
      if (isFailedFinish(result.finishReason)) {
        // A failed finish is a failed attempt, by the same rule as a stream that
        // finishes before any output (`isFailedFinish`). Nothing reached the caller,
        // so the result is not returned, even when it carries content. The attempt
        // error keeps it (`FailedFinishError.result`). The throw sends it
        // through the catch below, the one path for every failure. The caller's abort
        // wins there: with the signal aborted, the signal's reason is what propagates.
        const signal = options.abortSignal;
        throw signal?.aborted === true ? signal.reason : failedFinishError('generation', result.finishReason, result);
      }
      deps.events?.emitAttempt({ id: entry.id, ok: true });
      return result;
    } catch (err) {
      if (onStream?.kind === 'aborted' || isAbort(err, options.abortSignal)) {
        deps.events?.emit('attempt-aborted', { id: entry.id, reason: err });
        throw err;
      }
      attempts.push(failedAttempt(deps, entry, err, start));
      deps.events?.emitAttempt({ id: entry.id, ok: false, error: err });
    }
  }

  throw routerFailure(deps, options, attempts, pool);
}

/**
 * The memory gate, asked again before each candidate of a call after the
 * first. `pickCandidates` gates every candidate when the call begins, before
 * any load. A candidate can then load a model and fail, and the model stays in
 * the page. So a later candidate that no longer fits the budget that the loaded
 * models leave (`fitsMemoryBudgetAtCtx`, read from the live record) is refused
 * with `LocalMemoryBudgetError`. It is not built or loaded, and the refusal is
 * a failed attempt of the call that marks no health (`failedAttempt`). Returns
 * that attempt, or `undefined` when the candidate may be tried. `entry` is the
 * candidate at `index` in the list of the call.
 *
 * The first candidate is not asked again: the gate passed it a moment ago,
 * and a pinned call (one candidate, no gate) stays ungated. `doGenerate` and
 * `doStream` both call this.
 */
export function memoryRefusal(
  deps: RouterDeps,
  entry: RegistryEntry,
  index: number,
  options: LanguageModelV4CallOptions,
): AttemptRecord | undefined {
  if (index === 0) return undefined;
  const availability = deps.availability ?? NO_AVAILABILITY;
  if (fitsMemoryBudgetAtCtx(entry, availability, estimateRequestedTokens(options))) return undefined;
  return failedAttempt(deps, entry, new LocalMemoryBudgetError(entry.id, entry.peakMemoryMB), deps.now());
}

/**
 * True if a candidate after `index` serves at this moment: it is in no health
 * cooldown, and its adapter says that it is available or can load now. For
 * example, while a Worker of an engine is held, the adapter says no for every
 * tenant key that is not the holder (`owners.blocks`). The candidates of a call
 * were healthy when the call began, and one of them can fail for another call
 * in the meantime. The router leaves a slow
 * or a stalled attempt only for a candidate that serves.
 *
 * `after: 'stall'` leaves out the candidates of the same provider. A local
 * provider has one engine, and the call that the router leaves keeps that
 * engine. So a model of the same engine cannot serve after a stall.
 */
export function laterServes(
  deps: RouterDeps,
  candidates: readonly RegistryEntry[],
  index: number,
  after: 'slow' | 'stall',
): boolean {
  const now = deps.now();
  const availability = deps.availability ?? NO_AVAILABILITY;
  const canServe =
    deps.canServe ??
    ((e: RegistryEntry) => isAvailable(e, availability, deps.local) || canLoad(e, availability, deps.local));
  const provider = candidates[index]?.provider;
  return candidates
    .slice(index + 1)
    .some(
      (e) =>
        deps.health.isHealthy(e.id, now) && canServe(e, availability) && (after === 'slow' || e.provider !== provider),
    );
}

/**
 * The record of one failed attempt, for `doGenerate` and `doStream` alike, with
 * the health mark that goes with it. A refusal (`isLocalRefusal`) is recorded
 * and marks nothing: the model is not broken, it cannot run in this page. A slow
 * attempt (`LocalCallSlowError`) marks no health either: the model works, and
 * the slow mark is what ranks it last.
 */
export function failedAttempt(deps: RouterDeps, entry: RegistryEntry, err: unknown, start: number): AttemptRecord {
  const classification = classifyError(err);
  if (!isLocalRefusal(err) && !(err instanceof LocalCallSlowError)) {
    deps.health.mark(
      entry.id,
      classification.kind,
      deps.now(),
      classification.retryAfterMs !== undefined ? { retryAfterMs: classification.retryAfterMs } : undefined,
    );
  }
  return { candidate: entry.id, error: err, classification, durationMs: deps.now() - start };
}

/**
 * The error a call fails with, for `doGenerate` and `doStream` alike. It
 * emits the `'capability-mismatch'` diagnosis first, so a subscriber has it
 * before the caller sees the error.
 *
 * Two cases:
 *
 * - No attempt: the pool was empty. The diagnosis carries every drop
 *   reason, so the consumer can show feedback ("33k-char prompt requires
 *   long context, and none of your configured providers expose one") in
 *   place of an opaque `no-eligible-candidates`.
 * - Every candidate was tried and failed. Policy is not why the call
 *   failed, with one exception: the `minLocalQuality` floor held back a
 *   local model that could have answered. The diagnosis is emitted only if
 *   the floor held back such a model.
 *
 * A model that the floor held back could have answered only if a lower floor
 * puts it in the pool that the call used (`pool`). That pool holds the models
 * that are available now, or, when no model is, the models that can load
 * (`CandidatePool.from`). So a model that is not cached is no cause of a call
 * that the cloud failed.
 *
 * In both cases the error itself names the GPU limit when the adapter is
 * below what WebLLM needs and the router holds a WebLLM model that policy
 * did not drop for this call (`RouterError.gpuBlock`). It names the floor when the floor held back at
 * least one local model (`RouterError.heldBack`). That does not depend on
 * `events`: a caller with no subscriber still reads it in the message.
 *
 * A pinned call has one candidate and no policy filter, so it has no
 * diagnosis. Nothing is emitted when policy dropped no entry: an empty pool
 * is then a matter of health or of the device.
 */
export function routerFailure(
  deps: RouterDeps,
  options: LanguageModelV4CallOptions,
  attempts: AttemptRecord[],
  pool: CandidatePool,
): RouterError {
  const tried = attempts.length > 0;
  const reason = tried ? 'all-exhausted' : 'no-eligible-candidates';
  const stalled = heldEngineOf(deps);
  if (deps.config.pin !== undefined) return new RouterError(attempts, reason, undefined, undefined, stalled);

  const caps = inferCapabilities(options);
  const allEntries = [...deps.registry.byId.values()];
  const availability = deps.availability ?? NO_AVAILABILITY;
  const dropped = diagnoseEligibility(caps, deps.config, allEntries, callScore(deps.config, caps, availability));
  // The floor is a cause only for a model that a lower floor would have put in the pool of this call.
  const couldAnswer = pool.from === 'loadable' ? canLoad : isAvailable;
  const heldBack = allEntries.filter(
    (e) => dropped.get(e.id) === 'localFloor' && couldAnswer(e, availability, deps.local),
  ).length;
  const worthSaying = tried ? heldBack > 0 : dropped.size > 0;
  if (worthSaying) deps.events?.emitCapabilityMismatch({ caps, droppedReasons: dropped });
  const floor = heldBack === 0 ? undefined : { count: heldBack, minLocalQuality: localFloorOf(deps.config) };
  // The GPU adapter is a cause only when the router holds a WebLLM model that it did not offer for that reason.
  // A WebLLM model that policy dropped for this call was never a candidate, so the adapter did not cost it.
  const adapterCostOne = allEntries.some((e) => e.provider === 'webllm' && !dropped.has(e.id));
  const gpuBlock = adapterCostOne ? availability.device.webllmGpuBlocked : undefined;
  return new RouterError(attempts, reason, floor, gpuBlock, stalled);
}

/**
 * The candidates of one call, in the order tried, and the pool they came from:
 * `'available'` for the models that serve now, `'loadable'` for the fallback to
 * models that can load, taken when no model serves now. A pinned call is
 * `'available'`.
 */
export interface CandidatePool {
  readonly candidates: readonly RegistryEntry[];
  readonly from: 'available' | 'loadable';
}

export function pickCandidates(deps: RouterDeps, options: LanguageModelV4CallOptions): readonly RegistryEntry[] {
  return pickPool(deps, options).candidates;
}

export function pickPool(deps: RouterDeps, options: LanguageModelV4CallOptions): CandidatePool {
  const { registry, health, config, now } = deps;
  const availability = deps.availability ?? NO_AVAILABILITY;

  if (config.pin !== undefined) {
    const pinned = registry.byId.get(config.pin);
    return { candidates: pinned ? [pinned] : [], from: 'available' };
  }

  const allEntries = [...registry.byId.values()];
  const caps = inferCapabilities(options);
  const eligible = filterEligible(caps, config, allEntries, callScore(config, caps, availability));
  const ranked = slowLast(
    rankByTier(eligible, availability, caps, config.quality, config.localPreference, config.costPreference),
    (e) => deps.slow?.speedOf(e.id) !== undefined,
  );
  const t = now();
  const promptTokens = estimatePromptTokens(options);
  const ctxTokens = estimateRequestedTokens(options);
  const healthyAndFits = (e: RegistryEntry): boolean =>
    health.isHealthy(e.id, t) &&
    fitsContextWindow(e, promptTokens) &&
    fitsMemoryBudgetAtCtx(e, availability, ctxTokens);
  const currentlyAvailable = ranked.filter((e) => healthyAndFits(e) && isAvailable(e, availability, deps.local));
  // A cold model serves, but its first answer waits for its warm-up. It goes
  // last, and stays a candidate: when nothing else answers, it does.
  if (currentlyAvailable.length > 0) {
    return { candidates: slowLast(currentlyAvailable, (e) => deps.cold?.(e) === true), from: 'available' };
  }
  // Loadable fallback: nothing is immediately servable (no cached
  // webllm, no transformers-js / prompt-api engine, no cloud match).
  // Fall through to entries that CAN be loaded — MLC fetches + caches
  // on its first doGenerate, paying the download cost once. Without
  // this fallback, a fresh-profile user with only `local: [webllm]`
  // configured sees RouterError no-eligible-candidates on their very
  // first call (control.current would have happily reported the
  // uncached webllm as "ready" via the canLoad fallback in
  // buildControl — chicken-and-egg).
  return {
    candidates: ranked.filter((e) => healthyAndFits(e) && canLoad(e, availability, deps.local)),
    from: 'loadable',
  };
}

/**
 * The score of an entry for one call, as ranking resolves it: the caller's
 * `quality` override for these capabilities, or the catalog quality. The
 * `minLocalQuality` floor compares this score.
 */
function callScore(config: RouterConfig, caps: RequiredCapabilities, availability: AvailabilitySnapshot): ScoreFn {
  return (entry) => resolveScore(entry, { required: caps, availability }, config.quality);
}

/**
 * Rough token-count estimate for the call's prompt + expected output.
 * The prompt's characters come from `countPromptTextChars`, the same
 * count that decides `longContext`.
 * Used by the context-aware memory gate to scale per-entry
 * peakMemoryMB for requests larger than the 4096-token baseline.
 * Heuristic — 4 chars/token is the GPT-tokenizer rule of thumb;
 * exact tokenization isn't needed since the gate has ~30% slack on
 * the formula side. Output budget defaults to 1024 when unspecified.
 *
 * Known imprecision: char-to-token ratios vary by language. English
 * and code average ~4 chars/token. Chinese / Japanese / Korean
 * average ~1-2 chars/token under most BPE tokenizers, so this
 * heuristic UNDERESTIMATES actual tokens by 2-4×. Per-call memory
 * gate is correspondingly loose for non-Latin-script users — a long
 * Chinese prompt may pass the gate then OOM at runtime where the
 * gate said it'd fit. Acceptable today because the catalog formula
 * itself has 30% slack + 200 MB base buffer; revisit if real-world
 * reports surface. Replacing with a proper tokenizer would import
 * the gpt-tokenizer (or similar) at routing time — heavyweight for
 * a gate.
 */
function estimateRequestedTokens(options: LanguageModelV4CallOptions): number {
  const outputTokens = options.maxOutputTokens ?? 1024;
  return estimatePromptTokens(options) + outputTokens;
}

/**
 * The estimated token count of the call's prompt alone: its characters
 * (`countPromptTextChars`) over `CHARS_PER_TOKEN`, rounded up. The memory
 * gate adds the output budget to it (`estimateRequestedTokens`). The window
 * check reads it alone (`fitsContextWindow`).
 */
function estimatePromptTokens(options: LanguageModelV4CallOptions): number {
  return Math.ceil(countPromptTextChars(options.prompt) / CHARS_PER_TOKEN);
}

/**
 * Whether the prompt of a call fits the context window that a local row
 * states (`capabilities.contextWindow`). A local engine cannot take a prompt
 * above its window: the Prompt API refuses it, and a WebLLM engine has no room
 * left to answer. So a call with such a prompt skips the row, as it skips a
 * row that does not fit the memory budget.
 *
 * It compares the prompt alone, not the prompt and the output budget: a long
 * answer is cut at the window, and the row can still answer.
 *
 * A cloud row is not checked here: its window is large, and the provider
 * refuses a prompt above it with an error of its own, which is a failed
 * attempt. The `longContext` rule of policy covers the cloud rows.
 *
 * The estimate counts four characters per token. Chinese, Japanese and Korean
 * text has about one token per character, so for such a prompt the check is
 * loose, as the memory gate is (`estimateRequestedTokens`).
 */
function fitsContextWindow(entry: RegistryEntry, promptTokens: number): boolean {
  return !entry.local || promptTokens <= entry.capabilities.contextWindow;
}
