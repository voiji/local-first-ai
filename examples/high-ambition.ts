/**
 * High-ambition: opt into frontier-class cloud models (Claude Opus,
 * GPT-5). Without `ambition: 'high'`, frontier models are filtered out of
 * the candidate pool — the default tier prefers cheaper, fast models.
 */
import { generateText } from 'ai';
import { smartRouter } from 'smart-llm';
import { env } from './env';

const { model } = smartRouter({
  providers: { anthropic: env.ANTHROPIC_API_KEY, openai: env.OPENAI_API_KEY },
  ambition: 'high',
});

const { text } = await generateText({
  model,
  prompt: 'Critique this argument for technological optimism: ...',
});

console.log(text);
