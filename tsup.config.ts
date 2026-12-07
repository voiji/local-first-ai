import { defineConfig } from 'tsup';

export default defineConfig({
  entry: {
    index: 'src/index.ts',
    'registry/index': 'src/registry/index.ts',
    'svelte/index': 'src/svelte/index.ts',
    // One entry per local engine: the only files that name an engine package
    // (docs/ENGINES.md). Splitting stays on, so the engine entries and the core
    // share one copy of serial-model.ts, memory-budget.ts and errors.ts.
    'webllm/index': 'src/engines/webllm.ts',
    'transformers-js/index': 'src/engines/transformers-js.ts',
    'prompt-api/index': 'src/engines/prompt-api.ts',
  },
  external: [
    'ai',
    '@ai-sdk/anthropic',
    '@ai-sdk/google',
    '@ai-sdk/mistral',
    '@ai-sdk/openai',
    '@ai-sdk/openai-compatible',
    '@browser-ai/core',
    '@browser-ai/transformers-js',
    '@browser-ai/web-llm',
    '@huggingface/transformers',
    '@mlc-ai/web-llm',
  ],
  format: ['esm'],
  dts: true,
  clean: true,
  splitting: true,
  treeshake: true,
  outDir: 'dist',
});
