/**
 * Per-environment auth shim. Bun reads provider API keys from
 * `Bun.env.<KEY>` (falls back to `process.env` on Node).
 *
 * The example files import from this module so they type-check without
 * any specific runtime's globals. An unset key reads as an empty string.
 * The configuration schema refuses an empty key, so `aiRouter()` throws
 * `InvalidProviderConfigError` at construction, before any call.
 *
 * Mirrors the env vars consumed by `scripts/provider-probes.ts` so the
 * same shell exports drive both the examples and `bun run verify-catalogs`.
 *
 * Note: in browser contexts, do NOT load this file from a client bundle
 * with real keys — see docs/DEPLOYMENT.md Pattern C for the session-
 * token + baseURL proxy approach.
 */

const read = (k: string): string => {
  // Bun.env extends process.env; either form works in Bun runtime.
  // Browser bundlers (Vite, Next.js) inject `import.meta.env` instead;
  // consumers replace this shim with their own loader.
  if (typeof process !== 'undefined' && process.env) return process.env[k] ?? '';
  return '';
};

export const env = {
  // Cloud providers — same env vars as scripts/provider-probes.ts.
  ANTHROPIC_API_KEY: read('ANTHROPIC_API_KEY'),
  OPENAI_API_KEY: read('OPENAI_API_KEY'),
  GOOGLE_API_KEY: read('GOOGLE_API_KEY'),
  GROQ_API_KEY: read('GROQ_API_KEY'),
  CEREBRAS_API_KEY: read('CEREBRAS_API_KEY'),
  NVIDIA_API_KEY: read('NVIDIA_API_KEY'),
  SAMBANOVA_API_KEY: read('SAMBANOVA_API_KEY'),
  HYPERBOLIC_API_KEY: read('HYPERBOLIC_API_KEY'),
  MISTRAL_API_KEY: read('MISTRAL_API_KEY'),
  // OpenRouter + GitHub Models — public listings, but inference still
  // requires a token. Optional here; omit the provider entirely if not used.
  OPENROUTER_API_KEY: read('OPENROUTER_API_KEY'),
  GITHUB_TOKEN: read('GITHUB_TOKEN'),
};
