import { type BrowserAIProvider, createBrowserAI } from '@browser-ai/core';
import type { RegistryEntry } from '../registry';
import { modelIdOrThrow } from '../types/branded';
import type { LanguageModelBuilder, LocalAdapter } from './types';

const catalog: readonly RegistryEntry[] = [
  {
    id: modelIdOrThrow('prompt-api/text'),
    provider: 'prompt-api',
    local: true,
    quality: 0.4,
    // No published score covers Gemini Nano; the number is written by hand.
    // It sits below the default floor (`DEFAULT_MIN_LOCAL_QUALITY`) on purpose.
    qualitySource: 'estimated',
    qualityRef: 'estimated: Gemini Nano in Chrome, no version, no published score',
    // Browser-built-in engines aren't in OpenRouter either; capability
    // fields declared at adapter level rather than aggregator-sourced.
    capabilitySource: 'provider',
    capabilities: { tools: false, vision: false, audio: false, json: false, contextWindow: 4_000 },
    costTier: 'free',
    frontier: false,
    typicalFirstTokenMs: 100,
    sizeMB: 0,
    vramMB: 0,
    builtIn: true,
  },
];

let cached: BrowserAIProvider | null = null;

function getProvider(): BrowserAIProvider {
  if (cached) return cached;
  cached = createBrowserAI();
  return cached;
}

export const promptApiAdapter: LocalAdapter = {
  id: 'prompt-api',
  kind: 'local',
  catalog,
  builtIn: true,
  async isSupported(): Promise<boolean> {
    if (typeof navigator === 'undefined') return false;
    try {
      const mod = await import('@browser-ai/core');
      return mod.doesBrowserSupportBrowserAI();
    } catch {
      return false;
    }
  },
  /**
   * Built-in engines have no per-model cache concept — Chrome ships the
   * runtime, so "cached" means "browser supports it". The per-model
   * isCached check folds into isSupported at the routing layer.
   */
  async isCached(): Promise<boolean> {
    return true;
  },
  canLoadEntry(_entry, av): boolean {
    return av.promptApi === true;
  },
  isEntryAvailable(_entry, av): boolean {
    return av.promptApi === true;
  },
  /**
   * Gemini Nano isn't on HF leaderboards or LMSYS Arena. Returns null;
   * quality stays hand-curated.
   */
  baseModelIdFor(): string | null {
    return null;
  },
  createProvider(): LanguageModelBuilder {
    const provider = getProvider();
    return {
      languageModel: (suffix) => {
        // BrowserAIChatModelId is the literal "text"; the catalog only
        // ships `prompt-api/text`, so the suffix is always 'text' at
        // runtime. Validate at the boundary instead of casting.
        if (suffix !== 'text') {
          throw new Error(`ai-router/prompt-api: unknown model id '${suffix}' (only 'text' supported)`);
        }
        return provider.languageModel('text');
      },
    };
  },
};
