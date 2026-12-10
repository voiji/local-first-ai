import { describe, expect, it } from 'bun:test';
import type { LanguageModelV4GenerateResult, LanguageModelV4StreamPart, LanguageModelV4Usage } from '@ai-sdk/provider';
import { engineCallsOf } from '../src/adapters/serial-model';
import type { AvailabilitySnapshot } from '../src/availability';
import { FailedFinishError } from '../src/errors';
import { createRoutingModel } from '../src/router';
import { resultOfParts } from '../src/streaming';
import { settle } from './helpers/fake-clock';
import { createFakeEngine, type FakeCall, type FakeEngine } from './helpers/fake-engine';
import {
  AVAILABILITY,
  CLOUD,
  call,
  cloudResult,
  type Harness,
  harness,
  LOCAL,
  readAll,
  registryOf,
  StopPressed,
  stateOf,
} from './helpers/limits-harness';
import { entry } from './helpers/registry-entry';

/**
 * The tests that a mutation run asked for (`docs/lanes/limits-mutants.md`).
 * Each one states a behavior of the call limits that no test held before:
 * a mutant of the code lived there.
 */

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const CLOUD_ANSWER: LanguageModelV4GenerateResult['content'] = [{ type: 'text', text: 'from the cloud' }];
const TEXT: LanguageModelV4GenerateResult['content'] = [{ type: 'text', text: 'from the engine' }];
const USAGE: LanguageModelV4Usage = cloudResult('').usage;

const usageOf = (output: number): LanguageModelV4Usage => ({
  inputTokens: { total: 40, noCache: undefined, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: output, text: undefined, reasoning: undefined },
});

/** An engine whose `doGenerate` runs on the provider's own `doGenerate`, as WebLLM does. */
const opaque = (opts: { loaded?: boolean } = {}): FakeEngine => createFakeEngine({ ...opts, generateOn: 'provider' });

/** The `doStream` call number `index` that reached the fake provider. */
const streamCall = (h: Harness, index = 0): FakeCall => {
  const found = h.engine.calls[index];
  if (found === undefined) throw new Error(`test setup: no doStream call ${index} reached the engine`);
  return found;
};

/** A `doStream` of the router whose first token has arrived. The consumer has read nothing. */
const committedStream = async (
  h: Harness,
  signal?: AbortSignal,
): Promise<ReadableStream<LanguageModelV4StreamPart>> => {
  const pending = h.router.doStream(call(signal));
  await settle();
  streamCall(h).token('one');
  await settle();
  return (await pending).stream;
};

describe('the speed estimate counts every kind of generated text', () => {
  const deltaOf = (type: 'reasoning-delta' | 'tool-input-delta', delta: string): LanguageModelV4StreamPart => ({
    type,
    id: 'block',
    delta,
  });

  for (const type of ['reasoning-delta', 'tool-input-delta'] as const) {
    it(`a model that writes one token of ${type} in ten seconds is slow`, async () => {
      const h = harness();
      const pending = h.router.doGenerate(call());
      await settle();
      streamCall(h).part(deltaOf(type, 'abcd'));
      await h.clock.advance(5 * SECOND);
      streamCall(h).part(deltaOf(type, 'abcd'));
      await h.clock.advance(5 * SECOND);
      expect(h.slows).toEqual([{ id: LOCAL.id, tokensPerSecond: 0.1 }]);
      expect((await pending).content).toEqual(CLOUD_ANSWER);
    });
  }

  it('a tool call part is output with no text: it adds no token, and the call goes on', async () => {
    const h = harness();
    const pending = h.router.doGenerate(call());
    await settle();
    streamCall(h).token('abcd');
    await h.clock.advance(5 * SECOND);
    const toolCall: LanguageModelV4StreamPart = { type: 'tool-call', toolCallId: 'c1', toolName: 'look', input: '{}' };
    streamCall(h).part(toolCall);
    await h.clock.advance(5 * SECOND);
    // The window holds no text after the first output part, so nothing is measured yet.
    expect(h.slows).toEqual([]);
    expect(await stateOf(pending)).toBe('pending');
    streamCall(h).finish();
    expect((await pending).content).toEqual([{ type: 'text', text: 'abcd' }, toolCall]);
    expect(h.attempts).toEqual([{ id: LOCAL.id, ok: true }]);
  });
});

describe('an attempt that ended watches its engine no more', () => {
  it('an error part before any output: the engine writes on, and no timer and no event follow', async () => {
    const h = harness();
    const pending = h.router.doStream(call());
    await settle();
    const boom = new Error('engine broke');
    streamCall(h).part({ type: 'error', error: boom });
    await readAll((await pending).stream);
    expect(h.attempts[0]).toEqual({ id: LOCAL.id, ok: false, error: boom });
    // The provider does not stop. Its late output belongs to no attempt.
    streamCall(h).token('late');
    await settle();
    expect(h.clock.pending()).toBe(0);
    await h.clock.advance(2 * MINUTE);
    expect(h.slows).toEqual([]);
    expect(h.stalls).toEqual([]);
  });

  it('a failed finish before any output: the engine writes on, and no timer and no event follow', async () => {
    const h = harness();
    const pending = h.router.doStream(call());
    await settle();
    streamCall(h).part({ type: 'finish', finishReason: { unified: 'error', raw: 'broken' }, usage: USAGE });
    await readAll((await pending).stream);
    expect(h.attempts[0]?.error).toBeInstanceOf(FailedFinishError);
    streamCall(h).token('late');
    await settle();
    expect(h.clock.pending()).toBe(0);
    await h.clock.advance(2 * MINUTE);
    expect(h.slows).toEqual([]);
    expect(h.stalls).toEqual([]);
  });

  it('a caller abort before the first token: a token that the engine writes later starts no timer', async () => {
    const h = harness();
    const stop = new AbortController();
    const pending = h.router.doStream(call(stop.signal));
    await settle();
    const reason = new StopPressed('stop');
    stop.abort(reason);
    expect(await stateOf(pending)).toEqual({ err: reason });
    streamCall(h).token('late');
    await settle();
    expect(h.clock.pending()).toBe(0);
    await h.clock.advance(2 * MINUTE);
    expect(h.slows).toEqual([]);
    expect(h.stalls).toEqual([]);
  });

  it('a caller abort after the first token stops the stall timer and the speed timer', async () => {
    const h = harness();
    const stop = new AbortController();
    const stream = await committedStream(h, stop.signal);
    const reader = stream.getReader();
    await reader.read();
    const next = reader.read();
    await settle();
    // The stall timer of the open read, and the speed timer of the first token.
    expect(h.clock.pending()).toBe(2);
    const reason = new StopPressed('stop');
    stop.abort(reason);
    expect(await stateOf(next)).toEqual({ err: reason });
    expect(h.clock.pending()).toBe(0);
  });

  it('a caller abort of a committed stream that nobody reads stops the speed timer', async () => {
    const h = harness();
    const stop = new AbortController();
    const stream = await committedStream(h, stop.signal);
    expect(h.clock.pending()).toBe(1);
    const reason = new StopPressed('stop');
    stop.abort(reason);
    await settle();
    expect(h.clock.pending()).toBe(0);
    expect(await stateOf(stream.getReader().read())).toEqual({
      ok: { done: false, value: { type: 'text-delta', id: 't', delta: 'one' } },
    });
  });

  it('a consumer that cancels the stream stops the speed timer, and the call is not measured', async () => {
    const h = harness();
    const stream = await committedStream(h);
    const reader = stream.getReader();
    await reader.read();
    streamCall(h).token('abcd');
    await settle();
    await reader.cancel(new StopPressed('enough'));
    expect(h.clock.pending()).toBe(0);
    await h.clock.advance(10 * SECOND);
    expect(h.slows).toEqual([]);
  });

  it('a caller that was aborted on arrival never reaches the engine', async () => {
    for (const run of ['doStream', 'doGenerate'] as const) {
      const h = harness();
      const stop = new AbortController();
      const reason = new StopPressed('stop');
      stop.abort(reason);
      const pending =
        run === 'doStream' ? h.router.doStream(call(stop.signal)) : h.router.doGenerate(call(stop.signal));
      expect(await stateOf(pending)).toEqual({ err: reason });
      expect(h.engine.calls).toHaveLength(0);
      expect(h.aborts).toEqual([{ id: LOCAL.id, reason }]);
      expect(h.cloud.calls()).toBe(0);
      expect(h.clock.pending()).toBe(0);
    }
  });

  it('a caller that was aborted on arrival never reaches an engine that runs its own doGenerate', async () => {
    const h = harness({ engine: opaque() });
    const stop = new AbortController();
    const reason = new StopPressed('stop');
    stop.abort(reason);
    expect(await stateOf(h.router.doGenerate(call(stop.signal)))).toEqual({ err: reason });
    expect(h.engine.generates).toHaveLength(0);
    expect(h.aborts).toEqual([{ id: LOCAL.id, reason }]);
  });
});

describe('an abort of the caller after the call ended does not reach the provider', () => {
  it('doStream that the consumer read to its end', async () => {
    const h = harness();
    const stop = new AbortController();
    const stream = await committedStream(h, stop.signal);
    streamCall(h).finish();
    await readAll(stream);
    stop.abort(new StopPressed('late'));
    await settle();
    expect(streamCall(h).options.abortSignal?.aborted).toBe(false);
  });

  it('doGenerate on the stream of the engine', async () => {
    const h = harness();
    const stop = new AbortController();
    const pending = h.router.doGenerate(call(stop.signal));
    await settle();
    streamCall(h).token('hello');
    streamCall(h).finish();
    await pending;
    stop.abort(new StopPressed('late'));
    await settle();
    expect(streamCall(h).options.abortSignal?.aborted).toBe(false);
  });

  it('doGenerate on the doGenerate of the provider', async () => {
    const h = harness({ engine: opaque() });
    const stop = new AbortController();
    const pending = h.router.doGenerate(call(stop.signal));
    await settle();
    h.engine.generates[0]?.answer(TEXT);
    await pending;
    stop.abort(new StopPressed('late'));
    await settle();
    expect(h.engine.generates[0]?.options.abortSignal?.aborted).toBe(false);
    expect(h.clock.pending()).toBe(0);
  });

  it('a stream that closed before any output, so that the next candidate answered', async () => {
    const h = harness();
    const stop = new AbortController();
    const pending = h.router.doStream(call(stop.signal));
    await settle();
    streamCall(h).close();
    await readAll((await pending).stream);
    expect(h.starts).toEqual([{ id: LOCAL.id }, { id: CLOUD.id }]);
    stop.abort(new StopPressed('late'));
    await settle();
    expect(streamCall(h).options.abortSignal?.aborted).toBe(false);
  });

  it('a stream that failed by itself after its first token', async () => {
    const h = harness();
    const stop = new AbortController();
    const stream = await committedStream(h, stop.signal);
    const reader = stream.getReader();
    await reader.read();
    const boom = new Error('engine broke');
    streamCall(h).fail(boom);
    expect(await stateOf(reader.read())).toEqual({ err: boom });
    stop.abort(new StopPressed('late'));
    await settle();
    expect(streamCall(h).options.abortSignal?.aborted).toBe(false);
  });
});

describe('the stall timer', () => {
  it('a call in the queue that hears no sign of life starts its count again after a sleep of the device', async () => {
    const h = harness();
    const first = h.router.doStream(call());
    await settle();
    const second = h.router.doGenerate(call());
    await settle();
    expect(h.engine.calls).toHaveLength(1);
    await h.clock.sleep(2 * MINUTE);
    expect(h.stalls).toEqual([]);
    expect(await stateOf(second)).toBe('pending');
    await h.clock.advance(MINUTE);
    expect(h.stalls).toEqual([
      { id: LOCAL.id, phase: 'first-token', silentMs: MINUTE },
      { id: LOCAL.id, phase: 'queue', silentMs: MINUTE },
    ]);
    expect((await second).content).toEqual(CLOUD_ANSWER);
    await readAll((await first).stream);
  });

  it('after the consumer read the first token, the router reads on: a silent engine is reported with no second read', async () => {
    const h = harness({ withCloud: false });
    const stream = await committedStream(h);
    const reader = stream.getReader();
    await reader.read();
    await settle();
    // The stall timer of the read that the router has open, and the speed timer.
    expect(h.clock.pending()).toBe(2);
    await h.clock.advance(MINUTE);
    expect(h.stalls).toEqual([{ id: LOCAL.id, phase: 'generation', silentMs: MINUTE }]);
  });

  it('a timer that runs exactly five seconds late is on time: the silence counts', async () => {
    const h = harness();
    const pending = h.router.doGenerate(call());
    await settle();
    await h.clock.sleep(MINUTE + 5 * SECOND);
    expect(h.stalls).toEqual([{ id: LOCAL.id, phase: 'first-token', silentMs: MINUTE + 5 * SECOND }]);
    expect((await pending).content).toEqual(CLOUD_ANSWER);
  });

  it('no stall timer waits while nobody reads a committed stream, and with no floor no speed timer does', async () => {
    const h = harness({ config: { minLocalTokensPerSecond: 0 } });
    const stream = await committedStream(h);
    expect(h.clock.pending()).toBe(0);
    streamCall(h).finish();
    await readAll(stream);
    expect(h.clock.pending()).toBe(0);
  });

  it('a generation that shows no token is watched no longer once its first limit has passed', async () => {
    const h = harness({ engine: opaque() });
    const pending = h.router.doGenerate(call());
    await settle();
    expect(h.clock.pending()).toBe(1);
    await h.clock.advance(MINUTE);
    expect(h.clock.pending()).toBe(0);
    expect(h.stalls).toEqual([]);
    h.engine.generates[0]?.answer(TEXT);
    expect((await pending).content).toBe(TEXT);
  });

  it('the bound of the queue exemption falls inside a limit: the report comes at the bound, not at the next limit', async () => {
    const h = harness({ engine: opaque() });
    // The first call holds the turn and never ends.
    void h.router.doGenerate(call());
    await settle();
    await h.clock.advance(200 * SECOND);
    const second = h.router.doGenerate(call());
    await settle();
    // Its first limit ends at 260 seconds of the generation: 40 seconds of the exemption are left.
    await h.clock.advance(99 * SECOND);
    expect(h.stalls).toEqual([]);
    expect(await stateOf(second)).toBe('pending');
    await h.clock.advance(SECOND);
    expect(h.stalls).toEqual([{ id: LOCAL.id, phase: 'queue', silentMs: 100 * SECOND }]);
    expect((await second).content).toEqual(CLOUD_ANSWER);
  });
});

describe('a router that was given no timer', () => {
  it('sets its stall timer with setTimeout, and clears it when the call ends', async () => {
    const real = { set: globalThis.setTimeout, clear: globalThis.clearTimeout };
    // No real timer runs: the two functions of the page are replaced for the time of the call.
    const waiting = new Map<number, number | undefined>();
    let ids = 0;
    const fakeSet = (_run: () => void, ms?: number): number => {
      ids++;
      waiting.set(ids, ms);
      return ids;
    };
    const fakeClear = (id?: number): void => {
      if (id !== undefined) waiting.delete(id);
    };
    try {
      globalThis.setTimeout = fakeSet as unknown as typeof setTimeout;
      globalThis.clearTimeout = fakeClear as unknown as typeof clearTimeout;
      const h = harness({ timer: false, config: { localStallMs: 45 * SECOND } });
      const pending = h.router.doGenerate(call());
      await settle();
      expect([...waiting.values()]).toEqual([45 * SECOND]);
      streamCall(h).token('hello');
      streamCall(h).finish();
      expect((await pending).content).toEqual([{ type: 'text', text: 'hello' }]);
      expect(waiting.size).toBe(0);
    } finally {
      globalThis.setTimeout = real.set;
      globalThis.clearTimeout = real.clear;
    }
  });
});

describe('the speed window', () => {
  it('a speed timer that runs exactly five seconds late is on time: the window is measured', async () => {
    const h = harness();
    const pending = h.router.doGenerate(call());
    await settle();
    streamCall(h).token('one');
    streamCall(h).token('abcd');
    await settle();
    await h.clock.sleep(15 * SECOND);
    expect(h.slows).toEqual([{ id: LOCAL.id, tokensPerSecond: 1 / 15 }]);
    expect((await pending).content).toEqual(CLOUD_ANSWER);
  });

  it('after a sleep of the device the measure starts again from zero, and a model that is slow then is caught', async () => {
    const h = harness();
    const pending = h.router.doGenerate(call());
    await settle();
    streamCall(h).token('one');
    streamCall(h).token('abcd');
    await settle();
    await h.clock.sleep(30 * SECOND);
    // One token in 30 seconds is no speed: the device slept.
    expect(h.slows).toEqual([]);
    expect(await stateOf(pending)).toBe('pending');
    await h.clock.advance(5 * SECOND);
    streamCall(h).token('abcd');
    await h.clock.advance(5 * SECOND);
    expect(h.slows).toEqual([{ id: LOCAL.id, tokensPerSecond: 0.1 }]);
    expect((await pending).content).toEqual(CLOUD_ANSWER);
  });

  it('a stall between two tokens starts the measure again at the next token, with one speed timer', async () => {
    const h = harness({ withCloud: false, config: { localStallMs: 4 * SECOND } });
    const pending = h.router.doGenerate(call());
    await settle();
    streamCall(h).token('one');
    await h.clock.advance(9 * SECOND);
    expect(h.stalls).toEqual([
      { id: LOCAL.id, phase: 'generation', silentMs: 4 * SECOND },
      { id: LOCAL.id, phase: 'generation', silentMs: 8 * SECOND },
    ]);
    // Nine seconds after the first token. The measure starts here, and its window ends at 19.
    for (let i = 0; i < 4; i++) {
      streamCall(h).token('a');
      await h.clock.advance(3 * SECOND);
    }
    // The tokens at 12, 15 and 18 seconds: three quarters of a token in the ten seconds from 9.
    expect(h.slows).toEqual([{ id: LOCAL.id, tokensPerSecond: 0.075 }]);
    await h.clock.advance(3 * SECOND);
    expect(h.slows).toHaveLength(1);
    streamCall(h).finish();
    await pending;
    expect(h.clock.pending()).toBe(0);
  });

  it('the tokens of the call that runs are not the tokens of a call that waits in the queue', async () => {
    const h = harness();
    const first = h.router.doStream(call());
    await settle();
    const second = h.router.doGenerate(call());
    await settle();
    streamCall(h).token('abcd');
    await h.clock.advance(5 * SECOND);
    streamCall(h).token('abcd');
    await h.clock.advance(5 * SECOND);
    // One event, for the call that writes. The call in the queue wrote nothing.
    expect(h.slows).toEqual([{ id: LOCAL.id, tokensPerSecond: 0.1 }]);
    expect(await stateOf(second)).toBe('pending');
    expect(h.cloud.calls()).toBe(0);
    await first;
  });

  it('with the stall limit off, a model that writes one token every 13 seconds is still measured', async () => {
    const h = harness({ config: { localStallMs: 0 } });
    const pending = h.router.doGenerate(call());
    await settle();
    streamCall(h).token('abcd');
    await h.clock.advance(13 * SECOND);
    streamCall(h).token('abcd');
    await h.clock.advance(7 * SECOND);
    expect(h.slows).toEqual([{ id: LOCAL.id, tokensPerSecond: 0.05 }]);
    expect((await pending).content).toEqual(CLOUD_ANSWER);
  });

  it('the silence is a difference of two times: a clock that reads the time of day changes nothing', async () => {
    const h = harness({ startAt: 1_800_000_000_000 });
    const pending = h.router.doGenerate(call());
    await settle();
    streamCall(h).token('abcd');
    await h.clock.advance(13 * SECOND);
    streamCall(h).token('abcd');
    await h.clock.advance(7 * SECOND);
    expect(h.slows).toEqual([{ id: LOCAL.id, tokensPerSecond: 0.05 }]);
    expect((await pending).content).toEqual(CLOUD_ANSWER);
  });

  it('a silence exactly as long as the stall limit stops the speed timer of a stream that nobody reads', async () => {
    const h = harness({ withCloud: false, config: { localStallMs: 10 * SECOND } });
    const stream = await committedStream(h);
    expect(h.clock.pending()).toBe(1);
    await h.clock.advance(10 * SECOND);
    expect(h.clock.pending()).toBe(0);
    streamCall(h).finish();
    await readAll(stream);
  });
});

describe('a router with no event emitter and no slow marks', () => {
  const bare = (opts: { engine?: FakeEngine } = {}): Harness => harness({ ...opts, listeners: false });

  it('a stalled call still moves to the cloud', async () => {
    const h = bare();
    const pending = h.router.doGenerate(call());
    await settle();
    await h.clock.advance(MINUTE);
    expect((await pending).content).toEqual(CLOUD_ANSWER);
  });

  it('a slow doGenerate still moves to the cloud', async () => {
    const h = bare();
    const pending = h.router.doGenerate(call());
    await settle();
    streamCall(h).token('abcd');
    await h.clock.advance(5 * SECOND);
    streamCall(h).token('abcd');
    await h.clock.advance(5 * SECOND);
    expect((await pending).content).toEqual(CLOUD_ANSWER);
    expect(h.cloud.calls()).toBe(1);
    // A slow model is not a broken model: the failed attempt marks no health.
    expect(h.health.isHealthy(LOCAL.id, h.clock.now())).toBe(true);
  });

  it('a doGenerate on the stream of the engine still answers', async () => {
    const h = bare();
    const pending = h.router.doGenerate(call());
    await settle();
    streamCall(h).token('hello');
    streamCall(h).finish();
    expect((await pending).content).toEqual([{ type: 'text', text: 'hello' }]);
  });

  it('a slow answer of the doGenerate of the provider still comes back', async () => {
    const h = bare({ engine: opaque() });
    const pending = h.router.doGenerate(call());
    await settle();
    await h.clock.advance(200 * SECOND);
    h.engine.generates[0]?.answer(TEXT, { usage: usageOf(100) });
    expect((await pending).content).toBe(TEXT);
  });
});

describe('doGenerate on the stream of the engine: the ends of a call', () => {
  it('a caller abort after the first token rejects with the reason, and no other candidate is tried', async () => {
    const h = harness();
    const stop = new AbortController();
    const pending = h.router.doGenerate(call(stop.signal));
    await settle();
    streamCall(h).token('hello');
    await settle();
    const reason = new StopPressed('stop');
    stop.abort(reason);
    expect(await stateOf(pending)).toEqual({ err: reason });
    expect(h.order).toEqual(['attempt-start', 'attempt-aborted']);
    expect(h.aborts).toEqual([{ id: LOCAL.id, reason }]);
    expect(h.cloud.calls()).toBe(0);
    expect(h.health.isHealthy(LOCAL.id, h.clock.now())).toBe(true);
    expect(h.clock.pending()).toBe(0);
  });

  it('an error part after the first token is a failed attempt, and the provider is told to stop', async () => {
    const h = harness();
    const pending = h.router.doGenerate(call());
    await settle();
    streamCall(h).token('hello');
    await settle();
    const boom = new Error('engine broke');
    streamCall(h).part({ type: 'error', error: boom });
    expect((await pending).content).toEqual(CLOUD_ANSWER);
    expect(h.attempts).toEqual([
      { id: LOCAL.id, ok: false, error: boom },
      { id: CLOUD.id, ok: true },
    ]);
    expect(streamCall(h).options.abortSignal?.aborted).toBe(true);
  });

  it('a stream that closes with no finish part after a token is a failed attempt that says so', async () => {
    const h = harness();
    const pending = h.router.doGenerate(call());
    await settle();
    streamCall(h).token('hello');
    streamCall(h).close();
    expect((await pending).content).toEqual(CLOUD_ANSWER);
    expect(h.attempts[0]).toEqual({ id: LOCAL.id, ok: false, error: new Error('stream ended before a finish part') });
  });

  it('an answer of reasoning alone gets the empty text part too', async () => {
    const h = harness();
    const pending = h.router.doGenerate(call());
    await settle();
    streamCall(h).part({ type: 'reasoning-delta', id: 'r', delta: 'thinking' });
    streamCall(h).finish();
    expect((await pending).content).toEqual([
      { type: 'reasoning', text: 'thinking' },
      { type: 'text', text: '' },
    ]);
  });

  it('a failed finish after tokens says that it is the generation that finished', async () => {
    const h = harness();
    // The caller brings a signal and does not abort it: the failure is not an abort.
    const pending = h.router.doGenerate(call(new AbortController().signal));
    await settle();
    streamCall(h).token('half');
    streamCall(h).part({ type: 'finish', finishReason: { unified: 'error', raw: 'broken' }, usage: USAGE });
    streamCall(h).close();
    expect((await pending).content).toEqual(CLOUD_ANSWER);
    const error = h.attempts[0]?.error;
    expect(error).toBeInstanceOf(FailedFinishError);
    expect(String(error)).toContain("generation finished with reason 'error' (raw: 'broken')");
    expect(String(error)).not.toContain('before any output');
  });
});

describe('doGenerate on the stream of the engine: the result of the parts', () => {
  const generated = async (write: (c: FakeCall) => void): Promise<LanguageModelV4GenerateResult> => {
    const h = harness();
    const pending = h.router.doGenerate(call());
    await settle();
    write(streamCall(h));
    return pending;
  };
  const FINISH = { unified: 'stop', raw: 'stop' } as const;

  it('a plain answer has the four fields of a result and no other key', async () => {
    const result = await generated((c) => {
      c.token('hello');
      c.finish();
    });
    expect(result).toStrictEqual({
      content: [{ type: 'text', text: 'hello' }],
      finishReason: FINISH,
      usage: cloudResult('').usage,
      warnings: [],
    });
  });

  it('the response metadata holds only the fields that the parts gave', async () => {
    const onlyId = await generated((c) => {
      c.part({ type: 'response-metadata', id: 'r1' });
      c.token('hello');
      c.finish();
    });
    expect(onlyId.response).toStrictEqual({ id: 'r1' });

    const timestamp = new Date(1_800_000_000_000);
    const all = await generated((c) => {
      c.part({ type: 'response-metadata', id: 'r1' });
      c.part({ type: 'response-metadata', timestamp, modelId: 'model-1' });
      c.token('hello');
      c.finish();
    });
    expect(all.response).toStrictEqual({ id: 'r1', timestamp, modelId: 'model-1' });
  });

  it('the provider metadata of the finish part is in the result', async () => {
    const providerMetadata = { engine: { cached: true } };
    const result = await generated((c) => {
      c.token('hello');
      c.part({ type: 'finish', finishReason: FINISH, usage: USAGE, providerMetadata });
      c.close();
    });
    expect(result.providerMetadata).toEqual(providerMetadata);
  });

  it('a block that ended is closed: a later block with the same id is a new content part', async () => {
    const result = await generated((c) => {
      c.part({ type: 'reasoning-start', id: 'b' });
      c.part({ type: 'reasoning-delta', id: 'b', delta: 'think one' });
      c.part({ type: 'reasoning-end', id: 'b' });
      c.part({ type: 'text-start', id: 'b' });
      c.part({ type: 'text-delta', id: 'b', delta: 'say one' });
      c.part({ type: 'text-end', id: 'b' });
      c.part({ type: 'reasoning-delta', id: 'b', delta: 'think two' });
      c.part({ type: 'text-delta', id: 'b', delta: 'say two' });
      c.finish();
    });
    expect(result.content).toEqual([
      { type: 'reasoning', text: 'think one' },
      { type: 'text', text: 'say one' },
      { type: 'reasoning', text: 'think two' },
      { type: 'text', text: 'say two' },
    ]);
  });

  it('a raw part and a ping part are not content', async () => {
    const result = await generated((c) => {
      c.token('hello');
      c.part({ type: 'ping' });
      c.part({ type: 'raw', rawValue: { chunk: 1 } });
      c.finish();
    });
    expect(result.content).toEqual([{ type: 'text', text: 'hello' }]);
  });

  it('resultOfParts leaves out an error part', () => {
    const result = resultOfParts({}, [
      { type: 'text-delta', id: 't', delta: 'hello' },
      { type: 'error', error: new Error('engine broke') },
      { type: 'finish', finishReason: FINISH, usage: USAGE },
    ]);
    expect(result?.content).toEqual([{ type: 'text', text: 'hello' }]);
  });
});

describe('the speed after a call on the doGenerate of the provider', () => {
  const answeredAfter = async (
    seconds: number,
    output: number,
    floor: number,
  ): Promise<{ h: Harness; result: LanguageModelV4GenerateResult }> => {
    const h = harness({ engine: opaque(), config: { minLocalTokensPerSecond: floor } });
    const pending = h.router.doGenerate(call());
    await settle();
    await h.clock.advance(seconds * SECOND);
    h.engine.generates[0]?.answer(TEXT, { usage: usageOf(output) });
    return { h, result: await pending };
  };

  it('a generation shorter than the window is not measured, whatever the floor', async () => {
    const { h } = await answeredAfter(5, 100, 100);
    expect(h.slows).toEqual([]);
    expect(h.slow.speedOf(LOCAL.id)).toBeUndefined();
  });

  it('a generation exactly as long as the window is measured', async () => {
    const { h } = await answeredAfter(10, 100, 100);
    expect(h.slows).toEqual([{ id: LOCAL.id, tokensPerSecond: 10 }]);
    expect(h.slow.speedOf(LOCAL.id)).toBe(10);
  });

  it('a model exactly at the floor is not slow', async () => {
    const { h } = await answeredAfter(20, 100, 5);
    expect(h.slows).toEqual([]);
    expect(h.slow.speedOf(LOCAL.id)).toBeUndefined();
  });

  it('the time in the queue behind other generations is not generation time', async () => {
    const h = harness({ engine: opaque() });
    const first = h.router.doGenerate(call());
    const second = h.router.doGenerate(call());
    const third = h.router.doGenerate(call());
    await settle();
    await h.clock.advance(5 * SECOND);
    h.engine.generates[0]?.answer(TEXT, { usage: usageOf(100) });
    await first;
    await settle();
    await h.clock.advance(100 * SECOND);
    h.engine.generates[1]?.answer(TEXT, { usage: usageOf(500) });
    await second;
    await settle();
    await h.clock.advance(20 * SECOND);
    h.engine.generates[2]?.answer(TEXT, { usage: usageOf(100) });
    expect((await third).content).toBe(TEXT);
    // 100 tokens in 20 seconds. From the start of the second generation it reads as 0.83.
    expect(h.slows).toEqual([]);
    expect(h.stalls).toEqual([]);
  });
});

describe('the start of the generation that shows no token, for the bound of the queue exemption', () => {
  it('is forgotten when the generation ends: a later generation that the router did not start has no known start', async () => {
    const h = harness({ engine: opaque() });
    const first = h.router.doGenerate(call());
    await settle();
    h.engine.generates[0]?.answer(TEXT);
    await first;
    await h.clock.advance(10 * MINUTE);
    // A generation that reaches the engine with no router, as the warm-up of a preparation does.
    void h.engine.model.doGenerate(call());
    await settle();
    expect(h.engine.generates).toHaveLength(2);
    const queued = h.router.doGenerate(call());
    await settle();
    await h.clock.advance(4 * MINUTE);
    expect(h.stalls).toEqual([]);
    expect(await stateOf(queued)).toBe('pending');
    await h.clock.advance(MINUTE);
    expect(h.stalls).toEqual([{ id: LOCAL.id, phase: 'queue', silentMs: 5 * MINUTE }]);
    expect((await queued).content).toEqual(CLOUD_ANSWER);
  });

  it('of a generation that began when another ended is kept: the call that ended takes away only its own', async () => {
    const h = harness({ engine: opaque() });
    const first = h.router.doGenerate(call());
    // The second call gets the turn when the first ends, and never ends.
    void h.router.doGenerate(call());
    await settle();
    h.engine.generates[0]?.answer(TEXT);
    await first;
    await settle();
    expect(h.engine.generates).toHaveLength(2);
    await h.clock.advance(4 * MINUTE + 30 * SECOND);
    const late = h.router.doGenerate(call());
    await settle();
    await h.clock.advance(MINUTE - SECOND);
    expect(h.stalls).toEqual([]);
    await h.clock.advance(SECOND);
    // The second generation is five and a half minutes old, so the exemption is over.
    expect(h.stalls).toEqual([{ id: LOCAL.id, phase: 'queue', silentMs: MINUTE }]);
    expect((await late).content).toEqual(CLOUD_ANSWER);
  });

  it('is kept when a call that only waited in the queue leaves: the next call still counts from the generation', async () => {
    const h = harness({ engine: opaque() });
    // The first call holds the turn and never ends.
    void h.router.doGenerate(call());
    await settle();
    const stop = new AbortController();
    const waited = h.router.doGenerate(call(stop.signal));
    await settle();
    await h.clock.advance(10 * SECOND);
    const reason = new StopPressed('stop');
    stop.abort(reason);
    expect(await stateOf(waited)).toEqual({ err: reason });
    await h.clock.advance(4 * MINUTE + 20 * SECOND);
    const late = h.router.doGenerate(call());
    await settle();
    await h.clock.advance(MINUTE);
    // The generation is five and a half minutes old, so the exemption is over.
    expect(h.stalls).toEqual([{ id: LOCAL.id, phase: 'queue', silentMs: MINUTE }]);
    expect((await late).content).toEqual(CLOUD_ANSWER);
  });

  it('is kept when a call leaves that heard the generation start from the queue', async () => {
    const h = harness({ engine: opaque() });
    const first = h.router.doGenerate(call());
    // The second call holds the turn after the first, and never ends.
    void h.router.doGenerate(call());
    await settle();
    // The third call arrives while the first generates, so the next start it hears is the second's.
    const stop = new AbortController();
    const waited = h.router.doGenerate(call(stop.signal));
    await settle();
    h.engine.generates[0]?.answer(TEXT);
    await first;
    await settle();
    expect(h.engine.generates).toHaveLength(2);
    await h.clock.advance(10 * SECOND);
    const reason = new StopPressed('stop');
    stop.abort(reason);
    expect(await stateOf(waited)).toEqual({ err: reason });
    await h.clock.advance(4 * MINUTE + 20 * SECOND);
    const late = h.router.doGenerate(call());
    await settle();
    await h.clock.advance(MINUTE);
    expect(h.stalls).toEqual([{ id: LOCAL.id, phase: 'queue', silentMs: MINUTE }]);
    expect((await late).content).toEqual(CLOUD_ANSWER);
  });
});

describe('a later candidate serves only if its adapter says so at that moment', () => {
  const SECOND_LOCAL = entry('transformers-js/local-b', {
    provider: 'transformers-js',
    local: true,
    quality: 0.55,
    costTier: 'free',
  });
  const slowly = async (h: Harness): Promise<void> => {
    streamCall(h).token('abcd');
    await h.clock.advance(5 * SECOND);
    streamCall(h).token('abcd');
    await h.clock.advance(5 * SECOND);
  };

  it('a later model that can load, and is not in the cache, serves: the slow call is left for it', async () => {
    const other = createFakeEngine({ id: 'other' });
    const UNCACHED = entry('webllm/local-b', { provider: 'webllm', local: true, quality: 0.55, costTier: 'free' });
    const h = harness({
      withCloud: false,
      availability: { ...AVAILABILITY, cachedModels: new Set() },
      more: [{ entry: UNCACHED, model: other.model }],
    });
    const pending = h.router.doGenerate(call());
    await settle();
    await slowly(h);
    expect(h.slows).toEqual([{ id: LOCAL.id, tokensPerSecond: 0.1 }]);
    await settle();
    other.calls[0]?.token('from the other model');
    other.calls[0]?.finish();
    expect((await pending).content).toEqual([{ type: 'text', text: 'from the other model' }]);
    expect(h.starts).toEqual([{ id: LOCAL.id }, { id: UNCACHED.id }]);
  });

  it('a later model whose engine went away during the call does not serve: the slow call goes on', async () => {
    const other = createFakeEngine({ id: 'other' });
    const now = { transformersJs: true };
    const availability: AvailabilitySnapshot = {
      ...AVAILABILITY,
      get transformersJs() {
        return now.transformersJs;
      },
    };
    const h = harness({ withCloud: false, availability, more: [{ entry: SECOND_LOCAL, model: other.model }] });
    const pending = h.router.doGenerate(call());
    await settle();
    expect(h.starts).toEqual([{ id: LOCAL.id }]);
    now.transformersJs = false;
    await slowly(h);
    expect(h.slows).toEqual([{ id: LOCAL.id, tokensPerSecond: 0.1 }]);
    expect(await stateOf(pending)).toBe('pending');
    streamCall(h).finish();
    expect((await pending).content).toEqual([{ type: 'text', text: 'abcdabcd' }]);
    expect(other.calls).toHaveLength(0);
  });
});

describe('a caller abort from inside a listener of a limit event wins, as every abort does', () => {
  /** How the call ended. The handlers are there before the clock moves, where the call rejects. */
  const outcomeOf = (pending: PromiseLike<unknown>): Promise<{ ok: unknown } | { err: unknown }> =>
    Promise.resolve(pending).then(
      (ok) => ({ ok }),
      (err: unknown) => ({ err }),
    );

  it('call-stalled: the call rejects with the reason, the attempt is aborted, and no other candidate is tried', async () => {
    const h = harness();
    const stop = new AbortController();
    const reason = new StopPressed('stop');
    h.deps.events?.on('call-stalled', () => stop.abort(reason));
    const pending = outcomeOf(h.router.doGenerate(call(stop.signal)));
    await settle();
    await h.clock.advance(MINUTE);
    expect(await pending).toEqual({ err: reason });
    expect(h.order).toEqual(['attempt-start', 'call-stalled', 'attempt-aborted']);
    expect(h.aborts).toEqual([{ id: LOCAL.id, reason }]);
    expect(h.cloud.calls()).toBe(0);
    expect(h.health.isHealthy(LOCAL.id, h.clock.now())).toBe(true);
    expect(h.engine.queue.stalled()).toBeNull();
    expect(h.clock.pending()).toBe(0);
  });

  it('call-stalled on a stream before its first token: the same', async () => {
    const h = harness();
    const stop = new AbortController();
    const reason = new StopPressed('stop');
    h.deps.events?.on('call-stalled', () => stop.abort(reason));
    const pending = outcomeOf(h.router.doStream(call(stop.signal)));
    await settle();
    await h.clock.advance(MINUTE);
    expect(await pending).toEqual({ err: reason });
    expect(h.order).toEqual(['attempt-start', 'call-stalled', 'attempt-aborted']);
    expect(h.cloud.calls()).toBe(0);
  });

  it('call-slow: the call rejects with the reason and not with the slow error, and no other candidate is tried', async () => {
    const h = harness();
    const stop = new AbortController();
    const reason = new StopPressed('stop');
    h.deps.events?.on('call-slow', () => stop.abort(reason));
    const pending = outcomeOf(h.router.doGenerate(call(stop.signal)));
    await settle();
    streamCall(h).token('abcd');
    await h.clock.advance(5 * SECOND);
    streamCall(h).token('abcd');
    await h.clock.advance(5 * SECOND);
    expect(await pending).toEqual({ err: reason });
    expect(h.order).toEqual(['attempt-start', 'call-slow', 'attempt-aborted']);
    expect(h.aborts).toEqual([{ id: LOCAL.id, reason }]);
    expect(h.cloud.calls()).toBe(0);
    // The speed was measured before the abort, so the mark stays.
    expect(h.slow.speedOf(LOCAL.id)).toBe(0.1);
    expect(h.clock.pending()).toBe(0);
  });
});

describe('two models of one engine share the start of a generation that shows no token', () => {
  it('a call on the second model, behind a generation of the first, reports at the bound of that generation', async () => {
    const a = opaque();
    const b = createFakeEngine({ generateOn: 'provider', queue: a.queue, id: 'b' });
    const SECOND_MODEL = entry('webllm/local-b', { provider: 'webllm', local: true, quality: 0.55, costTier: 'free' });
    const h = harness({
      engine: a,
      availability: { ...AVAILABILITY, cachedModels: new Set([LOCAL.id, SECOND_MODEL.id]) },
      more: [{ entry: SECOND_MODEL, model: b.model }],
    });
    // A router of the same page that holds the second model and the cloud model.
    const other = createRoutingModel({ ...h.deps, registry: registryOf([SECOND_MODEL, CLOUD]) });
    // The generation of the first model begins now and never ends.
    void h.router.doGenerate(call());
    await settle();
    expect(a.generates).toHaveLength(1);
    await h.clock.advance(4 * MINUTE);
    const late = other.doGenerate(call());
    await settle();
    expect(h.starts).toEqual([{ id: LOCAL.id }, { id: SECOND_MODEL.id }]);
    await h.clock.advance(MINUTE - SECOND);
    expect(h.stalls).toEqual([]);
    expect(await stateOf(late)).toBe('pending');
    await h.clock.advance(SECOND);
    // The generation is five limits old. The call waited for one of them.
    expect(h.stalls).toEqual([{ id: SECOND_MODEL.id, phase: 'queue', silentMs: MINUTE }]);
    expect((await late).content).toEqual(CLOUD_ANSWER);
    expect(b.generates).toHaveLength(0);
  });
});

describe('a caller abort at the end of a stream that failed its finish', () => {
  it('doGenerate on the stream: the caller gets its own reason, and no other candidate is asked', async () => {
    const h = harness();
    const stop = new AbortController();
    const reason = new StopPressed('stop');
    // The caller leaves at the moment the engine ends its generation.
    engineCallsOf(h.engine.model)?.onAlive((sign) => {
      if (sign.kind === 'end') stop.abort(reason);
    });
    const outcome = h.router.doGenerate(call(stop.signal)).then(
      (ok) => ({ ok }),
      (err: unknown) => ({ err }),
    );
    await settle();
    streamCall(h).token('hello');
    await settle();
    streamCall(h).part({ type: 'finish', finishReason: { unified: 'error', raw: 'broken' }, usage: USAGE });
    streamCall(h).close();
    await settle();
    expect(await outcome).toEqual({ err: reason });
    expect(h.attempts).toEqual([]);
    expect(h.cloud.calls()).toBe(0);
  });
});
