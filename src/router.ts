import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4GenerateResult } from '@ai-sdk/provider';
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
  RouterError,
} from './errors';
import type { EventEmitter } from './events';
import type { Health } from './health';
import { countPromptTextChars, inferCapabilities, type RequiredCapabilities } from './pipeline/capability';
import { diagnoseEligibility, filterEligible, localFloorOf, type PolicyConfig, type ScoreFn } from './pipeline/policy';
import { rankByTier } from './pipeline/ranking';
import { type QualityFn, resolveScore } from './quality';
import type { Registry, RegistryEntry } from './registry';
import { streamWithFailover } from './streaming';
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
}

export interface RouterDeps {
  readonly registry: Registry;
  readonly health: Health;
  readonly config: RouterConfig;
  /** Local-engine availability snapshot. Defaults to NO_AVAILABILITY (no GPU, no cache). */
  readonly availability?: AvailabilitySnapshot;
  /** Event emitter for `'attempt'` events. Optional; tests omit. */
  readonly events?: EventEmitter;
  resolveModel(entry: RegistryEntry): LanguageModelV4;
  now(): number;
}

export function createRouter(deps: RouterDeps): LanguageModelV4 {
  return {
    specificationVersion: 'v4',
    provider: 'ai-router',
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
  const candidates = pickCandidates(deps, options);
  const attempts: AttemptRecord[] = [];
  for (const entry of candidates) {
    const start = deps.now();
    try {
      const model = deps.resolveModel(entry);
      const result = await model.doGenerate(options);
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
      if (isAbort(err, options.abortSignal)) throw err;
      attempts.push(failedAttempt(deps, entry, err, start));
      deps.events?.emitAttempt({ id: entry.id, ok: false, error: err });
    }
  }

  throw routerFailure(deps, options, attempts);
}

/**
 * The record of one failed attempt, for `doGenerate` and `doStream` alike, with
 * the health mark that goes with it. A refusal (`isLocalRefusal`) is recorded
 * and marks nothing: the model is not broken, it cannot run in this page.
 */
export function failedAttempt(deps: RouterDeps, entry: RegistryEntry, err: unknown, start: number): AttemptRecord {
  const classification = classifyError(err);
  if (!isLocalRefusal(err)) {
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
 *   it holds a `localFloor` reason.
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
): RouterError {
  const tried = attempts.length > 0;
  const reason = tried ? 'all-exhausted' : 'no-eligible-candidates';
  if (deps.config.pin !== undefined) return new RouterError(attempts, reason);

  const caps = inferCapabilities(options);
  const allEntries = [...deps.registry.byId.values()];
  const availability = deps.availability ?? NO_AVAILABILITY;
  const dropped = diagnoseEligibility(caps, deps.config, allEntries, callScore(deps.config, caps, availability));
  const heldBack = [...dropped.values()].filter((why) => why === 'localFloor').length;
  const worthSaying = tried ? heldBack > 0 : dropped.size > 0;
  if (worthSaying) deps.events?.emitCapabilityMismatch({ caps, droppedReasons: dropped });
  const floor = heldBack === 0 ? undefined : { count: heldBack, minLocalQuality: localFloorOf(deps.config) };
  // The GPU adapter is a cause only when the router holds a WebLLM model that it did not offer for that reason.
  // A WebLLM model that policy dropped for this call was never a candidate, so the adapter did not cost it.
  const adapterCostOne = allEntries.some((e) => e.provider === 'webllm' && !dropped.has(e.id));
  const gpuBlock = adapterCostOne ? availability.device.webllmGpuBlocked : undefined;
  if (floor === undefined && gpuBlock === undefined) return new RouterError(attempts, reason);
  return new RouterError(attempts, reason, floor, gpuBlock);
}

export function pickCandidates(deps: RouterDeps, options: LanguageModelV4CallOptions): readonly RegistryEntry[] {
  const { registry, health, config, now } = deps;
  const availability = deps.availability ?? NO_AVAILABILITY;

  if (config.pin !== undefined) {
    const pinned = registry.byId.get(config.pin);
    return pinned ? [pinned] : [];
  }

  const allEntries = [...registry.byId.values()];
  const caps = inferCapabilities(options);
  const eligible = filterEligible(caps, config, allEntries, callScore(config, caps, availability));
  const ranked = rankByTier(
    eligible,
    availability,
    caps,
    config.quality,
    config.localPreference,
    config.costPreference,
  );
  const t = now();
  const ctxTokens = estimateRequestedTokens(options);
  const healthyAndFits = (e: RegistryEntry): boolean =>
    health.isHealthy(e.id, t) && fitsMemoryBudgetAtCtx(e, availability, ctxTokens);
  const currentlyAvailable = ranked.filter((e) => healthyAndFits(e) && isAvailable(e, availability));
  if (currentlyAvailable.length > 0) return currentlyAvailable;
  // Loadable fallback: nothing is immediately servable (no cached
  // webllm, no transformers-js / prompt-api flags, no cloud match).
  // Fall through to entries that CAN be loaded — MLC fetches + caches
  // on its first doGenerate, paying the download cost once. Without
  // this fallback, a fresh-profile user with only `local: true`
  // configured sees RouterError no-eligible-candidates on their very
  // first call (control.current would have happily reported the
  // uncached webllm as "ready" via the canLoad fallback in
  // buildControl — chicken-and-egg).
  return ranked.filter((e) => healthyAndFits(e) && canLoad(e, availability));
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
  const inputTokens = Math.ceil(countPromptTextChars(options.prompt) / 4);
  const outputTokens = options.maxOutputTokens ?? 1024;
  return inputTokens + outputTokens;
}
