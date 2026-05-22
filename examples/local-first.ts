/**
 * Local-first with cloud fallback. The router serves the first call from
 * the chosen cloud fallback while a higher-quality local engine downloads
 * in the background; subsequent calls swap to the local engine when ready.
 *
 * Browser only — `probeDevice` reads `navigator.gpu`, `createCacheProbe`
 * reads IndexedDB.
 */
import { generateText } from 'ai';
import { doesBrowserSupportBrowserAI } from '@browser-ai/core';
import { doesBrowserSupportTransformersJS } from '@browser-ai/transformers-js';
import {
  type AvailabilitySnapshot,
  createCacheProbe,
  modelIdOrThrow,
  probeDevice,
  smartRouter,
} from 'smart-llm';

const device = await probeDevice();
const cache = createCacheProbe();

// Walk the webllm catalog ids you're willing to use; `cachedModels` is
// the set the router will consider "available now".
const candidateIds = [
  'webllm/Llama-3.2-1B-Instruct-q4f16_1-MLC',
  'webllm/Llama-3.2-3B-Instruct-q4f16_1-MLC',
  'webllm/Llama-3.1-8B-Instruct-q4f16_1-MLC-1k',
];
const cachedModels = new Set<ReturnType<typeof modelIdOrThrow>>();
for (const id of candidateIds) {
  const suffix = id.split('/')[1];
  if (suffix !== undefined && (await cache.isCached(suffix))) cachedModels.add(modelIdOrThrow(id));
}

const availability: AvailabilitySnapshot = {
  device,
  cachedModels,
  promptApi: doesBrowserSupportBrowserAI(),
  transformersJs: doesBrowserSupportTransformersJS(),
};

const { model, control } = smartRouter(
  { providers: { anthropic: 'sk-ant-...', local: true } },
  { availability },
);

// Surface the upgrade for UI updates ("local model ready, future calls run on-device").
control.on('upgrade', ({ from, to }) => {
  console.log(`Upgraded ${from} → ${to}`);
});

// First call: cloud serves while the highest-quality uncached webllm prepares.
const first = await generateText({ model, prompt: 'Hello' });
console.log(first.text);
