import { anthropicAdapter } from './anthropic';
import { cerebrasAdapter } from './cerebras';
import { githubAdapter } from './github';
import { googleAdapter } from './google';
import { groqAdapter } from './groq';
import { hyperbolicAdapter } from './hyperbolic';
import { mistralAdapter } from './mistral';
import { nvidiaAdapter } from './nvidia';
import { openaiAdapter } from './openai';
import { openrouterAdapter } from './openrouter';
import { promptApiAdapter } from './prompt-api';
import { sambanovaAdapter } from './sambanova';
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
  googleAdapter,
  openrouterAdapter,
  groqAdapter,
  cerebrasAdapter,
  githubAdapter,
  nvidiaAdapter,
  sambanovaAdapter,
  hyperbolicAdapter,
  mistralAdapter,
  webllmAdapter,
  transformersJsAdapter,
  promptApiAdapter,
];

export type { Adapter, AdapterBase, CloudAdapter, LocalAdapter } from './types';
export {
  anthropicAdapter,
  cerebrasAdapter,
  githubAdapter,
  googleAdapter,
  groqAdapter,
  hyperbolicAdapter,
  mistralAdapter,
  nvidiaAdapter,
  openaiAdapter,
  openrouterAdapter,
  promptApiAdapter,
  sambanovaAdapter,
  transformersJsAdapter,
  webllmAdapter,
};
