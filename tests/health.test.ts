import { describe, expect, it } from 'bun:test';
import type { ErrorClass } from '../src/errors';
import { createHealth, type HealthStorage, type SerializedHealth } from '../src/health';
import { modelIdOrThrow } from '../src/types/branded';

const ID_A = modelIdOrThrow('anthropic/claude-sonnet-4-6');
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
