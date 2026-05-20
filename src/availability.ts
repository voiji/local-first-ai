import { type DeviceCapabilities, NO_DEVICE } from './probes/device';
import type { RegistryEntry } from './registry';
import type { ModelId } from './types/branded';

export interface AvailabilitySnapshot {
  readonly device: DeviceCapabilities;
  /** Canonical model IDs known to be cached locally. */
  readonly cachedModels: ReadonlySet<ModelId>;
  /** Browser exposes the Chrome Built-in Prompt API. Default false. */
  readonly promptApi?: boolean;
  /** Browser supports transformers.js (WebGPU OR WASM). Default false. */
  readonly transformersJs?: boolean;
}

export const NO_AVAILABILITY: AvailabilitySnapshot = {
  device: NO_DEVICE,
  cachedModels: new Set(),
  promptApi: false,
  transformersJs: false,
};

/**
 * Last-resort fallback when av.device.memoryGB is missing entirely.
 * probeDevice fills memoryGB via navigator.deviceMemory when exposed,
 * else from a UA-class heuristic (4GB mobile/iPad, 8GB desktop). This
 * default only kicks in when a consumer constructs an AvailabilitySnapshot
 * by hand without setting memoryGB.
 */
const FALLBACK_DEVICE_MEMORY_GB = 4;
/** Reserve half of system RAM for the browser, JS engine, other tabs. */
const MEMORY_HEADROOM = 0.5;

/**
 * Whether the entry would survive a load attempt on this device:
 * provider supported, VRAM fits, RAM fits. Cache state is ignored —
 * an uncached webllm entry that fits VRAM canLoad() = true even
 * though it'd need a download first.
 *
 * Used by the live-model fallback in buildControl: when nothing is
 * immediately available (cached/built-in/cloud), pick the highest
 * quality entry that *could* be loaded rather than silently picking
 * one that would OOM or fail VRAM.
 */
export function canLoad(entry: RegistryEntry, av: AvailabilitySnapshot): boolean {
  if (entry.provider === 'prompt-api') return av.promptApi === true;
  if (entry.provider === 'transformers-js') {
    return av.transformersJs === true && fitsMemoryBudget(entry, av);
  }
  if (entry.provider === 'webllm') {
    if (!av.device.hasGPU) return false;
    if (entry.vramMB !== null && av.device.gpuMaxBuffer < entry.vramMB * 1024 * 1024) return false;
    return fitsMemoryBudget(entry, av);
  }
  return true; // cloud
}

/**
 * "Available NOW" = the candidate could serve the next request without
 * downloading or other expensive setup. Adds the cache requirement on
 * top of canLoad for webllm entries; transformers-js and prompt-api
 * have no per-model cache concept, so isAvailable === canLoad for them.
 *
 * Distinct from eligibility (capability + privacy + ambition): this is
 * the "currently usable" gate that runs over already-eligible candidates.
 */
export function isAvailable(entry: RegistryEntry, av: AvailabilitySnapshot): boolean {
  if (!canLoad(entry, av)) return false;
  if (entry.provider === 'webllm') return av.cachedModels.has(entry.id);
  return true;
}

/**
 * Whether the entry's declared peak memory fits the device budget.
 * Returns true when the entry has no peakMemoryMB declared. Exported
 * so prep-target selection (pickPrepTargets in src/index.ts) can apply
 * the same gate uncached entries face during live serving.
 *
 * Baseline gate: uses peakMemoryMB as-is (catalog derives this for a
 * routing-time effective context of 4096 tokens). For per-call gating
 * with the actual requested context, use fitsMemoryBudgetAtCtx.
 *
 * Budget priority: device.tabBudgetMB (set by probeDevice with browser-
 * specific caps like Safari's tab reaper threshold) takes precedence
 * over the system-RAM heuristic. The heuristic only kicks in when a
 * consumer constructs an AvailabilitySnapshot by hand without it.
 */
export function fitsMemoryBudget(entry: RegistryEntry, av: AvailabilitySnapshot): boolean {
  return fitsMemoryBudgetAtCtx(entry, av, BASELINE_CTX_TOKENS);
}

/**
 * Routing-time baseline context window for peakMemoryMB derivation.
 * Mirrors `ROUTING_EFFECTIVE_CTX` in scripts/refresh-local-catalogs.ts —
 * a refresh-time constant baked into every catalog entry's peakMemoryMB.
 * Per-call gating extends from this baseline using kvBytesPerCtxToken.
 */
const BASELINE_CTX_TOKENS = 4096;

/**
 * Context-aware peak-memory gate. Adjusts the catalog's baseline
 * peakMemoryMB by the KV-cache delta between the requested context
 * and the baseline (4096 tokens). For requests at or below baseline
 * the result is identical to fitsMemoryBudget — the gate only
 * tightens for larger contexts. Skipped (returns baseline behavior)
 * when kvBytesPerCtxToken is absent.
 *
 * Used by pickCandidates / pickPrepTargets when the call's prompt
 * length is known.
 *
 * Known gap: webllm entries lack kvBytesPerCtxToken because MLC's
 * prebuiltAppConfig doesn't expose architecture fields (num_layers,
 * num_kv_heads, head_dim). They route under baseline-only gating —
 * a long-context request that would OOM on webllm is currently
 * undetected here. Closing the gap would mean fetching each MLC
 * model's HF config.json separately at refresh time; not yet wired.
 */
export function fitsMemoryBudgetAtCtx(entry: RegistryEntry, av: AvailabilitySnapshot, ctxTokens: number): boolean {
  if (entry.peakMemoryMB === undefined) return true;
  let adjustedPeak = entry.peakMemoryMB;
  if (entry.kvBytesPerCtxToken !== undefined && ctxTokens > BASELINE_CTX_TOKENS) {
    const extraBytes = entry.kvBytesPerCtxToken * (ctxTokens - BASELINE_CTX_TOKENS);
    adjustedPeak += extraBytes / 1024 / 1024;
  }
  if (av.device.tabBudgetMB !== undefined) return adjustedPeak <= av.device.tabBudgetMB;
  const memoryGB = av.device.memoryGB ?? FALLBACK_DEVICE_MEMORY_GB;
  const budgetMB = memoryGB * 1024 * MEMORY_HEADROOM;
  return adjustedPeak <= budgetMB;
}
