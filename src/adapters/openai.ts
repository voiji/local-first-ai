import { createOpenAI } from '@ai-sdk/openai';
import type { RegistryEntry } from '../registry';
import { modelIdOrThrow } from '../types/branded';
import type { CloudAdapter, LanguageModelBuilder } from './types';

const catalog: readonly RegistryEntry[] = [
  {
    id: modelIdOrThrow('openai/gpt-5'),
    provider: 'openai',
    local: false,
    quality: 0.93,
    capabilities: { tools: true, vision: true, audio: false, json: true, contextWindow: 200_000 },
    costTier: 'high',
    frontier: true,
    typicalFirstTokenMs: 900,
    sizeMB: null,
    vramMB: null,
    builtIn: false,
  },
  {
    id: modelIdOrThrow('openai/gpt-5-mini'),
    provider: 'openai',
    local: false,
    quality: 0.86,
    capabilities: { tools: true, vision: true, audio: false, json: true, contextWindow: 128_000 },
    costTier: 'medium',
    frontier: false,
    typicalFirstTokenMs: 600,
    sizeMB: null,
    vramMB: null,
    builtIn: false,
  },
  {
    id: modelIdOrThrow('openai/gpt-4.1'),
    provider: 'openai',
    local: false,
    quality: 0.81,
    capabilities: { tools: true, vision: true, audio: false, json: true, contextWindow: 128_000 },
    costTier: 'medium',
    frontier: false,
    typicalFirstTokenMs: 550,
    sizeMB: null,
    vramMB: null,
    builtIn: false,
  },
  {
    id: modelIdOrThrow('openai/gpt-4.1-mini'),
    provider: 'openai',
    local: false,
    quality: 0.74,
    capabilities: { tools: true, vision: false, audio: false, json: true, contextWindow: 128_000 },
    costTier: 'low',
    frontier: false,
    typicalFirstTokenMs: 400,
    sizeMB: null,
    vramMB: null,
    builtIn: false,
  },
];

export const openaiAdapter: CloudAdapter = {
  id: 'openai',
  kind: 'cloud',
  catalog,
  createProvider({ apiKey, baseURL }): LanguageModelBuilder {
    const provider = createOpenAI({
      apiKey,
      ...(baseURL !== undefined && { baseURL }),
    });
    return { languageModel: (suffix) => provider.languageModel(suffix) };
  },
};
