/**
 * Quickstart: one model that streams text, from the cloud first and from
 * the device later.
 *
 * Run it with Bun: `ANTHROPIC_API_KEY=... bun run examples/quickstart.ts`.
 * Under Bun or Node there is no browser, so the cloud answers every call.
 * The local path needs a browser page with WebGPU.
 *
 * In a browser, do not ship a real provider key. Pass a session token and
 * a `baseURL` of your own server. See pattern C in docs/DEPLOYMENT.md and
 * examples/client-proxy.ts.
 */
import { streamText } from 'ai';
import { aiRouter, type ControlCurrent, probeBrowser, RouterError } from 'ai-router';
import { env } from './env';

// ---------------------------------------------------------------------------
// Part 1. The core: make the router, call `streamText`, print the stream.
// ---------------------------------------------------------------------------

// `probeBrowser()` reads the device: WebGPU, memory, and the models in the
// browser cache. Without `availability`, the router uses no local model.
const { model, control } = aiRouter(
  { providers: { anthropic: env.ANTHROPIC_API_KEY, local: true } },
  { availability: await probeBrowser() },
);
const result = streamText({ model, prompt: 'Explain in two sentences what a router does.' });
for await (const chunk of result.textStream) write(chunk);

// What happens in a browser, in order:
//
// 1. The first call. No local model is in the cache, so the cloud model
//    answers at once.
// 2. The first answer ends. The router then starts to download one local
//    model in the background: the best one that fits the device and that
//    passes the quality floor (`minLocalQuality`). `control.status` reads
//    'preparing' during the download.
// 3. The download ends. The 'upgrade' event fires, and `control.current`
//    names the local model. Later calls get their answer from the device.
//    A stream that is in progress stays on the model that started it.
// 4. The next visit to the page. `probeBrowser()` finds the model in the
//    cache, and the first call gets its answer from the device.
//
// If the device fits no local model that passes the floor, nothing is
// downloaded and the cloud answers every call. No event reports that case.
// A device without WebGPU downloads nothing in the background.

// ---------------------------------------------------------------------------
// Part 2. What a real application adds.
// ---------------------------------------------------------------------------

// Show which model serves. A signal does not call its listener at
// subscription, so read the first value with `get()`.
//
// If a local model below the quality floor serves, `belowFloor` is true.
// That happens only with no cloud provider, with `privacy: 'local'`, or
// with a pin. In this configuration it stays false.
const showModel = (current: ControlCurrent): void => {
  const where = current.local ? 'on this device' : 'in the cloud';
  const warning = current.belowFloor ? ' (a small model: answers can be poor)' : '';
  console.log(`[model] ${current.id} runs ${where}${warning}`);
};
showModel(control.current.get());
const stopShowModel = control.current.subscribe(showModel);

// The moment the local model takes over.
const stopUpgrade = control.on('upgrade', ({ from, to }) => console.log(`[upgrade] ${from} -> ${to}`));

// A download has 60 seconds by default. If it takes longer, the router
// stops waiting and stays on the cloud for this page, and no event fires.
// To give a download more time, pass `prep: { budgetMs: 600_000 }` in the
// options of `aiRouter()`.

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

// Print one chunk of text. A page appends the text to an element.
function write(text: string): void {
  process.stdout.write(text);
}
