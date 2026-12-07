import { describe, expect, it } from 'bun:test';
import * as v from 'valibot';
import { type Config, ConfigSchema, ProviderApiConfigSchema, ProviderErrorShapeSchema } from '../src/schemas';
import { webllm } from './helpers/local-engines';

describe('ProviderApiConfigSchema', () => {
  it('accepts { apiKey } and { apiKey, baseURL }', () => {
    expect(v.safeParse(ProviderApiConfigSchema, { apiKey: 'sk-x' }).success).toBe(true);
    expect(v.safeParse(ProviderApiConfigSchema, { apiKey: 'sk-x', baseURL: 'https://x' }).success).toBe(true);
  });

  it('rejects missing apiKey', () => {
    const r = v.safeParse(ProviderApiConfigSchema, { baseURL: 'https://x' });
    expect(r.success).toBe(false);
  });

  it('rejects empty apiKey', () => {
    const r = v.safeParse(ProviderApiConfigSchema, { apiKey: '' });
    expect(r.success).toBe(false);
  });

  it('accepts a relative-path baseURL (Pattern C proxy use case)', () => {
    // Browser-side `baseURL: '/api/anthropic-proxy'` must parse — the
    // earlier strict `v.url()` rejected it, breaking the documented
    // proxy pattern. Validation is now non-empty-string only.
    expect(v.safeParse(ProviderApiConfigSchema, { apiKey: 'session-token', baseURL: '/api/proxy' }).success).toBe(true);
  });

  it('accepts headers as Record<string, string>', () => {
    const r = v.safeParse(ProviderApiConfigSchema, {
      apiKey: 'sk-x',
      headers: { 'X-Org-Id': 'acme', 'X-Trace': 'abc123' },
    });
    expect(r.success).toBe(true);
  });

  it('rejects headers with non-string values', () => {
    const r = v.safeParse(ProviderApiConfigSchema, {
      apiKey: 'sk-x',
      headers: { 'X-Org-Id': 42 as never },
    });
    expect(r.success).toBe(false);
  });

  it('accepts fetch as a function', () => {
    const r = v.safeParse(ProviderApiConfigSchema, {
      apiKey: 'sk-x',
      fetch: globalThis.fetch,
    });
    expect(r.success).toBe(true);
  });

  it('rejects fetch as a non-function', () => {
    const r = v.safeParse(ProviderApiConfigSchema, {
      apiKey: 'sk-x',
      fetch: 'https://example.com' as never,
    });
    expect(r.success).toBe(false);
  });
});

describe('ConfigSchema', () => {
  it('accepts cloud provider as string shorthand', () => {
    const r = v.safeParse(ConfigSchema, { providers: { anthropic: 'sk-test' } });
    expect(r.success).toBe(true);
  });

  it('accepts cloud provider as full object', () => {
    const r = v.safeParse(ConfigSchema, {
      providers: { openai: { apiKey: 'sk-test', baseURL: 'https://x' } },
    });
    expect(r.success).toBe(true);
  });

  it('rejects cloud provider as boolean', () => {
    const r = v.safeParse(ConfigSchema, { providers: { anthropic: true } });
    expect(r.success).toBe(false);
  });

  it('accepts local: a list of engines', () => {
    const r = v.safeParse(ConfigSchema, { providers: { local: [webllm] } });
    expect(r.success).toBe(true);
  });

  it('rejects the old local: true', () => {
    const r = v.safeParse(ConfigSchema, { providers: { local: true } });
    expect(r.success).toBe(false);
  });

  it('rejects local as a string', () => {
    const r = v.safeParse(ConfigSchema, { providers: { local: 'sk' } });
    expect(r.success).toBe(false);
  });

  it('accepts privacy + costCeiling + pin', () => {
    const r = v.safeParse(ConfigSchema, {
      providers: { anthropic: 'sk' },
      privacy: 'local',
      costCeiling: 'high',
      pin: 'anthropic/claude-sonnet-5-5',
    });
    expect(r.success).toBe(true);
  });

  it('rejects unknown privacy value', () => {
    const r = v.safeParse(ConfigSchema, {
      providers: { anthropic: 'sk' },
      privacy: 'cloud-only',
    });
    expect(r.success).toBe(false);
  });

  it('exposes a Config type via InferOutput', () => {
    const c: Config = { providers: { anthropic: 'sk' } };
    expect(c.providers.anthropic).toBe('sk');
  });
});

describe('ProviderErrorShapeSchema', () => {
  it('parses an error-like object with status', () => {
    const r = v.safeParse(ProviderErrorShapeSchema, {
      message: 'forbidden',
      status: 403,
    });
    expect(r.success).toBe(true);
    if (r.success) expect(r.output.status).toBe(403);
  });

  it('parses an error-like object with response.status', () => {
    const r = v.safeParse(ProviderErrorShapeSchema, {
      message: 'rate limit',
      response: { status: 429 },
    });
    expect(r.success).toBe(true);
    if (r.success) expect(r.output.response?.status).toBe(429);
  });

  it('parses an error-like object with no status fields', () => {
    const r = v.safeParse(ProviderErrorShapeSchema, { message: 'plain' });
    expect(r.success).toBe(true);
  });
});
