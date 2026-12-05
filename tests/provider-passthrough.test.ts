import { describe, expect, it } from 'bun:test';
import { anthropicAdapter } from '../src/adapters/anthropic';
import { createOpenAICompatibleAdapter } from '../src/adapters/openai-compatible';

// Builds a mock fetch that satisfies the `typeof globalThis.fetch` shape
// (call signature + preconnect method) without leaking casts into src/.
// Tests are outside scripts/check-no-cast.ts scope.
type FetchImpl = (input: URL | RequestInfo, init?: RequestInit) => Promise<Response>;
function makeMockFetch(impl: FetchImpl): typeof globalThis.fetch {
  const fn = impl as unknown as typeof globalThis.fetch;
  (fn as unknown as { preconnect: () => void }).preconnect = () => undefined;
  return fn;
}

const noopResponse = (): Promise<Response> => Promise.resolve(new Response('{}', { status: 500 }));

async function swallow(p: PromiseLike<unknown>): Promise<void> {
  try {
    await p;
  } catch {
    // intentional — these tests force a 500 to short-circuit AI SDK parsing
  }
}

describe('ProviderApiConfig.fetch + headers pass-through', () => {
  it('forwards custom fetch to the native @ai-sdk/anthropic provider', async () => {
    let invoked = false;
    const mockFetch = makeMockFetch(() => {
      invoked = true;
      return noopResponse();
    });
    const builder = anthropicAdapter.createProvider({ apiKey: 'sk-test', fetch: mockFetch });
    await swallow(
      builder
        .languageModel('claude-sonnet-5-5', { hasGPU: false })
        .doGenerate({ prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] }),
    );
    expect(invoked).toBe(true);
  });

  it('forwards custom headers to the native @ai-sdk/anthropic provider', async () => {
    let capturedHeaders: Record<string, string> | undefined;
    const mockFetch = makeMockFetch((_url, init) => {
      capturedHeaders = Object.fromEntries(new Headers(init?.headers).entries());
      return noopResponse();
    });
    const builder = anthropicAdapter.createProvider({
      apiKey: 'sk-test',
      headers: { 'x-org-id': 'acme', 'x-trace': 'abc123' },
      fetch: mockFetch,
    });
    await swallow(
      builder
        .languageModel('claude-sonnet-5-5', { hasGPU: false })
        .doGenerate({ prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] }),
    );
    expect(capturedHeaders?.['x-org-id']).toBe('acme');
    expect(capturedHeaders?.['x-trace']).toBe('abc123');
  });

  it('forwards custom fetch + headers via the openai-compatible factory', async () => {
    let capturedHeaders: Record<string, string> | undefined;
    let invoked = false;
    const mockFetch = makeMockFetch((_url, init) => {
      invoked = true;
      capturedHeaders = Object.fromEntries(new Headers(init?.headers).entries());
      return noopResponse();
    });
    const adapter = createOpenAICompatibleAdapter({
      id: 'groq',
      defaultBaseURL: 'https://api.groq.com/openai/v1',
      catalog: [],
    });
    const builder = adapter.createProvider({
      apiKey: 'gsk-test',
      headers: { 'x-fingerprint': 'unit-test' },
      fetch: mockFetch,
    });
    await swallow(
      builder
        .languageModel('llama-3.3-70b-versatile', { hasGPU: false })
        .doGenerate({ prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] }),
    );
    expect(invoked).toBe(true);
    expect(capturedHeaders?.['x-fingerprint']).toBe('unit-test');
  });
});
