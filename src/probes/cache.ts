export interface CacheProbe {
  isCached(modelId: string): Promise<boolean>;
}

export interface CacheProbeOpts {
  /**
   * Cache lookup function. Defaults to a dynamic import of
   * `@mlc-ai/web-llm`'s `hasModelInCache` when called in a browser
   * environment with an `indexedDB` global.
   *
   * Tests inject a deterministic implementation; the production wiring
   * is handled by the smartRouter() factory when local: true.
   */
  hasModelInCache?: (modelId: string) => Promise<boolean>;
}

export function createCacheProbe(opts: CacheProbeOpts = {}): CacheProbe {
  const checker = opts.hasModelInCache ?? defaultHasModelInCache;
  return {
    async isCached(modelId: string): Promise<boolean> {
      try {
        return await checker(modelId);
      } catch {
        return false;
      }
    },
  };
}

async function defaultHasModelInCache(modelId: string): Promise<boolean> {
  if (typeof indexedDB === 'undefined') return false;
  const mod = await import('@mlc-ai/web-llm');
  return mod.hasModelInCache(modelId);
}
