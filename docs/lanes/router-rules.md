# Lane: router-rules

Board rows ai-router-0j2, ai-router-5ov and ai-router-vn0.

## What changed

### ai-router-0j2: a failed finish without streaming

- A `doGenerate` result with the finish reason `error` or `interrupted` is a failed attempt. The router marks health, reports the attempt and tries the next candidate.
- The rule exists once: `isFailedFinish` and `failedFinishError` in `src/errors.ts`. `src/router.ts` and `src/streaming.ts` both use them.
- The attempt error is a `FailedFinishError`. It keeps the finish reason and the dropped result. A caller with a pinned model can read a partial answer from `RouterError.attempts`.
- If the caller's signal is aborted, the signal's reason propagates and no other candidate runs.

### ai-router-5ov: inline text file parts

- `countPromptTextChars` in `src/pipeline/capability.ts` counts system content, text parts and file parts whose data is inline text.
- `inferCapabilities` and `estimateRequestedTokens` both use it.
- File parts with bytes, a URL or a provider reference count as zero characters, as before.

### ai-router-vn0: the provider package

`package.json` declares `@ai-sdk/provider` `^4.0.0` as a regular dependency. The imports are types only. No file in the build output imports it at run time.

The reviewer preferred a peer dependency, because `ai` pins an exact version and a second copy can install. The lane kept the regular dependency: it resolves under every package manager with no step for the consumer, and a second copy of a types-only package changes nothing at run time.

## Verification

- `bun test tests/`: 894 pass, 0 fail.
- `bun run typecheck`, `bun run lint`, `bun run build`: pass.
- One adversarial review by `pr-review-toolkit:code-reviewer`: no defect found.

## Left undone

- The mutation baseline is stale for `src/router.ts`, `src/errors.ts`, `src/streaming.ts` and `src/pipeline/capability.ts`. The coordinator runs it once on the tree that also holds the mutation-scope lane.

## Board changes owed

- Close ai-router-0j2.
- Close ai-router-5ov.
- Close ai-router-vn0.
