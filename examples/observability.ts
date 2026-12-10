/**
 * Observability-wired router. Subscribe to every event the router
 * emits — failover attempts, prep progress, upgrades, capability
 * mismatches. Wire to your telemetry pipeline.
 *
 * The events are emitted strictly per-call (or per state transition);
 * subscribers receive structured payloads, never opaque strings.
 */
import { generateText } from 'ai';
import { createRouter } from 'local-first-ai';
import { promptApi } from 'local-first-ai/prompt-api';
import { transformersJs } from 'local-first-ai/transformers-js';
import { webllm } from 'local-first-ai/webllm';
import { env } from './env';

const { model, control } = createRouter(
  {
    providers: { anthropic: env.ANTHROPIC_API_KEY, openai: env.OPENAI_API_KEY, local: [webllm, transformersJs, promptApi] },
  },
  {
    availability: { device: { hasGPU: false, gpuMaxBuffer: 0 }, cachedModels: new Set() },
  },
);

// One event for each attempt of a call. `ok` is true for the attempt that
// served. A failed attempt carries the error that the provider threw.
control.on('attempt', (e) => {
  if (e.ok) {
    console.log(`[attempt:ok] ${e.id}`);
  } else {
    const cause = e.error instanceof Error ? e.error.message : String(e.error);
    console.warn(`[attempt:fail] ${e.id}: ${cause}`);
  }
});

// Prep target became cached AND outranked the current pick. UI signal
// for "the better model is now ready."
control.on('upgrade', (e) => {
  console.log(`[upgrade] ${e.from} → ${e.to}`);
});

// Prep failed permanently (every candidate exhausted) or temporarily
// (next target queued).
control.on('prep-error', (e) => {
  if (e.final) {
    console.error(`[prep-error] all targets exhausted; last: ${e.id}`);
  } else {
    console.warn(`[prep-error] ${e.id} failed, rotating to next`);
  }
});

// Sequential prep is waiting for the first call to settle; or
// connection-constrained; or consumer disabled prep entirely.
control.on('prep-deferred', (e) => {
  console.log(`[prep-deferred] target=${e.target} reason=${e.reason}`);
});

// Fires just before a call fails, in two cases. One: policy or the needs
// of the call left no candidate. Two: every candidate failed, and the
// `minLocalQuality` floor held a local model back. `droppedReasons` gives
// the reason for each dropped model.
control.on('capability-mismatch', (e) => {
  console.warn('[capability-mismatch]', e.caps, e.droppedReasons);
});

const { text } = await generateText({ model, prompt: 'Pick a name for a coffee subscription.' });
console.log('final answer:', text);
