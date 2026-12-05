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

- The numbers come from reading web-llm 0.2.83. They are not checked in a real Firefox.
- No mutation baseline entry for the new code.
