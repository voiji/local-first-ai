# Lane: floor

Branch `lane/floor`. Tasks T10 and T11 of `docs/specs/2026-12-04-curated-ladder-plan.md`.
Spec: section 4 of `docs/specs/2026-12-04-curated-ladder-design.md`.

## Seam-scan surprises

1. `streamWithFailover` in `src/streaming.ts` emits no `capability-mismatch` event. Only `runFailover` in `src/router.ts` does. A stream that finds no candidate gives no diagnosis, with or without the floor. The file is outside this lane.
2. `outranksCurrent` in `src/index.ts` ranked two entries and never asked policy. Before the floor, no policy filter dropped a local entry outside a call, so the gap did not show. With the floor, a child router with a cloud model moved `current` to a prepared model that its own router never serves. Fixed in T10.
3. `PolicyConfig` and `RouterConfig` are written as literals in about 100 places in `tests/`. A required field there is a type error in each.
4. `NO_CAPS` lived in `src/index.ts`. `pickPrepTargets` needs the same value. It moved to `src/pipeline/constants.ts`.
5. The default floor of 0.5 drops the Prompt API entry (0.4) and three of the five WebLLM entries whenever a cloud model is eligible. Three of the four transformers.js entries go the same way.
6. `playwright/tests/cache-probe.pwtest.ts` compares `current` exactly, at lines 53 and 211. Its `probe` helper builds a router with a cloud provider and transformers.js, and expects a cached SmolLM2 model (quality 0.147) to rank first. The file is outside `tests/` and outside this lane. It runs only by hand with `LOCAL_MODEL=1`. The normal sweep skips it.
7. The fixture `fullDevice` of `tests/progressive.test.ts` fits only models below the default floor. Every test in that file that has a cloud provider and expects a preparation had none under the default.
8. `pickPrepTargets` orders its list by the catalog quality, not by the resolved score (plan surprise 13). The floor now compares the resolved score. The order is unchanged.

## What was built

### T10, policy

- `Config.minLocalQuality` in `src/schemas.ts`. The schema accepts a number from 0 to 1, both included.
- `DEFAULT_MIN_LOCAL_QUALITY` in `src/pipeline/constants.ts`, set to 0.5. The owner still reviews the number.
- `DropReason` gains `localFloor`.
- The rule lives in one function, `dropReasons` in `src/pipeline/policy.ts`. It runs two passes over the set. The first pass is `reasonToDrop`, one entry at a time. The second pass runs only if the first left a cloud entry. It drops each local entry that the first pass kept and whose score is below the floor.
- `filterEligible` and `diagnoseEligibility` both read `dropReasons`. They cannot disagree. Both take an optional `score` of type `ScoreFn`. The default is the catalog quality.
- `isBelowLocalFloor` in the same file holds the comparison and the default. `dropReasons` and `control.current` both call it.
- The three call sites pass the resolved score: `pickCandidates` (the score for the call), `buildControl` (the score outside any call) and `pickPrepTargets` (the root score).
- The score function runs only for the entries the floor judges. A router with no eligible cloud entry, or with the floor at 0, calls it for none.
- A pin returns before the filter in `pickCandidates`, so it bypasses the floor.
- `with()` carries the field through `childConfig`. A child value goes through the schema, so a value outside 0 to 1 throws `InvalidProviderConfigError`.
- `outranksCurrent` refuses a target that the policy of its own control drops.

### T11, preparation and `current`

- `pickPrepTargets(byId, availability, config, score)`. It keeps only entries that `filterEligible` keeps for the root configuration with no capability required.
- `ControlCurrent.belowFloor`. `describe` and the upgrade literal in `wirePrepareIntoControl` both compute it with `isBelowLocalFloor`. `sameCurrent` compares it.
- `belowFloor` is `true` for a local model whose score is below the floor. That model is current only on a router with no eligible cloud model, or as a pin.

## Tests

New file `tests/local-floor.test.ts`, 53 tests. It holds one property test with fast-check, 300 runs, through `pickCandidates` with arbitrary health.
What was run, in order:

- T10. The tests were written first. The source followed before the first run, which is a lapse. The red run came next: with the comparison in `isBelowLocalFloor`, the schema range and the `outranksCurrent` gate switched off, 23 of 33 tests failed. The other 10 assert that something is kept.
- T11. The 20 new tests ran before the source change. 15 failed. The other 5 assert that something is kept.
- The tests that keep something were then checked with four throwaway changes to `src/pipeline/policy.ts`, each restored after its run. Without the `cloudEligible` condition 14 of 53 tests fail. With `<=` in place of `<` 13 fail. Without the `floor > 0` condition 1 fails. Without the `entry.local` condition 9 fail.
- Three tests never ran red: the pin test (the pin returned before the filter already), `is off at zero`, and `carries a floor of zero to a child`. No change to the rule that keeps the other tests green turns them red.

The suite went from 1052 to 1105 tests, all green.

### Existing tests that changed

Floor switched off with `minLocalQuality: 0`, because the test is about something else:

- `tests/interactions.test.ts`, `auto default + no cached non-built-in`. It is about `localPreference`. The default floor drops the built-in model.
- `tests/interactions.test.ts`, `explicit 'quality' + costCeiling='standard'`. It still passed, for the wrong reason: with the built-in model dropped, the cached model wins under either preference.
- `tests/local.test.ts`, `cached webllm beats cloud per tier ordering`. It is about the tier order. Its cached model is small.
- `tests/index-options.test.ts`, `every target whose download failed is marked unhealthy`. It is about health after a failed download. It counts every transformers.js entry.
- `tests/progressive.test.ts`, all 21 routers with a cloud provider. The file is about how preparation runs. Several of its tests assert that nothing is downloaded, and passed for the wrong reason under the default floor.
- `tests/properties.test.ts`, `NO_POLICY` and the frontier property. They are about the filters that judge one entry alone.

Signature only, for the two new parameters of `pickPrepTargets`:

- `tests/prep-targets.test.ts`, the `idsOf` helper.
- `tests/progressive.test.ts`, `prodPrepTargets`.
- `tests/properties-routing.test.ts`, seven calls through one local helper. The floor is off there. One of those tests holds a cloud entry and a local entry of quality 0.4.

`belowFloor` added to an exact comparison of `current`. No comparison was loosened:

- `tests/index-control.test.ts`, 13 places. Cloud models read `false`. Local models on a local-only router read the catalog quality against the default floor.
- `tests/index-options.test.ts`, 3 places.
- `tests/index-wiring.test.ts`, 4 places.

A probe in `dropReasons` printed a line each time the default floor dropped an entry, one test file at a time. Nine files printed: `examples`, `index-control`, `index-options`, `index-wiring`, `interactions`, `local`, `prep-targets`, `properties` and the new file. A read-only audit by a subagent read each test of the first eight that reached the probe from a known line. It found the two cases listed above (`explicit 'quality'` and the properties) and no other. 72 probe lines came from asynchronous calls with no test line in the stack. They belong to the same eight files, and the audit read those files by test, so the lines are covered only as far as the audit read each listed test.

## Assumptions made in place of a question

1. An unset floor means the default at every level. `PolicyConfig.minLocalQuality` is optional, and `isBelowLocalFloor` applies the default. `resolveConfig` carries the caller's value as written.
2. `belowFloor` does not look at the cloud. It is `true` for any local `current` whose score is below the floor.
3. The score for `current`, for `belowFloor` and for the preparation targets is the score outside any call. A `quality` function that reads the required capabilities can give another score for one call.
4. A capability that no cloud entry has makes the cloud ineligible for that call. A weak local entry that has the capability then serves that call. This follows "after every other policy filter".
5. The preparation targets keep their order by catalog quality.
6. `pickPrepTargets` takes its two new parameters as required. An optional parameter skips the floor in silence.
7. A child whose policy drops the prepared model keeps its `current`. The shared loader still downloads the model for the root.

## Out of date after this lane, not edited

- `README.md:58` and `docs/DESIGN.md:15`: the tier order has no word on the floor.
- `README.md:209`: "a cached local model still beats" a cloud model.
- `README.md:334` and `docs/DESIGN.md:78`: the shape of `current` lacks `belowFloor`.
- `docs/DESIGN.md:174` and `docs/DESIGN.md:209`: the cached local tier and the preparation section.
- `README.md` and `docs/DESIGN.md` do not list `minLocalQuality` among the configuration fields.
- `src/events.ts:42`: the list of reasons lacks `localFloor`.
- `src/pipeline/ranking.ts:18` and `src/pipeline/ranking.ts:65`: "a cached local (tier 1) still beats free cloud".
- `playwright/tests/cache-probe.pwtest.ts:53` and `:211`: the exact shape of `current`.
- `playwright/tests/cache-probe.pwtest.ts:87`: the router of `probe` has a cloud provider and no `minLocalQuality`. The default floor drops the cached SmolLM2 model, so the expectations at lines 210 and 211 fail. The WebLLM half of the file pins its model and is local only. No other file under `playwright/` builds a router with a cloud provider and a local engine.

## Board changes owed

1. **A stream with no candidate gives no diagnosis.**
   What it is: `streamWithFailover` in `src/streaming.ts` throws `RouterError` and emits no `capability-mismatch` event. `doGenerate` emits it. A caller that streams never sees `localFloor`, or any other reason.
   Default on silence: streams stay without the event.
   Cost if the default is wrong: an interface that streams cannot say why no model served, for example "your local model is below the floor and the cloud is down".
   Condition: a test that calls `doStream` on a router with an empty pool and expects one `capability-mismatch` event goes green.

2. **The manual browser test of the transformers.js cache probe fails under the default floor.**
   What it is: in `playwright/tests/cache-probe.pwtest.ts` the router of `probe` (line 87) needs `minLocalQuality: 0`, and line 211 needs `belowFloor: false`. The test runs only with `LOCAL_MODEL=1`, so the normal sweep stays green.
   Default on silence: the next manual run of that test fails after a 1.45 GB download.
   Cost if the default is wrong: the evidence for the cache probe cannot be reproduced, and a person loses the time of the download.
   Condition: `LOCAL_MODEL=1 bunx playwright test playwright/tests/cache-probe.pwtest.ts -g transformers.js` passes under the e2e lease.

3. **The order of the preparation targets ignores the `quality` override.**
   What it is: `pickPrepTargets` sorts by `entry.quality`. The floor compares the resolved score. A caller who lowers a large model with an override still sees it downloaded first, if it stays above the floor.
   Default on silence: the order follows the catalog.
   Cost if the default is wrong: the router downloads a model that the caller ranked low, then downloads nothing better.
   Condition: a test where an override reverses two targets expects the reversed order and goes green.

4. **A child downloads through the root a model it never serves.**
   What it is: the preparation target follows the root. A child with a higher floor, or with a cloud model that the root lacks by policy, still triggers the download on its first call.
   Default on silence: the download runs and only the root uses it.
   Cost if the default is wrong: bandwidth and disk on a device where every call goes through such a child.
   The reverse case also holds: a `privacy: 'local'` child of a root that prepares nothing (every model that fits is below the floor) gets no background download.
   Condition: a test where only a child with a floor above every target makes calls expects that the loader never runs, and goes green.

5. **The public documents lack the floor.**
   What it is: the lines listed in the section above.
   Default on silence: T17 of the plan rewrites `README.md` and `docs/DESIGN.md`.
   Cost if the default is wrong: a caller reads that a cached local model always wins and gets the cloud.
   Condition: `grep -n minLocalQuality README.md docs/DESIGN.md` prints at least one line in each file.

6. **Two tests in `tests/interactions.test.ts` assert nothing about their subject.**
   What it is: `auto default + no built-in available` asserts only that `current` is defined. `function reading ctx.availability — demotes prompt-api when cached webllm exists` passes without its quality function, because the cached model already outranks the built-in one. Both were so before this lane.
   Default on silence: the tests stay and guard nothing.
   Cost if the default is wrong: a regression in the automatic `localPreference` or in the availability argument of a quality function goes unseen.
   Condition: each test fails when the behavior in its title is removed from `src/pipeline/ranking.ts` or `src/quality.ts`.

## Not run in this lane

`bun run gates`, the browser sweep and the mutation run. The mutation baseline is stale: this lane changed files in its scope.
