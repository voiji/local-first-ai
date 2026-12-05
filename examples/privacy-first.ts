/**
 * Privacy first: every answer comes from the device, and no prompt leaves
 * the browser. `privacy: 'local'` removes the cloud providers from the
 * candidates.
 *
 * With no cloud model to fall back to, the quality floor
 * (`minLocalQuality`) does not apply. The best local model that fits the
 * device serves, and `control.current` reports `belowFloor: true` when
 * that model is below the floor. Use the flag to warn the user.
 *
 * If no local engine is enabled, `aiRouter()` throws
 * `EmptyCandidatePoolError`. If the device can load no local model, the
 * call fails with `RouterError`.
 *
 * Browser only.
 */
import { generateText } from 'ai';
import { aiRouter, probeBrowser } from 'ai-router';

const { model, control } = aiRouter({ providers: { local: true }, privacy: 'local' }, { availability: await probeBrowser() });

const current = control.current.get();
if (current.belowFloor) console.warn(`${current.id} is a small model. Its answers can be poor.`);
// `degraded` is true when the model cannot serve at once. Here it means
// that the first call must download the model before it answers.
if (current.degraded) console.log(`The first answer waits for the download of ${current.id}.`);

const { text } = await generateText({
  model,
  prompt: 'Summarize the key points of this medical record in one paragraph.',
});

console.log(text);
