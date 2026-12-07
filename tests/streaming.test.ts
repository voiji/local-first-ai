import { describe, expect, it } from 'bun:test';
import type {
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4StreamPart,
  LanguageModelV4StreamResult,
} from '@ai-sdk/provider';
import { isOutputChunk } from 'ai/internal';
import { RouterError } from '../src/errors';
import { type AttemptEvent, createEvents } from '../src/events';
import { createHealth } from '../src/health';
import type { Registry, RegistryEntry } from '../src/registry';
import type { RouterDeps } from '../src/router';
import { isCommitPart, streamWithFailover } from '../src/streaming';
import type { ModelId } from '../src/types/branded';
import { ALL_ENGINES } from './helpers/local-engines';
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
    local: ALL_ENGINES,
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

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};

type Unified = Extract<LanguageModelV4StreamPart, { type: 'finish' }>['finishReason']['unified'];

const finish = (unified: Unified, raw?: string): LanguageModelV4StreamPart => ({
  type: 'finish',
  usage,
  finishReason: { unified, raw },
});

const png = { type: 'data', data: new Uint8Array([137, 80, 78, 71]) } as const;

// One row per V4 stream part kind. `commits` is the rule; `ai` is the same part in the
// shape `ai` hands to its own `isOutputChunk` (the function that stops the
// `timeout.firstChunkMs` timer), where a counterpart exists.
type AiPart = Parameters<typeof isOutputChunk>[0];
const generatedFile = { base64: 'iVBORw==', uint8Array: new Uint8Array([137, 80, 78, 71]), mediaType: 'image/png' };
const commitTable: ReadonlyArray<{
  name: string;
  v4: LanguageModelV4StreamPart;
  ai?: AiPart;
  commits: boolean;
}> = [
  {
    name: 'text-delta with text',
    v4: { type: 'text-delta', id: 't', delta: 'hi' },
    ai: { type: 'text-delta', id: 't', text: 'hi' },
    commits: true,
  },
  {
    name: 'empty text-delta',
    v4: { type: 'text-delta', id: 't', delta: '' },
    ai: { type: 'text-delta', id: 't', text: '' },
    commits: false,
  },
  {
    name: 'reasoning-delta with text',
    v4: { type: 'reasoning-delta', id: 'r', delta: 'thinking' },
    ai: { type: 'reasoning-delta', id: 'r', text: 'thinking' },
    commits: true,
  },
  {
    name: 'empty reasoning-delta',
    v4: { type: 'reasoning-delta', id: 'r', delta: '' },
    ai: { type: 'reasoning-delta', id: 'r', text: '' },
    commits: false,
  },
  {
    name: 'tool-input-delta with text',
    v4: { type: 'tool-input-delta', id: 'c', delta: '{"q":' },
    ai: { type: 'tool-input-delta', id: 'c', delta: '{"q":' },
    commits: true,
  },
  {
    name: 'empty tool-input-delta',
    v4: { type: 'tool-input-delta', id: 'c', delta: '' },
    ai: { type: 'tool-input-delta', id: 'c', delta: '' },
    commits: false,
  },
  {
    name: 'file',
    v4: { type: 'file', mediaType: 'image/png', data: png },
    ai: { type: 'file', file: generatedFile },
    commits: true,
  },
  {
    name: 'reasoning-file',
    v4: { type: 'reasoning-file', mediaType: 'image/png', data: png },
    ai: { type: 'reasoning-file', file: generatedFile },
    commits: true,
  },
  {
    name: 'tool-call',
    v4: { type: 'tool-call', toolCallId: 'c', toolName: 'search', input: '{"q":"x"}' },
    ai: { type: 'tool-call', toolCallId: 'c', toolName: 'search', input: { q: 'x' }, dynamic: true },
    commits: true,
  },
  {
    name: 'text-start',
    v4: { type: 'text-start', id: 't' },
    ai: { type: 'text-start', id: 't' },
    commits: false,
  },
  {
    name: 'text-end',
    v4: { type: 'text-end', id: 't' },
    ai: { type: 'text-end', id: 't' },
    commits: false,
  },
  {
    name: 'reasoning-start',
    v4: { type: 'reasoning-start', id: 'r' },
    ai: { type: 'reasoning-start', id: 'r' },
    commits: false,
  },
  {
    name: 'reasoning-end',
    v4: { type: 'reasoning-end', id: 'r' },
    ai: { type: 'reasoning-end', id: 'r' },
    commits: false,
  },
  {
    name: 'tool-input-start',
    v4: { type: 'tool-input-start', id: 'c', toolName: 'search' },
    ai: { type: 'tool-input-start', id: 'c', toolName: 'search' },
    commits: false,
  },
  {
    name: 'tool-input-end',
    v4: { type: 'tool-input-end', id: 'c' },
    ai: { type: 'tool-input-end', id: 'c' },
    commits: false,
  },
  {
    name: 'custom',
    v4: { type: 'custom', kind: 'acme.marker' },
    ai: { type: 'custom', kind: 'acme.marker' },
    commits: false,
  },
  {
    name: 'source',
    v4: { type: 'source', sourceType: 'url', id: 's', url: 'https://example.com/a' },
    ai: { type: 'source', sourceType: 'url', id: 's', url: 'https://example.com/a' },
    commits: false,
  },
  {
    name: 'tool-result',
    v4: { type: 'tool-result', toolCallId: 'c', toolName: 'search', result: { hits: 1 } },
    commits: false,
  },
  { name: 'ping', v4: { type: 'ping' }, ai: { type: 'ping' }, commits: false },
  { name: 'stream-start', v4: { type: 'stream-start', warnings: [] }, commits: false },
  { name: 'response-metadata', v4: { type: 'response-metadata', id: 'resp-1', modelId: 'm' }, commits: false },
  {
    name: 'raw',
    v4: { type: 'raw', rawValue: { chunk: 1 } },
    ai: { type: 'raw', rawValue: { chunk: 1 } },
    commits: false,
  },
  {
    name: 'error',
    v4: { type: 'error', error: new Error('boom') },
    ai: { type: 'error', error: new Error('boom') },
    commits: false,
  },
  // A finish part is not output. Whether it commits a buffering stream is a separate rule
  // in `streamWithFailover`, tested below.
  { name: 'finish stop', v4: finish('stop'), commits: false },
  { name: 'finish error', v4: finish('error', 'server_error'), commits: false },
];

describe('isCommitPart', () => {
  for (const row of commitTable) {
    it(`${row.name}: ${row.commits ? 'commits' : 'does not commit'}`, () => {
      expect(isCommitPart(row.v4)).toBe(row.commits);
    });
  }

  it('the table expects a commit for exactly the six output kinds', () => {
    const committing = commitTable.filter((r) => r.commits).map((r) => r.v4.type);
    expect(committing).toEqual([
      'text-delta',
      'reasoning-delta',
      'tool-input-delta',
      'file',
      'reasoning-file',
      'tool-call',
    ]);
  });

  // `ai/internal` exports the function that stops ai@7's `timeout.firstChunkMs` timer.
  // It takes ai's own stream parts, so each row carries the part in both shapes.
  it("agrees with ai@7's isOutputChunk on every row that has an ai counterpart", () => {
    const paired = commitTable.flatMap((r) => (r.ai === undefined ? [] : [{ name: r.name, v4: r.v4, ai: r.ai }]));
    expect(paired).toHaveLength(20);
    expect(paired.map((r) => ({ name: r.name, commits: isCommitPart(r.v4) }))).toEqual(
      paired.map((r) => ({ name: r.name, commits: isOutputChunk(r.ai) })),
    );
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

  // Candidate a is the given upstream; candidate b is counted and answers with one text delta.
  const fromB: LanguageModelV4StreamPart = { type: 'text-delta', id: 'b', delta: 'from-b' };
  const pair = (upstream: ReadableStream<LanguageModelV4StreamPart>) => {
    const a = entry('anthropic/a', { quality: 0.9 });
    const b = entry('anthropic/b', { quality: 0.5 });
    const calls = { b: 0 };
    const models = new Map<ModelId, LanguageModelV4>([
      [a.id, fakeStreamModel(() => Promise.resolve({ stream: upstream }))],
      [
        b.id,
        fakeStreamModel(() => {
          calls.b += 1;
          return Promise.resolve(streamFrom([fromB]));
        }),
      ],
    ]);
    const health = createHealth();
    const marks: string[] = [];
    const recording = {
      ...health,
      mark: (...args: Parameters<typeof health.mark>) => {
        marks.push(`${args[0]}:${args[1]}`);
        health.mark(...args);
      },
    };
    const attempts: AttemptEvent[] = [];
    const events = createEvents();
    events.onAttempt((ev) => attempts.push(ev));
    const deps = { ...baseDeps({ registry: buildRegistry([a, b]), models, health: recording }), events };
    return { a, b, calls, health, marks, attempts, deps };
  };

  // One part per read and nothing read ahead, so `pulls` says how far the router has read.
  // After the parts it closes, or fails with `error` when one is given.
  const stepwise = (parts: readonly LanguageModelV4StreamPart[], error?: Error) => {
    const state: { pulls: number; cancelled: unknown[] } = { pulls: 0, cancelled: [] };
    const stream = new ReadableStream<LanguageModelV4StreamPart>(
      {
        pull(controller) {
          const part = parts[state.pulls];
          state.pulls += 1;
          if (part !== undefined) controller.enqueue(part);
          else if (error !== undefined) controller.error(error);
          else controller.close();
        },
        cancel(reason) {
          state.cancelled.push(reason);
        },
      },
      { highWaterMark: 0 },
    );
    return { stream, state };
  };

  const readAll = async (
    stream: ReadableStream<LanguageModelV4StreamPart>,
  ): Promise<{ parts: LanguageModelV4StreamPart[]; error: unknown }> => {
    const parts: LanguageModelV4StreamPart[] = [];
    const reader = stream.getReader();
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) return { parts, error: undefined };
        parts.push(value);
      }
    } catch (error) {
      return { parts, error };
    }
  };

  const rejection = async (p: Promise<unknown>): Promise<unknown> => {
    try {
      await p;
    } catch (e) {
      return e;
    }
    throw new Error('expected a rejection');
  };

  describe('commit on the first output chunk', () => {
    it('a reasoning delta commits: the stream is returned before the answer text is read, then the rest arrives in order', async () => {
      const parts: LanguageModelV4StreamPart[] = [
        { type: 'stream-start', warnings: [] },
        { type: 'reasoning-start', id: 'r' },
        { type: 'reasoning-delta', id: 'r', delta: 'Let me think.' },
        { type: 'reasoning-delta', id: 'r', delta: ' The answer is 4.' },
        { type: 'reasoning-end', id: 'r' },
        { type: 'text-start', id: 't' },
        { type: 'text-delta', id: 't', delta: '4' },
        { type: 'text-end', id: 't' },
        finish('stop', 'end_turn'),
      ];
      const upstream = stepwise(parts);
      const { calls, deps } = pair(upstream.stream);
      const r = await streamWithFailover(deps, callOptions());
      // Read up to and including the first reasoning delta, and no further.
      expect(upstream.state.pulls).toBe(3);
      expect(await readAll(r.stream)).toEqual({ parts, error: undefined });
      expect(calls.b).toBe(0);
    });

    it('a failure after a reasoning delta is not failed over: the caller gets the parts, then the error', async () => {
      const boom = Object.assign(new Error('upstream died'), { statusCode: 503 });
      const parts: LanguageModelV4StreamPart[] = [
        { type: 'reasoning-start', id: 'r' },
        { type: 'reasoning-delta', id: 'r', delta: 'Let me think.' },
      ];
      const { a, calls, health, marks, deps } = pair(stepwise(parts, boom).stream);
      const r = await streamWithFailover(deps, callOptions());
      expect(await readAll(r.stream)).toEqual({ parts, error: boom });
      expect(calls.b).toBe(0);
      expect(marks).toEqual([]);
      expect(health.isHealthy(a.id, 0)).toBe(true);
    });

    const outputParts: ReadonlyArray<LanguageModelV4StreamPart> = [
      { type: 'tool-input-delta', id: 'c', delta: '{"q":' },
      { type: 'file', mediaType: 'image/png', data: png },
      { type: 'reasoning-file', mediaType: 'image/png', data: png },
    ];
    for (const output of outputParts) {
      it(`a '${output.type}' part commits: a later failure reaches the caller and the next candidate is not called`, async () => {
        const boom = Object.assign(new Error('upstream died'), { statusCode: 503 });
        const parts: LanguageModelV4StreamPart[] = [{ type: 'stream-start', warnings: [] }, output];
        const upstream = stepwise(parts, boom);
        const { calls, marks, deps } = pair(upstream.stream);
        const r = await streamWithFailover(deps, callOptions());
        expect(upstream.state.pulls).toBe(2);
        expect(await readAll(r.stream)).toEqual({ parts, error: boom });
        expect(calls.b).toBe(0);
        expect(marks).toEqual([]);
      });
    }

    const emptyDeltas: LanguageModelV4StreamPart[] = [
      { type: 'text-start', id: 't' },
      { type: 'text-delta', id: 't', delta: '' },
      { type: 'reasoning-start', id: 'r' },
      { type: 'reasoning-delta', id: 'r', delta: '' },
      { type: 'tool-input-start', id: 'c', toolName: 'search' },
      { type: 'tool-input-delta', id: 'c', delta: '' },
    ];

    it('empty deltas do not commit: a failure after them fails over to the next candidate', async () => {
      const boom = Object.assign(new Error('upstream died'), { statusCode: 503 });
      const { a, calls, marks, deps } = pair(stepwise(emptyDeltas, boom).stream);
      const r = await streamWithFailover(deps, callOptions());
      expect(await readAll(r.stream)).toEqual({ parts: [fromB], error: undefined });
      expect(calls.b).toBe(1);
      expect(marks).toEqual([`${a.id}:network`]);
    });

    it('empty deltas stay buffered and are replayed in order once a real output chunk arrives', async () => {
      const parts: LanguageModelV4StreamPart[] = [...emptyDeltas, { type: 'text-delta', id: 't', delta: 'Hello' }];
      const upstream = stepwise(parts);
      const { calls, deps } = pair(upstream.stream);
      const r = await streamWithFailover(deps, callOptions());
      expect(upstream.state.pulls).toBe(7);
      expect(await readAll(r.stream)).toEqual({ parts, error: undefined });
      expect(calls.b).toBe(0);
    });
  });

  describe('a finish part before any output chunk', () => {
    const customOnly: LanguageModelV4StreamPart[] = [
      { type: 'stream-start', warnings: [] },
      { type: 'response-metadata', id: 'resp-1', modelId: 'm' },
      { type: 'custom', kind: 'acme.citation', providerMetadata: { acme: { ref: 'doc-1' } } },
      { type: 'custom', kind: 'acme.citation', providerMetadata: { acme: { ref: 'doc-2' } } },
    ];

    const normal: ReadonlyArray<readonly [Unified, string | undefined]> = [
      ['stop', 'end_turn'],
      ['length', 'max_tokens'],
      ['content-filter', 'refusal'],
      ['tool-calls', 'tool_use'],
      ['other', undefined],
    ];
    for (const [unified, raw] of normal) {
      it(`finish '${unified}' delivers a stream that had no output chunk, whole and in order; the next candidate is not called`, async () => {
        const parts = [...customOnly, finish(unified, raw)];
        const upstream = stepwise(parts);
        const { a, calls, health, marks, attempts, deps } = pair(upstream.stream);
        const r = await streamWithFailover(deps, callOptions());
        expect(await readAll(r.stream)).toEqual({ parts, error: undefined });
        expect(calls.b).toBe(0);
        expect(marks).toEqual([]);
        expect(health.isHealthy(a.id, 0)).toBe(true);
        expect(attempts).toEqual([{ id: a.id, ok: true }]);
        expect(upstream.stream.locked).toBe(false);
      });
    }

    it('parts that follow a normal finish are still delivered', async () => {
      const trailer: LanguageModelV4StreamPart = { type: 'custom', kind: 'acme.trailer' };
      const parts = [...customOnly, finish('stop', 'end_turn'), trailer];
      const { deps } = pair(stepwise(parts).stream);
      const r = await streamWithFailover(deps, callOptions());
      expect(await readAll(r.stream)).toEqual({ parts, error: undefined });
    });

    const failed: ReadonlyArray<readonly [Unified, string | undefined, string]> = [
      ['error', 'server_error', "stream finished with reason 'error' (raw: 'server_error') before any output"],
      ['interrupted', undefined, "stream finished with reason 'interrupted' (raw: none) before any output"],
    ];
    for (const [unified, raw, message] of failed) {
      it(`finish '${unified}' fails over to the next candidate, marks health and names the reason`, async () => {
        const upstream = stepwise([...customOnly, finish(unified, raw), { type: 'custom', kind: 'acme.trailer' }]);
        const { a, b, calls, health, marks, attempts, deps } = pair(upstream.stream);
        const r = await streamWithFailover(deps, callOptions());
        expect(await readAll(r.stream)).toEqual({ parts: [fromB], error: undefined });
        expect(calls.b).toBe(1);
        expect(marks).toEqual([`${a.id}:other`]);
        expect(health.isHealthy(a.id, 0)).toBe(false);
        expect(attempts.map((x) => ({ id: x.id, ok: x.ok }))).toEqual([
          { id: a.id, ok: false },
          { id: b.id, ok: true },
        ]);
        const error = attempts[0]?.error;
        expect(error).toBeInstanceOf(Error);
        if (error instanceof Error) expect(error.message).toBe(message);
        // The router stops reading at the finish part, tells the provider to stop, and lets go.
        expect(upstream.state.pulls).toBe(customOnly.length + 1);
        expect(upstream.state.cancelled).toEqual([error]);
        expect(upstream.stream.locked).toBe(false);
      });
    }

    it("the only candidate finishing with 'error' is a RouterError whose attempt is classified 'other'", async () => {
      const a = entry('anthropic/a');
      const models = new Map<ModelId, LanguageModelV4>([
        [a.id, fakeStreamModel(() => Promise.resolve(streamFrom([...customOnly, finish('error', 'server_error')])))],
      ]);
      const e = await rejection(streamWithFailover(baseDeps({ registry: buildRegistry([a]), models }), callOptions()));
      expect(e).toBeInstanceOf(RouterError);
      if (e instanceof RouterError) {
        expect(e.reason).toBe('all-exhausted');
        expect(e.attempts.map((x) => ({ candidate: x.candidate, kind: x.classification.kind }))).toEqual([
          { candidate: a.id, kind: 'other' },
        ]);
      }
    });

    it('a failing upstream cancel does not stop the failover and leaves no unhandled rejection', async () => {
      const upstream = new ReadableStream<LanguageModelV4StreamPart>({
        start(controller) {
          controller.enqueue(finish('error', 'server_error'));
        },
        cancel() {
          throw new Error('upstream cancel failed');
        },
      });
      const { a, calls, marks, deps } = pair(upstream);
      const r = await streamWithFailover(deps, callOptions());
      expect(await readAll(r.stream)).toEqual({ parts: [fromB], error: undefined });
      expect(calls.b).toBe(1);
      expect(marks).toEqual([`${a.id}:other`]);
      expect(upstream.locked).toBe(false);
    });

    it('an error part before any output cancels the upstream, then fails over', async () => {
      let cancelled: unknown;
      const boom = new Error('provider failed');
      const upstream = new ReadableStream<LanguageModelV4StreamPart>({
        start(controller) {
          controller.enqueue({ type: 'error', error: boom });
        },
        cancel(reason) {
          cancelled = reason;
        },
      });
      const { calls, attempts, deps } = pair(upstream);
      const r = await streamWithFailover(deps, callOptions());
      expect(await readAll(r.stream)).toEqual({ parts: [fromB], error: undefined });
      expect(calls.b).toBe(1);
      expect(attempts[0]?.error).toBe(boom);
      expect(cancelled).toBe(boom);
      expect(upstream.locked).toBe(false);
    });

    for (const unified of ['error', 'interrupted', 'stop'] as const) {
      it(`finish '${unified}' while the caller signal is aborted is an abort: the signal reason, no health mark, no next candidate`, async () => {
        const upstream = stepwise([...customOnly, finish(unified, undefined)]);
        const { calls, marks, attempts, deps } = pair(upstream.stream);
        const controller = new AbortController();
        const reason = new DOMException('caller gave up', 'AbortError');
        controller.abort(reason);
        const e = await rejection(streamWithFailover(deps, { ...callOptions(), abortSignal: controller.signal }));
        expect(e).toBe(reason);
        expect(calls.b).toBe(0);
        expect(marks).toEqual([]);
        expect(attempts).toEqual([]);
        expect(upstream.stream.locked).toBe(false);
      });
    }

    it('a stream that closes with no finish part and no output chunk still fails over', async () => {
      const upstream = stepwise(customOnly);
      const { a, calls, marks, attempts, deps } = pair(upstream.stream);
      const r = await streamWithFailover(deps, callOptions());
      expect(await readAll(r.stream)).toEqual({ parts: [fromB], error: undefined });
      expect(calls.b).toBe(1);
      expect(marks).toEqual([`${a.id}:other`]);
      const error = attempts[0]?.error;
      expect(error).toBeInstanceOf(Error);
      if (error instanceof Error) expect(error.message).toBe('stream ended before any content part');
      expect(upstream.stream.locked).toBe(false);
    });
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
