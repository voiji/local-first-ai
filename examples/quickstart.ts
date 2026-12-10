/**
 * Quickstart: one model that streams text, from the cloud first and from
 * the device later.
 *
 * Run it with Bun: `ANTHROPIC_API_KEY=... bun run examples/quickstart.ts`.
 * Under Bun or Node there is no browser, so the cloud answers every call.
 * The local path needs a browser page with WebGPU.
 *
 * This file passes a real provider key from the environment. That is for
 * a local trial only. A browser page must not hold a real provider key:
 * every visitor can read it. On a real page, pass a session token and the
 * `baseURL` of your own server. See pattern C in docs/DEPLOYMENT.md and
 * examples/client-proxy.ts.
 */
import { streamText } from 'ai';
import { createRouter, type ControlCurrent, probeBrowser, RouterError } from 'local-first-ai';
import { promptApi } from 'local-first-ai/prompt-api';
import { transformersJs } from 'local-first-ai/transformers-js';
import { webllm } from 'local-first-ai/webllm';
import { env } from './env';

// ---------------------------------------------------------------------------
// Part 1. The core: make the router, call `streamText`, print the stream.
// ---------------------------------------------------------------------------

// The local engines. Each import is one engine. The router uses only the
// engines in this list, and a bundle holds only the engines it imports.
const local = [webllm, transformersJs, promptApi];

// `probeBrowser()` reads the device: WebGPU, memory, and the models in the
// browser cache. It asks each engine in `local` which of its models are in
// the cache, so pass it the same list as the router. Without `availability`,
// the router uses no local model.
//
// `minLocalQuality: 0` turns the quality floor off, so that a browser page
// shows the local path today. The cost: a small local model answers, and
// its answers can be poor. Remove that line to get the default floor of
// 0.5. The notes below say what happens in each case.
const { model, control } = createRouter(
  { providers: { anthropic: env.ANTHROPIC_API_KEY, local }, minLocalQuality: 0 },
  { availability: await probeBrowser({ local }) },
);
const result = streamText({ model, prompt: 'Explain in two sentences what a router does.' });
for await (const chunk of result.textStream) write(chunk);

// What happens with a cloud key and the default floor of 0.5:
//
// In Google Chrome with its built-in model (Gemini Nano, quality 0.67) ready
// on the device, the router warms that model up in the background when it
// is made. In four runs on one Mac with Chrome 158, the warm-up took 24 s to
// 33 s. The cloud answers until the warm-up ends. Then the built-in model
// answers calls without tools, images or a prompt above 4000 tokens.
// Otherwise the cloud answers first. In Chrome
// with WebGPU, on a device with enough memory, the router then downloads a
// local model in the background, and later calls are answered on the
// device. "What happens today" in README.md names the model for each
// device size.
//
// What happens in a browser with WebGPU and the floor at 0, in order:
//
// 1. The first call. No local model is in the cache, so the cloud model
//    answers at once.
// 2. The first answer ends. The router then starts to download one local
//    model in the background: the best one that fits the device.
//    `control.status` reads 'preparing' during the download.
// 3. The download ends. The 'upgrade' event fires,
//    and `control.current` names the local model. Later calls get their
//    answer from the device. A stream that is in progress stays on the
//    model that started it.
// 4. The next visit to the page. `probeBrowser()` finds the model in the
//    cache, and the first call gets its answer from the device.
//
// Two cases differ. If Chrome has its built-in model ready, nothing
// downloads. The cloud answers while the router warms the built-in model
// up, and `control.status` stays 'ready'. When the warm-up ends, one
// 'upgrade' event fires, and the built-in model answers later calls without
// tools or images. A device without WebGPU downloads nothing in the
// background, and the cloud answers every call.

// ---------------------------------------------------------------------------
// Part 2. What a real application adds.
// ---------------------------------------------------------------------------

// Show which model serves. A signal does not call its listener at
// subscription, so read the first value with `get()`.
//
// If a local model below the quality floor serves, `belowFloor` is true.
// That happens only with no cloud provider, with `privacy: 'local'`, or
// with a pin. In this configuration it stays false. With the floor at 0,
// no model is below the floor, so a small model gives no warning here.
const showModel = (current: ControlCurrent): void => {
  const where = current.local ? 'on this device' : 'in the cloud';
  const warning = current.belowFloor ? ' (a small model: answers can be poor)' : '';
  console.log(`[model] ${current.id} runs ${where}${warning}`);
};
showModel(control.current.get());
const stopShowModel = control.current.subscribe(showModel);

// The moment the local model takes over.
const stopUpgrade = control.on('upgrade', ({ from, to }) => console.log(`[upgrade] ${from} -> ${to}`));

// Show the download. `control.progress` is `null` while no download runs.
// During a download it is a fraction from 0 to 1, and it only rises.
// With a model of the transformers.js engine it reads near 100% from the
// first second, and the model of this example is such a model.
const stopProgress = control.progress.subscribe((fraction) => {
  if (fraction !== null) console.log(`[download] ${Math.round(fraction * 100)}%`);
});

// A download has no time limit, and a first download can take minutes. If
// it still runs after 60 seconds, the 'prep-slow' event fires once. The
// download goes on, and 'upgrade' fires when it ends. To get the event at
// another time, pass `prep: { budgetMs: 120_000 }` in the options of
// `createRouter()`.
const stopSlow = control.on('prep-slow', ({ target, elapsedMs }) =>
  console.log(`[download] ${target} is taking a while: ${Math.round(elapsedMs / 1000)} s so far`),
);

// Handle a failed call. `streamText` does not throw the error out of the
// `for await` loop: the loop ends with no text. `ai` passes the error to
// `onError`. A call fails with `RouterError` in two cases: every candidate
// failed, or no candidate was left to try.
const second = streamText({
  model,
  prompt: 'Now explain it to a child.',
  onError: ({ error }) => {
    if (error instanceof RouterError) {
      // `message` has the reason and the number of attempts. If the floor
      // held a local model back, `message` also names the floor.
      console.error(error.message);
      // `detail` has one line for each attempt: `<model id>: <cause>`. If
      // no candidate was tried, it is empty.
      if (error.detail !== '') console.error(error.detail);
      return;
    }
    console.error(error);
  },
});
for await (const chunk of second.textStream) write(chunk);

// When the page or the component goes away, remove the listeners.
stopShowModel();
stopUpgrade();
stopProgress();
stopSlow();

// Print one chunk of text. A page appends the text to an element.
function write(text: string): void {
  process.stdout.write(text);
}
