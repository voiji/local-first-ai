/**
 * The availability snapshot, built by hand.
 *
 * `probeBrowser()` builds this snapshot in one call, and
 * examples/quickstart.ts uses it. If you need control of one part, build
 * the snapshot by hand. One example is a shorter list of models to look
 * for in the cache.
 *
 * Browser only: `probeDevice` reads `navigator.gpu`, and the cache probe
 * reads the storage of the browser.
 */
import { doesBrowserSupportBrowserAI } from '@browser-ai/core';
import { doesBrowserSupportTransformersJS } from '@browser-ai/transformers-js';
import { generateText } from 'ai';
import {
  type AvailabilitySnapshot,
  aiRouter,
  allWebllmSuffixes,
  createCacheProbe,
  type ModelId,
  modelIdOrThrow,
  probeDevice,
} from 'ai-router';
import { env } from './env';

const device = await probeDevice();
const cache = createCacheProbe();

// `allWebllmSuffixes()` lists every WebLLM model of the bundled catalog,
// without the `webllm/` prefix. `cachedModels` holds the ids that are in
// the cache now. The router can use those models without a download.
const cachedModels = new Set<ModelId>();
for (const suffix of allWebllmSuffixes()) {
  if (await cache.isCached(suffix)) cachedModels.add(modelIdOrThrow(`webllm/${suffix}`));
}

const availability: AvailabilitySnapshot = {
  device,
  cachedModels,
  promptApi: doesBrowserSupportBrowserAI(),
  transformersJs: doesBrowserSupportTransformersJS(),
};

const { model, control } = aiRouter(
  { providers: { anthropic: env.ANTHROPIC_API_KEY, local: true } },
  { availability },
);

// The local model is ready, and later calls run on the device.
control.on('upgrade', ({ from, to }) => {
  console.log(`Upgraded ${from} -> ${to}`);
});

// With no local model in the cache, the cloud answers this call. If the
// device has a download target, the call ends and then the download of a
// local model starts. With a cloud key and the default floor
// (`minLocalQuality`), a typical browser has no download target today.
const first = await generateText({ model, prompt: 'Hello' });
console.log(first.text);
