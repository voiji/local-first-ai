/**
 * Three prep modes — when the background download runs relative to the
 * active call. Pick based on bandwidth/UX tradeoff:
 *
 *   sequential  (default) — prep after first call settles. Safe.
 *   concurrent  — prep races first call. Faster upgrade, more bandwidth.
 *   off         — no background download. Cloud-only, or "I drive prep myself".
 *
 * Polymorphic prep option also accepts an object form for power-user
 * knobs (budgetMs, respectsConnection).
 */
import { generateText } from 'ai';
import { createRouter, probeBrowser } from 'local-first-ai';
import { promptApi } from 'local-first-ai/prompt-api';
import { transformersJs } from 'local-first-ai/transformers-js';
import { webllm } from 'local-first-ai/webllm';
import { env } from './env';

const local = [webllm, transformersJs, promptApi];
const config = {
  providers: { anthropic: env.ANTHROPIC_API_KEY, local },
};
// Without this snapshot the router uses no local model, and no download
// starts in any mode.
//
// A download also needs a download target: a local model that fits the
// device and that passes the floor (`minLocalQuality`). With a cloud key
// and the default floor, a device that reports 16 GB or more has a target.
// A device that reports 8 GB, a browser that reports no memory, and Safari
// have none, and no download starts there. Where Chrome's built-in model
// answers, nothing downloads with the default `localPreference`.
// See "What happens today" in README.md.
const availability = await probeBrowser({ local });

// Default (sequential) — prep starts AFTER the first generation settles.
// Most consumers want this; the active call gets the full pipe.
{
  const { model } = createRouter(config, { availability });
  await generateText({ model, prompt: 'hi' });
}

// Concurrent: the download starts with the first call. If bandwidth and
// memory are not a limit and you want the upgrade early, use this mode.
{
  const { model, control } = createRouter(config, { availability, prep: 'concurrent' });
  const promise = generateText({ model, prompt: 'hi' });
  // If the device fits a local model that is not in the cache: 'preparing'.
  console.log('prep status while call runs:', control.status.get());
  await promise;
}

// Off — no background prep at all. control.warm() becomes a no-op.
// This mode turns off the background download and the warm-up of
// Chrome's built-in model. If no model is
// ready at the start of a call, the router can still load a local model
// that is not in the cache. The call then waits for that download.
// Useful for cloud-only deployments or when consumer-side logic drives
// model selection (e.g. user explicitly clicks "download" before use).
{
  const { model, control } = createRouter(config, { availability, prep: 'off' });
  await generateText({ model, prompt: 'hi' });
  control.warm(); // no-op
}

// Object form: the mode, the time of the slow signal and the connection rule.
//
// budgetMs            The time after which a download that still runs
//                     fires the 'prep-slow' event, once. The default is 60
//                     seconds. The download has no time limit: it goes on,
//                     and 'upgrade' fires when it ends.
// respectsConnection  Skip the download on a slow connection (default true).
{
  const { model } = createRouter(config, {
    availability,
    prep: { mode: 'sequential', budgetMs: 600_000, respectsConnection: true },
  });
  await generateText({ model, prompt: 'hi' });
}
