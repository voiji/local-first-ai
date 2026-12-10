import { describe, expect, it } from 'bun:test';
import type { LanguageModelV4CallOptions } from '@ai-sdk/provider';
import { createRouter } from '../src';
import { ALL_LOCAL } from './helpers/local-engines';
import { offlineAnthropic, offlineFetch } from './helpers/offline-provider';

const callOptions = (): LanguageModelV4CallOptions => ({
  prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
});

describe('createRouter()', () => {
  it('returns a v4-spec model + control surface', () => {
    const r = createRouter({ providers: { anthropic: offlineAnthropic } });
    expect(r.model.specificationVersion).toBe('v4');
    expect(r.model.provider).toBe('local-first-ai');
    expect(typeof r.control.status.get).toBe('function');
    expect(typeof r.control.current.get).toBe('function');
    expect(typeof r.control.progress.get).toBe('function');
    expect(typeof r.control.candidates.get).toBe('function');
  });

  it("status is 'ready' (no preparation in Slice 1)", () => {
    const r = createRouter({ providers: { anthropic: offlineAnthropic } });
    expect(r.control.status.get()).toBe('ready');
  });

  it('progress is null (no progressive enhancement in Slice 1)', () => {
    const r = createRouter({ providers: { anthropic: offlineAnthropic } });
    expect(r.control.progress.get()).toBeNull();
  });

  it('candidates reflects ranked entries from the resolved registry', () => {
    const r = createRouter({ providers: { anthropic: offlineAnthropic }, costCeiling: 'high' });
    const cs = r.control.candidates.get();
    expect(cs.length).toBeGreaterThan(0);
    for (let i = 1; i < cs.length; i++) {
      const prev = cs[i - 1];
      const cur = cs[i];
      if (prev !== undefined && cur !== undefined) {
        expect(prev.score).toBeGreaterThanOrEqual(cur.score);
      }
    }
    for (const c of cs) {
      expect(c.id.startsWith('anthropic/')).toBe(true);
      expect(typeof c.score).toBe('number');
      expect(c.available).toBe(true);
    }
  });

  it("candidates respects costCeiling: 'standard' (frontier excluded)", () => {
    const r = createRouter({ providers: { anthropic: offlineAnthropic } });
    const cs = r.control.candidates.get();
    for (const c of cs) {
      expect(c.id).not.toBe('anthropic/claude-fable-5-2');
    }
  });

  it('current names the highest-ranked currently-available candidate', () => {
    const r = createRouter({ providers: { anthropic: offlineAnthropic }, costCeiling: 'high' });
    const cur = r.control.current.get();
    expect(cur.id).toBe('anthropic/claude-fable-5-2');
    expect(cur.provider).toBe('anthropic');
    expect(cur.local).toBe(false);
  });

  it('control.on(event, handler) returns unsubscribe functions', () => {
    const r = createRouter({ providers: { anthropic: offlineAnthropic } });
    const off1 = r.control.on('upgrade', () => {});
    const off2 = r.control.on('attempt', () => {});
    expect(typeof off1).toBe('function');
    expect(typeof off2).toBe('function');
    off1();
    off2();
  });

  it('forwards availability.promptApi flag to the live snapshot (Slice 6.4 regression)', () => {
    const r = createRouter(
      { providers: { local: ALL_LOCAL } },
      {
        availability: {
          device: { hasGPU: true, gpuMaxBuffer: 4_000_000_000 },
          cachedModels: new Set(),
          promptApi: true,
        },
      },
    );
    expect(r.control.current.get().id).toBe('prompt-api/text');
  });

  it('control.with returns a child { model, control } that shares the parent registry', () => {
    const r = createRouter({ providers: { anthropic: offlineAnthropic } });
    const child = r.control.with({ costCeiling: 'high' });
    expect(child.model.specificationVersion).toBe('v4');
    expect(typeof child.control.current.get).toBe('function');
  });

  it('forwards construction errors from resolveConfig', () => {
    expect(() => createRouter({ providers: {} })).toThrow();
  });

  it('rejects doGenerate with an upstream error when providers reject (offline fetch, no network)', async () => {
    const r = createRouter({ providers: { anthropic: { apiKey: 'invalid-key-no-real-call', fetch: offlineFetch } } });
    await expect(r.model.doGenerate(callOptions())).rejects.toThrow();
  });
});
