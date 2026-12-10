/**
 * Anti-pattern #4 — calling createRouter() for local engines without first
 * awaiting probeBrowser().
 *
 * createRouter() is SYNCHRONOUS. With no `availability` option it defaults to
 * NO_AVAILABILITY (no GPU, empty cache), so every webllm / transformers-js
 * candidate is `available: false` and the router silently behaves cloud-only.
 * A "local-first" app wired this way never goes local.
 *
 * probeBrowser() is the async step that reads real device + cache state. It is
 * server-safe (returns NO_AVAILABILITY off-browser), so you can call it
 * unconditionally.
 */
import { createRouter, probeBrowser } from 'local-first-ai';
import { promptApi } from 'local-first-ai/prompt-api';
import { transformersJs } from 'local-first-ai/transformers-js';
import { webllm } from 'local-first-ai/webllm';

const local = [webllm, transformersJs, promptApi];

// ❌ BAD — no snapshot. Local candidates are invisible; this is cloud-only
// behaviour wearing a local-first config.
function bad() {
  const { model, control } = createRouter({ providers: { local } });
  // control.candidates.get() shows every local entry as available:false,
  // regardless of the actual device.
  return { model, control };
}

// ✅ GOOD — probe first, hand the snapshot in.
async function good() {
  const availability = await probeBrowser({ local });
  const { model, control } = createRouter({ providers: { local } }, { availability });
  return { model, control };
}

// Only the correct path is exercised. `bad` is exported so the contrast is
// importable/inspectable but never run.
export { bad };
export default good;
