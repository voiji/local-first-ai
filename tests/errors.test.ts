import { afterEach, describe, expect, it, setSystemTime } from 'bun:test';
import { APICallError } from '@ai-sdk/provider';
import * as fc from 'fast-check';
import {
  classifyError,
  EmptyCandidatePoolError,
  failedFinishError,
  InvalidConfigError,
  InvalidProviderConfigError,
  isAbort,
  isFailedFinish,
  MissingPinnedModelError,
  NoProvidersError,
  RouterError,
} from '../src/errors';

describe('classifyError', () => {
  describe('non-Error inputs', () => {
    it("returns kind='other' for non-Error values", () => {
      expect(classifyError('boom').kind).toBe('other');
      expect(classifyError(null).kind).toBe('other');
      expect(classifyError(undefined).kind).toBe('other');
      expect(classifyError(42).kind).toBe('other');
    });
  });

  describe('AbortError', () => {
    it("returns kind='other' for DOMException AbortError", () => {
      const err = new DOMException('aborted', 'AbortError');
      expect(classifyError(err).kind).toBe('other');
    });

    it("returns kind='other' for a plain Error named AbortError, even with a retryable status", () => {
      const err = Object.assign(new Error('x'), { name: 'AbortError', status: 429 });
      expect(classifyError(err)).toEqual({ kind: 'other', cause: err });
    });
  });

  describe('status-code parsing', () => {
    it("returns kind='auth' for 401 / 403", () => {
      expect(classifyError(Object.assign(new Error('x'), { status: 401 })).kind).toBe('auth');
      expect(classifyError(Object.assign(new Error('x'), { status: 403 })).kind).toBe('auth');
    });

    it("returns kind='rate-limit' for 429", () => {
      const r = classifyError(Object.assign(new Error('x'), { status: 429 }));
      expect(r.kind).toBe('rate-limit');
      expect(r.status).toBe(429);
    });

    it("returns kind='network' for 5xx", () => {
      expect(classifyError(Object.assign(new Error('x'), { status: 500 })).kind).toBe('network');
      expect(classifyError(Object.assign(new Error('x'), { status: 503 })).kind).toBe('network');
    });

    it('reads .response.status as a fallback', () => {
      const err = Object.assign(new Error('x'), { response: { status: 429 } });
      const r = classifyError(err);
      expect(r.kind).toBe('rate-limit');
      expect(r.status).toBe(429);
    });

    it('reads APICallError.statusCode (ai-sdk provider error shape)', () => {
      const err = new APICallError({
        message: 'rate limit',
        url: 'https://api.example/v1/messages',
        requestBodyValues: {},
        statusCode: 429,
        isRetryable: true,
      });
      const r = classifyError(err);
      expect(r.kind).toBe('rate-limit');
      expect(r.status).toBe(429);
    });

    it("classifies APICallError statusCode 503 as 'network'", () => {
      const err = new APICallError({
        message: 'upstream down',
        url: 'https://api.example/v1/messages',
        requestBodyValues: {},
        statusCode: 503,
        isRetryable: true,
      });
      expect(classifyError(err).kind).toBe('network');
    });
  });

  describe('message-based fallback', () => {
    it("returns kind='timeout' for messages containing 'timeout' or 'timed out'", () => {
      expect(classifyError(new Error('request timeout after 30s')).kind).toBe('timeout');
      expect(classifyError(new Error('connection timed out')).kind).toBe('timeout');
    });

    it("returns kind='rate-limit' for messages containing 'rate limit' or 'quota'", () => {
      expect(classifyError(new Error('rate limit exceeded')).kind).toBe('rate-limit');
      expect(classifyError(new Error('quota exhausted for the day')).kind).toBe('rate-limit');
    });

    it("returns kind='auth' for messages containing 'unauthorized' or 'forbidden'", () => {
      expect(classifyError(new Error('Unauthorized: bad key')).kind).toBe('auth');
      expect(classifyError(new Error('forbidden — wrong scope')).kind).toBe('auth');
    });

    it("falls through to kind='other' for unrecognized messages", () => {
      expect(classifyError(new Error('something weird happened')).kind).toBe('other');
    });
  });

  describe('precedence', () => {
    it('status code wins over message text', () => {
      const err = Object.assign(new Error('rate limit hit'), { status: 401 });
      expect(classifyError(err).kind).toBe('auth');
    });
  });

  describe('Retry-After extraction', () => {
    it('reads integer-seconds Retry-After from APICallError responseHeaders', () => {
      const err = new APICallError({
        message: 'rate limit',
        url: 'https://api.example/v1/messages',
        requestBodyValues: {},
        statusCode: 429,
        responseHeaders: { 'retry-after': '120' },
        isRetryable: true,
      });
      const r = classifyError(err);
      expect(r.kind).toBe('rate-limit');
      expect(r.retryAfterMs).toBe(120_000);
    });

    it('reads Retry-After case-insensitively', () => {
      const err = new APICallError({
        message: 'rate limit',
        url: 'https://api.example/v1/messages',
        requestBodyValues: {},
        statusCode: 429,
        responseHeaders: { 'Retry-After': '60' },
        isRetryable: true,
      });
      expect(classifyError(err).retryAfterMs).toBe(60_000);
    });

    it('reads Retry-After from axios-shaped .response.headers', () => {
      const err = Object.assign(new Error('rate limit'), {
        status: 429,
        response: { status: 429, headers: { 'retry-after': '45' } },
      });
      expect(classifyError(err).retryAfterMs).toBe(45_000);
    });

    // The two date tests pin the system clock, so no stall of the machine
    // between two reads of `Date.now()` can move the result.
    afterEach(() => {
      setSystemTime();
    });

    it('parses HTTP-date Retry-After as milliseconds-from-now', () => {
      setSystemTime(new Date(1_700_000_000_000));
      const futureDate = new Date(Date.now() + 90_000).toUTCString();
      const err = new APICallError({
        message: 'rate limit',
        url: 'https://api.example/v1/messages',
        requestBodyValues: {},
        statusCode: 429,
        responseHeaders: { 'retry-after': futureDate },
        isRetryable: true,
      });
      const r = classifyError(err);
      // The clock is pinned to a whole second, so the date is exactly 90 s ahead.
      expect(r.retryAfterMs).toBe(90_000);
    });

    it('clamps past HTTP-date Retry-After to 0', () => {
      setSystemTime(new Date(1_700_000_000_000));
      const pastDate = new Date(Date.now() - 60_000).toUTCString();
      const err = new APICallError({
        message: 'rate limit',
        url: 'https://api.example/v1/messages',
        requestBodyValues: {},
        statusCode: 429,
        responseHeaders: { 'retry-after': pastDate },
        isRetryable: true,
      });
      expect(classifyError(err).retryAfterMs).toBe(0);
    });

    it('leaves retryAfterMs undefined when header is missing', () => {
      const err = new APICallError({
        message: 'rate limit',
        url: 'https://api.example/v1/messages',
        requestBodyValues: {},
        statusCode: 429,
        isRetryable: true,
      });
      expect(classifyError(err).retryAfterMs).toBeUndefined();
    });

    it('leaves retryAfterMs undefined when header is non-numeric and non-date', () => {
      const err = new APICallError({
        message: 'rate limit',
        url: 'https://api.example/v1/messages',
        requestBodyValues: {},
        statusCode: 429,
        responseHeaders: { 'retry-after': 'nonsense' },
        isRetryable: true,
      });
      expect(classifyError(err).retryAfterMs).toBeUndefined();
    });
  });

  describe('cause preservation', () => {
    it('returns the original error as cause', () => {
      const original = Object.assign(new Error('boom'), { status: 500 });
      const r = classifyError(original);
      expect(r.cause).toBe(original);
    });
  });

  describe('property: total function (never throws)', () => {
    it('handles arbitrary error-shape inputs', () => {
      const samples: unknown[] = [
        null,
        undefined,
        0,
        '',
        'string',
        { foo: 1 },
        new Error(''),
        new TypeError('x'),
        Object.assign(new Error('x'), { status: 'not-a-number' }),
        Object.assign(new Error('x'), { response: 'not-an-object' }),
        Object.assign(new Error('x'), { response: { status: 'nope' } }),
      ];
      for (const s of samples) {
        expect(() => classifyError(s)).not.toThrow();
      }
    });
  });
});

describe('error classes', () => {
  it('RouterError exposes attempts, reason, and chains last attempt as cause', () => {
    const e = new RouterError([], 'no-eligible-candidates');
    expect(e.name).toBe('RouterError');
    expect(e.reason).toBe('no-eligible-candidates');
    expect(e.attempts).toEqual([]);
    expect(e.message).toContain('no-eligible-candidates');
    expect(e.message).toContain('0 attempts');
    expect(e.cause).toBeUndefined();
  });

  it('RouterError sets .cause to the last attempt error when present', () => {
    const original = new Error('upstream-boom');
    const e = new RouterError(
      [{ candidate: 'x/y', error: original, classification: { kind: 'network', cause: original }, durationMs: 1 }],
      'all-exhausted',
    );
    expect(e.cause).toBe(original);
  });

  it('NoProvidersError has expected name + message', () => {
    const e = new NoProvidersError();
    expect(e.name).toBe('NoProvidersError');
    expect(e.message).toMatch(/no providers/i);
  });

  it('InvalidProviderConfigError formats provider + message', () => {
    const e = new InvalidProviderConfigError('anthropic', 'expected boolean');
    expect(e.name).toBe('InvalidProviderConfigError');
    expect(e.message).toBe("local-first-ai: invalid config for provider 'anthropic': expected boolean");
  });

  it('InvalidConfigError formats the path + message', () => {
    const e = new InvalidConfigError('minLocalQuality', 'Invalid value');
    expect(e.name).toBe('InvalidConfigError');
    expect(e.message).toBe("local-first-ai: invalid config at 'minLocalQuality': Invalid value");
    expect(e).toBeInstanceOf(Error);
    expect(e).not.toBeInstanceOf(InvalidProviderConfigError);
  });

  it('InvalidProviderConfigError is an InvalidConfigError, so one catch takes both', () => {
    const e = new InvalidProviderConfigError('providers.anthropic', 'Invalid type');
    expect(e).toBeInstanceOf(InvalidConfigError);
    expect(e.message.startsWith("local-first-ai: invalid config for provider 'providers.anthropic'")).toBe(true);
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

describe('isAbort', () => {
  it('is true for any error once the caller signal is aborted', () => {
    const controller = new AbortController();
    controller.abort();
    expect(isAbort(new Error('boom'), controller.signal)).toBe(true);
    expect(isAbort('a string', controller.signal)).toBe(true);
    expect(isAbort(undefined, controller.signal)).toBe(true);
  });

  it('is true for a signal aborted with a TimeoutError reason and that reason as the error', () => {
    const reason = new DOMException('slow', 'TimeoutError');
    const controller = new AbortController();
    controller.abort(reason);
    expect(isAbort(reason, controller.signal)).toBe(true);
  });

  it('is true for an error named AbortError, DOMException or plain Error, with or without a signal', () => {
    const plain = Object.assign(new Error('x'), { name: 'AbortError' });
    const dom = new DOMException('aborted', 'AbortError');
    expect(isAbort(plain)).toBe(true);
    expect(isAbort(dom)).toBe(true);
    expect(isAbort(plain, new AbortController().signal)).toBe(true);
  });

  it('is false for a TimeoutError DOMException when the signal is not aborted or absent', () => {
    const timeout = new DOMException('slow', 'TimeoutError');
    expect(isAbort(timeout)).toBe(false);
    expect(isAbort(timeout, new AbortController().signal)).toBe(false);
  });

  it('is false for non-Errors and ordinary errors when the signal is not aborted', () => {
    expect(isAbort('AbortError')).toBe(false);
    expect(isAbort({ name: 'AbortError' })).toBe(false);
    expect(isAbort(new Error('boom'), new AbortController().signal)).toBe(false);
  });

  it('matches the two-line rule over (signal aborted?, error name, error class)', () => {
    const names = ['AbortError', 'TimeoutError', 'Error', 'NetworkError'];
    fc.assert(
      fc.property(
        fc.constantFrom(...names),
        fc.constantFrom('plain', 'dom'),
        fc.constantFrom('none', 'live', 'aborted'),
        (name, kind, signalState) => {
          const err = kind === 'dom' ? new DOMException('m', name) : Object.assign(new Error('m'), { name });
          const controller = new AbortController();
          if (signalState === 'aborted') controller.abort();
          const signal = signalState === 'none' ? undefined : controller.signal;
          expect(isAbort(err, signal)).toBe(signalState === 'aborted' || name === 'AbortError');
        },
      ),
    );
  });
});

describe('a failed finish', () => {
  // The one rule that streaming.ts and router.ts share (docs/DESIGN.md, "Streaming").
  // The failing set is written out here, not read from the source.
  const unifiedReasons = ['stop', 'length', 'content-filter', 'tool-calls', 'error', 'interrupted', 'other'] as const;

  it('isFailedFinish is true for error and interrupted only, whatever the raw reason', () => {
    for (const unified of unifiedReasons) {
      for (const raw of [undefined, '', 'error', 'stop']) {
        expect(isFailedFinish({ unified, raw })).toBe(unified === 'error' || unified === 'interrupted');
      }
    }
  });

  it('the stream message names the unified and the raw reason', () => {
    const e = failedFinishError('stream', { unified: 'error', raw: 'server_error' });
    expect(e.result).toBeUndefined();
    expect(e.finishReason).toEqual({ unified: 'error', raw: 'server_error' });
    expect(e).toBeInstanceOf(Error);
    expect(e.message).toBe("stream finished with reason 'error' (raw: 'server_error') before any output");
    expect(failedFinishError('stream', { unified: 'interrupted', raw: undefined }).message).toBe(
      "stream finished with reason 'interrupted' (raw: none) before any output",
    );
  });

  it('the generation message uses the same reason clause', () => {
    expect(failedFinishError('generation', { unified: 'interrupted', raw: 'eof' }).message).toBe(
      "generation finished with reason 'interrupted' (raw: 'eof')",
    );
    expect(failedFinishError('generation', { unified: 'error', raw: undefined }).message).toBe(
      "generation finished with reason 'error' (raw: none)",
    );
  });

  it("an empty raw reason is shown as '', not as none", () => {
    expect(failedFinishError('generation', { unified: 'error', raw: '' }).message).toBe(
      "generation finished with reason 'error' (raw: '')",
    );
  });

  it('a failed finish error classifies as other when the raw reason has no known keyword', () => {
    expect(classifyError(failedFinishError('generation', { unified: 'error', raw: 'server_error' })).kind).toBe(
      'other',
    );
  });
});
