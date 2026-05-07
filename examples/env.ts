/**
 * Per-environment auth shim. Replace with whatever your runtime
 * provides:
 *
 *   Node:   `process.env.ANTHROPIC_API_KEY`
 *   Bun:    `Bun.env.ANTHROPIC_API_KEY`
 *   Vite:   `import.meta.env.VITE_ANTHROPIC_API_KEY`
 *   Browser: read from a settings UI, localStorage, or your auth layer
 *
 * The other examples import from this file so they type-check without
 * any specific runtime's globals.
 */
export const env = {
  ANTHROPIC_API_KEY: '',
  OPENAI_API_KEY: '',
};
