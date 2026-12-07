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
import { sambanovaAdapter } from './sambanova';
import type { CloudAdapter } from './types';

/**
 * The cloud adapters ai-router knows about. Adding a new cloud transport = add
 * an adapter file under src/adapters/ and append it here. Routing / ranking /
 * eligibility logic doesn't change.
 *
 * The local engines are not here. Each one is the export of its own entry
 * (`src/engines/*`), and the application passes the engines it uses in
 * `providers.local`. So the core reaches no engine package.
 */
export const CLOUD_ADAPTERS: readonly CloudAdapter[] = [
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
];

export type {
  Adapter,
  AdapterBase,
  CloudAdapter,
  LocalAdapter,
  LocalEngine,
  LocalEngineId,
  LocalEngines,
} from './types';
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
  sambanovaAdapter,
};
