import { getSessionStorage } from './dom-glue';
import type { ErrorClass } from './errors';
import { type ModelId, modelId } from './types/branded';

const COOLDOWN_DEFAULT_MS = 30_000;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const RETRY_AFTER_CAP_NETWORK_MS = 60_000;
const RETRY_AFTER_CAP_RATE_LIMIT_MS = ONE_DAY_MS;

const PERMANENT: ReadonlySet<ErrorClass> = new Set(['auth', 'permission']);

export interface HealthRecord {
  readonly kind: ErrorClass;
  readonly until?: number;
}

export type SerializedHealth = Record<string, HealthRecord>;

export interface HealthStorage {
  read(): SerializedHealth | null;
  write(state: SerializedHealth): void;
}

export interface MarkOptions {
  readonly retryAfterMs?: number;
}

export interface Health {
  isHealthy(id: ModelId, now: number): boolean;
  mark(id: ModelId, kind: ErrorClass, now: number, opts?: MarkOptions): void;
  serialize(): SerializedHealth;
  hydrate(state: SerializedHealth): void;
  /**
   * Subscribe to mark()/hydrate() state changes. Control's candidates
   * signal subscribes to this so `available` bits recompute when the
   * router fails over.
   */
  onChange(handler: () => void): () => void;
}

export interface CreateHealthOptions {
  readonly storage?: HealthStorage;
}

export function createHealth(opts?: CreateHealthOptions): Health {
  const records = new Map<ModelId, HealthRecord>();
  const storage = opts?.storage;
  const subs = new Set<() => void>();

  if (storage) {
    const initial = storage.read();
    if (initial) hydrateInto(records, initial);
  }

  const persist = (): void => {
    if (!storage) return;
    storage.write(serialize(records));
  };

  const fire = (): void => {
    for (const handler of subs) {
      try {
        handler();
      } catch {
        /* one bad subscriber shouldn't break others */
      }
    }
  };

  return {
    isHealthy(id, now) {
      const r = records.get(id);
      if (!r) return true;
      if (r.until === undefined) return false;
      return now > r.until;
    },
    mark(id, kind, now, markOpts) {
      records.set(id, computeRecord(kind, now, markOpts?.retryAfterMs));
      persist();
      fire();
    },
    serialize() {
      return serialize(records);
    },
    hydrate(state) {
      records.clear();
      hydrateInto(records, state);
      fire();
    },
    onChange(handler) {
      subs.add(handler);
      return () => {
        subs.delete(handler);
      };
    },
  };
}

function computeRecord(kind: ErrorClass, now: number, retryAfterMs: number | undefined): HealthRecord {
  if (PERMANENT.has(kind)) return { kind };
  // Per-kind cap: rate-limit can be hours (daily free-tier quota); network
  // stays a minute (transient outages shouldn't lock out for hours).
  const cap = kind === 'rate-limit' ? RETRY_AFTER_CAP_RATE_LIMIT_MS : RETRY_AFTER_CAP_NETWORK_MS;
  const ttl = retryAfterMs !== undefined ? Math.min(retryAfterMs, cap) : COOLDOWN_DEFAULT_MS;
  return { kind, until: now + ttl };
}

function serialize(records: ReadonlyMap<ModelId, HealthRecord>): SerializedHealth {
  const out: SerializedHealth = {};
  for (const [id, rec] of records) out[id] = rec;
  return out;
}

function hydrateInto(records: Map<ModelId, HealthRecord>, state: SerializedHealth): void {
  for (const [rawId, rec] of Object.entries(state)) {
    const minted = modelId(rawId);
    if (minted.isOk()) records.set(minted.value, rec);
  }
}

/**
 * Production wiring: reads/writes the SerializedHealth blob through
 * the dom-glue sessionStorage shim. Degrades to a no-op when
 * sessionStorage is absent (Node, edge runtimes).
 *
 * Robustness: hydrate is defensive about malformed entries, so
 * read() returns whatever JSON.parse produces; corruption surfaces
 * as silently-dropped entries rather than thrown errors.
 */
export function createSessionHealthStorage(key: string): HealthStorage {
  return {
    read(): SerializedHealth | null {
      const r = getSessionStorage();
      if (r.isErr()) return null;
      const raw = r.value.getItem(key);
      if (raw === null) return null;
      try {
        return JSON.parse(raw);
      } catch {
        return null;
      }
    },
    write(state) {
      const r = getSessionStorage();
      if (r.isErr()) return;
      try {
        r.value.setItem(key, JSON.stringify(state));
      } catch {
        /* quota exceeded — drop write rather than fail */
      }
    },
  };
}

/**
 * The models that were measured slow on this device. A slow mark is not a
 * health record: the model stays healthy and still serves. It only ranks after
 * every model that is not slow. A mark has no end and is kept in memory, so it
 * lasts until the page reloads.
 */
export interface SlowMarks {
  /** Mark a model slow, with the speed that was measured. A second mark replaces the speed. */
  mark(id: ModelId, tokensPerSecond: number): void;
  /** The measured speed of a marked model, or `undefined` when the model is not marked. */
  speedOf(id: ModelId): number | undefined;
  /** Every mark, in the order the models were first marked. */
  all(): ReadonlyMap<ModelId, number>;
  /** Subscribe to `mark()`. Returns the function that ends the subscription. */
  onChange(handler: () => void): () => void;
}

export function createSlowMarks(): SlowMarks {
  const marks = new Map<ModelId, number>();
  const subs = new Set<() => void>();
  return {
    mark(id, tokensPerSecond) {
      marks.set(id, tokensPerSecond);
      for (const handler of subs) {
        try {
          handler();
        } catch {
          /* one bad subscriber shouldn't break others */
        }
      }
    },
    speedOf: (id) => marks.get(id),
    all: () => marks,
    onChange(handler) {
      subs.add(handler);
      return () => {
        subs.delete(handler);
      };
    },
  };
}
