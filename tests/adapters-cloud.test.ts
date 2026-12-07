import { describe, expect, it } from 'bun:test';
import type { CloudAdapter, CloudProviderName } from '../src/adapters/types';
import { ADAPTERS } from './helpers/local-engines';

/**
 * What a consumer relies on from a cloud adapter: the request goes to the
 * provider's endpoint (or to `baseURL` when one is configured), it carries the
 * API key and the extra headers, it names the model the router picked, and it
 * travels through the configured `fetch`. Every assertion reads the request
 * that the real AI SDK provider produced; nothing here is mocked at module level.
 */

interface CapturedRequest {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

function capturingFetch(sink: CapturedRequest[]): typeof globalThis.fetch {
  return Object.assign(
    (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      sink.push({
        url: input instanceof Request ? input.url : String(input),
        headers: Object.fromEntries(new Headers(init?.headers).entries()),
        body: typeof init?.body === 'string' ? init.body : '',
      });
      return Promise.resolve(new Response('{}', { status: 500 }));
    },
    { preconnect: (): void => {} },
  );
}

const cloudAdapters: readonly CloudAdapter[] = ADAPTERS.filter((a): a is CloudAdapter => a.kind === 'cloud');

/**
 * The URL prefix each provider is called at when no `baseURL` is configured.
 * For the four native SDK providers this is the SDK's own default; for the
 * OpenAI-compatible ones it is the base URL the adapter file declares.
 */
const DEFAULT_ENDPOINT: Readonly<Record<CloudProviderName, string>> = {
  anthropic: 'https://api.anthropic.com/v1/',
  openai: 'https://api.openai.com/v1/',
  google: 'https://generativelanguage.googleapis.com/v1beta/',
  mistral: 'https://api.mistral.ai/v1/',
  openrouter: 'https://openrouter.ai/api/v1/chat/completions',
  groq: 'https://api.groq.com/openai/v1/chat/completions',
  cerebras: 'https://api.cerebras.ai/v1/chat/completions',
  github: 'https://models.github.ai/inference/chat/completions',
  nvidia: 'https://integrate.api.nvidia.com/v1/chat/completions',
  sambanova: 'https://api.sambanova.ai/v1/chat/completions',
  hyperbolic: 'https://api.hyperbolic.xyz/v1/chat/completions',
};

const API_KEY = 'key-7f3a9c';
const SUFFIX = 'some-model-x1';

async function oneRequest(
  adapter: CloudAdapter,
  config: { baseURL?: string; headers?: Record<string, string> } = {},
): Promise<CapturedRequest> {
  const sink: CapturedRequest[] = [];
  const builder = adapter.createProvider({ apiKey: API_KEY, fetch: capturingFetch(sink), ...config });
  const model = builder.languageModel(SUFFIX, { hasGPU: false });
  // The 500 makes the call reject; the request it sent is what the test reads.
  await Promise.resolve(
    model.doGenerate({ prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] }),
  ).catch(() => {});
  expect(sink).toHaveLength(1);
  const request = sink[0];
  if (request === undefined) throw new Error('no request captured');
  return request;
}

describe('cloud adapters', () => {
  it('there is one cloud adapter for every cloud provider name', () => {
    const ids: string[] = cloudAdapters.map((a) => a.id);
    expect(ids.sort()).toEqual(Object.keys(DEFAULT_ENDPOINT).sort());
  });

  for (const adapter of cloudAdapters) {
    describe(adapter.id, () => {
      // No length assertion: a catalog can hold no entry for a provider (cerebras has none today).
      it('ships a catalog whose every entry is a cloud entry of this provider', () => {
        for (const entry of adapter.catalog) {
          expect(entry.provider).toBe(adapter.id);
          expect(entry.id.startsWith(`${adapter.id}/`)).toBe(true);
          expect(entry.local).toBe(false);
        }
      });

      it('builds a model that names the suffix and the provider', () => {
        const builder = adapter.createProvider({ apiKey: API_KEY, fetch: capturingFetch([]) });
        const model = builder.languageModel(SUFFIX, { hasGPU: false });
        expect(model.modelId).toBe(SUFFIX);
        expect(model.provider.startsWith(adapter.id)).toBe(true);
      });

      it('calls the provider endpoint with the API key and the model suffix', async () => {
        const request = await oneRequest(adapter);
        expect(request.url.startsWith(DEFAULT_ENDPOINT[adapter.id])).toBe(true);
        expect(Object.values(request.headers).some((value) => value.includes(API_KEY))).toBe(true);
        expect(`${request.url}\n${request.body}`).toContain(SUFFIX);
      });

      it('calls the configured baseURL instead of the default endpoint', async () => {
        const request = await oneRequest(adapter, { baseURL: 'https://proxy.example.test/gateway' });
        expect(request.url.startsWith('https://proxy.example.test/gateway/')).toBe(true);
      });

      it('sends the configured extra headers', async () => {
        const request = await oneRequest(adapter, { headers: { 'x-org-id': 'acme', 'x-trace': 'abc123' } });
        expect(request.headers['x-org-id']).toBe('acme');
        expect(request.headers['x-trace']).toBe('abc123');
      });
    });
  }
});
