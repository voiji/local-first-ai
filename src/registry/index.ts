import { ADAPTERS } from '../adapters';
import type { ModelId, ProviderName } from '../types/branded';

export interface RegistryEntry {
  /** Canonical id, format `provider/model-id`. Branded — mint via modelIdOrThrow(). */
  id: ModelId;
  /** Provider name (matches Config.providers key). */
  provider: ProviderName;
  /** True for in-process/local engines (webllm). */
  local: boolean;
  /** Quality score in [0, 1]; sourced per docs/DESIGN_DECISIONS.md. */
  quality: number;
  /** Capability bits. */
  capabilities: {
    tools: boolean;
    vision: boolean;
    audio: boolean;
    json: boolean;
    contextWindow: number;
  };
  /** Pricing tier; affects ambition: 'default' filtering. */
  costTier: 'free' | 'low' | 'medium' | 'high';
  /** Frontier-class models excluded by ambition: 'default'. */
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
   */
  peakMemoryMB?: number;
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
