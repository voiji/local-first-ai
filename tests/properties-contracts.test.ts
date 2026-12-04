import { afterEach, describe, expect, it } from 'bun:test';
import * as fc from 'fast-check';
import { type AttemptRecord, classifyError, RouterError } from '../src/errors';
import { createHealth, createSessionHealthStorage, type SerializedHealth } from '../src/health';
import { modelId, modelIdOrThrow } from '../src/types/branded';
import { arbitraryModelId } from './arbitraries';

/**
 * Property tests for the error, health and branded-id contracts. Each
 * property states an invariant of the function (boundary, round trip,
 * totality) rather than replaying one example.
 */

const NEUTRAL_MESSAGE = 'something went wrong';

const attempt = (error: unknown): AttemptRecord => ({
  candidate: 'openai/gpt-4-1-mini',
  error,
  classification: { kind: 'other', cause: error },
  durationMs: 1,
});

describe('RouterError cause', () => {
  it('carries the last attempt error as cause when that error is defined', () => {
    fc.assert(
      fc.property(fc.array(fc.string(), { minLength: 1, maxLength: 5 }), (messages) => {
        const errors = messages.map((m) => new Error(m));
        const e = new RouterError(errors.map(attempt), 'all-exhausted');
        expect(e.cause).toBe(errors[errors.length - 1]);
      }),
    );
  });

  it('has no own cause property when there are no attempts', () => {
    const e = new RouterError([], 'no-eligible-candidates');
    expect('cause' in e).toBe(false);
  });

  it('has no own cause property when the last attempt error is undefined', () => {
    fc.assert(
      fc.property(fc.array(fc.string(), { maxLength: 4 }), (messages) => {
        const records = [...messages.map((m) => attempt(new Error(m))), attempt(undefined)];
        const e = new RouterError(records, 'all-exhausted');
        expect('cause' in e).toBe(false);
      }),
    );
  });
});

describe('classifyError: Retry-After header', () => {
  const rateLimited = (headers: Record<string, unknown>): Error =>
    Object.assign(new Error(NEUTRAL_MESSAGE), { statusCode: 429, responseHeaders: headers });

  it('delta-seconds (with surrounding whitespace) maps to n * 1000 ms', () => {
    fc.assert(
      fc.property(
        fc.nat({ max: 1_000_000 }),
        fc.constantFrom('', ' ', '\t', '  '),
        fc.constantFrom('', ' ', '\n'),
        (n, lead, trail) => {
          const c = classifyError(rateLimited({ 'retry-after': `${lead}${n}${trail}` }));
          expect(c.retryAfterMs).toBe(n * 1000);
        },
      ),
    );
  });

  it('digits followed or preceded by junk are not delta-seconds', () => {
    fc.assert(
      fc.property(
        fc.nat({ max: 1000 }),
        fc.constantFrom('abc', 'x', ' foo', 'sec'),
        fc.boolean(),
        (n, junk, junkFirst) => {
          const raw = junkFirst ? `${junk}${n}` : `${n}${junk}`;
          const c = classifyError(rateLimited({ 'retry-after': raw }));
          expect(c.retryAfterMs).toBeUndefined();
          expect('retryAfterMs' in c).toBe(false);
        },
      ),
    );
  });

  it('blank values yield no retryAfterMs key', () => {
    for (const raw of ['', '   ', '\t']) {
      const c = classifyError(rateLimited({ 'retry-after': raw }));
      expect('retryAfterMs' in c).toBe(false);
    }
  });

  it('matches the header name case-insensitively and skips non-matching string headers', () => {
    fc.assert(
      fc.property(
        fc.nat({ max: 100_000 }),
        fc.nat({ max: 100_000 }),
        fc.constantFrom('Retry-After', 'RETRY-AFTER', 'retry-after', 'rEtRy-AfTeR'),
        (decoy, n, name) => {
          const c = classifyError(rateLimited({ 'x-decoy': String(decoy), [name]: String(n) }));
          expect(c.retryAfterMs).toBe(n * 1000);
        },
      ),
    );
  });

  it('ignores a matching header whose value is not a string', () => {
    const c = classifyError(rateLimited({ 'retry-after': 5, 'x-other': '9' }));
    expect('retryAfterMs' in c).toBe(false);
  });

  it('reads headers off an axios-shaped response too', () => {
    const err = Object.assign(new Error(NEUTRAL_MESSAGE), {
      response: { status: 429, headers: { 'x-decoy': '1', 'Retry-After': '7' } },
    });
    const c = classifyError(err);
    expect(c.kind).toBe('rate-limit');
    expect(c.retryAfterMs).toBe(7000);
  });
});

describe('classifyError: status boundaries', () => {
  it('is network exactly when status >= 500 (neutral message, non-special statuses)', () => {
    const statuses = fc
      .oneof(fc.integer({ min: 100, max: 700 }), fc.constantFrom(499, 500, 501))
      .filter((s) => s !== 401 && s !== 403 && s !== 429);
    fc.assert(
      fc.property(statuses, fc.constantFrom('status', 'statusCode'), (s, field) => {
        const c = classifyError(Object.assign(new Error(NEUTRAL_MESSAGE), { [field]: s }));
        if (s >= 500) {
          expect(c.kind).toBe('network');
          expect(c.status).toBe(s);
        } else {
          expect(c.kind).toBe('other');
          expect('status' in c).toBe(false);
        }
      }),
    );
  });

  it('reads nested response.status', () => {
    const c = classifyError(Object.assign(new Error(NEUTRAL_MESSAGE), { response: { status: 503 } }));
    expect(c.kind).toBe('network');
    expect(c.status).toBe(503);
  });

  it('a plain error with no status or message cue is other, never network', () => {
    fc.assert(
      fc.property(fc.constantFrom('', 'boom', NEUTRAL_MESSAGE, 'bad request'), (message) => {
        const c = classifyError(new Error(message));
        expect(c.kind).toBe('other');
        expect('status' in c).toBe(false);
      }),
    );
  });

  it('omits retryAfterMs when there is no header, and carries it on 5xx when present', () => {
    fc.assert(
      fc.property(fc.integer({ min: 500, max: 599 }), fc.nat({ max: 10_000 }), (s, n) => {
        const bare = classifyError(Object.assign(new Error(NEUTRAL_MESSAGE), { status: s }));
        expect('retryAfterMs' in bare).toBe(false);
        const withHeader = classifyError(
          Object.assign(new Error(NEUTRAL_MESSAGE), { status: s, responseHeaders: { 'retry-after': String(n) } }),
        );
        expect(withHeader.kind).toBe('network');
        expect(withHeader.retryAfterMs).toBe(n * 1000);
      }),
    );
  });

  it('is total: never throws on arbitrary non-error input', () => {
    fc.assert(
      fc.property(fc.anything(), (x) => {
        expect(() => classifyError(x)).not.toThrow();
      }),
    );
  });
});

describe('classifyError: AbortError', () => {
  it('a DOMException named AbortError is other regardless of message cues', () => {
    fc.assert(
      fc.property(fc.constantFrom('timeout', 'timed out', 'rate limit', 'unauthorized', NEUTRAL_MESSAGE), (message) => {
        const err = new DOMException(message, 'AbortError');
        const c = classifyError(err);
        expect(c.kind).toBe('other');
        expect(c.cause).toBe(err);
      }),
    );
  });

  it('a DOMException with another name is classified by its message', () => {
    const c = classifyError(new DOMException('request timeout', 'NetworkError'));
    expect(c.kind).toBe('timeout');
  });

  it('a plain Error named AbortError is an abort, whatever its message says', () => {
    const err = Object.assign(new Error('request timeout'), { name: 'AbortError' });
    expect(classifyError(err)).toEqual({ kind: 'other', cause: err });
  });
});

// --- health -----------------------------------------------------------------

describe('health: subscriptions and records', () => {
  it('hydrate notifies subscribers exactly once per call', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 5 }), (calls) => {
        const h = createHealth();
        let fired = 0;
        h.onChange(() => {
          fired++;
        });
        for (let i = 0; i < calls; i++) h.hydrate({});
        expect(fired).toBe(calls);
      }),
    );
  });

  it('the unsubscribe function stops notifications, and only for that handler', () => {
    fc.assert(
      fc.property(arbitraryModelId(), (id) => {
        const h = createHealth();
        let a = 0;
        let b = 0;
        const offA = h.onChange(() => {
          a++;
        });
        h.onChange(() => {
          b++;
        });
        h.mark(id, 'network', 0);
        offA();
        h.mark(id, 'network', 1);
        h.hydrate({});
        expect(a).toBe(1);
        expect(b).toBe(3);
      }),
    );
  });

  it('permanent kinds serialize as exactly { kind } with no until', () => {
    fc.assert(
      fc.property(arbitraryModelId(), fc.constantFrom('auth', 'permission'), fc.nat(), (id, kind, now) => {
        const h = createHealth();
        h.mark(id, kind, now);
        expect(h.serialize()).toStrictEqual({ [id]: { kind } });
      }),
    );
  });

  it('hydrate drops malformed model ids and keeps valid ones', () => {
    fc.assert(
      fc.property(arbitraryModelId(), fc.constantFrom('no-slash', 'UPPER/x', 'a/', '/b', 'a b/c', ''), (good, bad) => {
        const h = createHealth();
        h.hydrate({ [good]: { kind: 'auth' }, [bad]: { kind: 'auth' } });
        expect(Object.keys(h.serialize())).toStrictEqual([good]);
      }),
    );
  });

  it('hydrate then serialize round-trips valid state', () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(arbitraryModelId(), { maxLength: 4 }),
        fc.constantFrom('auth', 'network', 'rate-limit'),
        fc.nat(),
        (ids, kind, until) => {
          const state: SerializedHealth = {};
          for (const id of ids) state[id] = { kind, until };
          const h = createHealth();
          h.hydrate(state);
          expect(h.serialize()).toStrictEqual(state);
        },
      ),
    );
  });
});

// --- session storage --------------------------------------------------------

interface FakeSession {
  readonly store: Map<string, string>;
  readonly setCalls: string[];
}

const installSession = (opts?: { throwOnSet?: boolean }): FakeSession => {
  const store = new Map<string, string>();
  const setCalls: string[] = [];
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    value: {
      getItem: (k: string): string | null => store.get(k) ?? null,
      setItem: (k: string, val: string): void => {
        setCalls.push(k);
        if (opts?.throwOnSet) throw new Error('QuotaExceededError');
        store.set(k, val);
      },
    },
  });
  return { store, setCalls };
};

describe('createSessionHealthStorage', () => {
  // Put back exactly what was there before, so a later test file sees the same global.
  const original = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  afterEach(() => {
    Reflect.deleteProperty(globalThis, 'sessionStorage');
    if (original !== undefined) Object.defineProperty(globalThis, 'sessionStorage', original);
  });

  const record = fc.record({ kind: fc.constantFrom('auth', 'network', 'rate-limit'), until: fc.nat() });

  it('degrades to null / no-op when sessionStorage is absent', () => {
    const s = createSessionHealthStorage('k');
    expect(s.read()).toBeNull();
    expect(() => s.write({})).not.toThrow();
  });

  it('write then read round-trips any state, under the given key', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 8 }),
        fc.dictionary(fc.string({ minLength: 1 }), record),
        (key, state) => {
          const sess = installSession();
          const s = createSessionHealthStorage(key);
          s.write(state);
          expect(sess.setCalls).toStrictEqual([key]);
          expect(sess.store.get(key)).toBe(JSON.stringify(state));
          expect(s.read()).toStrictEqual(state);
        },
      ),
    );
  });

  it('read returns null when the key is unset', () => {
    installSession();
    expect(createSessionHealthStorage('missing').read()).toBeNull();
  });

  it('read returns null for stored non-JSON text', () => {
    const sess = installSession();
    sess.store.set('k', '{not json');
    expect(createSessionHealthStorage('k').read()).toBeNull();
  });

  it('write swallows a throwing setItem (quota) but did attempt it', () => {
    const sess = installSession({ throwOnSet: true });
    expect(() => createSessionHealthStorage('k').write({})).not.toThrow();
    expect(sess.setCalls).toStrictEqual(['k']);
  });

  it('a health built on it persists marks and rehydrates a fresh instance', () => {
    fc.assert(
      fc.property(arbitraryModelId(), (id) => {
        installSession();
        createHealth({ storage: createSessionHealthStorage('h') }).mark(id, 'auth', 0);
        const fresh = createHealth({ storage: createSessionHealthStorage('h') });
        expect(fresh.isHealthy(id, Number.MAX_SAFE_INTEGER)).toBe(false);
      }),
    );
  });
});

// --- branded ids ------------------------------------------------------------

describe('modelId', () => {
  it('rejects a valid id followed by an invalid trailing character (end anchor)', () => {
    fc.assert(
      fc.property(arbitraryModelId(), fc.constantFrom('!', ' ', '\n', '@', '#', '\\'), (id, bad) => {
        const r = modelId(`${id}${bad}`);
        expect(r.isErr()).toBe(true);
        if (r.isErr()) expect(r.error).toStrictEqual({ kind: 'invalid-format', raw: `${id}${bad}` });
      }),
    );
  });

  it('accepts every generated id and returns it unchanged', () => {
    fc.assert(
      fc.property(arbitraryModelId(), (id) => {
        const r = modelId(id);
        expect(r.isOk() && r.value === id).toBe(true);
      }),
    );
  });
});

describe('modelIdOrThrow', () => {
  it('throws an Error for any malformed id and returns valid ones', () => {
    fc.assert(
      fc.property(fc.constantFrom('', 'nope', 'UP/x', 'a/b!', '/x'), (bad) => {
        expect(() => modelIdOrThrow(bad)).toThrow(Error);
      }),
    );
    fc.assert(
      fc.property(arbitraryModelId(), (id) => {
        expect(modelIdOrThrow(id)).toBe(id);
      }),
    );
  });
});
