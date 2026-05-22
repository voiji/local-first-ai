/**
 * Observability-wired router. Subscribe to every event the router
 * emits — failover attempts, prep progress, upgrades, capability
 * mismatches. Wire to your telemetry pipeline.
 *
 * The events are emitted strictly per-call (or per state transition);
 * subscribers receive structured payloads, never opaque strings.
 */
import { generateText } from 'ai';
import { smartRouter } from 'smart-llm';
import { env } from './env';

const { model, control } = smartRouter(
  {
    providers: { anthropic: env.ANTHROPIC_API_KEY, openai: env.OPENAI_API_KEY, local: true },
  },
  {
    availability: { device: { hasGPU: false, gpuMaxBuffer: 0 }, cachedModels: new Set() },
  },
);

// Each failover attempt. ok=true on success, ok=false with the
// classified error on failure (auth / rate-limit / network / etc.).
control.on('attempt', (e) => {
  if (e.ok) {
    console.log(`[attempt:ok] ${e.id}`);
  } else {
    console.warn(`[attempt:fail] ${e.id} — ${(e.error as Error | undefined)?.message ?? 'unknown error'}`);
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

// The call's capability requirements eliminated every candidate.
// Diagnostic for "tried tools=true but no entries declared tools".
control.on('capability-mismatch', (e) => {
  console.warn('[capability-mismatch]', e.caps, e.droppedReasons);
});

const { text } = await generateText({ model, prompt: 'Pick a name for a coffee subscription.' });
console.log('final answer:', text);
