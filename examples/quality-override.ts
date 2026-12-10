/**
 * Consumer-supplied quality override. Two forms — object (declarative
 * lookup) and function (arbitrary logic). The library still owns
 * eligibility, tier ordering, health, and failover; `quality` only
 * affects the within-tier sort.
 *
 * Both `quality` and `pin` are escape hatches. `pin` is the hard
 * override (bypass ranking entirely). `quality` is the soft one
 * (adjust within-tier scores). Precedence: `pin > quality > defaults`.
 */
import { generateText } from 'ai';
import { createRouter } from 'local-first-ai';
import { env } from './env';

// ---------------------------------------------------------------------------
// Object form — declarative score map. Defaults apply for ids not listed.
// Use this when your evaluation data points at specific models.
// ---------------------------------------------------------------------------
const { model: byScores } = createRouter({
  providers: { anthropic: env.ANTHROPIC_API_KEY, openai: env.OPENAI_API_KEY },
  quality: {
    // Your evals say Sonnet 4.6 punches above its weight for extraction.
    'anthropic/claude-sonnet-5-5': 0.97,
    // GPT-4.1 underperforms on your domain; bump it down.
    'openai/gpt-6.2-sol': 0.65,
  },
});

const a = await generateText({ model: byScores, prompt: 'Hello' });
console.log('[scores form]', a.text);

// ---------------------------------------------------------------------------
// Function form — arbitrary decision tree. Receives the entry and the
// per-call `RankContext` (`{ required, availability }`). Return a number
// in [0, 1] to override, or `null` to fall back to the library default.
// Errors propagate — they fail the call (this is deliberate; consumer
// bugs should surface loudly).
// ---------------------------------------------------------------------------
const { model: byFunction } = createRouter({
  providers: { anthropic: env.ANTHROPIC_API_KEY, openai: env.OPENAI_API_KEY },
  quality: (entry, ctx) => {
    // Prefer Anthropic for tool-use calls; prefer OpenAI for JSON-mode;
    // fall back to defaults for bare text calls.
    if (ctx.required.tools) {
      return entry.provider === 'anthropic' ? 0.95 : 0.7;
    }
    if (ctx.required.json) {
      return entry.provider === 'openai' ? 0.95 : 0.75;
    }
    return null; // bare call — let library defaults rank
  },
});

const b = await generateText({
  model: byFunction,
  prompt: 'Extract the city: "Lunch tomorrow in Warsaw?"',
});
console.log('[function form]', b.text);
