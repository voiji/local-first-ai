/**
 * A clock and a timer that a test moves by hand. `now` and `setTimer` have the
 * shapes of `RouterDeps.now` and `RouterDeps.setTimer`. No real time passes.
 */
export interface FakeClock {
  now(): number;
  setTimer(run: () => void, ms: number): () => void;
  /**
   * Move the clock forward by `ms`. Each timer that comes due runs at its own
   * moment, in order, and the promises that it settles run before the next one.
   */
  advance(ms: number): Promise<void>;
  /**
   * The device sleeps for `ms`: the clock jumps, and no timer runs in between.
   * Then each timer that is due runs, late, at the time after the jump.
   */
  sleep(ms: number): Promise<void>;
  /** The number of timers that wait. */
  pending(): number;
}

/** Let every promise that is ready now run, a stream read included. No time passes. */
export function settle(): Promise<void> {
  return new Promise<void>((resolve) => setImmediate(resolve));
}

export function createFakeClock(startAt = 0): FakeClock {
  let time = startAt;
  let seq = 0;
  const timers = new Map<number, { readonly at: number; readonly run: () => void }>();

  const nextDue = (until: number): number | undefined => {
    let best: number | undefined;
    for (const [id, timer] of timers) {
      if (timer.at > until) continue;
      const held = best === undefined ? undefined : timers.get(best);
      if (held === undefined || timer.at < held.at) best = id;
    }
    return best;
  };

  return {
    now: () => time,
    setTimer(run, ms) {
      const id = seq++;
      timers.set(id, { at: time + ms, run });
      return () => {
        timers.delete(id);
      };
    },
    async advance(ms) {
      const until = time + ms;
      await settle();
      for (;;) {
        const id = nextDue(until);
        if (id === undefined) break;
        const timer = timers.get(id);
        timers.delete(id);
        if (timer === undefined) continue;
        time = Math.max(time, timer.at);
        timer.run();
        await settle();
      }
      time = until;
      await settle();
    },
    async sleep(ms) {
      await settle();
      time += ms;
      for (;;) {
        const id = nextDue(time);
        if (id === undefined) break;
        const timer = timers.get(id);
        timers.delete(id);
        if (timer === undefined) continue;
        timer.run();
        await settle();
      }
    },
    pending: () => timers.size,
  };
}
