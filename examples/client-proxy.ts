/**
 * Pattern C from docs/DEPLOYMENT.md — client-side local-first-ai calling
 * Anthropic via your own server proxy. The "apiKey" passed here is
 * NOT the real Anthropic key; it's a session token your server
 * recognizes. Your `/api/anthropic-proxy` validates the token, swaps
 * in the real key, and forwards.
 *
 * Read DEPLOYMENT.md for the matching server-side code.
 */
import { generateText } from 'ai';
import { createRouter } from 'local-first-ai';

// Your auth layer's token (NextAuth session, Supabase JWT, etc.) —
// NOT the real ANTHROPIC_API_KEY.
declare function getSessionToken(): string;

const { model } = createRouter({
  providers: {
    anthropic: {
      apiKey: getSessionToken(),
      baseURL: '/api/anthropic-proxy', // your own server endpoint
    },
  },
});

const { text } = await generateText({
  model,
  prompt: 'Summarize the principle of least privilege in one sentence.',
});
console.log(text);
