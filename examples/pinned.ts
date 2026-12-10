/**
 * A pinned model: the router skips selection and calls one model. Use it
 * for a test or for a debug session. The pin bypasses `costCeiling` and
 * the `minLocalQuality` floor. The router calls the model even after its
 * last call failed.
 *
 * A pinned call has one candidate and does not fail over. If the model
 * fails, the call fails with `RouterError`.
 *
 * If no configured provider serves the id, `createRouter()` throws
 * `MissingPinnedModelError`.
 */
import { generateText } from 'ai';
import { createRouter } from 'local-first-ai';
import { env } from './env';

const { model } = createRouter({
  providers: { anthropic: env.ANTHROPIC_API_KEY },
  pin: 'anthropic/claude-sonnet-5-5',
});

const { text } = await generateText({ model, prompt: 'Hello' });
console.log(text);
