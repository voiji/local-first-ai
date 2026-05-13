import type { AvailabilitySnapshot } from '../availability';
import type { RegistryEntry } from '../registry';

export function rank(entries: readonly RegistryEntry[]): readonly RegistryEntry[] {
  return [...entries].sort((a, b) => b.quality - a.quality);
}

/**
 * Tier-aware ranking. Within each tier, quality desc (stable on ties).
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
 * Updates to DESIGN.md§122 (which originally documented three tiers)
 * folded the prompt-api distinction in once Slice 6 wired the engine,
 * and split cached-local on hardware acceleration after the Android
 * Kiwi WASM-only hang surfaced (transformers-js outranking cloud
 * despite being orders of magnitude slower in practice).
 */
export function rankByTier(
  entries: readonly RegistryEntry[],
  availability: AvailabilitySnapshot,
): readonly RegistryEntry[] {
  return [...entries].sort((a, b) => {
    const ta = tierOf(a, availability);
    const tb = tierOf(b, availability);
    if (ta !== tb) return ta - tb;
    return b.quality - a.quality;
  });
}

function tierOf(entry: RegistryEntry, availability: AvailabilitySnapshot): 0 | 1 | 2 | 3 | 4 {
  if (entry.builtIn) return availability.promptApi === true ? 0 : 4;
  if (!entry.local) return 2;
  if (!availability.cachedModels.has(entry.id)) return 4;
  // Entries that degrade severely without hardware acceleration (e.g.
  // transformers-js on single-thread WASM) demote below cloud on no-GPU
  // devices. Provider-agnostic — any future engine with a CPU fallback
  // sets `slowOnCpu` on its catalog entries to opt in.
  if (entry.slowOnCpu === true && !availability.device.hasGPU) return 3;
  return 1;
}
