import { afterEach, describe, expect, it } from 'bun:test';
import {
  extractGitHub,
  extractGoogle,
  extractGroq,
  extractIdsOnly,
  extractMistral,
  extractOpenRouter,
  fetchProbeFacts,
  type ProviderProbe,
} from '../scripts/provider-probes';
import githubFixture from './fixtures/github-models.json';
import googleFixture from './fixtures/google-models.json';
import groqFixture from './fixtures/groq-models.json';
import mistralFixture from './fixtures/mistral-models.json';
import openrouterFixture from './fixtures/openrouter-models.json';

describe('extractOpenRouter', () => {
  const facts = extractOpenRouter(openrouterFixture);

  it('returns one entry per fixture model keyed by suffix id', () => {
    expect(facts.size).toBe(3);
    expect(facts.has('deepseek/deepseek-v4-flash:free')).toBe(true);
    expect(facts.has('nvidia/nemotron-3-super-120b-a12b:free')).toBe(true);
    expect(facts.has('meta-llama/llama-3.3-70b-instruct:free')).toBe(true);
  });

  it('maps context_length → contextWindow', () => {
    expect(facts.get('deepseek/deepseek-v4-flash:free')?.contextWindow).toBe(256_000);
    expect(facts.get('meta-llama/llama-3.3-70b-instruct:free')?.contextWindow).toBe(65_536);
  });

  it("infers tools=true when supported_parameters[] includes 'tools'", () => {
    expect(facts.get('deepseek/deepseek-v4-flash:free')?.tools).toBe(true);
    expect(facts.get('nvidia/nemotron-3-super-120b-a12b:free')?.tools).toBe(true);
  });

  it("infers vision=false when input_modalities[] excludes 'image'", () => {
    // All fixture entries are text-only.
    expect(facts.get('deepseek/deepseek-v4-flash:free')?.vision).toBe(false);
  });

  it("infers costTier='free' when both prompt and completion pricing are '0'", () => {
    expect(facts.get('deepseek/deepseek-v4-flash:free')?.costTier).toBe('free');
    expect(facts.get('meta-llama/llama-3.3-70b-instruct:free')?.costTier).toBe('free');
  });

  it('derives costTier from non-zero pricing via the AA blended-band rule', () => {
    // prompt 0.000001 + completion 0.000002 per token,
    // blended 3:1 = (3*1e-6 + 2e-6)/4 = 1.25e-6/token = $1.25/M.
    // $1.25 lands in the 'low' band (< $2/M). High-priced entry tests
    // the upper band ($> $8/M).
    const paid = {
      data: [
        {
          id: 'paid/low',
          context_length: 8000,
          architecture: { input_modalities: ['text'] },
          supported_parameters: ['tools'],
          pricing: { prompt: '0.000001', completion: '0.000002' },
        },
        {
          id: 'paid/high',
          context_length: 8000,
          architecture: { input_modalities: ['text'] },
          supported_parameters: ['tools'],
          pricing: { prompt: '0.000015', completion: '0.000075' },
        },
      ],
    };
    const out = extractOpenRouter(paid);
    expect(out.get('paid/low')?.costTier).toBe('low');
    expect(out.get('paid/high')?.costTier).toBe('high');
  });

  it('leaves costTier undefined when pricing is missing or non-numeric', () => {
    const incomplete = {
      data: [{ id: 'no-price/model', context_length: 8000, supported_parameters: ['tools'] }],
    };
    expect(extractOpenRouter(incomplete).get('no-price/model')?.costTier).toBeUndefined();
  });

  it('throws on unexpected response shape', () => {
    expect(() => extractOpenRouter({ data: [{ id: 42 }] })).toThrow();
    expect(() => extractOpenRouter({ wrong: 'shape' })).toThrow();
  });
});

describe('extractGitHub', () => {
  const facts = extractGitHub(githubFixture);

  it('returns one entry per fixture model keyed by id', () => {
    expect(facts.size).toBe(3);
    expect(facts.has('openai/gpt-4o-mini')).toBe(true);
    expect(facts.has('meta/llama-3.3-70b-instruct')).toBe(true);
    expect(facts.has('microsoft/phi-4')).toBe(true);
  });

  it('maps limits.max_input_tokens → contextWindow', () => {
    expect(facts.get('openai/gpt-4o-mini')?.contextWindow).toBe(131_072);
    expect(facts.get('meta/llama-3.3-70b-instruct')?.contextWindow).toBe(128_000);
    expect(facts.get('microsoft/phi-4')?.contextWindow).toBe(16_384);
  });

  it("infers tools=true when capabilities[] includes 'tool-calling'", () => {
    expect(facts.get('openai/gpt-4o-mini')?.tools).toBe(true);
  });

  it("infers tools=false when capabilities[] lacks 'tool-calling'", () => {
    // Llama-3.3-70B on GitHub Models is NOT advertised as tool-calling
    // capable — only `agentsV2` and `streaming`. This is the silent bug
    // the deterministic pivot caught; tests guard against regression.
    expect(facts.get('meta/llama-3.3-70b-instruct')?.tools).toBe(false);
    // Phi-4 has empty capabilities[] → tools also false.
    expect(facts.get('microsoft/phi-4')?.tools).toBe(false);
  });

  it("infers vision=true when input_modalities[] includes 'image'", () => {
    expect(facts.get('openai/gpt-4o-mini')?.vision).toBe(true);
  });

  it('infers vision=false when input_modalities[] is text-only', () => {
    expect(facts.get('meta/llama-3.3-70b-instruct')?.vision).toBe(false);
    expect(facts.get('microsoft/phi-4')?.vision).toBe(false);
  });

  it("sets costTier='free' unconditionally (GitHub Models standard tier)", () => {
    for (const id of facts.keys()) expect(facts.get(id)?.costTier).toBe('free');
  });
});

describe('extractGroq', () => {
  const facts = extractGroq(groqFixture);

  it('returns one entry per ACTIVE model, skipping inactive', () => {
    // Fixture has 4 models; the deprecated-old-model has active=false.
    expect(facts.size).toBe(3);
    expect(facts.has('qwen/qwen3.8-27b')).toBe(true);
    expect(facts.has('openai/gpt-oss-120b')).toBe(true);
    expect(facts.has('openai/gpt-oss-20b')).toBe(true);
    expect(facts.has('deprecated-old-model')).toBe(false);
  });

  it('maps context_window → contextWindow', () => {
    expect(facts.get('qwen/qwen3.8-27b')?.contextWindow).toBe(131_072);
    expect(facts.get('openai/gpt-oss-120b')?.contextWindow).toBe(131_072);
  });

  it('leaves tools/vision/costTier undefined (Groq does not expose them in /models)', () => {
    const entry = facts.get('qwen/qwen3.8-27b');
    expect(entry?.tools).toBeUndefined();
    expect(entry?.vision).toBeUndefined();
    expect(entry?.costTier).toBeUndefined();
  });
});

describe('extractMistral', () => {
  const facts = extractMistral(mistralFixture);

  it('returns one entry per non-deprecated model', () => {
    // Fixture has 4 models; deprecated-old-mistral has deprecation set.
    expect(facts.size).toBe(3);
    expect(facts.has('mistral-large-latest')).toBe(true);
    expect(facts.has('pixtral-large-latest')).toBe(true);
    expect(facts.has('mistral-small-latest')).toBe(true);
    expect(facts.has('deprecated-old-mistral')).toBe(false);
  });

  it('maps max_context_length → contextWindow', () => {
    expect(facts.get('mistral-large-latest')?.contextWindow).toBe(131_072);
    expect(facts.get('mistral-small-latest')?.contextWindow).toBe(32_768);
  });

  it('maps capabilities.function_calling → tools', () => {
    expect(facts.get('mistral-large-latest')?.tools).toBe(true);
    expect(facts.get('pixtral-large-latest')?.tools).toBe(true);
  });

  it('maps capabilities.vision → vision', () => {
    expect(facts.get('pixtral-large-latest')?.vision).toBe(true);
    expect(facts.get('mistral-large-latest')?.vision).toBe(false);
    expect(facts.get('mistral-small-latest')?.vision).toBe(false);
  });

  it('leaves costTier undefined (Mistral /models does not expose pricing)', () => {
    for (const id of facts.keys()) expect(facts.get(id)?.costTier).toBeUndefined();
  });
});

describe('extractGoogle', () => {
  const facts = extractGoogle(googleFixture);

  it('strips "models/" prefix and keys by bare suffix', () => {
    expect(facts.has('gemini-2.5-flash')).toBe(true);
    expect(facts.has('gemini-2.5-pro')).toBe(true);
    expect(facts.has('models/gemini-2.5-flash')).toBe(false);
  });

  it('skips embedding-only models (no generateContent in supportedGenerationMethods)', () => {
    // embedding-001 has only `embedContent`; not a chat model.
    expect(facts.has('embedding-001')).toBe(false);
  });

  it('maps inputTokenLimit → contextWindow', () => {
    expect(facts.get('gemini-2.5-flash')?.contextWindow).toBe(1_048_576);
    expect(facts.get('gemini-2.5-pro')?.contextWindow).toBe(2_097_152);
  });

  it('leaves tools/vision/costTier undefined (Google /models does not expose them)', () => {
    const entry = facts.get('gemini-2.5-flash');
    expect(entry?.tools).toBeUndefined();
    expect(entry?.vision).toBeUndefined();
    expect(entry?.costTier).toBeUndefined();
  });
});

describe('extractIdsOnly', () => {
  it('returns one entry per model with no facts attached', () => {
    const raw = { data: [{ id: 'foo/bar' }, { id: 'baz/qux' }] };
    const facts = extractIdsOnly(raw);
    expect(facts.size).toBe(2);
    expect(facts.get('foo/bar')).toEqual({});
    expect(facts.get('baz/qux')).toEqual({});
  });

  it('throws on missing data[] wrapper', () => {
    expect(() => extractIdsOnly({ models: [] })).toThrow();
  });
});

describe('fetchProbeFacts: what an error names', () => {
  const realFetch = globalThis.fetch;
  const KEY_ENV = 'PROVIDER_PROBES_TEST_KEY';
  // A made-up value that only this test sets. It is not a provider key.
  const FAKE_KEY = 'fake-key-0123456789';
  afterEach(() => {
    globalThis.fetch = realFetch;
    delete process.env[KEY_ENV];
  });

  function answer(body: string, init: ResponseInit): void {
    globalThis.fetch = Object.assign(async (): Promise<Response> => new Response(body, init), {
      preconnect: (): void => {},
    });
  }

  const probe: ProviderProbe = {
    id: 'test',
    listingUrl: 'https://listing.example/models',
    authEnv: KEY_ENV,
    extract: extractIdsOnly,
  };

  it('a 200 answer that is not JSON names the URL, the status, the content type and the body', async () => {
    // GitHub Models answered this way on 2026-12-08: a bare `OK` as text/plain.
    process.env[KEY_ENV] = FAKE_KEY;
    answer('OK', { status: 200, headers: { 'content-type': 'text/plain' } });
    const r = await fetchProbeFacts(probe);
    expect(r.ok).toBe(false);
    expect(r.error).toBe(
      'HTTP 200 fetching https://listing.example/models: the body is not JSON (content-type text/plain): OK',
    );
  });

  it('an HTTP error names the body, with the key taken out', async () => {
    // Google answered 400 API_KEY_INVALID on 2026-12-08. A body that echoes the key must not print it.
    process.env[KEY_ENV] = FAKE_KEY;
    answer(`{"error": {"message": "API key not valid: ${FAKE_KEY}"}}`, { status: 400, statusText: 'Bad Request' });
    const r = await fetchProbeFacts(probe);
    expect(r.ok).toBe(false);
    expect(r.error).toBe(
      'HTTP 400 Bad Request fetching https://listing.example/models: {"error": {"message": "API key not valid: <redacted>"}}',
    );
    expect(r.error).not.toContain(FAKE_KEY);
  });

  it('a key with spaces around it in the environment is still taken out of the body', async () => {
    // A quoted .env value can keep spaces. fetch trims a header value, so a provider echoes the trimmed key.
    process.env[KEY_ENV] = `  ${FAKE_KEY} `;
    answer(`{"error": {"message": "API key not valid: ${FAKE_KEY}"}}`, { status: 400, statusText: 'Bad Request' });
    const r = await fetchProbeFacts(probe);
    expect(r.ok).toBe(false);
    expect(r.error).not.toContain(FAKE_KEY);
    expect(r.error).toContain('<redacted>');
  });
});
