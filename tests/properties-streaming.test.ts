import { describe, expect, it } from 'bun:test';
import type {
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4StreamPart,
  LanguageModelV4StreamResult,
} from '@ai-sdk/provider';
import * as fc from 'fast-check';
import { RouterError } from '../src/errors';
import { type AttemptEvent, createEvents } from '../src/events';
import { createHealth, type Health } from '../src/health';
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

const streamOf = (stream: ReadableStream<LanguageModelV4StreamPart>): LanguageModelV4StreamResult => ({ stream });

const closedStream = (parts: readonly LanguageModelV4StreamPart[]): ReadableStream<LanguageModelV4StreamPart> =>
  new ReadableStream({
    start(controller) {
      for (const p of parts) controller.enqueue(p);
      controller.close();
    },
  });

// One part per pull, then the error: the shape of a real upstream that dies mid-stream.
const erroringStream = (
  parts: readonly LanguageModelV4StreamPart[],
  error: unknown,
): ReadableStream<LanguageModelV4StreamPart> => {
  let i = 0;
  return new ReadableStream({
    pull(controller) {
      const p = parts[i++];
      if (p !== undefined) controller.enqueue(p);
      else controller.error(error);
    },
  });
};

const fakeModel = (doStream: () => Promise<LanguageModelV4StreamResult>): LanguageModelV4 => ({
  specificationVersion: 'v4',
  provider: 'fake',
  modelId: 'fake',
  supportedUrls: {},
  doGenerate: () => Promise.reject(new Error('not used')),
  doStream,
});

const depsFor = (
  entries: readonly RegistryEntry[],
  models: ReadonlyMap<ModelId, LanguageModelV4>,
  overrides: Partial<RouterDeps> = {},
): RouterDeps => ({
  registry: buildRegistry(entries),
  local: ALL_ENGINES,
  health: createHealth(),
  config: { privacy: 'any', costCeiling: 'high' },
  now: () => 0,
  resolveModel: (e) => {
    const m = models.get(e.id);
    if (!m) throw new Error(`test setup: no fake model for ${e.id}`);
    return m;
  },
  ...overrides,
});

const callOptions = (): LanguageModelV4CallOptions => ({
  prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
});

const drain = async (
  stream: ReadableStream<LanguageModelV4StreamPart>,
): Promise<{ parts: LanguageModelV4StreamPart[]; error: unknown; failed: boolean }> => {
  const parts: LanguageModelV4StreamPart[] = [];
  const reader = stream.getReader();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return { parts, error: undefined, failed: false };
      parts.push(value);
    }
  } catch (error) {
    return { parts, error, failed: true };
  }
};

const rejected = async (p: Promise<unknown>): Promise<unknown> => {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error('expected a rejection');
};

// Parts whose commit behavior tests/streaming.test.ts already asserts, one row at a time.
// Preamble parts carry no output: they stay buffered. A committing part is an output chunk.
const png = { type: 'data', data: new Uint8Array([137, 80, 78, 71]) } as const;
const preambleKinds: ReadonlyArray<(id: string) => LanguageModelV4StreamPart> = [
  () => ({ type: 'stream-start', warnings: [] }),
  () => ({ type: 'response-metadata' }),
  () => ({ type: 'ping' }),
  (id) => ({ type: 'text-start', id }),
  (id) => ({ type: 'text-delta', id, delta: '' }),
  (id) => ({ type: 'text-end', id }),
  (id) => ({ type: 'reasoning-start', id }),
  (id) => ({ type: 'reasoning-delta', id, delta: '' }),
  (id) => ({ type: 'reasoning-end', id }),
  (id) => ({ type: 'tool-input-start', id, toolName: 'do' }),
  (id) => ({ type: 'tool-input-delta', id, delta: '' }),
  (id) => ({ type: 'tool-input-end', id }),
  (id) => ({ type: 'custom', kind: 'acme.marker', providerMetadata: { acme: { id } } }),
  (id) => ({ type: 'source', sourceType: 'url', id, url: `https://example.com/${id}` }),
];
const committingKinds: ReadonlyArray<(id: string) => LanguageModelV4StreamPart> = [
  (id) => ({ type: 'text-delta', id, delta: id }),
  (id) => ({ type: 'reasoning-delta', id, delta: id }),
  (id) => ({ type: 'tool-input-delta', id, delta: id }),
  (id) => ({ type: 'tool-call', toolCallId: id, toolName: 'do', input: '{}' }),
  () => ({ type: 'file', mediaType: 'image/png', data: png }),
  () => ({ type: 'reasoning-file', mediaType: 'image/png', data: png }),
];

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};
// A finish part that reports a completed answer, and one that reports a failed one.
const normalFinishKinds: ReadonlyArray<(id: string) => LanguageModelV4StreamPart> = [
  () => ({ type: 'finish', usage, finishReason: { unified: 'stop', raw: 'end_turn' } }),
  () => ({ type: 'finish', usage, finishReason: { unified: 'length', raw: 'max_tokens' } }),
  () => ({ type: 'finish', usage, finishReason: { unified: 'content-filter', raw: 'refusal' } }),
  () => ({ type: 'finish', usage, finishReason: { unified: 'tool-calls', raw: 'tool_use' } }),
  () => ({ type: 'finish', usage, finishReason: { unified: 'other', raw: undefined } }),
];
const failedFinishKinds: ReadonlyArray<(id: string) => LanguageModelV4StreamPart> = [
  () => ({ type: 'finish', usage, finishReason: { unified: 'error', raw: 'server_error' } }),
  () => ({ type: 'finish', usage, finishReason: { unified: 'interrupted', raw: undefined } }),
];
const errorPartKinds: ReadonlyArray<(id: string) => LanguageModelV4StreamPart> = [
  (id) => ({ type: 'error', error: Object.assign(new Error(`down ${id}`), { statusCode: 503 }) }),
];

// What a part does to a candidate that has not committed yet.
const roles = {
  preamble: { kinds: preambleKinds, effect: 'buffer' },
  output: { kinds: committingKinds, effect: 'commit' },
  'normal-finish': { kinds: normalFinishKinds, effect: 'commit' },
  'failed-finish': { kinds: failedFinishKinds, effect: 'fail' },
  'error-part': { kinds: errorPartKinds, effect: 'fail' },
} as const;
type Role = keyof typeof roles;

// One part per read and nothing read ahead, so `pulls` is how many reads the router made.
const stepwiseStream = (parts: readonly LanguageModelV4StreamPart[]) => {
  const state = { pulls: 0 };
  const stream = new ReadableStream<LanguageModelV4StreamPart>(
    {
      pull(controller) {
        const part = parts[state.pulls];
        state.pulls += 1;
        if (part !== undefined) controller.enqueue(part);
        else controller.close();
      },
    },
    { highWaterMark: 0 },
  );
  return { stream, state };
};

const build = (tag: string, kinds: ReadonlyArray<(id: string) => LanguageModelV4StreamPart>, picks: number[]) =>
  picks.map((k, i) => {
    const make = kinds[k % kinds.length];
    if (make === undefined) throw new Error('empty kind table');
    return make(`${tag}-${i}`);
  });

const picks = (max: number) => fc.array(fc.nat(50), { maxLength: max });

const failureSites = ['error-part', 'ends-early', 'throws'] as const;
type FailureSite = (typeof failureSites)[number];

const failingStream = (prefix: readonly LanguageModelV4StreamPart[], site: FailureSite, err: Error) => {
  if (site === 'error-part') return closedStream([...prefix, { type: 'error', error: err }]);
  if (site === 'ends-early') return closedStream(prefix);
  return erroringStream(prefix, err);
};

const unavailable = (): Error => Object.assign(new Error('down'), { statusCode: 503 });

describe('streamWithFailover properties', () => {
  it('output is exactly the committing candidate parts in order; nothing from a failed candidate leaks', async () => {
    await fc.assert(
      fc.asyncProperty(
        picks(6),
        fc.constantFrom(...failureSites),
        picks(6),
        fc.nat(50),
        picks(6),
        async (failedPrefixPicks, site, preamblePicks, commitPick, tailPicks) => {
          const a = entry('anthropic/a', { quality: 0.9 });
          const b = entry('anthropic/b', { quality: 0.5 });
          const failedPrefix = build('a', preambleKinds, failedPrefixPicks);
          const preamble = build('b-pre', preambleKinds, preamblePicks);
          const commit = build('b-commit', committingKinds, [commitPick]);
          const tail = build('b-tail', [...preambleKinds, ...committingKinds], tailPicks);
          const expected = [...preamble, ...commit, ...tail];
          const models = new Map<ModelId, LanguageModelV4>([
            [a.id, fakeModel(() => Promise.resolve(streamOf(failingStream(failedPrefix, site, unavailable()))))],
            [b.id, fakeModel(() => Promise.resolve(streamOf(closedStream(expected))))],
          ]);
          const health = createHealth();
          const result = await streamWithFailover(depsFor([a, b], models, { health }), callOptions());
          const out = await drain(result.stream);
          expect(out.failed).toBe(false);
          expect(out.parts).toEqual(expected);
          expect(health.isHealthy(a.id, 0)).toBe(false);
          expect(health.isHealthy(b.id, 0)).toBe(true);
        },
      ),
    );
  });

  it('after the commit nothing fails over: the committed parts arrive in order, then the error, and no other candidate runs', async () => {
    await fc.assert(
      fc.asyncProperty(picks(6), fc.nat(50), picks(6), async (preamblePicks, commitPick, tailPicks) => {
        const a = entry('anthropic/a', { quality: 0.9 });
        const b = entry('anthropic/b', { quality: 0.5 });
        const parts = [
          ...build('a-pre', preambleKinds, preamblePicks),
          ...build('a-commit', committingKinds, [commitPick]),
          ...build('a-tail', [...preambleKinds, ...committingKinds], tailPicks),
        ];
        const boom = unavailable();
        let bCalls = 0;
        const models = new Map<ModelId, LanguageModelV4>([
          [a.id, fakeModel(() => Promise.resolve(streamOf(erroringStream(parts, boom))))],
          [
            b.id,
            fakeModel(() => {
              bCalls += 1;
              return Promise.resolve(streamOf(closedStream([{ type: 'text-delta', id: 'b', delta: 'b' }])));
            }),
          ],
        ]);
        const health = createHealth();
        const result = await streamWithFailover(depsFor([a, b], models, { health }), callOptions());
        const out = await drain(result.stream);
        expect(out.parts).toEqual(parts);
        expect(out.failed).toBe(true);
        expect(out.error).toBe(boom);
        expect(bCalls).toBe(0);
        expect(health.isHealthy(a.id, 0)).toBe(true);
      }),
    );
  });
});

describe('streamWithFailover: where a candidate commits', () => {
  // Preamble parts are three times as likely as each other role, so that the deciding
  // part is often deep in the sequence.
  const roleArb = fc.constantFrom<Role>(
    'preamble',
    'preamble',
    'preamble',
    'output',
    'normal-finish',
    'failed-finish',
    'error-part',
  );
  const sequenceArb = fc.array(fc.record({ role: roleArb, kind: fc.nat(50) }), { maxLength: 12 });

  it('a candidate commits at its first output chunk or normal finish, and is then delivered whole; a failure before that fails over', async () => {
    await fc.assert(
      fc.asyncProperty(sequenceArb, async (sequence) => {
        const parts = sequence.flatMap(({ role, kind }, i) => build(`a-${i}`, roles[role].kinds, [kind]));
        const effects = sequence.map(({ role }) => roles[role].effect);
        // The first part that is not buffered decides the candidate. No such part: the
        // stream closes while buffering, which is a failure at the read after the last part.
        const deciding = effects.findIndex((effect) => effect !== 'buffer');
        const commits = deciding !== -1 && effects[deciding] === 'commit';
        const readsUntilDecided = (deciding === -1 ? parts.length : deciding) + 1;

        // The output chunk rule and the generator agree on every part.
        expect(parts.map(isCommitPart)).toEqual(sequence.map(({ role }) => role === 'output'));

        const a = entry('anthropic/a', { quality: 0.9 });
        const b = entry('anthropic/b', { quality: 0.5 });
        const upstream = stepwiseStream(parts);
        const fromB: LanguageModelV4StreamPart = { type: 'text-delta', id: 'b', delta: 'from b' };
        let bCalls = 0;
        const models = new Map<ModelId, LanguageModelV4>([
          [a.id, fakeModel(() => Promise.resolve(streamOf(upstream.stream)))],
          [
            b.id,
            fakeModel(() => {
              bCalls += 1;
              return Promise.resolve(streamOf(closedStream([fromB])));
            }),
          ],
        ]);
        const health = createHealth();
        const result = await streamWithFailover(depsFor([a, b], models, { health }), callOptions());

        // The router read exactly up to the deciding part before it returned.
        expect(upstream.state.pulls).toBe(readsUntilDecided);
        const out = await drain(result.stream);
        expect(out.failed).toBe(false);
        if (commits) {
          // Nothing dropped, nothing duplicated, nothing reordered. Parts after the commit
          // pass through, error parts and failed finish parts included.
          expect(out.parts).toEqual(parts);
          expect(bCalls).toBe(0);
          expect(health.isHealthy(a.id, 0)).toBe(true);
        } else {
          expect(out.parts).toEqual([fromB]);
          expect(bCalls).toBe(1);
          expect(health.isHealthy(a.id, 0)).toBe(false);
        }
      }),
    );
  });
});

describe('streamWithFailover wiring', () => {
  const textStream = (): ReadableStream<LanguageModelV4StreamPart> =>
    closedStream([{ type: 'text-delta', id: 't', delta: 'x' }]);

  it('no eligible candidate: RouterError with reason no-eligible-candidates and zero attempts', async () => {
    const a = entry('anthropic/a', { frontier: true });
    const deps = depsFor([a], new Map(), { config: { privacy: 'any', costCeiling: 'standard' } });
    const e = await rejected(streamWithFailover(deps, callOptions()));
    expect(e).toBeInstanceOf(RouterError);
    if (e instanceof RouterError) {
      expect(e.reason).toBe('no-eligible-candidates');
      expect(e.attempts).toHaveLength(0);
    }
  });

  it('exhaustion: RouterError with reason all-exhausted carrying one attempt per candidate', async () => {
    const a = entry('anthropic/a', { quality: 0.9 });
    const b = entry('anthropic/b', { quality: 0.5 });
    const models = new Map<ModelId, LanguageModelV4>([
      [a.id, fakeModel(() => Promise.reject(unavailable()))],
      [b.id, fakeModel(() => Promise.reject(unavailable()))],
    ]);
    const e = await rejected(streamWithFailover(depsFor([a, b], models), callOptions()));
    expect(e).toBeInstanceOf(RouterError);
    if (e instanceof RouterError) {
      expect(e.reason).toBe('all-exhausted');
      expect(e.attempts.map((x) => x.candidate)).toEqual([a.id, b.id]);
    }
  });

  it('emits one attempt event per candidate: failures carry the error, the commit is ok with no error', async () => {
    const a = entry('anthropic/a', { quality: 0.9 });
    const b = entry('anthropic/b', { quality: 0.5 });
    const boom = unavailable();
    const models = new Map<ModelId, LanguageModelV4>([
      [a.id, fakeModel(() => Promise.reject(boom))],
      [b.id, fakeModel(() => Promise.resolve(streamOf(textStream())))],
    ]);
    const events = createEvents();
    const seen: AttemptEvent[] = [];
    events.onAttempt((ev) => seen.push(ev));
    await streamWithFailover(depsFor([a, b], models, { events }), callOptions());
    expect(seen).toEqual([
      { id: a.id, ok: false, error: boom },
      { id: b.id, ok: true },
    ]);
    expect('error' in (seen[1] ?? {})).toBe(false);
  });

  it('a stream that ends before any content fails over; the attempt carries a non-empty explanation', async () => {
    const a = entry('anthropic/a', { quality: 0.9 });
    const b = entry('anthropic/b', { quality: 0.5 });
    for (const empty of [[], [{ type: 'stream-start', warnings: [] } satisfies LanguageModelV4StreamPart]]) {
      const models = new Map<ModelId, LanguageModelV4>([
        [a.id, fakeModel(() => Promise.resolve(streamOf(closedStream(empty))))],
        [b.id, fakeModel(() => Promise.resolve(streamOf(textStream())))],
      ]);
      const events = createEvents();
      const seen: AttemptEvent[] = [];
      events.onAttempt((ev) => seen.push(ev));
      const r = await streamWithFailover(depsFor([a, b], models, { events }), callOptions());
      expect((await drain(r.stream)).parts).toEqual([{ type: 'text-delta', id: 't', delta: 'x' }]);
      const err = seen[0]?.error;
      expect(err).toBeInstanceOf(Error);
      if (err instanceof Error) expect(err.message.length).toBeGreaterThan(0);
    }
  });

  it('the attempt duration is the clock distance from before doStream to after the failure', async () => {
    const a = entry('anthropic/a');
    let t = 1000;
    const models = new Map<ModelId, LanguageModelV4>([
      [
        a.id,
        fakeModel(() => {
          t += 250;
          return Promise.reject(unavailable());
        }),
      ],
    ]);
    const e = await rejected(streamWithFailover(depsFor([a], models, { now: () => t }), callOptions()));
    expect(e).toBeInstanceOf(RouterError);
    if (e instanceof RouterError) expect(e.attempts[0]?.durationMs).toBe(250);
  });

  it('health.mark gets no options for an error without Retry-After, and the retry delay when there is one', async () => {
    const marks: Array<{ opts: unknown }> = [];
    const real = createHealth();
    const health: Health = {
      ...real,
      mark(id, kind, now, opts) {
        marks.push({ opts });
        real.mark(id, kind, now, opts);
      },
    };
    const run = async (id: string, err: Error): Promise<void> => {
      const a = entry(id);
      const models = new Map<ModelId, LanguageModelV4>([[a.id, fakeModel(() => Promise.reject(err))]]);
      await rejected(streamWithFailover(depsFor([a], models, { health }), callOptions()));
    };
    await run('anthropic/a', unavailable());
    expect(marks).toHaveLength(1);
    expect(marks[0]?.opts).toBeUndefined();
    await run(
      'anthropic/b',
      Object.assign(new Error('rl'), { statusCode: 429, responseHeaders: { 'retry-after': '600' } }),
    );
    expect(marks[1]?.opts).toEqual({ retryAfterMs: 600_000 });
  });
});

describe('streamWithFailover releases the upstream reader', () => {
  const run = async (
    upstream: ReadableStream<LanguageModelV4StreamPart>,
    fallback: ReadableStream<LanguageModelV4StreamPart> = closedStream([{ type: 'text-delta', id: 'b', delta: 'b' }]),
  ) => {
    const a = entry('anthropic/a', { quality: 0.9 });
    const b = entry('anthropic/b', { quality: 0.5 });
    const models = new Map<ModelId, LanguageModelV4>([
      [a.id, fakeModel(() => Promise.resolve(streamOf(upstream)))],
      [b.id, fakeModel(() => Promise.resolve(streamOf(fallback)))],
    ]);
    return streamWithFailover(depsFor([a, b], models), callOptions());
  };

  it('a candidate whose read rejects pre-commit is unlocked', async () => {
    const upstream = erroringStream([], unavailable());
    await run(upstream);
    expect(upstream.locked).toBe(false);
  });

  it('a candidate that ends before content is unlocked', async () => {
    const upstream = closedStream([]);
    await run(upstream);
    expect(upstream.locked).toBe(false);
  });

  it('a candidate that emits an error part is unlocked', async () => {
    const upstream = closedStream([{ type: 'error', error: unavailable() }]);
    await run(upstream);
    expect(upstream.locked).toBe(false);
  });

  it('a committed stream is locked while streaming, and unlocked once it is fully read', async () => {
    const upstream = closedStream([{ type: 'text-delta', id: 't', delta: 'x' }]);
    const r = await run(upstream);
    expect(upstream.locked).toBe(true);
    await drain(r.stream);
    expect(upstream.locked).toBe(false);
  });

  it('a committed stream that errors mid-way is unlocked', async () => {
    const upstream = erroringStream([{ type: 'text-delta', id: 't', delta: 'x' }], unavailable());
    const r = await run(upstream);
    expect((await drain(r.stream)).failed).toBe(true);
    expect(upstream.locked).toBe(false);
  });
});

describe('committed stream: cancel', () => {
  it('cancelling the returned stream cancels the upstream with the same reason and rejects nothing', async () => {
    const a = entry('anthropic/a');
    const cancelled: unknown[] = [];
    let pulls = 0;
    const upstream = new ReadableStream<LanguageModelV4StreamPart>({
      pull(controller) {
        pulls += 1;
        controller.enqueue({ type: 'text-delta', id: 't', delta: `chunk ${pulls}` });
      },
      cancel(reason) {
        cancelled.push(reason);
      },
    });
    const models = new Map<ModelId, LanguageModelV4>([[a.id, fakeModel(() => Promise.resolve(streamOf(upstream)))]]);
    const result = await streamWithFailover(depsFor([a], models), callOptions());

    const reader = result.stream.getReader();
    expect((await reader.read()).done).toBe(false);
    await reader.cancel('stop');

    expect(cancelled).toEqual(['stop']);
    // The router's own reader is released, so the upstream is free again.
    expect(upstream.locked).toBe(false);
  });
});

describe('abort before any content: the provider reports it without throwing', () => {
  // A provider can report the caller's abort as an error part, or just close the stream.
  // Both are the caller asking to stop: no health mark, no next candidate.
  const setup = (first: () => ReadableStream<LanguageModelV4StreamPart>) => {
    const a = entry('anthropic/a', { quality: 0.9 });
    const b = entry('anthropic/b', { quality: 0.5 });
    let bCalls = 0;
    const models = new Map<ModelId, LanguageModelV4>([
      [a.id, fakeModel(() => Promise.resolve(streamOf(first())))],
      [
        b.id,
        fakeModel(() => {
          bCalls += 1;
          return Promise.resolve(streamOf(closedStream([{ type: 'text-delta', id: 't', delta: 'from b' }])));
        }),
      ],
    ]);
    const health = createHealth();
    return { a, deps: depsFor([a, b], models, { health }), health, bCalls: () => bCalls };
  };

  it('an error part while the caller signal is aborted is an abort', async () => {
    const boom = new Error('provider says: cancelled');
    const { a, deps, health, bCalls } = setup(() => closedStream([{ type: 'error', error: boom }]));
    const ctrl = new AbortController();
    ctrl.abort();
    const err = await rejected(streamWithFailover(deps, { ...callOptions(), abortSignal: ctrl.signal }));
    expect(err).toBe(boom);
    expect(health.isHealthy(a.id, 0)).toBe(true);
    expect(bCalls()).toBe(0);
  });

  it('an error part that carries an AbortError is an abort, with no signal at all', async () => {
    const abortErr = new DOMException('aborted', 'AbortError');
    const { a, deps, health, bCalls } = setup(() => closedStream([{ type: 'error', error: abortErr }]));
    const err = await rejected(streamWithFailover(deps, callOptions()));
    expect(err).toBe(abortErr);
    expect(health.isHealthy(a.id, 0)).toBe(true);
    expect(bCalls()).toBe(0);
  });

  it('a stream that closes empty while the caller signal is aborted is an abort with the signal reason', async () => {
    const { a, deps, health, bCalls } = setup(() => closedStream([]));
    const ctrl = new AbortController();
    const reason = new DOMException('caller timeout', 'TimeoutError');
    ctrl.abort(reason);
    const err = await rejected(streamWithFailover(deps, { ...callOptions(), abortSignal: ctrl.signal }));
    expect(err).toBe(reason);
    expect(health.isHealthy(a.id, 0)).toBe(true);
    expect(bCalls()).toBe(0);
  });

  it('a stream that closes empty with a live caller signal still fails over', async () => {
    const { a, deps, health, bCalls } = setup(() => closedStream([]));
    const ctrl = new AbortController();
    const result = await streamWithFailover(deps, { ...callOptions(), abortSignal: ctrl.signal });
    expect((await drain(result.stream)).parts).toEqual([{ type: 'text-delta', id: 't', delta: 'from b' }]);
    expect(health.isHealthy(a.id, 0)).toBe(false);
    expect(bCalls()).toBe(1);
  });
});

describe('committed stream: cancel, the two awkward moments', () => {
  const committedOver = async (upstream: ReadableStream<LanguageModelV4StreamPart>) => {
    const a = entry('anthropic/a');
    const models = new Map<ModelId, LanguageModelV4>([[a.id, fakeModel(() => Promise.resolve(streamOf(upstream)))]]);
    return streamWithFailover(depsFor([a], models), callOptions());
  };

  it('when the upstream cancel fails, the caller sees that failure and the upstream is still released', async () => {
    const failure = new Error('upstream cancel failed');
    const upstream = new ReadableStream<LanguageModelV4StreamPart>({
      pull(controller) {
        controller.enqueue({ type: 'text-delta', id: 't', delta: 'x' });
      },
      cancel() {
        throw failure;
      },
    });
    const result = await committedOver(upstream);
    const reader = result.stream.getReader();
    await reader.read();
    expect(await rejected(reader.cancel('stop'))).toBe(failure);
    expect(upstream.locked).toBe(false);
  });

  it('cancel while a read is waiting on the upstream ends that read as done and cancels the upstream', async () => {
    const cancelled: unknown[] = [];
    let sent = false;
    const upstream = new ReadableStream<LanguageModelV4StreamPart>({
      pull(controller) {
        // One part, then silence: the second read stays pending until cancel.
        if (!sent) {
          sent = true;
          controller.enqueue({ type: 'text-delta', id: 't', delta: 'only' });
        }
      },
      cancel(reason) {
        cancelled.push(reason);
      },
    });
    const result = await committedOver(upstream);
    const reader = result.stream.getReader();
    expect((await reader.read()).done).toBe(false);
    const pending = reader.read();
    await reader.cancel('stop');
    expect((await pending).done).toBe(true);
    expect(cancelled).toEqual(['stop']);
    expect(upstream.locked).toBe(false);
  });
});
