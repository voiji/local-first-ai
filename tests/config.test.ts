import { describe, expect, it } from 'bun:test';
import { resolveConfig } from '../src/config';
import {
  EmptyCandidatePoolError,
  InvalidProviderConfigError,
  MissingPinnedModelError,
  NoProvidersError,
} from '../src/errors';
import { ALL_LOCAL, transformersJs, webllm } from './helpers/local-engines';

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

  // `github` was a provider key until GitHub retired GitHub Models on 2026-07-30.
  // It is now an unknown key, and the schema drops an unknown key like any other.
  it('drops an unknown provider key: alone it leaves no provider', () => {
    expect(() => resolveConfig({ providers: { github: 'k' } })).toThrow(NoProvidersError);
  });

  it('drops an unknown provider key: beside a known one it adds nothing', () => {
    const r = resolveConfig({ providers: { github: 'k', anthropic: 'sk-test' } });
    expect(Object.keys(r.providers)).toEqual(['anthropic']);
    const providers = new Set([...r.registry.byId.values()].map((e) => e.provider));
    expect([...providers]).toEqual(['anthropic']);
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

  it('resolves successfully with every engine alone (webllm + prompt-api + transformers-js)', () => {
    const r = resolveConfig({ providers: { local: ALL_LOCAL } });
    expect([...r.localEngines.keys()]).toEqual(['webllm', 'transformers-js', 'prompt-api']);
    expect(r.registry.byId.size).toBeGreaterThan(0);
    for (const e of r.registry.byId.values()) {
      expect(['webllm', 'prompt-api', 'transformers-js']).toContain(e.provider);
    }
  });

  it('resolves one engine to a map of that engine alone', () => {
    const r = resolveConfig({ providers: { local: [webllm] } });
    expect([...r.localEngines.keys()]).toEqual(['webllm']);
    for (const e of r.registry.byId.values()) {
      expect(e.provider).toBe('webllm');
    }
  });

  it('an engine that is not passed is not in the map (opt-in)', () => {
    const r = resolveConfig({ providers: { local: [webllm, transformersJs] } });
    expect([...r.localEngines.keys()]).toEqual(['webllm', 'transformers-js']);
    const providers = new Set([...r.registry.byId.values()].map((e) => e.provider));
    expect(providers.has('webllm')).toBe(true);
    expect(providers.has('transformers-js')).toBe(true);
    expect(providers.has('prompt-api')).toBe(false);
  });

  it('local omitted yields an empty engine map', () => {
    const r = resolveConfig({ providers: { anthropic: 'sk-test' } });
    expect([...r.localEngines.keys()]).toEqual([]);
  });

  it('local: an empty list disables every local engine — same as omitted', () => {
    expect(() => resolveConfig({ providers: { local: [] } })).toThrow(NoProvidersError);
  });

  it("privacy: 'local' accepts a list with any engine", () => {
    const r = resolveConfig({ providers: { local: [transformersJs] }, privacy: 'local' });
    expect(r.localEngines.has('transformers-js')).toBe(true);
  });

  it("privacy: 'local' rejects a config with no engine", () => {
    expect(() => resolveConfig({ providers: { anthropic: 'sk-test' }, privacy: 'local' })).toThrow(
      EmptyCandidatePoolError,
    );
  });

  it("localPreference defaults to 'latency'", () => {
    const r = resolveConfig({ providers: { local: ALL_LOCAL } });
    expect(r.localPreference).toBe('latency');
  });

  it("localPreference accepts 'quality'", () => {
    const r = resolveConfig({ providers: { local: ALL_LOCAL }, localPreference: 'quality' });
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
      pin: 'anthropic/claude-sonnet-5-5',
    });
    expect(r.pin).toBe('anthropic/claude-sonnet-5-5');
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
