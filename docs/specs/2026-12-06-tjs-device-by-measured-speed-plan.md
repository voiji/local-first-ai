# transformers.js picks its device from measured speed

Tier: tracer. Board row: `ai-router-8k3`. Lane: `tjs-firefox-device`. Owner decision of 2026-12-06: keep the Qwen2.5-1.5B row as a last resort, make it honest, and run it on the processor path in Firefox-family browsers.

## The facts this plan rests on

`docs/lanes/tjs-firefox-device.md` holds the measurements. Apple M1 Pro, through the router, 2026-12-06.

| Row | Browser | Device, dtype | Tokens/s |
|---|---|---|---|
| Qwen2.5-1.5B | Chrome 158 | webgpu, uint8 | 1.8 cold, 1.35 warm |
| Qwen2.5-1.5B | Chrome 158 | wasm, q8 | 0.52 cold, 0.39 warm |
| Qwen2.5-1.5B | Zen 1.25.1b (Gecko 161) | webgpu, uint8 | 0.07 |
| Qwen2.5-1.5B | Zen 1.25.1b (Gecko 161) | wasm, q8 | 0.26 |
| SmolLM2-360M | Chrome 158 | webgpu, q4 | 32 |
| SmolLM2-360M | Zen 1.25.1b (Gecko 161) | webgpu, q4 | 8.3 |
| SmolLM2-360M | Zen 1.25.1b (Gecko 161) | wasm, uint8 | 0.80 |

The `q4` and `q4f16` builds of Qwen2.5-1.5B fail on webgpu in both browsers.

## The defect

`pickTransformersDevice(hasGPU)` in `src/adapters/transformers-js.ts` returns `webgpu` whenever the device has a GPU. For Qwen2.5-1.5B in a Gecko browser that is the slowest choice by a factor of four, and a caller sees it as a hang.

## Design

1. The catalog row holds the measured speed. A transformers.js row gets a new optional field, for example `measuredTokensPerSecond`. It maps a browser engine (`chromium`, `gecko`) to the speed on each device (`webgpu`, `wasm`). Only measured cells are filled. The schema rejects any other key.
2. The availability snapshot says which browser engine runs the page. A new optional field, for example `device.browserEngine: 'chromium' | 'gecko' | 'webkit'`, read in the device probe through `src/dom-glue`. An unknown engine is absent, not guessed.
3. One function decides the device for one row on one snapshot. With no GPU the answer is `wasm`. With a GPU, and with measured speeds for this engine on both devices, the answer is the faster device. In every other case the answer is `webgpu`, as today. Every place that calls `pickTransformersDevice(hasGPU)` today goes through that one function: the settings for the provider, the Worker tenant key, the memory gate and anything else the seam scan finds.
4. `typicalFirstTokenMs` of the Qwen2.5-1.5B row states a measured value. The row keeps `slowOnCpu`.
5. A snapshot built by hand without the new field behaves as today.

## Seam scan before task 1

Read these and write the surprises at the top of the lane report:

- every caller of `pickTransformersDevice`, `buildTransformersSettings` and `tenantOf`
- how the dtype pair and the memory fields (`peakMemoryMB`, `vramMB`) depend on the device
- the catalog schema of local rows and `scripts/verify-local-catalogs.ts`
- the user-agent reads that exist in `src/probes/device.ts`
- `docs/LADDER.md`, the part about transformers.js rows

## Tasks

1. Tests first. Then the catalog field and its schema.
2. The browser engine in the device probe.
3. The one device function and its callers.
4. Catalog values, `docs/LADDER.md`, `README.md` (the known limits say that Qwen2.5-1.5B is slow on every browser, with the numbers), `CHANGELOG.md`.

## Test intent

- A Gecko snapshot with a GPU gives `wasm` for Qwen2.5-1.5B and `webgpu` for SmolLM2-360M.
- A Chromium snapshot with a GPU gives `webgpu` for both.
- A snapshot with no engine field gives `webgpu` with a GPU and `wasm` without, for every row.
- A row with a speed for one device only does not change the choice.
- The dtype that the provider receives matches the chosen device.
- The Worker tenant key and the memory gate use the same device as the provider settings.
- The probe reads `gecko` from a Firefox user agent and from a Zen user agent.
- The probe reads `chromium` from Chrome and from Edge.
- The probe reads nothing from an unknown user agent.
- The schema rejects an unknown engine key and a negative speed.

## Progress ledger

- [x] seam scan
- [x] task 1
- [x] task 2
- [x] task 3, except the two BuildContext sites in src/index.ts (see the lane report, Not done)
- [x] task 4
- [ ] review
- [ ] merge, sweep, gates
