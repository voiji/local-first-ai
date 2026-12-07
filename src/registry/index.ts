import { ADAPTERS } from '../adapters';
import { isLocalEngineId, LOCAL_CATALOGS } from '../adapters/local-catalogs';
import type { ModelId, ProviderName } from '../types/branded';

/**
 * Where the `quality` number of a catalog entry comes from. Public API: a
 * custom `quality` function can read `entry.qualitySource` and react to it
 * (for example, replace every estimated number with its own).
 *
 *   'published'  The number follows a published score. `qualityRef` names it.
 *   'estimated'  No published score backs the number. `qualityRef` says
 *                where it comes from.
 *   'tier'       The number is the value of the entry's step (best 0.9,
 *                standard 0.7, cheap 0.5), not a benchmark score.
 *
 * The catalogs are kept by hand. No script writes them.
 *
 * Stability: adding a new value is a minor-version change; renaming or
 * removing an existing value is major. See DESIGN.md§Public-API stability.
 */
export type QualitySource = 'published' | 'estimated' | 'tier';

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
  /**
   * The evidence behind `quality`, in a few words: the score and its source
   * for a `published` entry, the reasoning for an `estimated` one. A `tier`
   * entry needs none.
   */
  qualityRef?: string;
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
   * Provenance of `peakMemoryMB`. `'extrapolated'` — derived from the
   * size of the build and the model's architecture by a formula.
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

/**
 * The rows of one provider: a local engine's rows from the core catalog
 * module, a cloud provider's from its adapter. `undefined` for a name that is
 * neither.
 */
function catalogOf(name: string): readonly RegistryEntry[] | undefined {
  if (isLocalEngineId(name)) return LOCAL_CATALOGS[name];
  const adapter = ADAPTERS.find((a) => a.kind === 'cloud' && a.id === name);
  return adapter?.catalog;
}

/**
 * The registry of the named providers, in the order they are named. That
 * order is the caller's: `resolveConfig` passes the cloud providers as the
 * configuration wrote them. Ranking is a stable sort, so when two providers
 * hold entries of equal rank the provider named first comes first.
 *
 * A name that is no provider is skipped. A name given twice counts once, at
 * its first place.
 */
export function buildRegistry(enabledProviders: readonly string[]): Registry {
  const byId = new Map<ModelId, RegistryEntry>();
  const byProvider = new Map<ProviderName, RegistryEntry[]>();

  for (const name of new Set(enabledProviders)) {
    const rows = catalogOf(name);
    if (rows === undefined) continue;
    for (const entry of rows) {
      byId.set(entry.id, entry);
      const existing = byProvider.get(entry.provider) ?? [];
      existing.push(entry);
      byProvider.set(entry.provider, existing);
    }
  }

  return { byId, byProvider };
}
