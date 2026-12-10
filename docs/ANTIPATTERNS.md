# Anti-patterns

Things that compile, look reasonable, and bite you anyway. Each entry is a real
failure mode — grounded in the library's contract (`docs/DESIGN.md`,
`docs/DEPLOYMENT.md`) or in mistakes real consumers have shipped. The fix is
never "the library should stop you"; most of these are deliberate non-features
(see *What local-first-ai will not do for you* in `docs/DEPLOYMENT.md`).

Runnable bad-vs-good pairs for the three subtlest ones live in
`examples/antipatterns/`.

---

## Keys & secrets

### 1. Putting a real provider key in the browser bundle

The library treats `'sk-ant-…'` and a session token as the same string. It will
dutifully send whatever you give it straight to the provider — from the user's
browser, visible in DevTools.

```ts
// ❌ ships your key to every visitor
'use client';
const { model } = createRouter({
  providers: { anthropic: process.env.NEXT_PUBLIC_ANTHROPIC_KEY },
});
```

```ts
// ✅ proxy cloud through your server; hand the client a short-lived token
// (Deployment Pattern C). The client config still has a `providers.anthropic`
// field — it holds the session token + a fetch that points at YOUR proxy.
const { model } = createRouter({
  providers: {
    anthropic: { apiKey: sessionToken, baseURL: '/api/anthropic-proxy' },
    local: [webllm], // from 'local-first-ai/webllm'
  },
});
```

There is no `NEXT_PUBLIC_*` that is safe here. If the key reaches client code,
it ships. See `docs/DEPLOYMENT.md` Patterns A/C.

### 2. Passing a fake/placeholder key to "force" a provider into the pool

The library rejects only *obvious* placeholders (`YOUR_API_KEY`,
`placeholder`). Anything else it believes. A truthy junk key doesn't get you a
cloud fallback — it gets you a candidate that looks available, ranks, gets
picked, then 401s at call time. Now your failover budget is burning on a
candidate that was never going to work, and `candidates` shows a false-positive
`available: true`.

```ts
// ❌ "browser-direct" is not a key; anthropic joins the pool and 401s on use
createRouter({ providers: { anthropic: 'browser-direct', local: [webllm] } });
```

```ts
// ✅ only add a provider when you actually have its credential
const key = localStorage.getItem('anthropic-api-key') ?? '';
createRouter(key ? { providers: { anthropic: key, local: [webllm] } }
             : { providers: { local: [webllm] } });
```

### 3. Logging or serializing the config

The library never redacts. `console.log(config)`, error-reporter breadcrumbs,
Sentry context — anything that stringifies the config stringifies the key.

```ts
// ❌ key now in your log aggregator
catch (e) { logger.error('router build failed', { config, e }); }
```

```ts
// ✅ log the shape, never the values
catch (e) { logger.error('router build failed', { providers: Object.keys(config.providers), e }); }
```

---

## Construction & lifecycle

### 4. Calling `createRouter()` for local engines without awaiting `probeBrowser({ local })`

`createRouter()` is **synchronous**. With no `availability` option it defaults to
`NO_AVAILABILITY` — no GPU, empty cache. Every local (webllm/transformers-js)
candidate is therefore `available: false`, so the router silently behaves
cloud-only and your "local-first" app never goes local. The probe is async and
*you* must run it first.

```ts
// ❌ local candidates are invisible — snapshot defaults to NO_AVAILABILITY
const local = [webllm, transformersJs, promptApi]; // from the local-first-ai/* engine subpaths
const { model, control } = createRouter({ providers: { local } });
```

```ts
// ✅ probe the same engines first, hand the snapshot in
const availability = await probeBrowser({ local });
const { model, control } = createRouter({ providers: { local } }, { availability });
```

`probeBrowser({ local })` is server-safe (returns `NO_AVAILABILITY` off-browser), so you
can call it unconditionally. A snapshot from `probeBrowser` that did not ask an
engine of `providers.local` makes `createRouter()` throw `InvalidProviderConfigError`. See `examples/antipatterns/01-missing-probe.ts`.

### 5. Treating construction as infallible / deferring error handling to first call

`createRouter()` validates eagerly and throws at the construction line —
`NoProvidersError`, `InvalidConfigError`, `InvalidProviderConfigError`, `MissingPinnedModelError`,
`EmptyCandidatePoolError`. This is a feature: you see the bug where you made it,
not as a mysterious first-call failure three screens away.

```ts
// ❌ wrong shape — cloud providers need a key string, not `true`.
// Throws InvalidProviderConfigError HERE, not at generateText().
createRouter({ providers: { anthropic: true } });

// ❌ privacy:'local' with no local provider → EmptyCandidatePoolError at construct
createRouter({ providers: { anthropic: key }, privacy: 'local' });
```

```ts
// ✅ handle (or let bubble) at the construction site
try {
  return createRouter(config, { availability });
} catch (e) {
  if (e instanceof EmptyCandidatePoolError) return showNoModelsUI();
  throw e;
}
```

Don't confuse these with `RouterError` — that's thrown at *call* time after
failover exhausts every candidate, and carries `.attempts`.

### 6. Serializing the router across the SSR boundary

`model` and `control` hold builder closures, live subscriptions, and provider
client instances. Not JSON. Construct fresh on each side; never pass them from a
server component / loader into client props.

```ts
// ❌ returns dead closures / throws
export const load = () => ({ router: createRouter(config) });
```

```ts
// ✅ pass plain config (no secrets!) or construct client-side in onMount/useEffect
```

### 7. Constructing a new router per render or per call

A router instance owns sticky selection, the probe/registry/selection caches,
and — the load-bearing one — **health state**. Rebuild it on every render and
you re-probe, re-rank, and forget every outage you just learned about, so the
next call rediscovers the 503 you already paid for.

```tsx
// ❌ new router (new health, new everything) every render
function Chat() {
  const { model } = createRouter(config, { availability });
  // ...
}
```

```ts
// ✅ build once, module scope or a ref/store; reuse the instance
const { model, control } = createRouter(config, { availability });
```

And if you need *several* specialized routers, don't construct them
independently — see #11.

---

## Reactive state & `Control`

### 8. Subscribing to signals and never unsubscribing

`subscribe()` returns an unsubscribe function. Drop it and you leak the listener
(and whatever it closes over) for the life of the page — worst on
components/stores that mount and unmount repeatedly.

```ts
// ❌ leak: return value discarded
control.current.subscribe(() => render());
```

```ts
// ✅ keep every unsubscribe, call them on teardown
const offs = [
  control.current.subscribe(() => render()),
  control.status.subscribe((s) => setLoading(s === 'preparing')),
];
onTeardown(() => offs.forEach((off) => off()));
```

See `examples/antipatterns/02-signal-leak.ts`.

### 9. Reading `control.current` once and caching it as stable

`current` is **not** fixed for the router's life. Progressive enhancement swaps
it when a background-prepared local model finishes (`'upgrade'` fires); failover
can move it too. Snapshot it once into UI state and you pin a stale model name
on screen forever.

```ts
// ❌ frozen at first read; never reflects the upgrade
const current = control.current.get();
banner.textContent = current.id;
```

```ts
// ✅ subscribe (initial value comes from get(), changes from subscribe())
banner.textContent = control.current.get().id;
control.current.subscribe((c) => (banner.textContent = c.id));
```

### 10. Expecting `subscribe()` to fire immediately with the current value

`Signal.subscribe` fires **only on change** — by design, to match React's
`useSyncExternalStore` contract. The value at subscription time is read
separately via `get()`. Seed your initial state from `get()`; don't expect the
subscribe callback to deliver it.

```ts
// ❌ `status` stays undefined until the FIRST change after this line
let status;
control.status.subscribe((s) => (status = s));
```

```tsx
// ✅ React: pass both — subscribe for changes, get for the snapshot
const status = useSyncExternalStore(control.status.subscribe, control.status.get);
```

For Svelte's fire-on-subscribe store ergonomics, use the shipped adapter —
imported from **`local-first-ai/svelte`** (the package subpath), not a separate
`@local-first-ai/svelte` package:

```svelte
<script>
  import { svelteStore } from 'local-first-ai/svelte';
  export let control;
  $: status = svelteStore(control.status);
</script>
```

### 11. Spinning up independent routers for chat / code / extraction

Independent instances don't share health. When a provider starts 503ing, each
router rediscovers the outage on its own next call — three specialized routers
means three user-visible failures for one outage. `control.with(overrides)`
forks a router that shares health (and probes, registry, selection caches) while
overriding config.

```ts
// ❌ three separate health states; each eats the same outage independently
const chat    = createRouter({ providers, costCeiling: 'standard' }, { availability });
const code    = createRouter({ providers, costCeiling: 'high' },     { availability });
const extract = createRouter({ providers, costPreference: 'free' },  { availability });
```

```ts
// ✅ one base, fork the variants — outage learned once, shared across all
const base = createRouter({ providers, costCeiling: 'standard' }, { availability });
const code    = base.control.with({ costCeiling: 'high' });
const extract = base.control.with({ costPreference: 'free' });
```

See `examples/antipatterns/03-with-health-sharing.ts`.

---

## Routing & overrides

### 12. Reaching for `pin` when you mean `quality`

`pin` is the **hard** override: it bypasses eligibility, policy, and ranking
entirely (it stays subject to health + failover). Use it to force one model —
tests, debugging, "I know exactly what I want." If what you actually want is
"nudge the ranking," `pin` is far too blunt: it ignores capability inference, so
a pinned model that can't do tools/vision/longContext for *this* call still gets
picked.

```ts
// ❌ pin to bias selection — now eligibility never runs; wrong-capability picks slip through
createRouter({ providers, pin: 'anthropic/claude-3-5-haiku' });
```

```ts
// ✅ soft, within-tier nudge that still respects eligibility + tiering
createRouter({ providers, quality: (entry, ctx) => myScores[entry.id] ?? null });
```

### 13. Expecting a `quality` override to resurrect an unavailable candidate

`quality` adjusts the *within-tier score* only. It runs at the ranking step,
after eligibility and policy have already filtered the pool. Returning `0.99`
for a model that's capability-ineligible, privacy-excluded, or unhealthy does
nothing — it was dropped before ranking. `quality` reorders survivors; it
doesn't readmit the dead.

```ts
// ❌ this model isn't in the ranked pool if it can't satisfy the call's caps
quality: (entry) => (entry.id === wanted ? 1 : null);
```

Use `control.candidates` to see what actually survived (`available` tells you
why an entry is out), and reach for `pin` if you truly must force an otherwise
ineligible model.

### 14. Treating `control.candidates` as an override knob

`candidates` is **observability**, not control. It reports the final decision
(`{ id, score, available }`) so you can build "why this model?" UIs and override
panes. Writing to it, or expecting mutations to change routing, does nothing —
routing inputs are the `Config` fields.

### 15. Ignoring `current.degraded`

`degraded: true` means the live model wasn't reached via the immediately-
servable path — it's mid-download (fallback serving) or a last-resort pick after
every gate failed. Treating `current` as always-good hides "we're on a worse
model right now" from the user. Surface it: show a "loading better model" state,
prompt for a cloud key, or call `control.warm()`.

```ts
// ✅ react to degraded state instead of assuming the happy path
control.current.subscribe((c) => {
  if (c.degraded) showFallbackBanner(c.id);
});
```

### 16. `modelIdOrThrow()` on untrusted / dynamic strings

Two constructors exist for the branded `ModelId`. `modelIdOrThrow()` is for
compile-time-known literals — it throws on bad input. For anything from a user,
URL, localStorage, or network, use `modelId()` which returns a
`Result<ModelId, …>` you can branch on.

```ts
// ❌ throws and crashes the boot path if storage holds a malformed id
const id = modelIdOrThrow(localStorage.getItem('preferred-model'));
```

```ts
// ✅ parse, don't assume
const parsed = modelId(localStorage.getItem('preferred-model') ?? '');
if (parsed.ok) usePin(parsed.value);
```

---

## Streaming & abort

### 17. Expecting failover *after* a stream has produced content

A stream commits to one model the instant it yields an output chunk (the first
non-empty text, reasoning or tool-input delta, a file, a reasoning file or a tool
call), or when it reaches a normal finish. Fail before that → transparent retry on the next candidate.
Fail *after* → the error propagates **unchanged**, no retry. This is deliberate:
mid-stream model swaps would splice two different models' outputs into one
"assistant message." Don't write recovery logic that assumes the router will
silently rescue a mid-stream failure.

```ts
// ❌ assumes any stream error is retried by the router
const { textStream } = streamText({ model, prompt });
for await (const chunk of textStream) { /* a mid-stream throw here is FINAL */ }
```

Handle post-commit stream errors yourself (e.g. restart the message).

### 18. Treating an abort as a candidate failure

Aborting via `AbortSignal` does **not** mark the candidate unhealthy — the
consumer asked to stop; that's not the model failing. Don't expect an aborted
call to trigger failover or sour health, and don't abort-then-immediately-retry
expecting the router to have routed away from that candidate.

---

## Local engines & browser reality

### 19. Shipping (or expecting) local engines on the server / edge

Local adapters are browser-only and loaded via dynamic `import()` so they don't
crash SSR. On Node / Vercel Edge / Cloudflare Workers `probeBrowser({ local })` correctly
returns `NO_AVAILABILITY` and cloud routing works — but don't try to *force*
local there. A server bundle reaches an engine package only if it imports an
engine subpath. If it does, don't fight your bundler pre-bundling the WASM into
a server build. Mark them external instead.

```js
// ✅ next.config.js — keep browser engines out of the server bundle
module.exports = {
  serverExternalPackages: ['@browser-ai/web-llm', '@mlc-ai/web-llm', '@browser-ai/transformers-js'],
};
```

### 20. Trusting the transformers-js support probe on Safari / Firefox

`doesBrowserSupportTransformersJS()` returns `true` on Safari (WebGPU/WASM
present) and Firefox, but both reliably crash loading 1B+ models from the
bundled catalog — Safari OOMs partway through (`RangeError: Out of memory`,
thrown async with no graceful recovery), Firefox hits the `Response` 2 GB
ArrayBuffer cap (Mozilla bug 1467809) during `cache.put()`. The crash escapes
the request flow and can leave the engine half-initialized. If you enable
transformers-js, gate generation off on those browsers explicitly.

```ts
// ✅ honor the probe, then veto the browsers that lie
const transformersOk = (snapshot.transformersJs ?? false) && !isSafari() && !isFirefox();
```

### 21. Building a transformers-js cache probe against the base model id

The bundled `isCached` checks the *base* model id (e.g.
`meta-llama/Llama-3.2-1B-Instruct`), but transformers.js fetches from the
*catalog* repo (e.g. `onnx-community/Llama-3.2-1B-Instruct-ONNX`). If you layer
your own cache probe, match against the catalog/fetch URL, not the base id, or
every check misses.

---

## See also

- `docs/DESIGN.md` — the locked contract these all derive from.
- `docs/DEPLOYMENT.md` — the four key-handling patterns and the explicit
  *will-not-do* list.
- `examples/antipatterns/` — runnable bad-vs-good for #4, #8/#9, and #11.
