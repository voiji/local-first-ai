/**
 * The WebLLM engine: `import { webllm } from 'local-first-ai/webllm'`.
 *
 * This is the only file that names `@browser-ai/web-llm` and `@mlc-ai/web-llm`.
 * An application that imports this entry opts in to both packages. The core
 * entries (`local-first-ai`, `local-first-ai/registry`, `local-first-ai/svelte`) reach neither,
 * so a bundler never looks for them there.
 *
 * The packages still load at the first use of the engine (`import()`), and an
 * application with code splitting downloads them only then.
 */

import type { LocalEngine } from '../adapters/types';
import { createWebllmAdapter } from '../adapters/webllm';
import { PAGE_LOADED_MODELS } from '../memory-budget';

/**
 * The one WebLLM engine of the page: one call queue, one import of each
 * package, the Worker holds, and the page's record of loaded models. Pass it in
 * `providers.local`. Two routers of one page share it.
 */
export const webllm: LocalEngine = createWebllmAdapter(
  undefined,
  { provider: () => import('@browser-ai/web-llm'), mlc: () => import('@mlc-ai/web-llm') },
  PAGE_LOADED_MODELS,
);
