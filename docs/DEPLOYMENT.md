# Deployment patterns

local-first-ai is environment-agnostic. It accepts API keys as plain strings and uses them as bearer tokens against whatever `baseURL` resolves to. It does **not** detect or enforce where it's running, whether keys are real, or whether they should be exposed. That responsibility belongs to the consumer's architecture.

This document walks through the four real deployment patterns and the SSR-specific edge cases that come up.

## TL;DR

| Pattern | Where keys live | Local engines |
|---|---|---|
| [A. Server-only proxy](#pattern-a--server-only-proxy) | Server only | None |
| [B. Client-local-only](#pattern-b--client-local-only) | No keys | webllm / prompt-api / transformers-js |
| [C. Client with server-proxied cloud](#pattern-c--client-with-server-proxied-cloud) | Server only (client has tokens) | Optional |
| [D. Hybrid](#pattern-d--hybrid) | Server only (client has none) | Yes (client) |

If you're not sure, default to **A**. Add **B** when you want local privacy / offline. Add **C** or **D** when you want both.

## What you must not do

```ts
'use client';
const r = createRouter({
  providers: { anthropic: process.env.NEXT_PUBLIC_ANTHROPIC_KEY },
});
```

`NEXT_PUBLIC_*` (or any client-bundled env var) ends up in the JavaScript shipped to the browser. The "smart" in local-first-ai doesn't prevent this — the library treats `'sk-ant-abc'` and a session token from your auth system as the same string. It will dutifully send your real key to Anthropic from the user's browser. Real key → DevTools → public.

An application where each user types in their own key (bring your own key) sends the key from the browser on purpose. Anthropic refuses such a request on CORS unless it carries the header `anthropic-dangerous-direct-browser-access: true`. Pass the header with the key: `providers: { anthropic: { apiKey, headers: { 'anthropic-dangerous-direct-browser-access': 'true' } } }`. Without it, every call fails with a CORS error, and the router reports the cloud model as degraded. Seen on 2026-12-11 in a real Chrome run.

## Pattern A — server-only proxy

The default. local-first-ai runs entirely server-side; the client speaks to your own HTTP endpoint.

### Server (Next.js App Router example)

```ts
// app/api/chat/route.ts
import { createRouter } from 'local-first-ai';
import { streamText } from 'ai';

const { ANTHROPIC_API_KEY, OPENAI_API_KEY } = process.env;

export async function POST(req: Request) {
  const { messages } = await req.json();
  const { model } = createRouter({
    providers: {
      ...(ANTHROPIC_API_KEY !== undefined && { anthropic: ANTHROPIC_API_KEY }),
      ...(OPENAI_API_KEY !== undefined && { openai: OPENAI_API_KEY }),
    },
  });
  const result = streamText({ model, messages });
  return result.toTextStreamResponse();
}
```

A provider key with the value `undefined` throws `InvalidProviderConfigError`. So `anthropic: process.env.ANTHROPIC_API_KEY` throws when the variable is not set. The example above writes a key only when its variable is set. If no variable is set, the router throws `NoProvidersError`.

### Client

```ts
const res = await fetch('/api/chat', {
  method: 'POST',
  body: JSON.stringify({ messages }),
});
// stream the response into the UI
```

**No local-first-ai import on the client.** Keys never leave the server. The client only knows your endpoint URL.

**Trade-off**: no client-side fallback. If the server is unreachable, the user has no model. This is the standard BFF / "API route" pattern; the SDK exposes nothing browser-side.

## Pattern B — client-local-only

When you want a privacy-preserving or offline-capable app. No cloud, no keys, no network calls for inference.

```ts
'use client';
import { useEffect, useState } from 'react';
import { createRouter, probeBrowser, type AvailabilitySnapshot } from 'local-first-ai';
import { promptApi } from 'local-first-ai/prompt-api';
import { transformersJs } from 'local-first-ai/transformers-js';
import { webllm } from 'local-first-ai/webllm';

const local = [webllm, transformersJs, promptApi];

export function useSmartLLM() {
  const [availability, setAvailability] = useState<AvailabilitySnapshot | null>(null);
  useEffect(() => {
    probeBrowser({ local }).then(setAvailability);
  }, []);

  if (!availability) return null;

  return createRouter(
    { providers: { local } },
    { availability },
  );
}
```

**Eligibility consequences**: with no cloud configured, the candidate pool is webllm + prompt-api + transformers-js (subject to device capability gates). A request for `tools: true` will hit eligibility — prompt-api and most webllm entries don't declare tools. Be aware of what your call shapes demand.

**No keys** anywhere on either side.

With no cloud provider, the quality floor (`minLocalQuality`) does not apply. The best local model that fits the device serves, even a very small one. `control.current` then reports `belowFloor: true`. Use that flag to warn the user that answers can be poor.

## What a page with local engines needs

A local engine downloads files from other hosts at run time. The content security policy of the page and the network of the user must allow them.

- transformers.js fetches its ONNX runtime from the jsDelivr CDN (`cdn.jsdelivr.net`) at the first load of a model. The files are one script and one WASM file. The WASM file is about 23.6 MB uncompressed. Safari gets another build of about 12.9 MB. These are the sizes of the files of `onnxruntime-web` in `node_modules`, at the version that `@huggingface/transformers` 4.2.0 pins. The CDN can send the file compressed: brotli at quality 11 brings the larger file to about 3.3 MB. The router does not ship these files.
- transformers.js fetches the model files from `huggingface.co`.

If the page has a strict content security policy, or has no access to `cdn.jsdelivr.net`, it cannot use the transformers.js engine. The first load fails. The router then turns that engine off until the page reloads. With a cloud provider configured, the cloud answers that call. To avoid the failed load on such a page, do not pass the engine: `local: [webllm, promptApi]`, and no import of `local-first-ai/transformers-js`.

Three more facts for a page with local engines:

- Pass `availability: await probeBrowser({ local })`, with the same list of engines as `providers.local`. Without it, the router uses no local model.
- The defaults of today with a cloud provider: Chrome or Edge with WebGPU downloads a local model in the background on a device that reports 16 GB or more. A device that reports 8 GB, a browser that reports no memory, and Safari download none. Where Google Chrome has its built-in model ready, that model answers and nothing downloads. The README gives the model for each case, under "What happens today".
- A download takes disk beside the model. In Chrome 158, near the end of the load of the 4B model (2277 MB), the profile held 4.8 GB. The quota of the origin was 10 GB at the start.
- A background download has no time limit. A large model on a slow connection takes minutes, and the cloud answers in that time. Show `control.progress` to the user. If the download still runs after 60 seconds, the `prep-slow` event fires once. `prep: { budgetMs }` sets another time for that event.
- With a Worker from `localWorkers`, an engine serves one model per page. A page cannot change from a small model to a larger one of the same engine without a reload.

## Pattern C — client with server-proxied cloud

You want client-side local-first-ai for routing flexibility (local engines, per-call `with()` overrides, the `control` signals for UI) but cloud providers must be reachable too — without exposing keys.

The trick is `baseURL` + a session token.

### Server: validate session, swap real key

```ts
// app/api/anthropic-proxy/route.ts
export async function POST(req: Request) {
  const sessionToken = req.headers.get('authorization')?.slice(7);
  if (!isValidSession(sessionToken)) return new Response('Unauthorized', { status: 401 });

  const upstream = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': process.env.ANTHROPIC_API_KEY!,
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
    },
    body: req.body,
    // @ts-expect-error — Node fetch / undici duplex required for streaming bodies
    duplex: 'half',
  });
  return new Response(upstream.body, { status: upstream.status, headers: upstream.headers });
}
```

### Client: hand local-first-ai the session token, not the real key

```ts
const r = createRouter({
  providers: {
    anthropic: {
      apiKey: getSessionToken(),  // your auth system's token, not the API key
      baseURL: '/api/anthropic-proxy',
    },
  },
});
```

local-first-ai sends `Authorization: Bearer <session-token>` (or `x-api-key`, per Anthropic quirk) to `/api/anthropic-proxy`. Your server validates and forwards with the real key.

**Critical**: your proxy must speak the provider's wire format faithfully. For streaming, that means SSE pass-through. For Anthropic specifically, the `x-api-key` header replaces the session token — local-first-ai uses `x-api-key` for Anthropic per its adapter, not `Authorization`. Check the adapter file (`src/adapters/anthropic.ts` etc.) for the per-provider header used.

**Why not just forward all `Authorization` headers?** Because the same `apiKey` field is sent for every provider's auth header — Google uses `x-goog-api-key`, Anthropic uses `x-api-key`, others use `Authorization: Bearer`. Your proxy needs to know which it's proxying.

## Pattern D — hybrid

You want local engines client-side for fast/private inference, but cloud fallback when local can't serve (e.g. needs tools, or device can't load the model). The simplest version: two local-first-ai instances, one per environment.

### Server: cloud-only

```ts
// app/api/chat-fallback/route.ts (Pattern A)
```

### Client: local-only + manual fallback

```ts
'use client';
const r = createRouter({ providers: { local } }, { availability });

async function generate(messages) {
  try {
    return await r.model.doGenerate({ prompt: messages });
  } catch (err) {
    // Local exhausted (RouterError 'all-exhausted' / 'no-eligible-candidates').
    // Fall back to the server proxy.
    return await fetch('/api/chat-fallback', { method: 'POST', body: JSON.stringify({ messages }) });
  }
}
```

This is **two separate routing pipelines** stitched together at the app layer. You lose local-first-ai's built-in failover across the boundary, but you keep:

- Full local-first-ai machinery client-side (eligibility, tier ranking, prep state machine, cross-tab cache coordination).
- Cloud capability server-side (real keys, no leak).

### Variant: client-routing with proxied cloud

If you want one router for the cloud and for local models, combine pattern B with pattern C. Configure the client with the local engines (`local`) and with a cloud provider that goes through your proxy. `examples/quickstart.ts` is not this setup. For a local trial, it passes a provider key from the environment and no `baseURL`. `examples/client-proxy.ts` shows the configuration of the proxy.

```ts
const r = createRouter(
  {
    providers: {
      anthropic: { apiKey: sessionToken, baseURL: '/api/anthropic-proxy' },
      local,
    },
  },
  { availability: await probeBrowser({ local }) },
);
```

The cloud answers the first call through the proxy. With a cloud provider configured, the quality floor applies: a local model below `minLocalQuality` does not serve and is not downloaded.

In Google Chrome with its built-in model (Gemini Nano) on the device, the router warms that model up when it is made. The proxy answers until the warm-up ends, and then the built-in model answers the calls it can take. With `prep: 'off'` there is no warm-up: the first call goes to the built-in model and waits for its first session. In four runs in headless Chrome 158 on one machine, the warm-up ended 24 to 33 s after the router was made (`docs/lanes/nano-warm.md`).

With the default floor of 0.5 and the catalogs of today, a device that reports less than 16 GB has no download target. No local model passes the floor and also fits the memory budget of its page, so the proxy answers every call there. On a device that reports 16 GB or more, a WebLLM model downloads in the background, and later answers come from the device. If you lower the floor, a small local model downloads on smaller devices too. `minLocalQuality: 0` turns the floor off. The cost: the answers of a small model can be poor. The README says what happens today.

The floor reads policy and not health. If the proxy is down, a local model below the floor still does not serve, and the call fails.

The trade-off vs. the two-instance variant: every cloud call adds your proxy hop. Latency. Worth it if you want to keep all routing inside one library.

## SSR-specific concerns

### `probeBrowser({ local })` is server-safe

It checks `typeof navigator` first and returns `NO_AVAILABILITY`, with the engines of `local` in `probedEngines`, when run in Node / Edge / SSR contexts. You can call it unconditionally; no errors, no leaks. It just produces an empty snapshot.

### Don't serialize the router

`createRouter()` returns model + control objects holding builder closures, signal subscriptions, and provider client instances. Not JSON-serializable. Don't attempt to pass them across the wire from server to client. Construct fresh on each side.

### Hydration mismatch

If your server renders "current model: claude-sonnet" and the client hydrates from a router constructed without cloud keys, `control.current.get()` will differ. Either:

- Render router-derived state client-only (post-hydration `useEffect`).
- Configure both sides to land on the same `current` (e.g. with `pin`).
- Don't render the model name pre-hydration.

### Provider packages and SSR bundlers

`npm install local-first-ai ai` is enough for the cloud. The five `@ai-sdk/*` cloud packages are dependencies of `local-first-ai`. The packages of the local engines are optional: `@browser-ai/core`, `@browser-ai/web-llm`, `@browser-ai/transformers-js`, `@mlc-ai/web-llm` and `@huggingface/transformers`. The router imports one at the first moment that it needs the engine, and never on a server. If the package is absent, the first call on that engine fails with `LocalEnginePackageError`. The README has the install commands.

The core entries of `local-first-ai` import no engine package. A server bundle reaches an engine package only if it imports an engine subpath (`local-first-ai/webllm`, `local-first-ai/transformers-js` or `local-first-ai/prompt-api`). The local engines start only in a browser. If a server build imports a subpath and has trouble with the browser packages, mark them external:

```js
// next.config.js
module.exports = {
  serverExternalPackages: ['@browser-ai/web-llm', '@mlc-ai/web-llm', '@browser-ai/transformers-js'],
};
```

### Edge runtime

Vercel Edge / Cloudflare Workers don't expose `navigator` either. local-first-ai's `probeBrowser({ local })` returns `NO_AVAILABILITY` (correct). Cloud routing works. Local engines don't (and shouldn't — they'd ship MB of WASM into your edge bundle).

## When to use which pattern

| Question | Answer |
|---|---|
| Just need cloud routing, simple app? | **A** |
| Privacy / offline / "no servers" demo? | **B** |
| Cloud routing client-side without leaking? | **C** |
| Local-first with cloud safety net? | **D** |
| Demo-only or research? | Whichever ships fastest |

If you start with A and add B/C/D later, the migration is purely additive — your existing server endpoint keeps working unchanged. Going the other way (started client-only, want to add server fallback) is also additive — add an endpoint, wrap the call.

## Check the main case in a real browser

`scripts/handover/run.ts` runs the main case in Google Chrome with a real cloud provider and a real model download. The cloud answers call 1, a local model downloads in the background, and call 2 is answered on the device. The unit tests and the browser sweep use fakes for the cloud and the engines, so they do not show this. `docs/lanes/handover.md` holds the runs of 2026-12-10.

The script uses pattern C. Its own server serves the page and a proxy route. The server reads the provider key from an env file at run time and puts it into the upstream request. The page holds a session token only. The script never prints the key.

The script is not part of `bun run ci` or of the sweep. It skips and exits 0 unless `HANDOVER_E2E=1` is set and the env file holds the key. The case `probe` reads no key: with `HANDOVER_E2E=1` it starts Chrome without an env file. The case `cloud-first` makes one cloud call and downloads about 2.3 GB. The case `small-device` makes two cloud calls and downloads nothing.

To run the case `cloud-first`:

1. Install Google Chrome. The script launches it with the Playwright channel `chrome`.
2. Make sure that the env file holds `GROQ_API_KEY`. `HANDOVER_PROVIDER` selects `cerebras` or `openrouter` instead.
3. Pick a directory that does not exist yet. The script makes a new Chrome profile there, so no model is in the cache at the start.
4. Run the script under the e2e lease, with a watchdog longer than the download:

```sh
HANDOVER_E2E=1 E2E_PORT=<port> HANDOVER_PROFILE=<new dir> HANDOVER_ENV_FILE=<path of .env> \
  E2E_LEASE_WATCHDOG_S=3600 bash scripts/e2e-lease.sh with handover -- bun scripts/handover/run.ts cloud-first
```

The script prints a JSON report and one `PASS` or `FAIL` line for each expectation. If one expectation fails, it exits 1. Other cases are `probe`, `nano`, `nano-quality` and `small-device`. The header of `scripts/handover/run.ts` describes each case and switch. The `nano` cases need a profile that holds Gemini Nano: pass it as `HANDOVER_PROFILE_FROM`, and the script makes an APFS clone of it.

Delete the profile directory after the run. It holds the downloaded model.

## What local-first-ai will not do for you

- **Detect environment.** No `if (typeof window === 'undefined') refuseCloudProviders()` checks. Pattern C wants the field; pattern A wants it too.
- **Validate that an apiKey is "real."** We reject obvious placeholders (`YOUR_API_KEY`, `placeholder`) at construction; that's it. Anything else is your token, your responsibility.
- **Bundle a proxy.** Writing the `/api/anthropic-proxy` route is your job; it's per-framework and per-provider.
- **Hide configuration from telemetry.** If you `console.log(config)` or stringify it for error reports, you log keys. The library doesn't redact.

These omissions are intentional: any enforcement would break at least one of the four patterns above.
