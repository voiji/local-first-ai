import { describe, expect, it } from 'bun:test';
import { createRouter } from '../src';
import type { AvailabilitySnapshot } from '../src/availability';
import type { ModelId } from '../src/types/branded';
import { ALL_LOCAL, promptApi, transformersJs, webllm } from './helpers/local-engines';

/**
 * Construction-smoke tests for the archetypes shipped under
 * `examples/*.ts`. Each test mirrors the example's Config shape and
 * asserts that the router constructs without throwing — the example's
 * public-API contract holds.
 *
 * Doesn't run `doGenerate` (would require fetch mocks per provider).
 * Capability of the per-call code path is covered by the rest of the
 * test suite; this file's job is "is this consumer-shape acceptable?"
 *
 * If an example's config drifts from this shape, either the example
 * is stale OR the API changed in a way that should be intentional. The
 * smoke fires on both.
 */

const NO_DEVICE_AVAILABILITY: AvailabilitySnapshot = {
  device: { hasGPU: false, gpuMaxBuffer: 0 },
  cachedModels: new Set<ModelId>(),
};

describe('examples — construction smoke', () => {
  it('cloud-only.ts: single Anthropic key', () => {
    const r = createRouter({ providers: { anthropic: 'sk-ant-test' } });
    expect(r.model).toBeDefined();
    expect(r.control.current.get()).toBeDefined();
  });

  it('local-first.ts: hybrid cloud + local', () => {
    const r = createRouter(
      { providers: { anthropic: 'sk-ant-test', local: ALL_LOCAL } },
      { availability: NO_DEVICE_AVAILABILITY },
    );
    expect(r.model).toBeDefined();
    expect(r.control.current.get()).toBeDefined();
  });

  it('privacy-first.ts: local + privacy=local', () => {
    const r = createRouter(
      { providers: { local: ALL_LOCAL }, privacy: 'local' },
      { availability: NO_DEVICE_AVAILABILITY },
    );
    expect(r.model).toBeDefined();
    expect(r.control.current.get().local).toBe(true);
  });

  it("high-ambition.ts: costCeiling: 'high'", () => {
    const r = createRouter({
      providers: { anthropic: 'sk-ant-test', openai: 'sk-test' },
      costCeiling: 'high',
    });
    expect(r.model).toBeDefined();
  });

  it('pinned.ts: pin overrides ranking', () => {
    const r = createRouter({
      providers: { anthropic: 'sk-ant-test' },
      pin: 'anthropic/claude-sonnet-5-5',
    });
    expect(r.control.current.get().id).toBe('anthropic/claude-sonnet-5-5');
  });

  it('quality-override.ts: function form with ctx.required', () => {
    const r = createRouter({
      providers: { anthropic: 'sk-ant-test', openai: 'sk-test' },
      quality: (entry, ctx) => {
        if (ctx.required.tools && entry.provider === 'anthropic') return 0.95;
        return null;
      },
    });
    expect(r.model).toBeDefined();
  });

  it('specialized-routers.ts: with() derives a child router', () => {
    const root = createRouter({
      providers: { anthropic: 'sk-ant-test' },
      costCeiling: 'high',
    });
    const child = root.control.with({ costCeiling: 'standard' });
    expect(child.model).toBeDefined();
    expect(child.control.current.get()).toBeDefined();
  });

  it('capability-driven.ts: hybrid + capability-mismatch subscriber', () => {
    const r = createRouter({
      providers: { anthropic: 'sk-ant-test', openai: 'sk-test', local: ALL_LOCAL },
    });
    const unsub = r.control.on('capability-mismatch', () => {});
    expect(typeof unsub).toBe('function');
    unsub();
  });

  it('client-proxy.ts: baseURL routes via proxy, apiKey is a session token', () => {
    const r = createRouter({
      providers: { anthropic: { apiKey: 'session-token-not-a-real-key', baseURL: '/api/anthropic-proxy' } },
    });
    expect(r.model).toBeDefined();
  });

  it('observability.ts: all five event kinds subscribable', () => {
    const r = createRouter(
      { providers: { anthropic: 'sk-ant-test', openai: 'sk-test', local: ALL_LOCAL } },
      { availability: NO_DEVICE_AVAILABILITY },
    );
    const unsubs = [
      r.control.on('attempt', () => {}),
      r.control.on('upgrade', () => {}),
      r.control.on('prep-error', () => {}),
      r.control.on('prep-deferred', () => {}),
      r.control.on('capability-mismatch', () => {}),
    ];
    for (const u of unsubs) {
      expect(typeof u).toBe('function');
      u();
    }
  });

  it('prep-policies.ts: all three prep modes (string shorthand)', () => {
    const modes = ['sequential', 'concurrent', 'off'] as const;
    for (const mode of modes) {
      const r = createRouter({ providers: { anthropic: 'sk-ant-test', local: ALL_LOCAL } }, { prep: mode });
      expect(r.model).toBeDefined();
    }
  });

  it('prep-policies.ts: object form with budgetMs + respectsConnection', () => {
    const r = createRouter(
      { providers: { anthropic: 'sk-ant-test', local: ALL_LOCAL } },
      { prep: { mode: 'sequential', budgetMs: 30_000, respectsConnection: true } },
    );
    expect(r.model).toBeDefined();
  });

  it('playground.ts: maximum-surface config — every documented knob', () => {
    const r = createRouter(
      {
        providers: {
          anthropic: { apiKey: 'sk-ant-test' },
          openai: 'sk-test',
          local: [webllm, transformersJs, promptApi],
        },
        privacy: 'any',
        costCeiling: 'high',
        localPreference: 'quality',
        quality: {
          'webllm/Phi-4-mini-instruct-q4f16_1-MLC': 0.6,
        },
      },
      {
        availability: NO_DEVICE_AVAILABILITY,
        prep: { mode: 'concurrent', budgetMs: 90_000, respectsConnection: true },
      },
    );
    expect(r.model).toBeDefined();
    expect(r.control.current.get()).toBeDefined();
    expect(r.control.candidates.get().length).toBeGreaterThan(0);
  });
});
