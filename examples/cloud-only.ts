/**
 * Cloud-only routing. Cheapest config — single Anthropic key, no local
 * engines, no probes. The router still picks per-call based on the
 * registry's quality scores within the chosen costCeiling tier.
 */
import { generateText } from 'ai';
import { smartRouter } from 'smart-llm';
import { env } from './env';

const { model } = smartRouter({
  providers: { anthropic: env.ANTHROPIC_API_KEY },
});

const { text } = await generateText({
  model,
  prompt: 'Three brand names for a coffee subscription service. Reply as a JSON array of strings.',
});

console.log(text);
