/**
 * Pinned model — bypass selection entirely. Useful for tests and
 * debugging: deterministic routing to a known candidate, even if it's
 * unhealthy or below the costCeiling threshold.
 *
 * `pin` against an unknown id throws MissingPinnedModelError at
 * construction time. Failures from the pinned candidate still update
 * health (visible to siblings via `with()`).
 */
import { generateText } from 'ai';
import { smartRouter } from 'smart-llm';
import { env } from './env';

const { model } = smartRouter({
  providers: { anthropic: env.ANTHROPIC_API_KEY },
  pin: 'anthropic/claude-sonnet-4-6',
});

const { text } = await generateText({ model, prompt: 'Hello' });
console.log(text);
