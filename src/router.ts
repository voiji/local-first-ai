import type { LanguageModelV3, LanguageModelV3CallOptions, LanguageModelV3GenerateResult } from '@ai-sdk/provider';
import { type AvailabilitySnapshot, isAvailable, NO_AVAILABILITY } from './availability';
import { type AttemptRecord, classifyError, RouterError } from './errors';
import type { EventEmitter } from './events';
import type { Health } from './health';
import { inferCapabilities } from './pipeline/capability';
import { filterEligible, type PolicyConfig } from './pipeline/policy';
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
      deps.health.mark(entry.id, classification.kind, deps.now());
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
  const ranked = rankByTier(eligible, availability, caps, config.quality);
  const t = now();
  return ranked.filter((e) => health.isHealthy(e.id, t) && isAvailable(e, availability));
}
