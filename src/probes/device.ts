import { getGPU, getNavigatorMemoryGB, type MinimalGPU, type MinimalGPUAdapter } from '../dom-glue';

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

function readNavigatorMemory(): number | undefined {
  const r = getNavigatorMemoryGB();
  return r.isOk() ? r.value : undefined;
}

function readGlobalGPU(): MinimalGPU | undefined {
  const r = getGPU();
  return r.isOk() ? r.value : undefined;
}
