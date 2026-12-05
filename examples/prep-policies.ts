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
import { aiRouter, probeBrowser } from 'ai-router';
import { env } from './env';

const config = {
  providers: { anthropic: env.ANTHROPIC_API_KEY, local: true },
};
// Without this snapshot the router uses no local model, and no download
// starts in any mode.
//
// A download also needs a download target: a local model that fits the
// device and that passes the floor (`minLocalQuality`). With a cloud key
// and the default floor, a typical browser has no target today, and no
// download starts.
// See "What happens today" in README.md.
const availability = await probeBrowser();

// Default (sequential) — prep starts AFTER the first generation settles.
// Most consumers want this; the active call gets the full pipe.
{
  const { model } = aiRouter(config, { availability });
  await generateText({ model, prompt: 'hi' });
}

// Concurrent: the download starts with the first call. If bandwidth and
// memory are not a limit and you want the upgrade early, use this mode.
{
  const { model, control } = aiRouter(config, { availability, prep: 'concurrent' });
  const promise = generateText({ model, prompt: 'hi' });
  // If the device fits a local model that is not in the cache: 'preparing'.
  console.log('prep status while call runs:', control.status.get());
  await promise;
}

// Off — no background prep at all. control.warm() becomes a no-op.
// This mode turns off the background download only. If no model is
// ready at the start of a call, the router can still load a local model
// that is not in the cache. The call then waits for that download.
// Useful for cloud-only deployments or when consumer-side logic drives
// model selection (e.g. user explicitly clicks "download" before use).
{
  const { model, control } = aiRouter(config, { availability, prep: 'off' });
  await generateText({ model, prompt: 'hi' });
  control.warm(); // no-op
}

// Object form: the mode, the time limit and the connection rule.
//
// TODO(prep-budget): the next note states the default budget.
// budgetMs            The time one download can take. The default is 60
//                     seconds. A download that takes longer brings no
//                     upgrade on this page, and no event reports it. A
//                     model of a few gigabytes needs a higher value.
// respectsConnection  Skip the download on a slow connection (default true).
{
  const { model } = aiRouter(config, {
    availability,
    prep: { mode: 'sequential', budgetMs: 600_000, respectsConnection: true },
  });
  await generateText({ model, prompt: 'hi' });
}
