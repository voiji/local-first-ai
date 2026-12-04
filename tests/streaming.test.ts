import { describe, expect, it } from 'bun:test';
import type {
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4StreamPart,
  LanguageModelV4StreamResult,
} from '@ai-sdk/provider';
import { RouterError } from '../src/errors';
import { createHealth } from '../src/health';
import type { Registry, RegistryEntry } from '../src/registry';
import type { RouterDeps } from '../src/router';
import { isCommitPart, streamWithFailover } from '../src/streaming';
import type { ModelId } from '../src/types/branded';
import { entry } from './helpers/registry-entry';

const buildRegistry = (entries: readonly RegistryEntry[]): Registry => {
  const byId = new Map(entries.map((e) => [e.id, e]));
  const byProvider = new Map<RegistryEntry['provider'], RegistryEntry[]>();
  for (const e of entries) {
    const list = byProvider.get(e.provider) ?? [];
    list.push(e);
    byProvider.set(e.provider, list);
  }
  return { byId, byProvider };
};

const streamFrom = (parts: readonly LanguageModelV4StreamPart[]): LanguageModelV4StreamResult => ({
  stream: new ReadableStream({
    start(controller) {
      for (const p of parts) controller.enqueue(p);
      controller.close();
    },
  }),
});

const streamThatErrorsAfter = (
  parts: readonly LanguageModelV4StreamPart[],
  error: unknown,
): LanguageModelV4StreamResult => {
  let i = 0;
  return {
    stream: new ReadableStream({
      pull(controller) {
        if (i < parts.length) {
          const p = parts[i++];
          if (p) controller.enqueue(p);
          return;
        }
        controller.error(error);
      },
    }),
  };
};

const fakeStreamModel = (
  impl: (opts: LanguageModelV4CallOptions) => Promise<LanguageModelV4StreamResult>,
): LanguageModelV4 => ({
  specificationVersion: 'v4',
  provider: 'fake',
  modelId: 'fake',
  supportedUrls: {},
  doGenerate: () => Promise.reject(new Error('not used in streaming tests')),
  doStream: impl,
});

const baseDeps = (overrides: Partial<RouterDeps> & { models?: Map<ModelId, LanguageModelV4> }): RouterDeps => {
  const models = overrides.models ?? new Map();
  const registry = overrides.registry ?? buildRegistry([]);
  return {
    registry,
    health: overrides.health ?? createHealth(),
    config: overrides.config ?? { privacy: 'any', costCeiling: 'high' },
    now: overrides.now ?? (() => 0),
    resolveModel: (e) => {
      const m = models.get(e.id);
      if (!m) throw new Error(`test setup: no fake model for ${e.id}`);
      return m;
    },
  };
};

const callOptions = (): LanguageModelV4CallOptions => ({
  prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
});

const collect = async (stream: ReadableStream<LanguageModelV4StreamPart>): Promise<LanguageModelV4StreamPart[]> => {
  const parts: LanguageModelV4StreamPart[] = [];
  const reader = stream.getReader();
  while (true) {
    const { value, done } = await reader.read();
    if (done) return parts;
    parts.push(value);
  }
};

const collectExpectError = async (stream: ReadableStream<LanguageModelV4StreamPart>): Promise<unknown> => {
  const reader = stream.getReader();
  try {
    while (true) {
      const { done } = await reader.read();
      if (done) return undefined;
    }
  } catch (err) {
    return err;
  }
};

describe('isCommitPart', () => {
  it("returns true for 'text-delta'", () => {
    expect(isCommitPart({ type: 'text-delta', id: 'x', delta: 'hi' })).toBe(true);
  });

  it("returns true for 'tool-call'", () => {
    expect(
      isCommitPart({
        type: 'tool-call',
        toolCallId: 't1',
        toolName: 'do',
        input: '{}',
      }),
    ).toBe(true);
  });

  it("returns false for 'reasoning-delta' (preamble per DESIGN.md§140)", () => {
    expect(isCommitPart({ type: 'reasoning-delta', id: 'r', delta: '...' })).toBe(false);
  });

  it("returns false for 'tool-input-start' (planning, not authored content)", () => {
    expect(isCommitPart({ type: 'tool-input-start', id: 't', toolName: 'do' })).toBe(false);
  });

  it("returns false for 'stream-start' / 'response-metadata' / 'finish'", () => {
    expect(isCommitPart({ type: 'stream-start', warnings: [] })).toBe(false);
    expect(isCommitPart({ type: 'response-metadata' })).toBe(false);
  });

  it("returns false for the V4 'ping' keepalive (carries no content)", () => {
    expect(isCommitPart({ type: 'ping' })).toBe(false);
  });

  // Current default, NOT a settled decision: these carry content, and ai@7 counts
  // 'reasoning-file' as output for its firstChunkMs timer. An open needs-human board
  // row about firstChunkMs covers this; read it before changing or relying on this.
  it("current default: V4 content parts 'custom' and 'reasoning-file' do not commit", () => {
    expect(isCommitPart({ type: 'custom', kind: 'acme.marker' })).toBe(false);
    expect(
      isCommitPart({ type: 'reasoning-file', mediaType: 'image/png', data: { type: 'data', data: new Uint8Array(0) } }),
    ).toBe(false);
  });
});

describe('streamWithFailover', () => {
  describe('happy path', () => {
    it('commits on first text-delta and replays it through the wrapped stream', async () => {
      const a = entry('anthropic/a');
      const models = new Map<ModelId, LanguageModelV4>([
        [
          a.id,
          fakeStreamModel(() =>
            Promise.resolve(
              streamFrom([
                { type: 'stream-start', warnings: [] },
                { type: 'text-delta', id: 't', delta: 'hello' },
                { type: 'text-delta', id: 't', delta: ' world' },
                {
                  type: 'finish',
                  usage: {
                    inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
                    outputTokens: { total: 2, text: 2, reasoning: undefined },
                  },
                  finishReason: { unified: 'stop', raw: undefined },
                },
              ]),
            ),
          ),
        ],
      ]);
      const r = await streamWithFailover(baseDeps({ registry: buildRegistry([a]), models }), callOptions());
      const parts = await collect(r.stream);
      expect(parts.map((p) => p.type)).toEqual(['stream-start', 'text-delta', 'text-delta', 'finish']);
    });

    it('commits on first tool-call', async () => {
      const a = entry('anthropic/a');
      const models = new Map<ModelId, LanguageModelV4>([
        [
          a.id,
          fakeStreamModel(() =>
            Promise.resolve(streamFrom([{ type: 'tool-call', toolCallId: 't1', toolName: 'do', input: '{}' }])),
          ),
        ],
      ]);
      const r = await streamWithFailover(baseDeps({ registry: buildRegistry([a]), models }), callOptions());
      const parts = await collect(r.stream);
      expect(parts.map((p) => p.type)).toEqual(['tool-call']);
    });
  });

  describe('pre-content failover', () => {
    it("falls over when primary emits 'error' part before any content", async () => {
      const a = entry('anthropic/a', { quality: 0.9 });
      const b = entry('anthropic/b', { quality: 0.5 });
      const aErr = Object.assign(new Error('boom'), { statusCode: 503 });
      const models = new Map<ModelId, LanguageModelV4>([
        [
          a.id,
          fakeStreamModel(() =>
            Promise.resolve(
              streamFrom([
                { type: 'stream-start', warnings: [] },
                { type: 'error', error: aErr },
              ]),
            ),
          ),
        ],
        [b.id, fakeStreamModel(() => Promise.resolve(streamFrom([{ type: 'text-delta', id: 't', delta: 'b' }])))],
      ]);
      const health = createHealth();
      const r = await streamWithFailover(baseDeps({ registry: buildRegistry([a, b]), models, health }), callOptions());
      const parts = await collect(r.stream);
      expect((parts[0] as { type: string; delta?: string }).delta).toBe('b');
      expect(health.isHealthy(a.id, 0)).toBe(false);
    });

    it('falls over when stream throws (controller.error) before any content', async () => {
      const a = entry('anthropic/a', { quality: 0.9 });
      const b = entry('anthropic/b', { quality: 0.5 });
      const models = new Map<ModelId, LanguageModelV4>([
        [
          a.id,
          fakeStreamModel(() =>
            Promise.resolve(
              streamThatErrorsAfter(
                [{ type: 'stream-start', warnings: [] }],
                Object.assign(new Error('x'), { statusCode: 503 }),
              ),
            ),
          ),
        ],
        [b.id, fakeStreamModel(() => Promise.resolve(streamFrom([{ type: 'text-delta', id: 't', delta: 'b' }])))],
      ]);
      const r = await streamWithFailover(baseDeps({ registry: buildRegistry([a, b]), models }), callOptions());
      const parts = await collect(r.stream);
      expect(parts).toHaveLength(1);
    });

    it('passes Retry-After through to health.mark on streaming setup error (parity with doGenerate)', async () => {
      // Mirror tests/router.test.ts failover suite: a 429 with Retry-After
      // header should set a long cooldown via health.mark's retryAfterMs.
      // Pre-fix, streaming.ts dropped classification.retryAfterMs and fell
      // back to the 30s default — burning the very next streaming call.
      const a = entry('anthropic/a', { quality: 0.9 });
      const b = entry('anthropic/b', { quality: 0.5 });
      const tenMinutes = 10 * 60 * 1000;
      const rateLimited = Object.assign(new Error('rate limit'), {
        statusCode: 429,
        responseHeaders: { 'retry-after': '600' },
      });
      const models = new Map<ModelId, LanguageModelV4>([
        [a.id, fakeStreamModel(() => Promise.reject(rateLimited))],
        [b.id, fakeStreamModel(() => Promise.resolve(streamFrom([{ type: 'text-delta', id: 't', delta: 'b' }])))],
      ]);
      const health = createHealth();
      const r = await streamWithFailover(baseDeps({ registry: buildRegistry([a, b]), models, health }), callOptions());
      await collect(r.stream);
      expect(health.isHealthy(a.id, tenMinutes - 1)).toBe(false);
      expect(health.isHealthy(a.id, tenMinutes + 1)).toBe(true);
    });

    it('falls over when doStream() itself throws (setup error)', async () => {
      const a = entry('anthropic/a', { quality: 0.9 });
      const b = entry('anthropic/b', { quality: 0.5 });
      const models = new Map<ModelId, LanguageModelV4>([
        [a.id, fakeStreamModel(() => Promise.reject(Object.assign(new Error('boom'), { statusCode: 401 })))],
        [b.id, fakeStreamModel(() => Promise.resolve(streamFrom([{ type: 'text-delta', id: 't', delta: 'b' }])))],
      ]);
      const health = createHealth();
      const r = await streamWithFailover(baseDeps({ registry: buildRegistry([a, b]), models, health }), callOptions());
      await collect(r.stream);
      expect(health.isHealthy(a.id, 0)).toBe(false);
    });

    it('throws RouterError when every candidate fails pre-content', async () => {
      const a = entry('anthropic/a', { quality: 0.9 });
      const b = entry('anthropic/b', { quality: 0.5 });
      const models = new Map<ModelId, LanguageModelV4>([
        [
          a.id,
          fakeStreamModel(() =>
            Promise.resolve(streamFrom([{ type: 'error', error: Object.assign(new Error(), { statusCode: 503 }) }])),
          ),
        ],
        [
          b.id,
          fakeStreamModel(() =>
            Promise.resolve(streamFrom([{ type: 'error', error: Object.assign(new Error(), { statusCode: 429 }) }])),
          ),
        ],
      ]);
      try {
        await streamWithFailover(baseDeps({ registry: buildRegistry([a, b]), models }), callOptions());
        throw new Error('expected RouterError');
      } catch (e) {
        expect(e).toBeInstanceOf(RouterError);
        if (e instanceof RouterError) {
          expect(e.attempts).toHaveLength(2);
          expect(e.attempts[0]?.classification.kind).toBe('network');
          expect(e.attempts[1]?.classification.kind).toBe('rate-limit');
        }
      }
    });

    it('buffered non-content parts are replayed before the committing chunk on the chosen candidate', async () => {
      const a = entry('anthropic/a');
      const models = new Map<ModelId, LanguageModelV4>([
        [
          a.id,
          fakeStreamModel(() =>
            Promise.resolve(
              streamFrom([
                { type: 'stream-start', warnings: [] },
                { type: 'reasoning-start', id: 'r' },
                { type: 'reasoning-delta', id: 'r', delta: '...' },
                { type: 'reasoning-end', id: 'r' },
                { type: 'text-delta', id: 't', delta: 'final' },
              ]),
            ),
          ),
        ],
      ]);
      const r = await streamWithFailover(baseDeps({ registry: buildRegistry([a]), models }), callOptions());
      const parts = await collect(r.stream);
      expect(parts.map((p) => p.type)).toEqual([
        'stream-start',
        'reasoning-start',
        'reasoning-delta',
        'reasoning-end',
        'text-delta',
      ]);
    });
  });

  describe('post-content errors', () => {
    it('propagates error after first text-delta without consulting fallback', async () => {
      const a = entry('anthropic/a', { quality: 0.9 });
      const b = entry('anthropic/b', { quality: 0.5 });
      const postErr = new Error('mid-stream-boom');
      const models = new Map<ModelId, LanguageModelV4>([
        [
          a.id,
          fakeStreamModel(() =>
            Promise.resolve(streamThatErrorsAfter([{ type: 'text-delta', id: 't', delta: 'committed' }], postErr)),
          ),
        ],
        [b.id, fakeStreamModel(() => Promise.resolve(streamFrom([{ type: 'text-delta', id: 't', delta: 'never' }])))],
      ]);
      const r = await streamWithFailover(baseDeps({ registry: buildRegistry([a, b]), models }), callOptions());
      // First chunk arrives, but draining throws.
      const reader = r.stream.getReader();
      const first = await reader.read();
      expect(first.done).toBe(false);
      expect((first.value as { type: string; delta?: string }).delta).toBe('committed');
      await expect(reader.read()).rejects.toBe(postErr);
    });

    it("does not fall over when post-content stream emits a 'finish' with finishReason 'error'", async () => {
      // Sanity: 'finish' with unified 'error' is a normal terminal part, not
      // a pre-content failure signal. The wrapped stream should pass it
      // through unchanged.
      const a = entry('anthropic/a');
      const models = new Map<ModelId, LanguageModelV4>([
        [
          a.id,
          fakeStreamModel(() =>
            Promise.resolve(
              streamFrom([
                { type: 'text-delta', id: 't', delta: 'partial' },
                {
                  type: 'finish',
                  usage: {
                    inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
                    outputTokens: { total: 1, text: 1, reasoning: undefined },
                  },
                  finishReason: { unified: 'error', raw: 'content_filter' },
                },
              ]),
            ),
          ),
        ],
      ]);
      const r = await streamWithFailover(baseDeps({ registry: buildRegistry([a]), models }), callOptions());
      const parts = await collect(r.stream);
      expect(parts.map((p) => p.type)).toEqual(['text-delta', 'finish']);
    });
  });

  describe('abort', () => {
    it('propagates AbortError thrown by doStream() pre-content; no health mark', async () => {
      const a = entry('anthropic/a');
      const abortErr = new DOMException('aborted', 'AbortError');
      const models = new Map<ModelId, LanguageModelV4>([[a.id, fakeStreamModel(() => Promise.reject(abortErr))]]);
      const health = createHealth();
      try {
        await streamWithFailover(baseDeps({ registry: buildRegistry([a]), models, health }), callOptions());
        throw new Error('expected AbortError');
      } catch (e) {
        expect(e).toBe(abortErr);
      }
      expect(health.isHealthy(a.id, 0)).toBe(true);
    });

    const rejected = async (p: Promise<unknown>): Promise<unknown> => {
      try {
        await p;
      } catch (e) {
        return e;
      }
      throw new Error('expected a rejection');
    };
    const zeroUsage = {
      inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
      outputTokens: { total: 1, text: 1, reasoning: undefined },
    };
    const okStream = (): LanguageModelV4StreamResult =>
      streamFrom([
        { type: 'text-delta', id: '1', delta: 'from-b' },
        { type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage: zeroUsage },
      ]);
    // Candidate a fails in the given way; candidate b is counted and succeeds.
    const twoCandidates = (aImpl: () => Promise<LanguageModelV4StreamResult>) => {
      const a = entry('anthropic/a', { quality: 0.9 });
      const b = entry('anthropic/b', { quality: 0.5 });
      const calls = { b: 0 };
      const models = new Map<ModelId, LanguageModelV4>([
        [a.id, fakeStreamModel(aImpl)],
        [
          b.id,
          fakeStreamModel(() => {
            calls.b += 1;
            return Promise.resolve(okStream());
          }),
        ],
      ]);
      const health = createHealth();
      const deps = baseDeps({ registry: buildRegistry([a, b]), models, health });
      return { a, calls, health, deps };
    };
    const withSignal = (signal: AbortSignal): LanguageModelV4CallOptions => ({ ...callOptions(), abortSignal: signal });
    const abortedSignal = (reason?: unknown): AbortSignal => {
      const controller = new AbortController();
      controller.abort(reason);
      return controller.signal;
    };

    // Each way a candidate can fail before content: doStream rejects, or the first read rejects.
    const failures: ReadonlyArray<readonly [string, (err: unknown) => Promise<LanguageModelV4StreamResult>]> = [
      ['doStream rejects', (err) => Promise.reject(err)],
      ['reader.read rejects', (err) => Promise.resolve(streamThatErrorsAfter([], err))],
    ];

    for (const [site, fail] of failures) {
      describe(`what counts as an abort (${site})`, () => {
        it('an aborted caller signal makes any error an abort: same error, no health mark, no next candidate', async () => {
          const boom = new Error('boom');
          const { a, calls, health, deps } = twoCandidates(() => fail(boom));
          const e = await rejected(streamWithFailover(deps, withSignal(abortedSignal())));
          expect(e).toBe(boom);
          expect(health.isHealthy(a.id, 0)).toBe(true);
          expect(calls.b).toBe(0);
        });

        it('a signal aborted with a TimeoutError reason and a candidate rejecting with it is an abort', async () => {
          const reason = new DOMException('slow', 'TimeoutError');
          const { a, calls, health, deps } = twoCandidates(() => fail(reason));
          const e = await rejected(streamWithFailover(deps, withSignal(abortedSignal(reason))));
          expect(e).toBe(reason);
          expect(health.isHealthy(a.id, 0)).toBe(true);
          expect(calls.b).toBe(0);
        });

        it('a plain Error named AbortError with no signal is an abort', async () => {
          const plain = Object.assign(new Error('x'), { name: 'AbortError' });
          const { a, calls, health, deps } = twoCandidates(() => fail(plain));
          const e = await rejected(streamWithFailover(deps, callOptions()));
          expect(e).toBe(plain);
          expect(health.isHealthy(a.id, 0)).toBe(true);
          expect(calls.b).toBe(0);
        });

        it('a TimeoutError DOMException with a signal that is not aborted fails over and marks health', async () => {
          const { a, calls, health, deps } = twoCandidates(() => fail(new DOMException('slow', 'TimeoutError')));
          const r = await streamWithFailover(deps, withSignal(new AbortController().signal));
          expect((await collect(r.stream)).map((p) => p.type)).toEqual(['text-delta', 'finish']);
          expect(calls.b).toBe(1);
          expect(health.isHealthy(a.id, 0)).toBe(false);
        });

        it('a TimeoutError DOMException with no signal fails over and marks health', async () => {
          const { a, calls, health, deps } = twoCandidates(() => fail(new DOMException('slow', 'TimeoutError')));
          const r = await streamWithFailover(deps, callOptions());
          expect((await collect(r.stream)).map((p) => p.type)).toEqual(['text-delta', 'finish']);
          expect(calls.b).toBe(1);
          expect(health.isHealthy(a.id, 0)).toBe(false);
        });
      });
    }
  });

  describe('eligibility', () => {
    it('throws RouterError no-eligible-candidates when filters exclude everything', async () => {
      const a = entry('anthropic/a', { frontier: true });
      try {
        await streamWithFailover(
          baseDeps({ registry: buildRegistry([a]), config: { privacy: 'any', costCeiling: 'standard' } }),
          callOptions(),
        );
        throw new Error('expected RouterError');
      } catch (e) {
        expect(e).toBeInstanceOf(RouterError);
        if (e instanceof RouterError) expect(e.reason).toBe('no-eligible-candidates');
      }
    });
  });

  // Suppress unused
  void collectExpectError;
});
