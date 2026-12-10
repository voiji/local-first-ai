/**
 * Maximum-surface configuration. Every knob the router exposes, all
 * wired at once. Useful as a reference for "what does the full
 * surface look like?" and as a regression target — if this compiles
 * and runs, the public API hasn't broken.
 *
 * NOT a recommendation. Most real apps use a small subset.
 */
import { generateText } from 'ai';
import {
  createBrowserCrossTab,
  probeBrowser,
  type ProviderApiConfig,
  createRouter,
} from 'local-first-ai';
import { promptApi } from 'local-first-ai/prompt-api';
import { transformersJs } from 'local-first-ai/transformers-js';
import { webllm } from 'local-first-ai/webllm';
import { env } from './env';

const local = [webllm, transformersJs, promptApi];
const availability = await probeBrowser({ local });
const anthropic: ProviderApiConfig = { apiKey: env.ANTHROPIC_API_KEY };

const { model, control } = createRouter(
  {
    providers: {
      anthropic,
      openai: env.OPENAI_API_KEY,
      local,
    },
    privacy: 'any',
    costCeiling: 'high', // allow frontier
    localPreference: 'quality', // collapse tier 0+1, quality decides
    costPreference: 'quality', // 'free' puts free models first inside a tier
    minLocalQuality: 0.5, // the floor between local models and the cloud (the default)
    quality: {
      // Per-entry overrides. The defaults come from the hand-kept
      // catalogs. A consumer overrides them from their own evals.
      'webllm/Phi-4-mini-instruct-q4f16_1-MLC': 0.6,
    },
    // pin: 'webllm/Phi-4-mini-instruct-q4f16_1-MLC',  // bypass selection entirely
  },
  {
    availability,
    crossTab: createBrowserCrossTab(),
    prep: { mode: 'concurrent', budgetMs: 90_000, respectsConnection: true },
  },
);

// Subscribe to every event for telemetry.
control.on('attempt', console.log);
control.on('upgrade', console.log);
control.on('prep-error', console.warn);
control.on('prep-deferred', console.log);
control.on('capability-mismatch', console.warn);

// Watch UI signals.
control.status.subscribe((s) => console.log('status:', s));
control.current.subscribe((c) => console.log('current:', c.id, c.belowFloor ? '(below the floor)' : ''));
control.progress.subscribe((p) => p !== null && console.log(`prep: ${(p * 100).toFixed(0)}%`));

// Specialized child routers for different call shapes — share health,
// per-call override.
const summarize = control.with({ pin: 'webllm/SmolLM2-360M-Instruct-q4f16_1-MLC' });
const research = control.with({ costCeiling: 'high' });

await generateText({ model: summarize.model, prompt: 'tldr the news today.' });
await generateText({ model: research.model, prompt: 'Trace the historical roots of stoicism.' });
