/**
 * Frontier-class cloud (`costCeiling: 'high'`).
 *
 * By default the router filters out frontier models (Claude Opus,
 * GPT-5). Opt in when your task genuinely needs the top tier — deep
 * reasoning, agent loops, research-grade Q&A — and you've costed it.
 */
import { generateText } from 'ai';
import { smartRouter } from 'smart-llm';
import { env } from './env';

const { model } = smartRouter({
  providers: { anthropic: env.ANTHROPIC_API_KEY, openai: env.OPENAI_API_KEY },
  costCeiling: 'high',
});

const { text } = await generateText({
  model,
  prompt: 'Critique this argument for technological optimism: ...',
});

console.log(text);
