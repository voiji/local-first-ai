# Cross-tab coordination: the locks-vs-channel split

When you need browser tabs to coordinate — to avoid duplicating work, share state, react to each other's progress — the question is which primitive to reach for. The web platform gives you two: `navigator.locks` and `BroadcastChannel`. Most cross-tab implementations conflate them, then write a lot of code working around the mismatch. The pattern that actually works is recognizing they solve different problems and using both.

## The split

**`navigator.locks` owns serialization: who does the work.**

```ts
await navigator.locks.request('download:model-x', async () => {
  // Only one tab is in here at a time. Auto-released on tab close.
  await downloadModel();
});
```

Locks give you mutual exclusion with automatic recovery. If the holding tab crashes or closes, the lock releases. No heartbeats, no stale-leader detection, no manual cleanup. The browser handles it.

**`BroadcastChannel` owns observation: everyone hears about it.**

```ts
const channel = new BroadcastChannel('progress:model-x');
channel.postMessage({ progress: 0.42 });
channel.onmessage = (e) => updateUI(e.data.progress);
```

Channels give you fanout. Every subscribed tab gets every message. No polling, no shared state, no cache invalidation.

These are different problems. Don't mix the primitives.

## Common mistakes

**Doing both with `BroadcastChannel`.** Tabs elect a leader by lottery, send heartbeats, detect stale leaders by timeout, recover when the leader's tab closes by re-electing. This works, badly. It reinvents what locks already give you, with bugs (heartbeat timing, race conditions during election, orphaned-leader edge cases) the platform already handles correctly.

**Doing both with `navigator.locks`.** Followers waiting on a held lock can't show "another tab is doing this" UI without a side channel — the lock gives them no observation, just a queue position they can't see. People work around this by acquiring a second lock just to signal status, which is the wrong primitive twice.

**Sharing state through one of them.** Tabs need to know "what's the current progress?" The lock holder broadcasts it on the channel; followers cache the most-recent message. New tabs that open mid-download never receive the early progress messages. The fix is having the lock holder also persist state in something durable (`sessionStorage`, `IndexedDB`); the channel announces changes, the durable store provides initial state. Three primitives, each doing their job.

## Concrete pattern

For "only one tab downloads this resource, all tabs see progress":

```ts
async function downloadWithCoordination(modelId: string) {
  const lockName = `download:${modelId}`;
  const channelName = `progress:${modelId}`;
  const channel = new BroadcastChannel(channelName);

  // Read any in-progress state that another tab may have published
  const known = sessionStorage.getItem(`progress:${modelId}`);
  if (known) updateUI(JSON.parse(known));

  // Subscribe to live updates regardless of who's downloading
  channel.onmessage = (e) => {
    sessionStorage.setItem(`progress:${modelId}`, JSON.stringify(e.data));
    updateUI(e.data);
  };

  // Try to be the one doing the work. If another tab holds the lock,
  // we wait here without doing duplicate work — but we still get progress
  // updates via the channel.
  await navigator.locks.request(lockName, async () => {
    for await (const progress of downloadStream(modelId)) {
      channel.postMessage(progress);
      sessionStorage.setItem(`progress:${modelId}`, JSON.stringify(progress));
    }
  });
}
```

Three concerns, three primitives, each doing what it's good at:

- `navigator.locks` — exactly one downloader.
- `BroadcastChannel` — live progress fanout.
- `sessionStorage` — initial state for tabs that arrive mid-flight.

## The generalization

Any cross-tab coordination has a *do* component (someone has to do the work) and an *observe* component (everyone wants to know). The mistake is trying to express both with one primitive. The discipline is naming which is which and reaching for the right tool for each.
