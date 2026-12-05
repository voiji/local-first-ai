import { defineConfig } from 'tsup';

export default defineConfig({
  entry: {
    index: 'src/index.ts',
    'registry/index': 'src/registry/index.ts',
    'svelte/index': 'src/svelte/index.ts',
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
