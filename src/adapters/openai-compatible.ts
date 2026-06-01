import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { RegistryEntry } from '../registry';
import type { CloudAdapter, CloudProviderName, LanguageModelBuilder } from './types';

/**
 * Factory for cloud adapters that speak the OpenAI Chat Completions
 * wire format but ARE NOT OpenAI itself. Covers OpenRouter, Groq,
 * Cerebras, GitHub Models, NVIDIA build, SambaNova, Hyperbolic — every
 * provider that picked OpenAI's wire format without OpenAI's
 * provider-specific request shape (responses API, reasoning effort,
 * structured output v2). Canonical OpenAI keeps its own `openai.ts`
 * adapter using `@ai-sdk/openai` for those richer features.
 *
 * Each OpenAI-wire-compatible provider differs only in `baseURL` and
 * catalog. Without this factory each adapter file repeats the
 * `createOpenAICompatible({name, baseURL, apiKey})` ceremony; with it,
 * adding a provider is a one-liner plus the curated catalog.
 *
 * `name` is forwarded to `createOpenAICompatible` and appears in
 * provider telemetry — error messages say "groq returned 429" rather
 * than "openai-compatible returned 429". Worth the field for
 * debuggability.
 */
export function createOpenAICompatibleAdapter(opts: {
  /** Provider id. Must match a key in Config.providers + ProviderName. */
  readonly id: CloudProviderName;
  /** Provider's OpenAI-wire endpoint. Required — no defensible default. */
  readonly defaultBaseURL: string;
  /** Models this provider serves. Library-curated; not consumer-supplied. */
  readonly catalog: readonly RegistryEntry[];
}): CloudAdapter {
  return {
    id: opts.id,
    kind: 'cloud',
    catalog: opts.catalog,
    createProvider({ apiKey, baseURL, headers, fetch }): LanguageModelBuilder {
      const provider = createOpenAICompatible({
        name: opts.id,
        apiKey,
        baseURL: baseURL ?? opts.defaultBaseURL,
        ...(headers !== undefined && { headers }),
        ...(fetch !== undefined && { fetch }),
      });
      return { languageModel: (suffix) => provider.languageModel(suffix) };
    },
  };
}
