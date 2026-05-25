import { ADAPTERS } from '../adapters';
import type { ModelId, ProviderName } from '../types/branded';

/**
 * Provenance of the `quality` field on a catalog entry. Public API:
 * consumers may read `entry.qualitySource` inside a custom `quality`
 * function to react to the provenance (e.g. distrust editorial entries
 * and supply their own number).
 *
 *   'aa'         — Artificial Analysis Intelligence Index (cross-provider,
 *                  refreshed via scripts/refresh-benchmarks.ts). Most cloud
 *                  and ≥1B open-weight entries land here.
 *   'hf-blend'   — Composite derived from HuggingFace Open LLM Leaderboard v2
 *                  per-benchmark scores. Used for OSS models when AA
 *                  doesn't cover them.
 *   'editorial'  — Hand-curated literal in include.json. Reserved for
 *                  provider-hosting facts (the rare case where a maintainer
 *                  knows something the benchmarks don't); should be a
 *                  vanishingly small share of the registry.
 *   'unknown'    — Reserved for future use. Auto-curation no longer
 *                  emits this — refresh-local-catalogs gates strictly
 *                  on benchmark coverage, so every catalog entry has
 *                  a real quality + source. Kept in the type for
 *                  forward compatibility (hand-curated forks may need
 *                  to model "callable via `pin`, not ranked").
 *
 * Stability: adding a new value is a minor-version change; renaming or
 * removing an existing value is major. See DESIGN.md§Public-API stability.
 */
export type QualitySource = 'aa' | 'hf-blend' | 'editorial' | 'unknown';

export interface RegistryEntry {
  /** Canonical id, format `provider/model-id`. Branded — mint via modelIdOrThrow(). */
  id: ModelId;
  /** Provider name (matches Config.providers key). */
  provider: ProviderName;
  /** True for in-process/local engines (webllm). */
  local: boolean;
  /** Quality score in [0, 1]; sourced per `qualitySource`. */
  quality: number;
  /** Provenance of the `quality` field — see {@link QualitySource}. */
  qualitySource: QualitySource;
  /** Capability bits. */
  capabilities: {
    tools: boolean;
    vision: boolean;
    audio: boolean;
    json: boolean;
    contextWindow: number;
  };
  /**
   * Provenance of capability fields (tools, vision, contextWindow).
   *   'provider'   — native /models endpoint supplied every value.
   *   'openrouter' — at least one value fell back to OpenRouter's
   *                  aggregated listing because the native endpoint
   *                  didn't expose it (e.g. Anthropic's /v1/models
   *                  returns id-only).
   * Local catalog entries default to 'provider' (no aggregator covers
   * browser-local engines).
   */
  capabilitySource: 'provider' | 'openrouter';
  /** Pricing tier; affects costCeiling: 'standard' filtering. */
  costTier: 'free' | 'low' | 'medium' | 'high';
  /** Frontier-class models excluded by costCeiling: 'standard'. */
  frontier: boolean;
  /** Approximate first-token latency ms; informs progressive enhancement. */
  typicalFirstTokenMs: number;
  /** Model download size in MB (relevant for local; null for cloud). */
  sizeMB: number | null;
  /** GPU VRAM required in MB (relevant for local; null for cloud). */
  vramMB: number | null;
  /**
   * Peak browser-process memory required to load + run this model in MB.
   * Distinct from `vramMB` — this is RAM (Uint8Array allocations, ONNX
   * runtime heap, decode buffers), not GPU memory. ONNX runtime web
   * typically needs ~2-3× the on-disk model size during init; webllm's
   * MLC runtime is more memory-efficient. Optional: when undefined, no
   * memory gate applies (e.g. small models that don't OOM anywhere).
   * Baseline assumes the routing-time effective context window
   * (4096 tokens); context-aware gating extends it per call.
   */
  peakMemoryMB?: number;
  /**
   * Provenance of `peakMemoryMB`. `'extrapolated'` — derived from an
   * architecture formula at refresh time (the auto-curation default).
   * `'measured'` — taken from a real device run. Consumers writing
   * custom `quality` functions can read this to discount entries
   * whose memory budget is a heuristic rather than a measurement.
   */
  peakMemoryConfidence?: 'measured' | 'extrapolated';
  /**
   * KV-cache bytes per token. Set on entries whose upstream exposes
   * architecture fields (transformers-js: from each repo's
   * config.json). Routing-time peakMemoryMB assumes a 4096-token
   * baseline; for larger requested contexts the gate adds
   * `kvBytesPerCtxToken × (tokens − 4096)` bytes. Absent entries
   * (e.g. webllm whose MLC catalog lacks arch fields) keep the
   * baseline gate.
   */
  kvBytesPerCtxToken?: number;
  /**
   * `true` when the engine is shipped by the browser itself (Chrome's
   * Built-in AI / Gemini Nano via Prompt API, Apple Intelligence APIs
   * if/when they expose a browser surface). Built-in engines route at
   * tier 0 — strictly faster than spinning up a webllm WebGPU process,
   * even with a cached model.
   */
  builtIn: boolean;
  /**
   * `true` when running this entry without WebGPU degrades severely
   * (e.g. single-threaded WASM at ~1–4 tok/s on mobile CPU). Used by
   * `rankByTier` to demote the entry below cloud on no-GPU devices —
   * the model is still functional but UX-unfit as the preferred path.
   * Adapter-agnostic: any engine with a CPU fallback can opt in.
   */
  slowOnCpu?: boolean;
}

export interface Registry {
  byId: ReadonlyMap<ModelId, RegistryEntry>;
  byProvider: ReadonlyMap<ProviderName, readonly RegistryEntry[]>;
}

export function buildRegistry(enabledProviders: readonly string[]): Registry {
  const byId = new Map<ModelId, RegistryEntry>();
  const byProvider = new Map<ProviderName, RegistryEntry[]>();

  for (const adapter of ADAPTERS) {
    if (!enabledProviders.includes(adapter.id)) continue;
    for (const entry of adapter.catalog) {
      byId.set(entry.id, entry);
      const existing = byProvider.get(entry.provider) ?? [];
      existing.push(entry);
      byProvider.set(entry.provider, existing);
    }
  }

  return { byId, byProvider };
}
