# Lane gpu-limits (bd ai-router-zz7)

## What changed

- `src/dom-glue/index.ts`: `MinimalGPUAdapter.limits` gains three optional limits.
- `src/probes/device.ts`: `WEBLLM_GPU_REQUIREMENTS` states the three required numbers in one place, with the web-llm version they come from. `probeDevice` reads each limit alone, so a throwing or absent limit is unknown and blocks nothing. `DeviceCapabilities.webllmGpuBlocked` carries the first limit that is below its requirement, with `required` and `actual`.
- `src/adapters/webllm.ts`: `canLoad` returns false when `webllmGpuBlocked` is set. This is the seam that already gates `hasGPU` and `gpuMaxBuffer`. Selection, `control` and `pickPrepTargets` all read it, so no download starts.
- `src/errors.ts`: `RouterError` takes a fourth optional argument `gpuBlock`. The message gains a suffix only when it is set. No existing message changed.
- `src/router.ts`: `routerFailure` passes `gpuBlock` when the snapshot is blocked and the registry holds a WebLLM entry.
- `tests/webllm-gpu-limits.test.ts`: 16 new tests.
- `README.md` known limits and `CHANGELOG.md`: one entry each.

## Seam surprises

- Eligibility (`filterEligible`) has no device input, so it carries no reasons for device limits. The device gate lives in `canLoad`. The error pattern is the `heldBack` argument of `RouterError`, and `gpuBlock` follows it.
- `pickPrepTargets` repeats the `canLoad` rule, so no change was needed there.
- A blocked adapter leaves zero candidates, so the error is `no-eligible-candidates (0 attempts)` and not `all-exhausted`.

## Assumptions

- The error names the limit whenever the snapshot is blocked and the registry holds a WebLLM model, also after a cloud failure. It is true in both cases.
- `maxStorageBufferBindingSize` blocks below 128 MB (`1 << 27`), as web-llm throws below that.
- A pinned WebLLM model still bypasses `canLoad` and `routerFailure` returns early for a pin. This is unchanged and not in scope.
- The probe runs once, at start. The result is not refreshed.

## Verification

- `bun run lint`, `bun run typecheck`: clean.
- `bun test`: 1474 pass, 0 fail, 78 files (16 of them new).
- Not run: gates, mutation, Playwright, a real Firefox.

## Left undone

- The numbers come from reading web-llm 0.2.83. They are not checked in a real Firefox. -> board: "No real Firefox ran the fix of ai-router-zz7."
- No mutation baseline entry for the new code. -> dismissed: the `mutation-score` gate needs a mutation run on main after the merge, and the baseline is written there

## Review

An independent reviewer read the three commits. It found no bug that blocks the merge. These points were fixed on the lane after the review:

- The error named the GPU limit when policy dropped every WebLLM model for the call, for example an image call. The note is now added only when a WebLLM model was a candidate for the call. A test covers an image call.
- `WebllmGpuBlock`, `WebllmGpuLimit` and `WEBLLM_GPU_REQUIREMENTS` are exported from the package root.
- The README and the CHANGELOG no longer say that a pinned WebLLM model gets the note. A pinned model is still tried, and the engine's own error reports the limit.
- One test asserted parts of the message. It now asserts the whole message.

Also on the board (row "The device probe does not read the shader-f16 adapter feature"): the probe does not read the `shader-f16` adapter feature. Every WebLLM row is a `q4f16` build, and the engine throws without that feature.

Not done: the array `WEBLLM_GPU_LIMITS` repeats the keys of `WEBLLM_GPU_REQUIREMENTS`. No real Firefox ran this branch.
