# Plan: curated ladder (tracer)

Spec: `docs/specs/2026-12-04-curated-ladder-design.md`. Status: approved by the owner on 2026-12-04. Base: `main` at `3a6495d`, plus lane `load-fallback`.

## Progress ledger

| Task | State |
|---|---|
| T0 | done. Spec and plan tracked (881633a). `load-fallback` merged (3128a1e) after four rounds in real Chrome. |
| T1 to T5, T2b | done. Merged (c3763e4). |
| T6 to T8 | done. Merged (3128a1e), with the call queue per engine, the WebLLM stop flag fix and the one-model-per-Worker rule. |
| T9 | done. The owner approved the proposal on 2026-12-05, with empty catalogs for github, hyperbolic and sambanova. |
| T10, T11 | done. Merged (93a67ed). The error text names the floor (df81b92). |
| Gates | passed at 4c9e49a. Mutation baseline 205 of 2478. Sweep 5 passed, 0 failed, 6 skipped. |
| T12 to T15 | done. Merged (93cc7b0). The download budget followed (7a3fda1). |
| T16 | done. Merged (b19f8cc). Qwen3.5-2B is measured in Chrome 158 (4324 MB, window 8192). The adapter turns thinking off for the Qwen3.5 builds. A device that reports 16 GB gets the model. A device that reports 8 GB stays on the cloud (`ai-router-8gu`). Not done from the plan: one load per transformers.js entry on each device kind (only SmolLM2-360M on webgpu ran after the lazy import), and a second review pass of commit 4c45c98. Report: `docs/lanes/ladder.md`. |
| T17 | done. Documents merged (2b6f6fc), owner placeholders replaced (e63a91e). |
| Packaging | done. Merged (d6b43f7): cloud packages are dependencies, local engines load lazily. Report: `docs/lanes/packaging.md`. |
| Wave 5 | the owner, by hand: `bun run verify-catalogs` with keys, publish and tag. |

## Plan header: surprises from the seam-scan

Process:

1. `docs/superpowers/` is gitignored. No lane worktree sees the spec or this plan. T0 copies both to a tracked path.
2. Lane `load-fallback` carries an active verification-owed marker. A hook refuses its merge until the browser check is recorded.
3. The `mutation-score` gate goes stale on any change to a file in the `mutate` list or to `stryker.config.json`. Waves 0, 1, 2 and 3 each owe one rerun.
4. If a comment names a deleted path, the `drift-referents` hook fails the commit. The removal of the pipeline must edit those comments in the same commit.
5. The browser sweep has no test that loads a model. Each engine check is a separate leased run.

The floor:

6. The policy filter (`reasonToDrop` in `src/pipeline/policy.ts`) sees one entry at a time. "A cloud candidate is eligible" needs a second pass over the set.
7. Three call sites ask that question: `pickCandidates` per call, `buildControl` for `current`, and `pickPrepTargets`, which takes no configuration today.
8. Health is applied after ranking, not in the policy filter. See the open decision below.
9. `ControlCurrent` is built in two places. Seven tests compare it exactly.
10. `withOverrides` copies fields one by one. A new field is lost in child routers unless it is added there.
11. The built-in Prompt API entry is a TypeScript literal with quality 0.4. Its place against the floor decides whether the built-in model of Chrome serves by default.
12. The catalogs have no step or family field. The spec's catalog tests need both.
13. `pickPrepTargets` sorts on `entry.quality` and ignores the caller's `quality` override.

Ordering:

14. The caller's provider order is lost twice: the schema parse returns providers in schema order, and `buildRegistry` iterates a fixed adapter list.
15. With every "best" entry marked `frontier` and the default `costCeiling: 'standard'`, a provider whose only model is "best" has no eligible entry. Three providers hold one model each today.

transformers.js:

16. `probeBrowser` checks only the WebLLM cache. A transformers.js model never counts as cached after a reload, so it stays behind the cloud. `LocalAdapter.isCached` exists and has no caller.
17. Health is kept per model in `sessionStorage`, which survives a reload. "Unusable until reload" needs module state in the adapter.
18. The provider package rewraps a load failure as a plain `Error`. The router cannot tell a failed download from a failed session by class.
19. The provider package accepts a `dtype` value. The device kind is known in `buildTransformersSettings`.
20. One entry has two builds (with and without a GPU) and one set of memory fields.

Removal of the pipeline:

21. `src/registry/quality.ts` is not imported at run time. Two refresh scripts and five tests import it.
22. `scripts/provider-probes.ts` stays, because `scripts/verify-catalogs.ts` imports it.
23. The memory extrapolation rule lives only in `scripts/refresh-local-catalogs.ts`, which goes. It assumes the 4-bit build, which is false without a GPU for three of four entries.
24. `scripts/verify-local-catalogs.ts` checks only transformers.js entries.
25. `package.json` `ci` ends with `verify-benchmarks`, and `prepublishOnly` runs `ci`.
26. After the removal, `scripts/check-bundle.ts` searches for strings that cannot exist.
27. `examples/` is outside the type check. `examples/local-first.ts` names two model ids that no catalog holds.

## Changes to the spec that the scan recommends

- The floor compares the resolved score (after the caller's `quality` override), and the boundary is inclusive. A pinned model bypasses the floor and reports `belowFloor: true`.
- The preparation target follows the root configuration.
- Local catalog entries gain `step` and `family`. Both stay in the catalog and off `RegistryEntry`.
- The memory fields of an entry with two builds describe the larger build.
- Each provider that has entries holds at least one that is not `frontier`.
- `scripts/check-bundle.ts` and its gate row go, because nothing is left for it to guard.
- Any transformers.js load failure that is not an abort marks the engine unusable for the page. This is broader than a failed session, because the two cannot be told apart.
- New task: `probeBrowser` asks each local adapter whether its models are cached (surprise 16).

## Decided by the owner

The floor looks at policy only, not at health. The plan was approved on 2026-12-04.

## Tasks

### Wave 0, on main, in sequence

- **T0.** Record the browser check on lane `load-fallback` and merge it. Copy the spec and this plan to a tracked path under `docs/`. Add board rows for the upstream session defect and the missing dtype. Run the mutation run and the sweep.

### Wave 1, three lanes in parallel

Lane `control` (files: `src/index.ts`, `src/prep-targets.ts`, `src/probes/browser.ts`, `tests/index-*.test.ts`, `tests/progressive.test.ts`). Tasks run in sequence.

- **T1, ai-router-le8.** Test intent: the configuration is local only and the loader always throws. No `upgrade` event points at an entry that cannot load. `current` never names such an entry while a loadable entry exists.
- **T2, ai-router-40f.** `pickPrepTargets` uses `canLoad`. The fixture at `tests/progressive.test.ts:276` gains `transformersJs: true` first. Test intent: without the flag, no transformers.js entry is a preparation target or becomes `current`.
- **T2b, cache probe.** `probeBrowser` asks every local adapter through `isCached`. Test intent: a cached transformers.js model is in `cachedModels`.
- **T3, ai-router-34j.** Test intent: a listener attached in the same tick as `aiRouter()` receives `prep-deferred` once.
- **T4, ai-router-87m.** Test intent: a healthy pinned model that is not the top model reads `degraded: false`.
- **T5, ai-router-7kl.** Test intent: `with({ privacy: 'local' })` on a cloud-only router throws `EmptyCandidatePoolError`.

Lane `tjs` (files: `src/adapters/transformers-js.ts`, `src/adapters/catalog.ts`, `src/adapters/transformers-js-catalog.json`, `src/errors.ts`, new tests). Tasks run in sequence.

- **T6, session failure.**
  ```ts
  class LocalEngineUnusableError extends Error { readonly engine: string }
  ```
  Test intent: after one failed load, every transformers.js entry reads as unavailable. A later attempt fails at once with this error and downloads nothing. The next provider serves. Fresh module state clears it.
- **T7, dtype.**
  ```ts
  CatalogJsonEntry.dtype?: { readonly webgpu: string; readonly wasm: string }
  ```
  Test intent: each device kind gets its catalog dtype. An entry with no dtype sends none.
- **T8.** Phi-4-mini leaves the transformers.js catalog. Narrows ai-router-3e3.

Lane `ladder` (no code).

- **T9.** `docs/lanes/ladder-proposal.md` holds the proposed data. One table row per local entry gives the id, step, family, quality, source, reference, dtype pair, memory fields and a link. One row per cloud entry gives the provider, id and step. The file also gives the Prompt API number and the default floor. The owner reviews it.

Merge `control`, then `tjs`. Sweep after each merge. One mutation rerun. One leased Chromium run for T6 and T7.

### Wave 2, two lanes in parallel

Lane `floor` (files: `src/schemas.ts`, `src/config.ts`, `src/pipeline/policy.ts`, `src/pipeline/constants.ts`, `src/router.ts`, `src/prep-targets.ts`, `src/index.ts`, new `tests/local-floor.test.ts`).

- **T10, policy.**
  ```ts
  Config.minLocalQuality?: number
  const DEFAULT_MIN_LOCAL_QUALITY: number
  type DropReason = ... | 'localFloor'
  type ScoreFn = (entry: RegistryEntry) => number
  function filterEligible(caps, config, entries, score?: ScoreFn): readonly RegistryEntry[]
  ```
  Test intent: the boundary cases. The property from the spec. With no eligible cloud entry, nothing is dropped. The diagnosis names `localFloor`. `with()` carries and overrides the field. A value outside 0 to 1 is rejected.
- **T11, preparation and `current`.**
  ```ts
  ControlCurrent.belowFloor: boolean
  ```
  Test intent: no entry below the floor is a preparation target while a cloud entry is eligible. A local-only router serves the best fitting model with `belowFloor: true`. The built-in entry follows the same rule.

Lane `catalogs` (files: `src/adapters/catalog.ts`, `src/registry/index.ts`, all catalogs, scripts, tests).

- **T12, schema.**
  ```ts
  type QualitySource = 'published' | 'estimated' | 'tier'
  RegistryEntry.qualityRef?: string
  ```
  Current values map mechanically to `estimated` until T16.
- **T13, provider order.** `resolveConfig` reads the caller's key order before the schema parse. `buildRegistry` follows it. Test intent: two providers on one step rank in the caller's order, both ways round.
- **T14, removal, one commit.** Delete the data files, `src/registry/quality.ts`, the include files, the refresh scripts and their helpers, and `scripts/check-bundle.ts`. Delete the tests of all of these. Edit `package.json`, `scripts/gates.sh` and `stryker.config.json`. Edit every comment and document line that names a deleted path.
- **T15, the catalog script.** Test intent for the pure parts: each WebLLM id exists in the prebuilt list. Each family prints prebuilt builds that the ladder lacks. Each dtype file is checked. The script writes no file.

Merge `floor`, then `catalogs`. Sweep after each. One mutation rerun.

### Wave 3, after the owner approves T9

- **T16.** Apply the table to the catalogs, the Prompt API literal and the default floor. Test intent: the shape is valid and each step is present. Quality rises with the step inside a family. The 2B step sits at or above the default floor and the 1B step below it. Each provider has an entry that is not `frontier`. Mutation rerun, sweep, one leased load per transformers.js entry on each device kind.

### Wave 4

- **T17.** `examples/quickstart.ts`, a README that leads with it, `docs/LADDER.md` in place of `docs/QUALITY_DATA.md`, `docs/DESIGN.md`, `CHANGELOG.md`, `CLAUDE.md`. `examples/` joins a type check.

### Wave 5, the owner by hand

- Review the ladder table.
- Run `bun run verify-catalogs` with provider keys and `bun run verify-local-catalogs`.
- See each local model load in Chrome with and without WebGPU.
- Remove the `benchmarks` lane.
- Report the session defect to the maintainers of transformers.js.
- Publish and tag.
