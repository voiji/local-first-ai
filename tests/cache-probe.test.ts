import { describe, expect, it } from 'bun:test';
import { createCacheProbe } from '../src/probes/cache';

describe('createCacheProbe', () => {
  it('returns false for any id when no DI seam (Bun env: no indexedDB)', async () => {
    const probe = createCacheProbe();
    expect(await probe.isCached('any-model')).toBe(false);
  });

  it('forwards to the injected hasModelInCache when provided', async () => {
    const probe = createCacheProbe({
      hasModelInCache: async (id) => id === 'Llama-3-cached',
    });
    expect(await probe.isCached('Llama-3-cached')).toBe(true);
    expect(await probe.isCached('Llama-3-not-cached')).toBe(false);
  });

  it('returns false when the injected check throws', async () => {
    const probe = createCacheProbe({
      hasModelInCache: () => Promise.reject(new Error('IDB closed')),
    });
    expect(await probe.isCached('any')).toBe(false);
  });

  it('returns false when the injected check rejects synchronously', async () => {
    const probe = createCacheProbe({
      hasModelInCache: () => {
        throw new Error('boom');
      },
    });
    expect(await probe.isCached('any')).toBe(false);
  });
});
