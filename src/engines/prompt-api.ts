/**
 * The Prompt API engine (Gemini Nano in Chrome): `import { promptApi } from 'ai-router/prompt-api'`.
 *
 * This is the only file that names `@browser-ai/core`, the package that speaks
 * to the model of the browser. An application that imports this entry opts in
 * to it. The core entries do not reach it.
 */
import { createPromptApiAdapter } from '../adapters/prompt-api';
import type { LocalAdapter } from '../adapters/types';

/**
 * The one Prompt API engine of the page: one import of the package. Pass it in
 * `providers.local`. Two routers of one page share it.
 */
export const promptApi: LocalAdapter = createPromptApiAdapter(() => import('@browser-ai/core'));
