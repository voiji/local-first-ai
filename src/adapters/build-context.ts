import type { DeviceCapabilities } from '../probes/device';
import type { BuildContext } from './types';

/**
 * The build context of one device. The router and background preparation both
 * build models, and both read the device here, so an adapter gets the same
 * facts on both paths.
 */
export function buildContextOf(device: DeviceCapabilities, workers?: BuildContext['workers']): BuildContext {
  return {
    hasGPU: device.hasGPU,
    ...(device.browserEngine !== undefined && { browserEngine: device.browserEngine }),
    ...(workers && { workers }),
  };
}
