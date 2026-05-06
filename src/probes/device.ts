import { getGPU, type MinimalGPU, type MinimalGPUAdapter } from '../dom-glue';

export interface DeviceCapabilities {
  readonly hasGPU: boolean;
  readonly gpuMaxBuffer: number;
}

export const NO_DEVICE: DeviceCapabilities = { hasGPU: false, gpuMaxBuffer: 0 };

export interface ProbeOpts {
  readonly gpu?: MinimalGPU;
  readonly timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 3_000;

export async function probeDevice(opts: ProbeOpts = {}): Promise<DeviceCapabilities> {
  const gpu = opts.gpu ?? readGlobalGPU();
  if (!gpu) return NO_DEVICE;

  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let adapter: MinimalGPUAdapter | null;
  try {
    adapter = await Promise.race([
      gpu.requestAdapter(),
      new Promise<null>((res) => setTimeout(() => res(null), timeoutMs)),
    ]);
  } catch {
    return NO_DEVICE;
  }
  if (!adapter) return NO_DEVICE;

  let gpuMaxBuffer = 0;
  try {
    gpuMaxBuffer = adapter.limits.maxBufferSize;
  } catch {
    /* limits getter unimplemented — return hasGPU but no buffer info */
  }
  return { hasGPU: true, gpuMaxBuffer };
}

function readGlobalGPU(): MinimalGPU | undefined {
  const r = getGPU();
  return r.isOk() ? r.value : undefined;
}
