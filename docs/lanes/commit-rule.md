# Lane: commit-rule

Board rows ai-router-7kk and ai-router-9ok.

## What changed

### ai-router-7kk: the streaming commit rule

The owner decided two rules on 2026-12-04.

1. A stream commits at the first output chunk, as `ai@7` defines it: a non-empty `text-delta`, `reasoning-delta` or `tool-input-delta`, a `file`, a `reasoning-file` or a `tool-call`. `isCommitPart` in `src/streaming.ts` states the rule. A test pins it against `isOutputChunk` from `ai/internal`.
2. A `finish` part that arrives before any output chunk decides the candidate. A normal finish commits the stream and the router delivers every held part. A finish with the reason `error` or `interrupted` is a failed attempt.

Lane decisions that the owner did not state:

- `interrupted` fails over, the same as `error`. The provider specification says the output can be incomplete, and nothing reached the caller.
- If the caller's signal is aborted when a `finish` part arrives, the abort wins. This keeps the abort rule the same on every path.
- The router now cancels the provider stream when it gives up on a candidate after an `error` part or a failed finish.

### ai-router-9ok: the unit suite needs no network

- `tests/helpers/offline-provider.ts` gives a provider configuration whose `fetch` rejects at once.
- `tests/helpers/no-network.ts` is a preload (`bunfig.toml`). It replaces `globalThis.fetch`, records each request, and fails the test that made it.
- Before the change, the guard turned 19 tests red. Each one named `https://api.anthropic.com/v1/messages`: 17 in `tests/progressive.test.ts`, 1 in `tests/index.test.ts`, 1 in `tests/control.test.ts`.
- After the change, `bun test tests/` passes 864 of 864 with no proxy variables set.

The guard does not cover `Bun.fetch`, `node:http`, `node:https`, `WebSocket` or raw sockets. Nothing in `src/` uses them.

## Review

One adversarial review by `pr-review-toolkit:code-reviewer` on the full working tree. It found no blocking defect. Fixed from it: abort wins over a finish, the `error` part path cancels the provider stream, one circular test.

## Board changes owed

- Close ai-router-7kk. The owner made the decision and the code follows it.
- Close ai-router-9ok. Its condition `gone:tests/progressive.test.ts|anthropic: 'sk-test'` is satisfied.
- New row. What: `doGenerate` (`src/router.ts`) returns a result whose `finishReason.unified` is `error` or `interrupted` as a success, with no failover and no health mark, but `doStream` now fails over on the same finish before any output. Default: the two paths stay different. Cost: low to medium. One provider failure fails over on one path and comes back as an empty success on the other. Condition: human.
