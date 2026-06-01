import { Result } from 'better-result';
import * as v from 'valibot';

declare const __brand: unique symbol;

export type ModelId = string & { readonly [__brand]: 'ModelId' };

// `provider/model` for cloud + webllm; `provider/org/model` for
// transformers-js (HuggingFace's `org/model` paths). Allow `/` in the
// suffix so HF ids round-trip without rewrites. Allow `:` for
// OpenRouter's tier suffix (`provider/model:free`, `:nitro`, `:beta`).
const ModelIdRegex = /^[a-z0-9-]+\/[a-zA-Z0-9.:_/-]+$/;
const ModelIdSchema = v.pipe(v.string(), v.regex(ModelIdRegex));

export type ProviderName =
  | 'anthropic'
  | 'openai'
  | 'google'
  | 'openrouter'
  | 'groq'
  | 'cerebras'
  | 'github'
  | 'nvidia'
  | 'sambanova'
  | 'hyperbolic'
  | 'mistral'
  | 'webllm'
  | 'prompt-api'
  | 'transformers-js';

/**
 * Smart constructor — the only sanctioned way to mint a `ModelId` from a
 * raw string. Returns `Err` when the input doesn't match the canonical
 * `provider/model` shape.
 */
export function modelId(raw: string): Result<ModelId, { kind: 'invalid-format'; raw: string }> {
  const r = v.safeParse(ModelIdSchema, raw);
  if (r.success) return Result.ok(r.output as ModelId);
  return Result.err({ kind: 'invalid-format', raw });
}

/**
 * Convenience for places that already trust the input (e.g. compiled-in
 * registry tables). Throws if the id is malformed — surfaces the bug at
 * module load time, never at request time.
 */
export function modelIdOrThrow(raw: string): ModelId {
  const r = modelId(raw);
  if (r.isErr()) {
    throw new Error(`ai-router: invariant violation — bad ModelId '${raw}' baked into a registry table`);
  }
  return r.value;
}
