/**
 * The transformers.js engine: `import { transformersJs } from 'local-first-ai/transformers-js'`.
 *
 * This is the only file that names `@browser-ai/transformers-js`. That package
 * imports `@huggingface/transformers` itself, so the import fails also when that
 * one is absent, and the `cause` of the error names the package that was not
 * found. An application that imports this entry opts in to both packages. The
 * core entries reach neither.
 *
 * The package still loads at the first use of the engine (`import()`), and an
 * application with code splitting downloads it only then.
 */
import { createTransformersJsAdapter } from '../adapters/transformers-js';
import type { LocalEngine } from '../adapters/types';
import { PAGE_LOADED_MODELS } from '../memory-budget';

/**
 * The one transformers.js engine of the page: one call queue, one import of the
 * package, the "engine is unusable" mark, the Worker holds, and the page's
 * record of loaded models. Pass it in `providers.local`. Two routers of one page
 * share it.
 */
export const transformersJs: LocalEngine = createTransformersJsAdapter(
  undefined,
  () => import('@browser-ai/transformers-js'),
  PAGE_LOADED_MODELS,
);
