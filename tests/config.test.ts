import { describe, expect, it } from 'bun:test';
import { resolveConfig } from '../src/config';
import {
  EmptyCandidatePoolError,
  InvalidProviderConfigError,
  MissingPinnedModelError,
  NoProvidersError,
} from '../src/errors';

describe('resolveConfig', () => {
  it('throws NoProvidersError when providers is empty', () => {
    expect(() => resolveConfig({ providers: {} })).toThrow(NoProvidersError);
  });

  it('throws InvalidProviderConfigError when cloud provider is true', () => {
    expect(() => resolveConfig({ providers: { anthropic: true as never } })).toThrow(InvalidProviderConfigError);
  });

  it('throws InvalidProviderConfigError when local is a string', () => {
    expect(() => resolveConfig({ providers: { local: 'sk-test' as never } })).toThrow(InvalidProviderConfigError);
  });

  it('accepts string shorthand for cloud provider', () => {
    const r = resolveConfig({ providers: { anthropic: 'sk-test' } });
    expect(r.providers.anthropic).toEqual({ apiKey: 'sk-test' });
  });

  it('accepts full config object for cloud provider', () => {
    const r = resolveConfig({
      providers: { anthropic: { apiKey: 'sk-test', baseURL: 'https://x' } },
    });
    expect(r.providers.anthropic?.baseURL).toBe('https://x');
  });

  it('throws EmptyCandidatePoolError when privacy: local without local provider', () => {
    expect(() => resolveConfig({ providers: { anthropic: 'sk-test' }, privacy: 'local' })).toThrow(
      EmptyCandidatePoolError,
    );
  });

  it("rejects 'browser-direct' placeholder with InvalidProviderConfigError", () => {
    expect(() => resolveConfig({ providers: { anthropic: 'browser-direct' } })).toThrow(InvalidProviderConfigError);
  });

  it('rejects YOUR_API_KEY-style placeholders', () => {
    expect(() => resolveConfig({ providers: { openai: 'YOUR_API_KEY' } })).toThrow(InvalidProviderConfigError);
    expect(() => resolveConfig({ providers: { anthropic: 'placeholder' } })).toThrow(InvalidProviderConfigError);
  });

  it('resolves successfully with local: true alone (webllm + prompt-api + transformers-js)', () => {
    const r = resolveConfig({ providers: { local: true } });
    expect(r.providers.local).toEqual({ webllm: true, transformersJs: true, promptApi: true });
    expect(r.registry.byId.size).toBeGreaterThan(0);
    for (const e of r.registry.byId.values()) {
      expect(['webllm', 'prompt-api', 'transformers-js']).toContain(e.provider);
    }
  });

  it('resolves local object form to a normalized per-engine record', () => {
    const r = resolveConfig({ providers: { local: { webllm: true } } });
    expect(r.providers.local).toEqual({ webllm: true, transformersJs: false, promptApi: false });
    for (const e of r.registry.byId.values()) {
      expect(e.provider).toBe('webllm');
    }
  });

  it('local object with omitted keys disables those engines (opt-in)', () => {
    const r = resolveConfig({ providers: { local: { webllm: true, transformersJs: true } } });
    expect(r.providers.local).toEqual({ webllm: true, transformersJs: true, promptApi: false });
    const providers = new Set([...r.registry.byId.values()].map((e) => e.provider));
    expect(providers.has('webllm')).toBe(true);
    expect(providers.has('transformers-js')).toBe(true);
    expect(providers.has('prompt-api')).toBe(false);
  });

  it('local: false (or omitted) yields all-false normalized', () => {
    const r = resolveConfig({ providers: { anthropic: 'sk-test', local: false } });
    expect(r.providers.local).toEqual({ webllm: false, transformersJs: false, promptApi: false });
  });

  it('local: empty object disables every local engine — same as false', () => {
    expect(() => resolveConfig({ providers: { local: {} } })).toThrow(NoProvidersError);
  });

  it("privacy: 'local' accepts the object form when any engine is enabled", () => {
    const r = resolveConfig({ providers: { local: { transformersJs: true } }, privacy: 'local' });
    expect(r.providers.local.transformersJs).toBe(true);
  });

  it("privacy: 'local' rejects an empty/all-false local config", () => {
    expect(() => resolveConfig({ providers: { anthropic: 'sk-test' }, privacy: 'local' })).toThrow(
      EmptyCandidatePoolError,
    );
  });

  it("localPreference defaults to 'latency'", () => {
    const r = resolveConfig({ providers: { local: true } });
    expect(r.localPreference).toBe('latency');
  });

  it("localPreference accepts 'quality'", () => {
    const r = resolveConfig({ providers: { local: true }, localPreference: 'quality' });
    expect(r.localPreference).toBe('quality');
  });

  it('throws MissingPinnedModelError when pin references unknown id', () => {
    expect(() => resolveConfig({ providers: { anthropic: 'sk-test' }, pin: 'unknown/model' })).toThrow(
      MissingPinnedModelError,
    );
  });

  it('throws MissingPinnedModelError when pin has invalid format (no slash)', () => {
    expect(() => resolveConfig({ providers: { anthropic: 'sk-test' }, pin: 'no-slash' })).toThrow(
      MissingPinnedModelError,
    );
  });

  it('accepts pin to a model in the configured registry', () => {
    const r = resolveConfig({
      providers: { anthropic: 'sk-test' },
      pin: 'anthropic/claude-sonnet-4-6',
    });
    expect(r.pin).toBe('anthropic/claude-sonnet-4-6');
  });

  it('defaults: privacy=any, costCeiling=default', () => {
    const r = resolveConfig({ providers: { anthropic: 'sk-test' } });
    expect(r.privacy).toBe('any');
    expect(r.costCeiling).toBe('standard');
  });

  it('schema rejects unknown costCeiling value at the boundary', () => {
    expect(() =>
      resolveConfig({
        providers: { anthropic: 'sk-test' },
        costCeiling: 'reckless' as never,
      }),
    ).toThrow(InvalidProviderConfigError);
  });

  it('built registry contains 8 entries when both cloud providers configured', () => {
    const r = resolveConfig({
      providers: { anthropic: 'sk-test', openai: 'sk-test' },
    });
    expect(r.registry.byId.size).toBe(8);
  });

  it('built registry contains 4 entries when only one cloud provider configured', () => {
    const r = resolveConfig({
      providers: { anthropic: 'sk-test' },
    });
    expect(r.registry.byId.size).toBe(4);
  });
});
