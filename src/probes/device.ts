import {
  getGPU,
  getNavigatorMaxTouchPoints,
  getNavigatorMemoryGB,
  getNavigatorUserAgent,
  type MinimalGPU,
  type MinimalGPUAdapter,
} from '../dom-glue';

export interface DeviceCapabilities {
  readonly hasGPU: boolean;
  readonly gpuMaxBuffer: number;
  /**
   * Total system memory in GB, rounded per `navigator.deviceMemory`
   * (Chrome/Edge expose, Safari/Firefox don't). Undefined when the
   * browser doesn't advertise it; eligibility falls back to a
   * conservative default in that case.
   */
  readonly memoryGB?: number;
  /**
   * Per-tab memory budget in MB. Safari aggressively reaps tabs that
   * exceed ~1500MB on Mac / ~500MB on iOS regardless of system RAM;
   * Chromium/Firefox have looser caps closer to system RAM × 0.5.
   * fitsMemoryBudget uses this when set, in place of the system-RAM
   * heuristic. Inferred from UA + memoryGB by probeDevice.
   */
  readonly tabBudgetMB?: number;
}

export const NO_DEVICE: DeviceCapabilities = { hasGPU: false, gpuMaxBuffer: 0 };

export interface ProbeOpts {
  readonly gpu?: MinimalGPU;
  readonly timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 3_000;

export async function probeDevice(opts: ProbeOpts = {}): Promise<DeviceCapabilities> {
  const memoryGB = readNavigatorMemory();
  const tabBudgetMB = readTabBudgetMB(memoryGB);
  const memOnly = makeCapabilities({ hasGPU: false, gpuMaxBuffer: 0, memoryGB, tabBudgetMB });

  const gpu = opts.gpu ?? readGlobalGPU();
  if (!gpu) return memOnly;

  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let adapter: MinimalGPUAdapter | null;
  try {
    adapter = await Promise.race([
      gpu.requestAdapter(),
      new Promise<null>((res) => setTimeout(() => res(null), timeoutMs)),
    ]);
  } catch {
    return memOnly;
  }
  if (!adapter) return memOnly;

  let gpuMaxBuffer = 0;
  try {
    gpuMaxBuffer = adapter.limits.maxBufferSize;
  } catch {
    /* limits getter unimplemented — return hasGPU but no buffer info */
  }
  return makeCapabilities({ hasGPU: true, gpuMaxBuffer, memoryGB, tabBudgetMB });
}

function makeCapabilities(parts: {
  hasGPU: boolean;
  gpuMaxBuffer: number;
  memoryGB: number | undefined;
  tabBudgetMB: number | undefined;
}): DeviceCapabilities {
  return {
    hasGPU: parts.hasGPU,
    gpuMaxBuffer: parts.gpuMaxBuffer,
    ...(parts.memoryGB !== undefined && { memoryGB: parts.memoryGB }),
    ...(parts.tabBudgetMB !== undefined && { tabBudgetMB: parts.tabBudgetMB }),
  };
}

function readTabBudgetMB(memoryGB: number | undefined): number | undefined {
  if (memoryGB === undefined) return undefined;
  const ua = getNavigatorUserAgent();
  if (!ua.isOk()) return undefined;
  const tp = getNavigatorMaxTouchPoints();
  return classifyTabBudgetMB(ua.value, tp.isOk() ? tp.value : 0, memoryGB);
}

/**
 * Best-effort RAM estimate. Browsers that expose navigator.deviceMemory
 * (Chrome, Edge) return it directly. Safari and Firefox don't, so we
 * heuristically classify the device by UA + touch points and pick a
 * conservative-typical default per class.
 *
 * Mobile / iPad → 4GB (covers low-end Android, all current iPads)
 * Desktop      → 8GB (Apple Silicon Macs are 8GB+ since M1; modern
 *                Windows/Linux laptops typically 8-32GB)
 *
 * The point isn't precision — it's avoiding a one-size-fits-all 4GB
 * fallback that excludes legitimate desktop usage of the heavier
 * transformers-js entries on Safari/Firefox.
 */
function readNavigatorMemory(): number | undefined {
  const explicit = getNavigatorMemoryGB();
  if (explicit.isOk()) return explicit.value;
  const ua = getNavigatorUserAgent();
  if (!ua.isOk()) return undefined;
  const tp = getNavigatorMaxTouchPoints();
  return classifyMemoryByUA(ua.value, tp.isOk() ? tp.value : 0);
}

/**
 * Heuristic mapping from UA string + touch points to a likely RAM
 * tier. Pure for testability. Exported because the boundary that
 * matters is "what does smart-llm assume when navigator.deviceMemory
 * isn't there?" — clearer to test the rule than to mock navigator.
 */
export function classifyMemoryByUA(userAgent: string, maxTouchPoints: number): number {
  if (userAgent.includes('Mobile')) return 4;
  if (userAgent.includes('iPad')) return 4;
  // iPad Safari 13+ reports 'Macintosh' UA; touch distinguishes it.
  if (userAgent.includes('Macintosh') && maxTouchPoints > 1) return 4;
  return 8;
}

const SAFARI_MAC_CAP_MB = 1500;
const SAFARI_IPAD_CAP_MB = 1000;
const SAFARI_IOS_CAP_MB = 500;

/**
 * Per-tab memory budget. Safari's tab reaper triggers around 1500MB
 * on Mac and 500MB on iOS regardless of system RAM, so we cap the
 * budget there even on a 32GB MacBook. Chromium/Firefox have looser
 * per-tab caps closer to systemRAM × 0.5 — for those we just use
 * the memory-based budget directly.
 *
 * Pure for testability.
 */
export function classifyTabBudgetMB(userAgent: string, maxTouchPoints: number, memoryGB: number): number {
  const memoryBased = Math.floor(memoryGB * 1024 * 0.5);
  if (!isSafari(userAgent)) return memoryBased;
  if (userAgent.includes('iPhone')) return Math.min(memoryBased, SAFARI_IOS_CAP_MB);
  if (userAgent.includes('iPad')) return Math.min(memoryBased, SAFARI_IPAD_CAP_MB);
  // iPad Safari 13+ uses 'Macintosh' UA; touch distinguishes from real Mac.
  if (userAgent.includes('Macintosh') && maxTouchPoints > 1) return Math.min(memoryBased, SAFARI_IPAD_CAP_MB);
  return Math.min(memoryBased, SAFARI_MAC_CAP_MB);
}

function isSafari(ua: string): boolean {
  if (!ua.includes('Safari')) return false;
  // Chromium-based browsers spoof Safari in their UA; exclude them.
  if (ua.includes('Chrome')) return false;
  if (ua.includes('CriOS')) return false; // Chrome on iOS
  if (ua.includes('FxiOS')) return false; // Firefox on iOS
  if (ua.includes('EdgiOS')) return false; // Edge on iOS
  if (ua.includes('Edg/')) return false; // Edge on desktop
  return true;
}

function readGlobalGPU(): MinimalGPU | undefined {
  const r = getGPU();
  return r.isOk() ? r.value : undefined;
}
