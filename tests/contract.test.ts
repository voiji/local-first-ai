/**
 * DESIGN.md contract test. Asserts the public API matches the spec
 * documented in docs/DESIGN.md without depending on implementation
 * details. Catches regressions like:
 *   - 'attempt' event documented but never emitted (Slice 1-6 regression)
 *   - Control.on() split into onUpgrade/onAttempt (Slice 3 regression)
 *   - Signal contract violations
 *
 * Update only when DESIGN.md itself changes — this is the canary.
 */
import { describe, expect, it } from 'bun:test';
import {
  type AttemptEvent,
  classifyError,
  createRouter,
  EmptyCandidatePoolError,
  type ErrorClass,
  InvalidConfigError,
  InvalidProviderConfigError,
  MissingPinnedModelError,
  NoProvidersError,
  RouterError,
  type UpgradeEvent,
} from '../src';

describe('DESIGN.md§29 — createRouter signature', () => {
  it('returns { model, control }', () => {
    const r = createRouter({ providers: { anthropic: 'sk-test' } });
    expect(r).toHaveProperty('model');
    expect(r).toHaveProperty('control');
  });

  it("model is a LanguageModelV4 (specificationVersion === 'v4')", () => {
    const r = createRouter({ providers: { anthropic: 'sk-test' } });
    expect(r.model.specificationVersion).toBe('v4');
    expect(typeof r.model.doGenerate).toBe('function');
    expect(typeof r.model.doStream).toBe('function');
  });
});

describe('DESIGN.md§47-57 — Control shape', () => {
  it('exposes status / current / progress / candidates signals', () => {
    const r = createRouter({ providers: { anthropic: 'sk-test' } });
    for (const name of ['status', 'current', 'progress', 'candidates'] as const) {
      const sig = (r.control as unknown as Record<string, { get: unknown; subscribe: unknown }>)[name];
      expect(sig).toBeDefined();
      expect(typeof sig?.get).toBe('function');
      expect(typeof sig?.subscribe).toBe('function');
    }
  });

  it('exposes with(overrides) method', () => {
    const r = createRouter({ providers: { anthropic: 'sk-test' } });
    expect(typeof r.control.with).toBe('function');
    const child = r.control.with({ costCeiling: 'high' });
    expect(child).toHaveProperty('model');
    expect(child).toHaveProperty('control');
  });

  it('exposes on(event, handler) — single overloaded method per DESIGN§55-56', () => {
    const r = createRouter({ providers: { anthropic: 'sk-test' } });
    expect(typeof r.control.on).toBe('function');
    // Both event names accepted; both return unsubscribe.
    const off1 = r.control.on('upgrade', (_e: UpgradeEvent) => {});
    const off2 = r.control.on('attempt', (_e: AttemptEvent) => {});
    expect(typeof off1).toBe('function');
    expect(typeof off2).toBe('function');
    off1();
    off2();
  });
});

describe('DESIGN.md§188 — Signal<T> contract', () => {
  it('subscribe fires only on change (not synchronously on subscription)', () => {
    const r = createRouter({ providers: { anthropic: 'sk-test' } });
    let calls = 0;
    const off = r.control.status.subscribe(() => {
      calls++;
    });
    // status hasn't changed, no synchronous fire.
    expect(calls).toBe(0);
    off();
  });

  it('get() returns immutable snapshots — successive reads compare with === when unchanged', () => {
    const r = createRouter({ providers: { anthropic: 'sk-test' } });
    const a = r.control.candidates.get();
    const b = r.control.candidates.get();
    // Same reference because state hasn't changed.
    expect(a).toBe(b);
  });
});

describe('DESIGN.md§51 — candidates entry shape', () => {
  it('every entry has { id, score, available }; score in [0, 1]; available is boolean', () => {
    const r = createRouter({ providers: { anthropic: 'sk-test' } });
    const cs = r.control.candidates.get();
    expect(cs.length).toBeGreaterThan(0);
    for (const c of cs) {
      expect(typeof c.id).toBe('string');
      expect(typeof c.score).toBe('number');
      expect(c.score).toBeGreaterThanOrEqual(0);
      expect(c.score).toBeLessThanOrEqual(1);
      expect(typeof c.available).toBe('boolean');
    }
  });
});

describe('DESIGN.md§148-156 — error classes', () => {
  it('exports the five construction-time error classes', () => {
    // Sanity: the classes are reachable.
    expect(NoProvidersError).toBeDefined();
    expect(InvalidConfigError).toBeDefined();
    expect(InvalidProviderConfigError).toBeDefined();
    expect(MissingPinnedModelError).toBeDefined();
    expect(EmptyCandidatePoolError).toBeDefined();
  });

  it('RouterError carries attempts: Array<{ candidate, error, classification }>', () => {
    const e = new RouterError(
      [
        {
          candidate: 'a/x',
          error: new Error('boom'),
          classification: { kind: 'network', cause: new Error('boom') },
          durationMs: 1,
        },
      ],
      'all-exhausted',
    );
    expect(e.attempts).toHaveLength(1);
    const first = e.attempts[0];
    expect(first?.candidate).toBe('a/x');
    expect(first?.classification.kind).toBe('network');
  });

  it('classifyError returns one of the documented ErrorClass values', () => {
    const allowed: ErrorClass[] = [
      'auth',
      'network',
      'rate-limit',
      'capability',
      'resource',
      'permission',
      'timeout',
      'other',
    ];
    const result = classifyError(new Error('boom'));
    expect(allowed).toContain(result.kind);
  });
});

describe('DESIGN.md§156-169 — construction-time error semantics', () => {
  it('throws NoProvidersError when providers is empty', () => {
    expect(() => createRouter({ providers: {} })).toThrow(NoProvidersError);
  });

  it("throws EmptyCandidatePoolError on privacy:'local' without local provider", () => {
    expect(() => createRouter({ providers: { anthropic: 'sk-test' }, privacy: 'local' })).toThrow(
      EmptyCandidatePoolError,
    );
  });

  it('throws MissingPinnedModelError on pin to unknown id', () => {
    expect(() => createRouter({ providers: { anthropic: 'sk-test' }, pin: 'unknown/model' })).toThrow(
      MissingPinnedModelError,
    );
  });
});

describe('DESIGN.md§44 — pin via canonical provider/model id', () => {
  it('pin against an existing entry shows up as control.current', () => {
    const r = createRouter({
      providers: { anthropic: 'sk-test' },
      pin: 'anthropic/claude-sonnet-5-5',
    });
    expect(r.control.current.get().id).toBe('anthropic/claude-sonnet-5-5');
  });
});
