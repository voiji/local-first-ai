# Deployment patterns

smart-llm is environment-agnostic. It accepts API keys as plain strings and uses them as bearer tokens against whatever `baseURL` resolves to. It does **not** detect or enforce where it's running, whether keys are real, or whether they should be exposed. That responsibility belongs to the consumer's architecture.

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
const r = smartRouter({
  providers: { anthropic: process.env.NEXT_PUBLIC_ANTHROPIC_KEY },
});
```

`NEXT_PUBLIC_*` (or any client-bundled env var) ends up in the JavaScript shipped to the browser. The "smart" in smart-llm doesn't prevent this — the library treats `'sk-ant-abc'` and a session token from your auth system as the same string. It will dutifully send your real key to Anthropic from the user's browser. Real key → DevTools → public.

## Pattern A — server-only proxy

The default. smart-llm runs entirely server-side; the client speaks to your own HTTP endpoint.

### Server (Next.js App Router example)

```ts
// app/api/chat/route.ts
import { smartRouter } from 'smart-llm';
import { streamText } from 'ai';

export async function POST(req: Request) {
  const { messages } = await req.json();
  const { model } = smartRouter({
    providers: {
      anthropic: process.env.ANTHROPIC_API_KEY,
      openai: process.env.OPENAI_API_KEY,
    },
  });
  const result = await streamText({ model, messages });
  return result.toTextStreamResponse();
}
```

### Client

```ts
const res = await fetch('/api/chat', {
  method: 'POST',
  body: JSON.stringify({ messages }),
});
// stream the response into the UI
```

**No smart-llm import on the client.** Keys never leave the server. The client only knows your endpoint URL.

**Trade-off**: no client-side fallback. If the server is unreachable, the user has no model. This is the standard BFF / "API route" pattern; the SDK exposes nothing browser-side.

## Pattern B — client-local-only

When you want a privacy-preserving or offline-capable app. No cloud, no keys, no network calls for inference.

```ts
'use client';
import { useEffect, useState } from 'react';
import { smartRouter, probeBrowser, type AvailabilitySnapshot } from 'smart-llm';

export function useSmartLLM() {
  const [availability, setAvailability] = useState<AvailabilitySnapshot | null>(null);
  useEffect(() => {
    probeBrowser().then(setAvailability);
  }, []);

  if (!availability) return null;

  return smartRouter(
    { providers: { local: true } },
    { availability },
  );
}
```

**Eligibility consequences**: with no cloud configured, the candidate pool is webllm + prompt-api + transformers-js (subject to device capability gates). A request for `tools: true` will hit eligibility — prompt-api and most webllm entries don't declare tools. Be aware of what your call shapes demand.

**No keys** anywhere on either side.

## Pattern C — client with server-proxied cloud

You want client-side smart-llm for routing flexibility (local engines, per-call `with()` overrides, the `control` signals for UI) but cloud providers must be reachable too — without exposing keys.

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

### Client: hand smart-llm the session token, not the real key

```ts
const r = smartRouter({
  providers: {
    anthropic: {
      apiKey: getSessionToken(),  // your auth system's token, not the API key
      baseURL: '/api/anthropic-proxy',
    },
  },
});
```

smart-llm sends `Authorization: Bearer <session-token>` (or `x-api-key`, per Anthropic quirk) to `/api/anthropic-proxy`. Your server validates and forwards with the real key.

**Critical**: your proxy must speak the provider's wire format faithfully. For streaming, that means SSE pass-through. For Anthropic specifically, the `x-api-key` header replaces the session token — smart-llm uses `x-api-key` for Anthropic per its adapter, not `Authorization`. Check the adapter file (`src/adapters/anthropic.ts` etc.) for the per-provider header used.

**Why not just forward all `Authorization` headers?** Because the same `apiKey` field is sent for every provider's auth header — Google uses `x-goog-api-key`, Anthropic uses `x-api-key`, others use `Authorization: Bearer`. Your proxy needs to know which it's proxying.

## Pattern D — hybrid

You want local engines client-side for fast/private inference, but cloud fallback when local can't serve (e.g. needs tools, or device can't load the model). The simplest version: two smart-llm instances, one per environment.

### Server: cloud-only

```ts
// app/api/chat-fallback/route.ts (Pattern A)
```

### Client: local-only + manual fallback

```ts
'use client';
const r = smartRouter({ providers: { local: true } }, { availability });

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

This is **two separate routing pipelines** stitched together at the app layer. You lose smart-llm's built-in failover across the boundary, but you keep:

- Full smart-llm machinery client-side (eligibility, tier ranking, prep state machine, cross-tab cache coordination).
- Cloud capability server-side (real keys, no leak).

### Variant: client-routing with proxied cloud

If you want smart-llm to handle the local→cloud failover itself, combine pattern B with pattern C — configure the client with both `local: true` and cloud-via-proxy. smart-llm's failover will reach cloud entries on local exhaustion automatically.

```ts
const r = smartRouter({
  providers: {
    local: true,
    anthropic: { apiKey: sessionToken, baseURL: '/api/anthropic-proxy' },
  },
});
// smart-llm's own ranking + failover handles the rest.
```

The trade-off vs. the two-instance variant: every cloud call adds your proxy hop. Latency. Worth it if you want to keep all routing inside one library.

## SSR-specific concerns

### `probeBrowser()` is server-safe

It checks `typeof navigator` first and returns `NO_AVAILABILITY` when run in Node / Edge / SSR contexts. You can call it unconditionally; no errors, no leaks. It just produces an empty snapshot.

### Don't serialize the router

`smartRouter()` returns model + control objects holding builder closures, signal subscriptions, and provider client instances. Not JSON-serializable. Don't attempt to pass them across the wire from server to client. Construct fresh on each side.

### Hydration mismatch

If your server renders "current model: claude-sonnet" and the client hydrates from a router constructed without cloud keys, `control.current.get()` will differ. Either:

- Render router-derived state client-only (post-hydration `useEffect`).
- Configure both sides to land on the same `current` (e.g. with `pin`).
- Don't render the model name pre-hydration.

### Dynamic imports vs. SSR bundlers

smart-llm's local adapters (`@browser-ai/web-llm`, `@browser-ai/core`, `@browser-ai/transformers-js`) are loaded via dynamic `import()` so they don't crash on the server. If your bundler aggressively pre-bundles dynamic imports (some Webpack configs do), you may need to mark them external in your server build:

```js
// next.config.js
module.exports = {
  serverExternalPackages: ['@browser-ai/web-llm', '@mlc-ai/web-llm', '@browser-ai/transformers-js'],
};
```

### Edge runtime

Vercel Edge / Cloudflare Workers don't expose `navigator` either. smart-llm's `probeBrowser()` returns `NO_AVAILABILITY` (correct). Cloud routing works. Local engines don't (and shouldn't — they'd ship MB of WASM into your edge bundle).

## When to use which pattern

| Question | Answer |
|---|---|
| Just need cloud routing, simple app? | **A** |
| Privacy / offline / "no servers" demo? | **B** |
| Cloud routing client-side without leaking? | **C** |
| Local-first with cloud safety net? | **D** |
| Demo-only or research? | Whichever ships fastest |

If you start with A and add B/C/D later, the migration is purely additive — your existing server endpoint keeps working unchanged. Going the other way (started client-only, want to add server fallback) is also additive — add an endpoint, wrap the call.

## What smart-llm will not do for you

- **Detect environment.** No `if (typeof window === 'undefined') refuseCloudProviders()` checks. Pattern C wants the field; pattern A wants it too.
- **Validate that an apiKey is "real."** We reject obvious placeholders (`YOUR_API_KEY`, `placeholder`) at construction; that's it. Anything else is your token, your responsibility.
- **Bundle a proxy.** Writing the `/api/anthropic-proxy` route is your job; it's per-framework and per-provider.
- **Hide configuration from telemetry.** If you `console.log(config)` or stringify it for error reports, you log keys. The library doesn't redact.

These omissions are intentional: any enforcement would break at least one of the four patterns above.
