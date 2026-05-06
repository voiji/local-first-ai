import { describe, expect, it } from 'bun:test';
import {
  classifyError,
  EmptyCandidatePoolError,
  InvalidProviderConfigError,
  MissingPinnedModelError,
  NoProvidersError,
  RouterError,
} from '../src/errors';

describe('classifyError', () => {
  describe('non-Error inputs', () => {
    it("returns 'other' for non-Error values", () => {
      expect(classifyError('boom')).toBe('other');
      expect(classifyError(null)).toBe('other');
      expect(classifyError(undefined)).toBe('other');
      expect(classifyError(42)).toBe('other');
    });
  });

  describe('AbortError', () => {
    it("returns 'other' for DOMException AbortError", () => {
      const err = new DOMException('aborted', 'AbortError');
      expect(classifyError(err)).toBe('other');
    });
  });

  describe('status-code parsing', () => {
    it("returns 'auth' for 401 / 403", () => {
      expect(classifyError(Object.assign(new Error('x'), { status: 401 }))).toBe('auth');
      expect(classifyError(Object.assign(new Error('x'), { status: 403 }))).toBe('auth');
    });

    it("returns 'rate-limit' for 429", () => {
      expect(classifyError(Object.assign(new Error('x'), { status: 429 }))).toBe('rate-limit');
    });

    it("returns 'network' for 5xx", () => {
      expect(classifyError(Object.assign(new Error('x'), { status: 500 }))).toBe('network');
      expect(classifyError(Object.assign(new Error('x'), { status: 503 }))).toBe('network');
    });

    it('reads .response.status as a fallback', () => {
      const err = Object.assign(new Error('x'), { response: { status: 429 } });
      expect(classifyError(err)).toBe('rate-limit');
    });
  });

  describe('message-based fallback', () => {
    it("returns 'timeout' for messages containing 'timeout' or 'timed out'", () => {
      expect(classifyError(new Error('request timeout after 30s'))).toBe('timeout');
      expect(classifyError(new Error('connection timed out'))).toBe('timeout');
    });

    it("returns 'rate-limit' for messages containing 'rate limit' or 'quota'", () => {
      expect(classifyError(new Error('rate limit exceeded'))).toBe('rate-limit');
      expect(classifyError(new Error('quota exhausted for the day'))).toBe('rate-limit');
    });

    it("returns 'auth' for messages containing 'unauthorized' or 'forbidden'", () => {
      expect(classifyError(new Error('Unauthorized: bad key'))).toBe('auth');
      expect(classifyError(new Error('forbidden — wrong scope'))).toBe('auth');
    });

    it("falls through to 'other' for unrecognized messages", () => {
      expect(classifyError(new Error('something weird happened'))).toBe('other');
    });
  });

  describe('precedence', () => {
    it('status code wins over message text', () => {
      const err = Object.assign(new Error('rate limit hit'), { status: 401 });
      expect(classifyError(err)).toBe('auth');
    });
  });
});

describe('error classes', () => {
  it('RouterError exposes attempts and reason', () => {
    const e = new RouterError([], 'no-eligible-candidates');
    expect(e.name).toBe('RouterError');
    expect(e.reason).toBe('no-eligible-candidates');
    expect(e.attempts).toEqual([]);
    expect(e.message).toContain('no-eligible-candidates');
    expect(e.message).toContain('0 attempts');
  });

  it('NoProvidersError has expected name + message', () => {
    const e = new NoProvidersError();
    expect(e.name).toBe('NoProvidersError');
    expect(e.message).toMatch(/no providers/i);
  });

  it('InvalidProviderConfigError formats provider + message', () => {
    const e = new InvalidProviderConfigError('anthropic', 'expected boolean');
    expect(e.name).toBe('InvalidProviderConfigError');
    expect(e.message).toContain('anthropic');
    expect(e.message).toContain('expected boolean');
  });

  it('MissingPinnedModelError exposes id', () => {
    const e = new MissingPinnedModelError('foo/bar');
    expect(e.name).toBe('MissingPinnedModelError');
    expect(e.id).toBe('foo/bar');
    expect(e.message).toContain('foo/bar');
  });

  it('EmptyCandidatePoolError exposes reason', () => {
    const e = new EmptyCandidatePoolError('privacy filter');
    expect(e.name).toBe('EmptyCandidatePoolError');
    expect(e.reason).toBe('privacy filter');
    expect(e.message).toContain('privacy filter');
  });
});
