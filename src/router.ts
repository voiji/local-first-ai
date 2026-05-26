import type { LanguageModelV3, LanguageModelV3CallOptions, LanguageModelV3GenerateResult } from '@ai-sdk/provider';
import {
  type AvailabilitySnapshot,
  canLoad,
  fitsMemoryBudgetAtCtx,
  isAvailable,
  NO_AVAILABILITY,
} from './availability';
import { type AttemptRecord, classifyError, RouterError } from './errors';
import type { EventEmitter } from './events';
import type { Health } from './health';
import { inferCapabilities } from './pipeline/capability';
import { diagnoseEligibility, filterEligible, type PolicyConfig } from './pipeline/policy';
import { rankByTier } from './pipeline/ranking';
import type { QualityFn } from './quality';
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
  resolveModel(entry: RegistryEntry): LanguageModelV3;
  now(): number;
}

export function createRouter(deps: RouterDeps): LanguageModelV3 {
  return {
    specificationVersion: 'v3',
    provider: 'smart-llm',
    modelId: 'router',
    supportedUrls: {},
    doGenerate: (options) => runFailover(deps, options),
    doStream: (options) => streamWithFailover(deps, options),
  };
}

async function runFailover(
  deps: RouterDeps,
  options: LanguageModelV3CallOptions,
): Promise<LanguageModelV3GenerateResult> {
  const candidates = pickCandidates(deps, options);
  if (candidates.length === 0) {
    // Diagnostic: emit per-entry drop reasons so consumers can show
    // actionable feedback ("33k-char prompt requires long context;
    // none of your configured providers expose one") instead of an
    // opaque no-eligible-candidates throw. Emitted before the throw
    // so subscribers receive it synchronously.
    if (deps.events !== undefined && deps.config.pin === undefined) {
      const caps = inferCapabilities(options);
      const allEntries = [...deps.registry.byId.values()];
      const dropped = diagnoseEligibility(caps, deps.config, allEntries);
      if (dropped.size > 0) {
        deps.events.emitCapabilityMismatch({ caps, droppedReasons: dropped });
      }
    }
    throw new RouterError([], 'no-eligible-candidates');
  }

  const attempts: AttemptRecord[] = [];
  for (const entry of candidates) {
    const start = deps.now();
    try {
      const model = deps.resolveModel(entry);
      const result = await model.doGenerate(options);
      deps.events?.emitAttempt({ id: entry.id, ok: true });
      return result;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      const classification = classifyError(err);
      deps.health.mark(
        entry.id,
        classification.kind,
        deps.now(),
        classification.retryAfterMs !== undefined ? { retryAfterMs: classification.retryAfterMs } : undefined,
      );
      attempts.push({
        candidate: entry.id,
        error: err,
        classification,
        durationMs: deps.now() - start,
      });
      deps.events?.emitAttempt({ id: entry.id, ok: false, error: err });
    }
  }

  throw new RouterError(attempts, 'all-exhausted');
}

export function pickCandidates(deps: RouterDeps, options: LanguageModelV3CallOptions): readonly RegistryEntry[] {
  const { registry, health, config, now } = deps;
  const availability = deps.availability ?? NO_AVAILABILITY;

  if (config.pin !== undefined) {
    const pinned = registry.byId.get(config.pin);
    return pinned ? [pinned] : [];
  }

  const allEntries = [...registry.byId.values()];
  const caps = inferCapabilities(options);
  const eligible = filterEligible(caps, config, allEntries);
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
 * Rough token-count estimate for the call's prompt + expected output.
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
function estimateRequestedTokens(options: LanguageModelV3CallOptions): number {
  let inputChars = 0;
  for (const msg of options.prompt) {
    if (typeof msg.content === 'string') {
      inputChars += msg.content.length;
      continue;
    }
    for (const part of msg.content) {
      if (part.type === 'text') inputChars += part.text.length;
    }
  }
  const inputTokens = Math.ceil(inputChars / 4);
  const outputTokens = options.maxOutputTokens ?? 1024;
  return inputTokens + outputTokens;
}
