/**
 * Privacy-first: all generation stays on-device. No data leaves the
 * browser. `privacy: 'local'` excludes cloud providers from the candidate
 * pool entirely; the call rejects with EmptyCandidatePoolError if no
 * local engine is available + cached on the user's device.
 */
import { generateText } from 'ai';
import { doesBrowserSupportBrowserAI } from '@browser-ai/core';
import { doesBrowserSupportTransformersJS } from '@browser-ai/transformers-js';
import { type AvailabilitySnapshot, probeDevice, smartRouter } from 'smart-llm';

const device = await probeDevice();
const availability: AvailabilitySnapshot = {
  device,
  cachedModels: new Set(),
  promptApi: doesBrowserSupportBrowserAI(),
  transformersJs: doesBrowserSupportTransformersJS(),
};

const { model } = smartRouter(
  { providers: { local: true }, privacy: 'local' },
  { availability },
);

const { text } = await generateText({
  model,
  prompt: 'Summarize the key points of this medical record in one paragraph.',
});

console.log(text);
