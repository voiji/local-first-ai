/**
 * Anti-patterns #8 + #9 — signal subscriptions.
 *
 * #8: subscribe() returns an unsubscribe function. Discard it and the listener
 *     (plus everything it closes over) leaks for the life of the page — worst
 *     in components/stores that mount and unmount repeatedly.
 *
 * #9: control.current is NOT stable. Progressive enhancement swaps it when a
 *     background-prepared local model finishes ('upgrade' fires); failover can
 *     move it too. Reading it once and caching pins a stale model on screen.
 *
 * The Signal contract: subscribe() fires only on CHANGE; the value at
 * subscription time comes from get(). Seed from get(), update from subscribe().
 */
import { createRouter, probeBrowser } from 'local-first-ai';
import { promptApi } from 'local-first-ai/prompt-api';
import { transformersJs } from 'local-first-ai/transformers-js';
import { webllm } from 'local-first-ai/webllm';
import { env } from '../env';

const local = [webllm, transformersJs, promptApi];

// ❌ BAD — leak (return value discarded) AND stale (current read once).
function bad() {
  const { control } = createRouter(
    { providers: { anthropic: env.ANTHROPIC_API_KEY, local } },
  );

  // Leak: this listener is never removed.
  control.status.subscribe((s) => console.log('status', s));

  // Stale: snapshotting current freezes the model name; the 'upgrade' swap
  // and any failover move are never reflected.
  const current = control.current.get();
  return { modelName: current.id }; // wrong the moment an upgrade happens
}

// ✅ GOOD — seed from get(), subscribe for changes, keep every unsubscribe,
// tear them all down on teardown.
async function good(onTeardown: (fn: () => void) => void) {
  const availability = await probeBrowser({ local });
  const { control } = createRouter(
    { providers: { anthropic: env.ANTHROPIC_API_KEY, local } },
    { availability },
  );

  // Initial values from get(); live updates from subscribe().
  let modelName = control.current.get().id;
  let preparing = control.status.get() === 'preparing';

  const offs = [
    control.current.subscribe((c) => {
      modelName = c.id;
      if (c.degraded) console.log('on a degraded/fallback model:', c.id);
    }),
    control.status.subscribe((s) => (preparing = s === 'preparing')),
    control.on('upgrade', ({ from, to }) => console.log(`upgraded ${from} → ${to}`)),
  ];

  // Every subscribe()/on() return value is captured and released together.
  onTeardown(() => offs.forEach((off) => off()));

  return () => ({ modelName, preparing });
}

export { bad };
export default good;
