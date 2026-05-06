import { describe, expect, it } from 'bun:test';
import { Err, Ok, Result, type RouterResult } from '../src/result';

describe('Result lib (better-result wiring)', () => {
  it('Ok exposes value via .value and .unwrap()', () => {
    const r = new Ok(42);
    expect(r.isOk()).toBe(true);
    expect(r.isErr()).toBe(false);
    expect(r.value).toBe(42);
    expect(r.unwrap()).toBe(42);
  });

  it('Err exposes error via .error', () => {
    const r = new Err({ kind: 'auth' as const, cause: new Error('x') });
    expect(r.isErr()).toBe(true);
    expect(r.isOk()).toBe(false);
    expect(r.error.kind).toBe('auth');
  });

  it('match uses lowercase ok/err handler keys', () => {
    const ok = Result.ok(7);
    const err = Result.err({ kind: 'other' as const, cause: 'x' });
    expect(ok.match({ ok: (v) => v * 2, err: () => -1 })).toBe(14);
    expect(err.match({ ok: () => 'fallback', err: (e) => e.kind })).toBe('other');
  });

  it('Err short-circuits andThen chain', () => {
    let calls = 0;
    const start = Result.err<number, { kind: 'network'; cause: string }>({
      kind: 'network',
      cause: 'timeout',
    });
    const result = start.andThen((v) => {
      calls += 1;
      return Result.ok(v + 1);
    });
    expect(result.isErr()).toBe(true);
    expect(calls).toBe(0);
  });
});

describe('RouterResult alias compiles via the temp ClassifiedError shim', () => {
  it('produces a usable Result<number, RouterErrorClass>', () => {
    const fn = (): RouterResult<number> => Result.ok(1);
    const r = fn();
    expect(r.isOk()).toBe(true);
  });
});
