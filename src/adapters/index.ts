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
import type { Adapter, LocalEngines } from './types';
import { webllmAdapter } from './webllm';

/**
 * The full list of adapters ai-router knows about. Adding a new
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

/**
 * Every local engine of the page, by id, in the fixed order webllm,
 * transformers.js, Prompt API. A transitional default: a gate or a
 * router that is given no engine map reads this one. It goes when every caller
 * passes its own map.
 */
export const ALL_LOCAL_ENGINES: LocalEngines = new Map(
  [webllmAdapter, transformersJsAdapter, promptApiAdapter].map((a) => [a.id, a]),
);

export type { Adapter, AdapterBase, CloudAdapter, LocalAdapter, LocalEngines } from './types';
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
