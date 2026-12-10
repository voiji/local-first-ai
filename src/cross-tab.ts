import * as v from 'valibot';
import { getBroadcastChannelCtor, getNavigatorLocks, type MinimalBroadcastChannel } from './dom-glue';
import { AnyNumberSchema } from './schemas';

/** Progress broadcast published by `withCrossTab`'s leader: `{ p }`. */
const ProgressMessageSchema = v.looseObject({ p: AnyNumberSchema });

/**
 * Cross-tab coordination primitive. Lets multiple tabs of the same
 * local-first-ai consumer share download work: one tab downloads a model,
 * the others observe progress without re-downloading.
 *
 * Production wiring uses navigator.locks + BroadcastChannel.
 * Node and edge runtimes degrade to NO_CROSS_TAB (single-instance,
 * no contention).
 *
 * Tests use createMemoryCrossTabHub for deterministic multi-tab
 * simulation without a real browser.
 */
export interface CrossTab {
  withLock<T>(name: string, fn: () => Promise<T>): Promise<T>;
  publish(channel: string, message: unknown): void;
  subscribe(channel: string, handler: (msg: unknown) => void): () => void;
}

export const NO_CROSS_TAB: CrossTab = {
  withLock: (_name, fn) => fn(),
  publish: () => {},
  subscribe: () => () => {},
};

/**
 * Production CrossTab. Uses navigator.locks for mutual exclusion and
 * BroadcastChannel for fan-out, both via dom-glue narrowing.
 *
 * In Bun / Node / SSR where the globals are missing, the call falls
 * back to NO_CROSS_TAB so consumers can wire it unconditionally
 * without breaking test environments.
 *
 * BroadcastChannel doesn't echo to the sender — matching the
 * in-memory hub's semantics.
 */
export function createBrowserCrossTab(): CrossTab {
  const locksResult = getNavigatorLocks();
  const ctorResult = getBroadcastChannelCtor();
  if (locksResult.isErr() || ctorResult.isErr()) return NO_CROSS_TAB;
  const locks = locksResult.value;
  const Ctor = ctorResult.value;

  const channels = new Map<string, MinimalBroadcastChannel>();
  const getChannel = (name: string): MinimalBroadcastChannel => {
    let ch = channels.get(name);
    if (!ch) {
      ch = new Ctor(name);
      channels.set(name, ch);
    }
    return ch;
  };

  return {
    withLock<T>(name: string, fn: () => Promise<T>): Promise<T> {
      return locks.request(name, fn);
    },
    publish(name, message) {
      getChannel(name).postMessage(message);
    },
    subscribe(name, handler) {
      const ch = getChannel(name);
      const listener = (e: { data: unknown }): void => {
        try {
          handler(e.data);
        } catch {
          /* swallow — one bad subscriber shouldn't break the channel */
        }
      };
      ch.addEventListener('message', listener);
      return () => {
        ch.removeEventListener('message', listener);
      };
    },
  };
}

interface ChannelEntry {
  readonly owner: symbol;
  readonly handler: (msg: unknown) => void;
}

export interface MemoryCrossTabHub {
  newTab(): CrossTab;
}

/**
 * Wraps a single-tab loadEngine into a cross-tab-aware loader. When
 * multiple tabs racing on the same target, only one runs the inner
 * loader; the others subscribe to the shared channel and mirror the
 * leader's progress broadcasts.
 *
 * After lock acquisition, every tab calls the inner loader — leaders
 * actually download, followers hit a warm cache and return quickly.
 * The inner loader is responsible for cache-aware no-op behaviour
 * (the WebLLM engine does this automatically).
 */
export function withCrossTab<T extends string>(
  crossTab: CrossTab,
  inner: (target: T, signal: AbortSignal, onProgress: (p: number) => void) => Promise<void>,
): (target: T, signal: AbortSignal, onProgress: (p: number) => void) => Promise<void> {
  return async (target, signal, onProgress) => {
    const lockName = `local-first-ai:prep:${target}`;
    const channel = `local-first-ai:prep:${target}`;

    const off = crossTab.subscribe(channel, (msg) => {
      if (v.is(ProgressMessageSchema, msg)) {
        onProgress(msg.p);
      }
    });

    try {
      await crossTab.withLock(lockName, async () => {
        await inner(target, signal, (p) => {
          onProgress(p);
          crossTab.publish(channel, { p });
        });
      });
    } finally {
      off();
    }
  };
}

export function createMemoryCrossTabHub(): MemoryCrossTabHub {
  // Each lock name → a chain Promise; the next withLock awaits the previous.
  const locks = new Map<string, Promise<unknown>>();
  const channels = new Map<string, Set<ChannelEntry>>();

  const newTab = (): CrossTab => {
    const owner = Symbol('crosstab-tab');
    return {
      async withLock<T>(name: string, fn: () => Promise<T>): Promise<T> {
        const prev = locks.get(name) ?? Promise.resolve();
        let release!: () => void;
        const next = new Promise<void>((res) => {
          release = res;
        });
        locks.set(name, next);
        await prev;
        try {
          return await fn();
        } finally {
          release();
          if (locks.get(name) === next) locks.delete(name);
        }
      },
      publish(channel, message) {
        const subs = channels.get(channel);
        if (!subs) return;
        for (const entry of subs) {
          if (entry.owner === owner) continue;
          try {
            entry.handler(message);
          } catch {
            /* swallow — one bad subscriber shouldn't break others */
          }
        }
      },
      subscribe(channel, handler) {
        const subs = channels.get(channel) ?? new Set<ChannelEntry>();
        const entry: ChannelEntry = { owner, handler };
        subs.add(entry);
        channels.set(channel, subs);
        return () => {
          subs.delete(entry);
        };
      },
    };
  };

  return { newTab };
}
