/**
 * Specialized routers sharing health. A real app often has multiple
 * router personas (chat, code-gen, extraction). They differ in
 * configuration but share the underlying health state — when one
 * persona's call fails, every other persona avoids the same broken
 * candidate.
 *
 * Without shared health, three specializations would each rediscover
 * an Anthropic outage on their next call — three failed user-visible
 * calls during one outage.
 */
import { generateText } from 'ai';
import { createRouter } from 'local-first-ai';
import { env } from './env';

const root = createRouter({
  providers: { anthropic: env.ANTHROPIC_API_KEY },
});

const chat = root.control.with({ costCeiling: 'standard' });
const codeGen = root.control.with({ costCeiling: 'high' });

// First call exhausts attempts, marks anthropic unhealthy.
try {
  await generateText({ model: chat.model, prompt: 'Hello' });
} catch {
  /* outage simulated */
}

// Second call's router sees anthropic unhealthy — no rediscovery cost.
await generateText({ model: codeGen.model, prompt: 'Refactor this function' }).catch(() => {});
