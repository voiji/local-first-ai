import { describe, expect, it } from 'bun:test';
import type { ErrorClass } from '../src/errors';
import { createHealth, createSlowMarks, type HealthStorage, type SerializedHealth } from '../src/health';
import { modelIdOrThrow } from '../src/types/branded';

const ID_A = modelIdOrThrow('anthropic/claude-sonnet-5-5');
const ID_B = modelIdOrThrow('openai/gpt-4-1-mini');

const fakeStorage = (initial?: SerializedHealth | null): HealthStorage & { writes: SerializedHealth[] } => {
  let current: SerializedHealth | null = initial ?? null;
  const writes: SerializedHealth[] = [];
  return {
    writes,
    read: () => current,
    write: (state) => {
      current = state;
      writes.push(state);
    },
  };
};

describe('createHealth', () => {
  describe('in-memory baseline', () => {
    it('reports unknown ids as healthy by default', () => {
      const h = createHealth();
      expect(h.isHealthy(ID_A, 0)).toBe(true);
    });

    it("treats 'auth' as permanent (no until)", () => {
      const h = createHealth();
      h.mark(ID_A, 'auth', 1000);
      expect(h.isHealthy(ID_A, 1000)).toBe(false);
      expect(h.isHealthy(ID_A, 1_000_000_000)).toBe(false);
    });

    it("treats 'permission' as permanent", () => {
      const h = createHealth();
      h.mark(ID_A, 'permission', 0);
      expect(h.isHealthy(ID_A, Number.MAX_SAFE_INTEGER)).toBe(false);
    });

    it("'rate-limit' honours retryAfterMs (re-eligible after the timer)", () => {
      const h = createHealth();
      h.mark(ID_A, 'rate-limit', 1000, { retryAfterMs: 5_000 });
      expect(h.isHealthy(ID_A, 1500)).toBe(false);
      expect(h.isHealthy(ID_A, 6_000)).toBe(false);
      expect(h.isHealthy(ID_A, 6_001)).toBe(true);
    });

    it("'rate-limit' honours large retryAfterMs (daily-quota cooldowns up to 24h)", () => {
      // Free-tier daily quotas commonly send Retry-After ≈ seconds-until-midnight-UTC.
      // The cooldown must stick for hours, not be clamped to a minute.
      const h = createHealth();
      const sixHours = 6 * 60 * 60 * 1000;
      h.mark(ID_A, 'rate-limit', 0, { retryAfterMs: sixHours });
      expect(h.isHealthy(ID_A, sixHours - 1)).toBe(false);
      expect(h.isHealthy(ID_A, sixHours + 1)).toBe(true);
    });

    it("'rate-limit' caps retryAfterMs at 24h (absurd Retry-After values clamped)", () => {
      const h = createHealth();
      const oneDay = 24 * 60 * 60 * 1000;
      h.mark(ID_A, 'rate-limit', 0, { retryAfterMs: 7 * oneDay });
      expect(h.isHealthy(ID_A, oneDay)).toBe(false);
      expect(h.isHealthy(ID_A, oneDay + 1)).toBe(true);
    });

    it("'network' still caps retryAfterMs at 60s (transient outages shouldn't lock for hours)", () => {
      const h = createHealth();
      h.mark(ID_A, 'network', 0, { retryAfterMs: 600_000 });
      expect(h.isHealthy(ID_A, 60_000)).toBe(false);
      expect(h.isHealthy(ID_A, 60_001)).toBe(true);
    });

    it("'rate-limit' without retryAfterMs uses default 30s cooldown", () => {
      const h = createHealth();
      h.mark(ID_A, 'rate-limit', 0);
      expect(h.isHealthy(ID_A, 30_000)).toBe(false);
      expect(h.isHealthy(ID_A, 30_001)).toBe(true);
    });

    it("'network' uses 30s cooldown", () => {
      const h = createHealth();
      h.mark(ID_A, 'network', 0);
      expect(h.isHealthy(ID_A, 29_999)).toBe(false);
      expect(h.isHealthy(ID_A, 30_001)).toBe(true);
    });

    it('isolates state per id', () => {
      const h = createHealth();
      h.mark(ID_A, 'auth', 0);
      expect(h.isHealthy(ID_A, 0)).toBe(false);
      expect(h.isHealthy(ID_B, 0)).toBe(true);
    });

    it('overrides earlier transient mark with later permanent', () => {
      const h = createHealth();
      h.mark(ID_A, 'rate-limit', 0, { retryAfterMs: 5_000 });
      h.mark(ID_A, 'auth', 1_000);
      expect(h.isHealthy(ID_A, 1_000_000)).toBe(false);
    });
  });

  describe('serialize / hydrate', () => {
    it('survives a serialize → hydrate round-trip', () => {
      const a = createHealth();
      a.mark(ID_A, 'auth', 0);
      a.mark(ID_B, 'rate-limit', 0, { retryAfterMs: 10_000 });
      const snapshot = a.serialize();

      const b = createHealth();
      b.hydrate(snapshot);
      expect(b.isHealthy(ID_A, 1_000_000)).toBe(false);
      expect(b.isHealthy(ID_B, 5_000)).toBe(false);
      expect(b.isHealthy(ID_B, 10_001)).toBe(true);
    });

    it('hydrate replaces existing in-memory state', () => {
      const h = createHealth();
      h.mark(ID_A, 'auth', 0);
      h.hydrate({});
      expect(h.isHealthy(ID_A, 0)).toBe(true);
    });
  });

  describe('storage integration', () => {
    it('hydrates from storage on construction when present', () => {
      const stored: SerializedHealth = {
        [ID_A]: { kind: 'auth' as ErrorClass },
      };
      const storage = fakeStorage(stored);
      const h = createHealth({ storage });
      expect(h.isHealthy(ID_A, 0)).toBe(false);
    });

    it('writes to storage after each mark', () => {
      const storage = fakeStorage();
      const h = createHealth({ storage });
      h.mark(ID_A, 'network', 1_000);
      expect(storage.writes).toHaveLength(1);
      expect(storage.writes[0]?.[ID_A]).toBeDefined();
    });

    it('degrades to memory-only when storage is absent (Node default)', () => {
      const h = createHealth();
      expect(() => h.mark(ID_A, 'auth', 0)).not.toThrow();
      expect(h.isHealthy(ID_A, 0)).toBe(false);
    });

    it('does not throw when storage.read() returns null', () => {
      const storage = fakeStorage(null);
      expect(() => createHealth({ storage })).not.toThrow();
    });
  });
});

/**
 * `SlowMarks.onChange` is the one way that the router of a page learns of a
 * new slow mark: `createRouter` subscribes, reads `slow.all()` again, and ranks the
 * candidates again. No `createRouter` test can mark a model slow, because the only
 * caller of `mark` is the speed check of a call on a local engine, and the
 * model of that engine comes from the real provider package. So these tests
 * hold the contract that the subscription relies on, through the interface.
 */
describe('createSlowMarks onChange', () => {
  const A = modelIdOrThrow('webllm/Qwen3.5-0.8B-q4f16_1-MLC');
  const B = modelIdOrThrow('webllm/Phi-3-mini-4k-instruct-q4f16_1-MLC');

  it('calls a subscriber once per mark, and the mark is already stored when it runs', () => {
    const slow = createSlowMarks();
    const seen: (number | undefined)[] = [];
    slow.onChange(() => seen.push(slow.speedOf(A)));
    slow.mark(A, 0.4);
    expect(seen).toEqual([0.4]);
    slow.mark(A, 0.2);
    expect(seen).toEqual([0.4, 0.2]);
    slow.mark(B, 0.9);
    expect(seen).toEqual([0.4, 0.2, 0.2]);
    expect(slow.all().get(B)).toBe(0.9);
  });

  it('calls every subscriber, in the order they subscribed', () => {
    const slow = createSlowMarks();
    const order: string[] = [];
    slow.onChange(() => order.push('first'));
    slow.onChange(() => order.push('second'));
    slow.mark(A, 0.4);
    expect(order).toEqual(['first', 'second']);
  });

  it('a subscriber that ended its subscription is not called again, and the others are', () => {
    const slow = createSlowMarks();
    let ended = 0;
    let kept = 0;
    const end = slow.onChange(() => {
      ended++;
    });
    slow.onChange(() => {
      kept++;
    });
    slow.mark(A, 0.4);
    end();
    end();
    slow.mark(A, 0.3);
    expect(ended).toBe(1);
    expect(kept).toBe(2);
  });

  it('the same function subscribed twice is called once per mark, and one end stops it', () => {
    const slow = createSlowMarks();
    let calls = 0;
    const handler = (): void => {
      calls++;
    };
    const first = slow.onChange(handler);
    slow.onChange(handler);
    slow.mark(A, 0.4);
    expect(calls).toBe(1);
    first();
    slow.mark(A, 0.3);
    expect(calls).toBe(1);
  });

  it('a subscriber that throws does not stop the next one, and the mark stays', () => {
    const slow = createSlowMarks();
    let reached = 0;
    slow.onChange(() => {
      throw new Error('a bad subscriber');
    });
    slow.onChange(() => {
      reached++;
    });
    expect(() => slow.mark(A, 0.4)).not.toThrow();
    expect(reached).toBe(1);
    expect(slow.speedOf(A)).toBe(0.4);
  });

  it('a mark with no subscriber is stored, and a subscriber that comes later is not called for it', () => {
    const slow = createSlowMarks();
    slow.mark(A, 0.4);
    let calls = 0;
    slow.onChange(() => {
      calls++;
    });
    expect(calls).toBe(0);
    expect([...slow.all()]).toEqual([[A, 0.4]]);
  });
});
