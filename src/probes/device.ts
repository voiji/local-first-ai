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
}

export const NO_DEVICE: DeviceCapabilities = { hasGPU: false, gpuMaxBuffer: 0 };

export interface ProbeOpts {
  readonly gpu?: MinimalGPU;
  readonly timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 3_000;

export async function probeDevice(opts: ProbeOpts = {}): Promise<DeviceCapabilities> {
  const memoryGB = readNavigatorMemory();
  const gpu = opts.gpu ?? readGlobalGPU();
  if (!gpu) return memoryGB !== undefined ? { ...NO_DEVICE, memoryGB } : NO_DEVICE;

  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let adapter: MinimalGPUAdapter | null;
  try {
    adapter = await Promise.race([
      gpu.requestAdapter(),
      new Promise<null>((res) => setTimeout(() => res(null), timeoutMs)),
    ]);
  } catch {
    return memoryGB !== undefined ? { ...NO_DEVICE, memoryGB } : NO_DEVICE;
  }
  if (!adapter) return memoryGB !== undefined ? { ...NO_DEVICE, memoryGB } : NO_DEVICE;

  let gpuMaxBuffer = 0;
  try {
    gpuMaxBuffer = adapter.limits.maxBufferSize;
  } catch {
    /* limits getter unimplemented — return hasGPU but no buffer info */
  }
  return memoryGB !== undefined ? { hasGPU: true, gpuMaxBuffer, memoryGB } : { hasGPU: true, gpuMaxBuffer };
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

function readGlobalGPU(): MinimalGPU | undefined {
  const r = getGPU();
  return r.isOk() ? r.value : undefined;
}
