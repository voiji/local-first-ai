import { describe, expect, it } from 'bun:test';
import type { LanguageModelV4GenerateResult } from '@ai-sdk/provider';
import {
  createCallQueue,
  createWorkerOwners,
  type EngineCalls,
  engineCallsOf,
  type LoadRules,
} from '../src/adapters/serial-model';
import { resolveConfig } from '../src/config';
import {
  classifyError,
  LocalCallSlowError,
  LocalCallStalledError,
  LocalEngineHeldError,
  LocalWorkerHeldError,
  RouterError,
} from '../src/errors';
import { moveOf } from '../src/pipeline/ranking';
import { settle } from './helpers/fake-clock';
import { createFakeEngine, type FakeEngine } from './helpers/fake-engine';
import { CLOUD, call, harness, LOCAL, readAll, StopPressed, stateOf } from './helpers/limits-harness';

/**
 * The tests that a mutation run asked for (`docs/lanes/limits-mutants.md`), for
 * what a local adapter hands the router: the signs of life and the phases of a
 * call, the queue, the counter of generations that show no token, and the
 * Worker rule. The last block holds the small ones of the other files.
 */

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const CLOUD_ANSWER: LanguageModelV4GenerateResult['content'] = [{ type: 'text', text: 'from the cloud' }];
const TEXT: LanguageModelV4GenerateResult['content'] = [{ type: 'text', text: 'from the engine' }];

const opaque = (opts: { loaded?: boolean } = {}): FakeEngine => createFakeEngine({ ...opts, generateOn: 'provider' });

const callsOf = (fake: FakeEngine): EngineCalls => {
  const engine = engineCallsOf(fake.model);
  if (engine === undefined) throw new Error('test setup: the fake engine has no engine calls');
  return engine;
};

/** Every sign of life of the engine, with the phase of the call of `signal` at that moment. */
const record = (fake: FakeEngine, signal: AbortSignal): string[] => {
  const seen: string[] = [];
  const engine = callsOf(fake);
  engine.onAlive((sign) => seen.push(`${sign.kind} in ${engine.phaseOf(signal)}`));
  return seen;
};

describe('the signs of life and the phases that a local model reports', () => {
  it('a doStream call with a load: turn, progress, loaded, each part, end', async () => {
    const fake = createFakeEngine({ loaded: false });
    const mine = new AbortController();
    const seen = record(fake, mine.signal);
    expect(callsOf(fake).phaseOf(mine.signal)).toBeUndefined();
    const pending = fake.model.doStream(call(mine.signal));
    await settle();
    fake.progress(0.5);
    fake.finishLoad();
    const { stream } = await pending;
    fake.calls[0]?.token('hello');
    fake.calls[0]?.finish();
    await readAll(stream);
    expect(seen).toEqual([
      'turn in queue',
      'progress in load',
      'loaded in load',
      'part in generation',
      'part in generation',
      'end in over',
    ]);
  });

  it('a doGenerate call on the provider: turn, generating, end', async () => {
    const fake = opaque();
    const mine = new AbortController();
    const seen = record(fake, mine.signal);
    const pending = fake.model.doGenerate(call(mine.signal));
    await settle();
    expect(seen).toEqual(['turn in queue', 'generating in generation']);
    fake.generates[0]?.answer(TEXT);
    await pending;
    expect(seen).toEqual(['turn in queue', 'generating in generation', 'end in over']);
    expect(callsOf(fake).phaseOf(mine.signal)).toBe('over');
  });

  it('a doStream call that the caller left during the load is over when the load ends', async () => {
    const fake = createFakeEngine({ loaded: false });
    const mine = new AbortController();
    const seen = record(fake, mine.signal);
    const pending = fake.model.doStream(call(mine.signal));
    await settle();
    const reason = new StopPressed('stop');
    mine.abort(reason);
    expect(await stateOf(pending)).toEqual({ err: reason });
    expect(callsOf(fake).phaseOf(mine.signal)).toBe('load');
    fake.finishLoad();
    await settle();
    expect(seen).toEqual(['turn in queue', 'loaded in load', 'end in over']);
    expect(fake.calls).toHaveLength(0);
  });

  it('a watcher that stopped hears no more signs', async () => {
    const fake = createFakeEngine();
    const seen: string[] = [];
    const stop = callsOf(fake).onAlive((sign) => seen.push(sign.kind));
    const pending = fake.model.doStream(call());
    await settle();
    expect(seen).toEqual(['turn']);
    stop();
    fake.calls[0]?.token('hello');
    fake.calls[0]?.finish();
    await readAll((await pending).stream);
    expect(seen).toEqual(['turn']);
  });
});

describe('the load step asks the rules again in the turn', () => {
  const heldRules = (): { rules: LoadRules; hold: () => void; held: LocalWorkerHeldError } => {
    let on = false;
    const held = new LocalWorkerHeldError('fake-engine', 'other', 'fake');
    const refuse = (): void => {
      if (on) throw held;
    };
    return {
      rules: { refuse, claim: refuse, loaded: () => {}, loadFailed: () => {} },
      hold: () => {
        on = true;
      },
      held,
    };
  };

  it('a call whose engine became unusable while it waited is refused before its provider is asked anything', async () => {
    const { rules, hold, held } = heldRules();
    const fake = createFakeEngine({ rules });
    const first = fake.model.doStream(call());
    const second = fake.model.doStream(call());
    await settle();
    expect(fake.availabilityAsks()).toBe(1);
    hold();
    fake.calls[0]?.finish();
    await readAll((await first).stream);
    expect(await stateOf(second)).toEqual({ err: held });
    expect(fake.availabilityAsks()).toBe(1);
    expect(fake.calls).toHaveLength(1);
  });

  it('a loaded model whose engine became unusable while it was asked does not generate', async () => {
    const { rules, hold, held } = heldRules();
    const fake = createFakeEngine({ rules, whenAsked: hold });
    expect(await stateOf(fake.model.doStream(call()))).toEqual({ err: held });
    expect(fake.availabilityAsks()).toBe(1);
    expect(fake.calls).toHaveLength(0);
  });
});

describe('an abort after the load is the business of the provider', () => {
  it('the call of the adapter stays with the provider, and gives its answer', async () => {
    const fake = opaque({ loaded: false });
    const stop = new AbortController();
    const pending = fake.model.doGenerate(call(stop.signal));
    await settle();
    fake.finishLoad();
    await settle();
    expect(fake.generates).toHaveLength(1);
    stop.abort(new StopPressed('stop'));
    expect(await stateOf(pending)).toBe('pending');
    fake.generates[0]?.answer(TEXT);
    expect((await pending).content).toBe(TEXT);
  });
});

describe('the count of generations that show no token', () => {
  it('a call that left before its generation takes nothing off: the next generation still exempts the queue', async () => {
    const h = harness({ engine: opaque() });
    const first = h.router.doGenerate(call());
    await settle();
    h.engine.generates[0]?.answer(TEXT);
    await first;
    // The caller aborts in the turn of the call, before the model was asked to generate.
    const stop = new AbortController();
    const left = h.router.doGenerate(call(stop.signal));
    const reason = new StopPressed('stop');
    stop.abort(reason);
    expect(await stateOf(left)).toEqual({ err: reason });
    expect(h.engine.generates).toHaveLength(1);
    // The next generation holds the turn and never ends.
    void h.router.doGenerate(call());
    await settle();
    expect(h.engine.generates).toHaveLength(2);
    const queued = h.router.doGenerate(call());
    await settle();
    await h.clock.advance(MINUTE);
    expect(h.stalls).toEqual([]);
    expect(await stateOf(queued)).toBe('pending');
    expect(h.cloud.calls()).toBe(0);
  });

  it('a generation that ended counts no more: a call behind a silent stream stalls after one limit', async () => {
    const h = harness({ engine: opaque() });
    const first = h.router.doGenerate(call());
    await settle();
    h.engine.generates[0]?.answer(TEXT);
    await first;
    const silent = h.router.doStream(call());
    await settle();
    expect(h.engine.calls).toHaveLength(1);
    const queued = h.router.doGenerate(call());
    await settle();
    await h.clock.advance(MINUTE);
    expect(h.stalls).toEqual([
      { id: LOCAL.id, phase: 'first-token', silentMs: MINUTE },
      { id: LOCAL.id, phase: 'queue', silentMs: MINUTE },
    ]);
    expect((await queued).content).toEqual(CLOUD_ANSWER);
    await readAll((await silent).stream);
  });
});

describe('the queue of an engine', () => {
  const refused = (): never => {
    throw new Error('test setup: the queue refused a call');
  };

  it('a second release of a turn does nothing: one call runs at a time', () => {
    const queue = createCallQueue();
    const ran: string[] = [];
    let releaseFirst: () => void = () => {};
    queue.take(
      undefined,
      (release) => {
        ran.push('first');
        releaseFirst = release;
      },
      refused,
    );
    queue.take(undefined, () => ran.push('second'), refused);
    queue.take(undefined, () => ran.push('third'), refused);
    expect(ran).toEqual(['first']);
    releaseFirst();
    releaseFirst();
    // The second call has the turn and has not released it.
    expect(ran).toEqual(['first', 'second']);
  });

  it('a stall that aborts a signal after its turn ended does not hold the engine', () => {
    const queue = createCallQueue();
    const mine = new AbortController();
    queue.take(mine.signal, (release) => release(), refused);
    mine.abort(new LocalCallStalledError('webllm/local-a', 'generation', MINUTE));
    expect(queue.stalled()).toBeNull();
  });

  it('a call that waited, got its turn and was then aborted takes no other call out of the queue', async () => {
    const h = harness({ withCloud: false });
    const first = h.router.doStream(call());
    await settle();
    const stop = new AbortController();
    const second = h.router.doStream(call(stop.signal));
    const third = h.router.doStream(call());
    await settle();
    h.engine.calls[0]?.token('one');
    h.engine.calls[0]?.finish();
    await readAll((await first).stream);
    await settle();
    expect(h.engine.calls).toHaveLength(2);
    const reason = new StopPressed('stop');
    stop.abort(reason);
    expect(await stateOf(second)).toEqual({ err: reason });
    // The provider ends the call that was left. The turn goes to the call that still waits.
    h.engine.calls[1]?.close();
    await settle();
    expect(h.engine.calls).toHaveLength(3);
    h.engine.calls[2]?.token('three');
    h.engine.calls[2]?.finish();
    const parts = await readAll((await third).stream);
    expect(parts[0]).toEqual({ type: 'text-delta', id: 't', delta: 'three' });
  });
});

describe('a Worker runs one model', () => {
  const worker = (): Worker => ({ postMessage: () => {}, terminate: () => {} }) as unknown as Worker;
  const A = { key: 'a@webgpu', id: 'engine/a' };
  const B = { key: 'b@webgpu', id: 'engine/b' };

  it('a claim of a second model is refused, and the holder stays the holder', () => {
    const owners = createWorkerOwners('engine');
    owners.claim(worker(), A);
    expect(() => owners.claim(worker(), B)).toThrow(LocalWorkerHeldError);
    expect(owners.blocks(B.key)).toBe(true);
    expect(owners.blocks(A.key)).toBe(false);
  });

  it('a release by a model that is not the holder ends nothing', () => {
    const owners = createWorkerOwners('engine');
    const held = worker();
    owners.claim(held, A);
    owners.release(held, B);
    expect(owners.blocks(B.key)).toBe(true);
    owners.release(held, A);
    expect(owners.blocks(B.key)).toBe(false);
  });

  it('a release while nothing is held does nothing', () => {
    const owners = createWorkerOwners('engine');
    owners.release(worker(), A);
    expect(owners.blocks(A.key)).toBe(false);
    expect(owners.blocks(B.key)).toBe(false);
  });

  it('a holder on two Workers stays the holder until it releases both', () => {
    const owners = createWorkerOwners('engine');
    const first = worker();
    const second = worker();
    owners.claim(first, A);
    owners.claim(second, A);
    owners.release(second, A);
    expect(owners.blocks(B.key)).toBe(true);
    owners.release(first, A);
    expect(owners.blocks(B.key)).toBe(false);
  });

  it('a kept hold blocks for good, and a release no longer ends it', () => {
    const owners = createWorkerOwners('engine');
    const held = worker();
    owners.claim(held, A);
    // While the load of the holder runs, the hold can still end.
    expect([owners.blocks(B.key), owners.blocksForGood(B.key)]).toEqual([true, false]);
    owners.keep(held, A);
    expect([owners.blocks(B.key), owners.blocksForGood(B.key)]).toEqual([true, true]);
    expect([owners.blocks(A.key), owners.blocksForGood(A.key)]).toEqual([false, false]);
    owners.release(held, A);
    expect([owners.blocks(B.key), owners.blocksForGood(B.key)]).toEqual([true, true]);
  });

  it('a keep by a model that is not the holder, or with no Worker, keeps nothing', () => {
    const owners = createWorkerOwners('engine');
    const held = worker();
    owners.keep(held, A);
    expect(owners.blocksForGood(B.key)).toBe(false);
    owners.claim(held, A);
    owners.keep(held, B);
    owners.keep(undefined, A);
    expect(owners.blocksForGood(B.key)).toBe(false);
    owners.release(held, A);
    expect(owners.blocks(B.key)).toBe(false);
  });
});

describe('the small ones: the errors, the configuration, the router and the ranking', () => {
  it('the stall error says where the call was, for each phase', () => {
    const said = (phase: 'queue' | 'load' | 'first-token' | 'generation'): string =>
      new LocalCallStalledError('webllm/local-a', phase, 61_400).message;
    const head = "local-first-ai: local model 'webllm/local-a' gave no sign of life for 61 s ";
    const tail = '. The engine cannot be stopped, so its models are unavailable until the abandoned call ends';
    expect(said('queue')).toBe(`${head}while the call waited for its turn on the engine${tail}`);
    expect(said('load')).toBe(`${head}during the load of the model${tail}`);
    expect(said('first-token')).toBe(`${head}before the first token${tail}`);
    expect(said('generation')).toBe(`${head}between two tokens${tail}`);
  });

  it('the slow error says the speed and the floor', () => {
    expect(new LocalCallSlowError('webllm/local-a', 0.5, 1).message).toBe(
      "local-first-ai: local model 'webllm/local-a' wrote 0.5 tokens per second, below the floor of 1, so the call moved to the next candidate",
    );
  });

  it('a stall is a timeout for health, and the attempt record of a failed call says so', async () => {
    const down = new Error('the cloud is down');
    const h = harness({
      cloudModel: {
        specificationVersion: 'v4',
        provider: 'fake-cloud',
        modelId: 'cloud',
        supportedUrls: {},
        doGenerate: () => Promise.reject(down),
        doStream: () => Promise.reject(down),
      },
    });
    const pending = h.router.doGenerate(call()).then(
      () => undefined,
      (err: unknown) => err,
    );
    await settle();
    await h.clock.advance(MINUTE);
    const failure = await pending;
    expect(failure).toBeInstanceOf(RouterError);
    const attempts = failure instanceof RouterError ? failure.attempts : [];
    const stall = attempts[0]?.error;
    expect(stall).toBeInstanceOf(LocalCallStalledError);
    expect(attempts[0]?.classification).toEqual({ kind: 'timeout', cause: stall });
    expect(
      classifyError(new LocalEngineHeldError(new LocalCallStalledError('webllm/local-a', 'load', MINUTE))).kind,
    ).toBe('timeout');
  });

  it('each error of a call limit has its own name', () => {
    const stall = new LocalCallStalledError('webllm/local-a', 'load', MINUTE);
    expect(stall.name).toBe('LocalCallStalledError');
    expect(new LocalEngineHeldError(stall).name).toBe('LocalEngineHeldError');
    expect(new LocalCallSlowError('webllm/local-a', 0.5, 1).name).toBe('LocalCallSlowError');
  });

  it('a configuration that names no call limit has no key for one', () => {
    const resolved = resolveConfig({ providers: { anthropic: 'sk-ant-test' } });
    expect(Object.keys(resolved)).not.toContain('localStallMs');
    expect(Object.keys(resolved)).not.toContain('minLocalTokensPerSecond');
  });

  it('the router names itself', () => {
    const h = harness();
    expect(h.router.provider).toBe('local-first-ai');
    expect(h.router.modelId).toBe('router');
  });

  it('with no model in the ranking, no target moves in', () => {
    expect(moveOf([], LOCAL, () => false)).toBe('stay');
    expect(moveOf([], CLOUD, () => true)).toBe('stay');
  });
});
