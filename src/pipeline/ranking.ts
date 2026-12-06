import type { AvailabilitySnapshot } from '../availability';
import { type QualityFn, type RankContext, resolveScore } from '../quality';
import type { RegistryEntry } from '../registry';
import type { RequiredCapabilities } from './capability';

export function rank(entries: readonly RegistryEntry[]): readonly RegistryEntry[] {
  return [...entries].sort((a, b) => b.quality - a.quality);
}

/**
 * Tier-aware ranking. Within each tier, score desc (stable on ties).
 *
 * Stable on ties is a contract, not an accident: entries of equal rank keep
 * their input order. The input comes from the registry, which lists the
 * providers in the order the caller's configuration names them. So when two
 * providers hold entries on the same step, the provider named first wins.
 *
 *   tier 0 — built-in (browser-shipped engine, zero startup cost):
 *            prompt-api when the browser supports it. Chrome owns the
 *            engine; no per-page WebGPU process, no VRAM overhead, no
 *            download. Strictly faster than spinning up webllm even when
 *            a webllm model is already cached.
 *   tier 1 — cached local with hardware acceleration: a model already
 *            downloaded into IndexedDB AND the device can run it on
 *            WebGPU. Fast inference, no network.
 *   tier 2 — cloud: an HTTP call to a hosted provider.
 *   tier 3 — cached local without hardware acceleration: a transformers-js
 *            model already downloaded but the device has no WebGPU, so
 *            inference falls back to single-threaded WASM. Functional
 *            but mobile-CPU-class slow (often 1–4 tok/s) — worse UX
 *            than a cloud round-trip on the same network. Stays above
 *            uncached so it serves as last-resort offline fallback.
 *   tier 4 — uncached local: a webllm/transformers-js entry whose model
 *            isn't yet downloaded. Won't be reached unless every higher
 *            tier is exhausted; mostly used by the prep state machine to
 *            pick the upgrade target.
 *
 * Tier ordering is **structural** and not consumer-overridable. Within
 * a tier, score is **editorial** — defaults come from `entry.quality`,
 * but a consumer-supplied `quality` function (carried in `ctx` when
 * provided) replaces per-entry scores. Returning `null` from the
 * function falls back to the entry's default. The function-form errors
 * propagate to the caller — they fail the call rather than being
 * silently swallowed.
 *
 * The `slowOnCpu` demotion (tier 3) exists because transformers-js
 * on single-thread WASM averages ~1–4 tok/s on mobile CPUs — UX-unfit
 * vs a cloud round-trip on the same network. Adapter-agnostic; any
 * future engine with a CPU fallback opts in via `slowOnCpu: true` in
 * its catalog entries.
 */
export function rankByTier(
  entries: readonly RegistryEntry[],
  availability: AvailabilitySnapshot,
  required?: RequiredCapabilities,
  quality?: QualityFn,
  localPreference?: 'latency' | 'quality',
  costPreference?: 'quality' | 'free',
): readonly RegistryEntry[] {
  const effective = effectivePreference(entries, availability, localPreference);
  const ctx: RankContext | null = required ? { required, availability } : null;
  const freeFirst = costPreference === 'free';
  return [...entries].sort((a, b) => {
    const ta = tierOf(a, availability, effective);
    const tb = tierOf(b, availability, effective);
    if (ta !== tb) return ta - tb;
    if (freeFirst) {
      // Within-tier cost band: 0 = free, 1 = paid. Sorts the free band
      // above paid. Tier ordering above is structural and unchanged —
      // a cached local (tier 1) still beats free cloud (tier 2).
      const ca = a.costTier === 'free' ? 0 : 1;
      const cb = b.costTier === 'free' ? 0 : 1;
      if (ca !== cb) return ca - cb;
    }
    return resolveScore(b, ctx, quality) - resolveScore(a, ctx, quality);
  });
}

/**
 * `ranked`, with every model that is marked slow after every model that is
 * not. The order inside each of the two groups stays. So a slow model still
 * serves when no other model can, and among slow models the ranking decides.
 *
 * It runs after `rankByTier` and wins over the tiers on purpose: a model that
 * was measured below the speed floor on this device is behind a cloud model,
 * whatever its tier says.
 */
export function slowLast(
  ranked: readonly RegistryEntry[],
  isSlow: (entry: RegistryEntry) => boolean,
): readonly RegistryEntry[] {
  return [...ranked.filter((e) => !isSlow(e)), ...ranked.filter(isSlow)];
}

/**
 * What `target` is to the other model of `ranked`, the pair in the order of
 * `rankByTier`. `'upgrade'`: `target` ranks first by tier and quality, and no
 * slow mark puts it behind. `'move'`: `target` ranks first only because the
 * other model is marked slow. `'stay'`: `target` does not rank first.
 *
 * `control.current` goes to the target for `'upgrade'` and for `'move'`. Who
 * asks decides the event:
 *
 * - A new slow mark or a health change asks (`refresh` in `src/index.ts`).
 *   Only `'upgrade'` fires the `upgrade` event there. A `'move'` is the way
 *   off a slow model, and `call-slow` already reported the slow mark.
 * - A preparation that ended asks (`wirePrepareIntoControl`). The `upgrade`
 *   event fires there for `'upgrade'` and for `'move'`: a local model is ready
 *   now, which is what the event says.
 */
export function moveOf(
  ranked: readonly RegistryEntry[],
  target: RegistryEntry,
  isSlow: (entry: RegistryEntry) => boolean,
): 'upgrade' | 'move' | 'stay' {
  if (slowLast(ranked, isSlow)[0]?.id !== target.id) return 'stay';
  return ranked[0]?.id === target.id ? 'upgrade' : 'move';
}

/**
 * Resolve `localPreference` against the actual ranking inputs:
 *
 *   - Explicit `'latency'` or `'quality'` is honored verbatim.
 *   - Omitted → auto. Picks `'quality'` when a cached non-builtin local
 *     entry outranks any reachable built-in by raw quality. Falls back
 *     to `'latency'` otherwise (no cached local that earns it, no built-in
 *     available, etc.).
 *
 * The "auto" branch addresses the documented heuristic gap: tier 0 wins
 * over tier 1 at N=1, but consumers who already paid the download cost
 * for a higher-quality webllm shouldn't see the router silently route
 * via prompt-api. The static default ('latency') was hostile to the
 * sunk-cost case; auto fixes it without growing the API surface.
 */
function effectivePreference(
  entries: readonly RegistryEntry[],
  availability: AvailabilitySnapshot,
  explicit: 'latency' | 'quality' | undefined,
): 'latency' | 'quality' {
  if (explicit !== undefined) return explicit;
  let maxBuiltInQuality = -1;
  let cachedBeatsBuiltIn = false;
  for (const e of entries) {
    if (e.builtIn && availability.promptApi === true && e.quality > maxBuiltInQuality) {
      maxBuiltInQuality = e.quality;
    }
  }
  if (maxBuiltInQuality < 0) return 'latency'; // no built-in available; tier collapse meaningless
  for (const e of entries) {
    if (e.local && !e.builtIn && availability.cachedModels.has(e.id) && e.quality > maxBuiltInQuality) {
      cachedBeatsBuiltIn = true;
      break;
    }
  }
  return cachedBeatsBuiltIn ? 'quality' : 'latency';
}

function tierOf(
  entry: RegistryEntry,
  availability: AvailabilitySnapshot,
  localPreference: 'latency' | 'quality',
): 0 | 1 | 2 | 3 | 4 {
  // `localPreference: 'quality'` collapses tier 0 + tier 1 so quality
  // decides which local engine wins. Built-in stays available
  // (returned as tier 1) and cached webllm stays tier 1 — they only
  // diverge from this branch when the consumer hasn't asked for the
  // quality flip.
  const tier0 = localPreference === 'quality' ? 1 : 0;
  if (entry.builtIn) return availability.promptApi === true ? tier0 : 4;
  if (!entry.local) return 2;
  if (!availability.cachedModels.has(entry.id)) return 4;
  // Entries that degrade severely without hardware acceleration (e.g.
  // transformers-js on single-thread WASM) demote below cloud on no-GPU
  // devices. Provider-agnostic — any future engine with a CPU fallback
  // sets `slowOnCpu` on its catalog entries to opt in.
  if (entry.slowOnCpu === true && !availability.device.hasGPU) return 3;
  return 1;
}
