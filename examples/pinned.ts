/**
 * A pinned model: the router skips selection and calls one model. Use it
 * in tests and when you debug. The pin bypasses `costCeiling` and the
 * `minLocalQuality` floor, and the model is called even when its last
 * call failed.
 *
 * A pinned call has one candidate and does not fail over. If the model
 * fails, the call fails with `RouterError`.
 *
 * If no configured provider serves the id, `aiRouter()` throws
 * `MissingPinnedModelError`.
 */
import { generateText } from 'ai';
import { aiRouter } from 'ai-router';
import { env } from './env';

const { model } = aiRouter({
  providers: { anthropic: env.ANTHROPIC_API_KEY },
  pin: 'anthropic/claude-sonnet-4-6',
});

const { text } = await generateText({ model, prompt: 'Hello' });
console.log(text);
