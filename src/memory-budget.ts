import type { DeviceCapabilities } from './probes/device';
import type { RegistryEntry } from './registry';

/**
 * Memory-budget gates extracted out of availability.ts so adapter
 * files can use them without forming a runtime cycle (availability.ts
 * imports ADAPTERS, which loads each adapter file; adapters need
 * fitsMemoryBudget to implement per-engine canLoadEntry).
 */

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
 * Routing-time baseline context window for peakMemoryMB derivation.
 * `scripts/local-memory-rule.ts` imports it: the peakMemoryMB of every
 * catalog entry assumes this many tokens of context.
 * Per-call gating extends from this baseline using kvBytesPerCtxToken.
 */
export const BASELINE_CTX_TOKENS = 4096;

/** Subset of AvailabilitySnapshot relevant to the memory gate. */
interface MemoryAvailability {
  readonly device: DeviceCapabilities;
}

/**
 * Whether the entry's declared peak memory fits the device budget.
 * Returns true when the entry has no peakMemoryMB declared.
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
export function fitsMemoryBudget(entry: RegistryEntry, av: MemoryAvailability): boolean {
  return fitsMemoryBudgetAtCtx(entry, av, BASELINE_CTX_TOKENS);
}

/**
 * Context-aware peak-memory gate. Adjusts the catalog's baseline
 * peakMemoryMB by the KV-cache delta between the requested context
 * and the baseline (4096 tokens). For requests at or below baseline
 * the result is identical to fitsMemoryBudget — the gate only
 * tightens for larger contexts. Skipped (returns baseline behavior)
 * when kvBytesPerCtxToken is absent.
 *
 * Known gap: webllm entries lack kvBytesPerCtxToken because MLC's
 * prebuiltAppConfig doesn't expose architecture fields (num_layers,
 * num_kv_heads, head_dim). webllm routes under baseline-only gating —
 * a long-context request that would OOM on webllm is undetected here.
 * Closing the gap requires each MLC model's HF config.json, which
 * the catalog check reads and the catalog does not hold.
 */
export function fitsMemoryBudgetAtCtx(entry: RegistryEntry, av: MemoryAvailability, ctxTokens: number): boolean {
  if (entry.peakMemoryMB === undefined) return true;
  // Conservative long-context demotion. Entries that declare a peak
  // memory budget but lack kvBytesPerCtxToken (notably webllm — MLC's
  // prebuilt config doesn't expose architecture fields) can't be
  // gated context-aware. For requests above 2× the routing baseline
  // the silent OOM risk outweighs keeping the entry in the pool;
  // drop it and let the router fall back to cloud. Threshold chosen
  // to preserve normal short-prompt routing while catching the
  // 32k-context bullets called out in the architecture review.
  if (entry.kvBytesPerCtxToken === undefined && ctxTokens > BASELINE_CTX_TOKENS * 2) {
    return false;
  }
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
