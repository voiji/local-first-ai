/**
 * A browser application that imports `local-first-ai` and `local-first-ai/webllm` the
 * way README.md shows, with no cloud key. `scripts/check-bundlers.mjs` bundles
 * it with esbuild and with Vite in `bun run ci`. A person runs it in Google
 * Chrome with `scripts/measure/bundle-page.mjs`.
 *
 * The call is pinned to the smallest WebLLM row of the catalog, so the page
 * downloads 198 MB once and answers from the device.
 */
import { generateText } from 'ai';
import { createRouter, probeBrowser } from 'local-first-ai';
import { webllm } from 'local-first-ai/webllm';

const PIN = 'webllm/SmolLM2-360M-Instruct-q4f16_1-MLC';

function show(state: string, text: string): void {
  const out = document.getElementById('out');
  if (out) out.textContent = text;
  document.body.dataset.state = state;
  console.log(`[webllm-bundle] ${state}: ${text}`);
}

async function main(): Promise<void> {
  const local = [webllm];
  const availability = await probeBrowser({ local });
  const { model, control } = createRouter({ providers: { local }, pin: PIN }, { availability });
  show('router', `router built, pinned to ${PIN}`);
  let served = 'none';
  control.on('attempt', (e) => {
    console.log(`[webllm-bundle] attempt ${e.id} ok=${e.ok}`);
    if (e.ok) served = e.id;
  });
  const { text } = await generateText({ model, prompt: 'Say hello in five words.' });
  show('answered', `${served}: ${text}`);
}

main().catch((e: unknown) => {
  show('error', e instanceof Error ? (e.stack ?? e.message) : String(e));
});
