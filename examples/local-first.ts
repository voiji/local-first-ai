/**
 * A shorter list of models to look for in the cache.
 *
 * `probeBrowser()` asks the WebLLM engine about every model of its catalog,
 * and examples/quickstart.ts uses it that way. `webllmCandidates` narrows that
 * question to the models you name. A model that is not named reads as not in
 * the cache, so the router does not offer it without a download.
 *
 * Browser only: `probeBrowser` reads `navigator.gpu` and the storage of the
 * browser.
 */
import { generateText } from 'ai';
import { createRouter, allWebllmSuffixes, probeBrowser } from 'local-first-ai';
import { promptApi } from 'local-first-ai/prompt-api';
import { transformersJs } from 'local-first-ai/transformers-js';
import { webllm } from 'local-first-ai/webllm';
import { env } from './env';

// `allWebllmSuffixes()` lists every WebLLM model of the bundled catalog,
// without the `webllm/` prefix. This example asks about the Qwen3.5 models only.
const webllmCandidates = allWebllmSuffixes().filter((suffix) => suffix.startsWith('Qwen3.5-'));

// The engines of the router. `probeBrowser` asks the same engines.
const local = [webllm, transformersJs, promptApi];

const { model, control } = createRouter(
  { providers: { anthropic: env.ANTHROPIC_API_KEY, local } },
  { availability: await probeBrowser({ local, webllmCandidates }) },
);

// The local model is ready, and later calls run on the device.
control.on('upgrade', ({ from, to }) => {
  console.log(`Upgraded ${from} -> ${to}`);
});

// With no local model in the cache, the cloud answers this call. If the
// device has a download target, the call ends and then the download of a
// local model starts. With a cloud key and the default floor
// (`minLocalQuality`), a device that reports 16 GB or more has a target: the
// 2B model on 16 GB, the 4B model on 32 GB. A device that reports 8 GB, a
// browser that reports no memory, and Safari have none. Where Chrome's
// built-in model answers, nothing downloads with the default `localPreference`.
const first = await generateText({ model, prompt: 'Hello' });
console.log(first.text);
