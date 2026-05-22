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
import { smartRouter } from 'smart-llm';
import { env } from './env';

const config = {
  providers: { anthropic: env.ANTHROPIC_API_KEY, local: true },
};

// Default (sequential) — prep starts AFTER the first generation settles.
// Most consumers want this; the active call gets the full pipe.
{
  const { model } = smartRouter(config);
  await generateText({ model, prompt: 'hi' });
}

// Concurrent — pre-1.x behavior. Race prep with the active call. Use
// when bandwidth + RAM headroom are NOT a constraint and you want the
// fastest possible upgrade.
{
  const { model, control } = smartRouter(config, { prep: 'concurrent' });
  const promise = generateText({ model, prompt: 'hi' });
  console.log('prep status while call runs:', control.status.get()); // 'preparing'
  await promise;
}

// Off — no background prep at all. control.warm() becomes a no-op.
// Useful for cloud-only deployments or when consumer-side logic drives
// model selection (e.g. user explicitly clicks "download" before use).
{
  const { model, control } = smartRouter(config, { prep: 'off' });
  await generateText({ model, prompt: 'hi' });
  control.warm(); // no-op
}

// Object form — explicit budget + connection-aware gate.
//
// budgetMs           — wall-clock cap per prep attempt (default 60s).
// respectsConnection — skip prep on slow connections (default true).
{
  const { model } = smartRouter(config, {
    prep: { mode: 'sequential', budgetMs: 30_000, respectsConnection: true },
  });
  await generateText({ model, prompt: 'hi' });
}
