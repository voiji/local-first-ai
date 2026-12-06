import { describe, expect, it } from 'bun:test';
import { buildContextOf } from '../src/adapters/build-context';
import { NO_DEVICE } from '../src/probes/device';

describe('the build context of a device', () => {
  it('carries the browser engine of the device', () => {
    expect(buildContextOf({ ...NO_DEVICE, hasGPU: true, browserEngine: 'gecko' })).toEqual({
      hasGPU: true,
      browserEngine: 'gecko',
    });
  });

  it('has no engine key for a device with an unknown engine, and no workers key without workers', () => {
    const context = buildContextOf({ ...NO_DEVICE, hasGPU: true });
    expect(context).toEqual({ hasGPU: true });
    expect('browserEngine' in context).toBe(false);
    expect('workers' in context).toBe(false);
  });
});
