import { webllmAdapter } from '../adapters/webllm';
import { modelId } from '../types/branded';

export interface CacheProbe {
  isCached(modelId: string): Promise<boolean>;
}

export interface CacheProbeOpts {
  /**
   * Cache lookup function. Defaults to `isCached` of the WebLLM adapter,
   * which asks `hasModelInCache` of `@mlc-ai/web-llm` in a browser
   * environment with an `indexedDB` global. The adapter imports that
   * package once for the page, so a probe of many models runs one import,
   * also when the package is absent.
   *
   * Tests inject a deterministic implementation; the production wiring
   * is handled by the aiRouter() factory when local: true.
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

async function defaultHasModelInCache(suffix: string): Promise<boolean> {
  const id = modelId(`webllm/${suffix}`);
  return id.isOk() ? webllmAdapter.isCached(id.value) : false;
}
