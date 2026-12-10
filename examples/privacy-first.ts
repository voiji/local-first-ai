/**
 * Privacy first: every answer comes from the device, and no prompt leaves
 * the browser. `privacy: 'local'` removes the cloud providers from the
 * candidates.
 *
 * With no cloud model to fall back to, the quality floor
 * (`minLocalQuality`) does not apply. The best local model that fits the
 * device serves. If that model is below the floor, `control.current`
 * reports `belowFloor: true`. Use the flag to warn the user.
 *
 * If no local engine is enabled, `createRouter()` throws
 * `EmptyCandidatePoolError`. If the device can load no local model, the
 * call fails with `RouterError`.
 *
 * Browser only.
 */
import { generateText } from 'ai';
import { createRouter, probeBrowser } from 'local-first-ai';
import { promptApi } from 'local-first-ai/prompt-api';
import { transformersJs } from 'local-first-ai/transformers-js';
import { webllm } from 'local-first-ai/webllm';

const local = [webllm, transformersJs, promptApi];
const { model, control } = createRouter({ providers: { local }, privacy: 'local' }, { availability: await probeBrowser({ local }) });

const current = control.current.get();
if (current.belowFloor) console.warn(`${current.id} is a small model. Its answers can be poor.`);
// If the model cannot serve at once, `degraded` is true. Here it means
// that the first call must download the model before it answers.
if (current.degraded) console.log(`The first answer waits for the download of ${current.id}.`);

const { text } = await generateText({
  model,
  prompt: 'Summarize the key points of this medical record in one paragraph.',
});

console.log(text);
