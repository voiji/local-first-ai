import { anthropicAdapter } from './anthropic';
import { cerebrasAdapter } from './cerebras';
import { githubAdapter } from './github';
import { groqAdapter } from './groq';
import { openaiAdapter } from './openai';
import { openrouterAdapter } from './openrouter';
import { promptApiAdapter } from './prompt-api';
import { transformersJsAdapter } from './transformers-js';
import type { Adapter } from './types';
import { webllmAdapter } from './webllm';

/**
 * The full list of adapters smart-llm knows about. Adding a new
 * transport = add an adapter file under src/adapters/ and append it
 * here. Routing / ranking / eligibility logic doesn't change.
 */
export const ADAPTERS: readonly Adapter[] = [
  anthropicAdapter,
  openaiAdapter,
  openrouterAdapter,
  groqAdapter,
  cerebrasAdapter,
  githubAdapter,
  webllmAdapter,
  transformersJsAdapter,
  promptApiAdapter,
];

export type { Adapter, AdapterBase, CloudAdapter, LocalAdapter } from './types';
export {
  anthropicAdapter,
  cerebrasAdapter,
  githubAdapter,
  groqAdapter,
  openaiAdapter,
  openrouterAdapter,
  promptApiAdapter,
  transformersJsAdapter,
  webllmAdapter,
};
