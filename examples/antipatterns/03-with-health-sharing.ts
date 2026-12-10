/**
 * Anti-pattern #11 — independent routers for chat / code / extraction.
 *
 * Independent createRouter() instances do NOT share health state. When a provider
 * starts returning 503s, each router rediscovers the outage on its own next
 * call — three specialized routers means three user-visible failures for one
 * outage. (Probes, registry, and selection caches are also re-done, but health
 * is the load-bearing reason — see docs/DESIGN.md "Why candidates and with()
 * aren't optional".)
 *
 * control.with(overrides) forks a router that shares the parent's health (and
 * caches) while overriding config fields.
 */
import { createRouter } from 'local-first-ai';
import { env } from '../env';

// ❌ BAD — three separate health states. An Anthropic outage is learned three
// times, costing three failed calls.
function bad() {
  const chat = createRouter({ providers: { anthropic: env.ANTHROPIC_API_KEY }, costCeiling: 'standard' });
  const code = createRouter({ providers: { anthropic: env.ANTHROPIC_API_KEY }, costCeiling: 'high' });
  const extract = createRouter({ providers: { anthropic: env.ANTHROPIC_API_KEY }, costPreference: 'free' });
  return { chat: chat.model, code: code.model, extract: extract.model };
}

// ✅ GOOD — one base, fork the variants with .with(). The outage is learned
// once and every persona avoids the broken candidate immediately.
function good() {
  const base = createRouter({ providers: { anthropic: env.ANTHROPIC_API_KEY }, costCeiling: 'standard' });

  const code = base.control.with({ costCeiling: 'high' });
  const extract = base.control.with({ costPreference: 'free' });

  return {
    chat: base.model,
    code: code.model,
    extract: extract.model,
  };
}

export { bad };
export default good;
