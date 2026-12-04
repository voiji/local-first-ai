# Lane: floor

Branch `lane/floor`. Tasks T10 and T11 of `docs/specs/2026-12-04-curated-ladder-plan.md`.
Spec: section 4 of `docs/specs/2026-12-04-curated-ladder-design.md`.

## Seam-scan surprises

1. `streamWithFailover` in `src/streaming.ts` emitted no `capability-mismatch` event. Only `runFailover` in `src/router.ts` did. A stream that found no candidate gave no diagnosis, with or without the floor. Fixed in the review pass below.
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

## Review pass

A review of T10 and T11 found the items below. Each fix has a test that ran red before the source changed.

### What changed

1. **`NaN` passed the floor.** `resolveScore` in `src/quality.ts` now parses the result of a `quality` function with `QualityScoreSchema` from `src/schemas.ts`, the schema of the object form. A result that is not a number from 0 to 1 counts as no opinion, and the catalog score is used. `isBelowLocalFloor` fails closed: it tests `!(score >= floor)`.
2. **A stream gave no diagnosis.** `routerFailure` in `src/router.ts` builds the `RouterError` for `runFailover` and for `streamWithFailover`. It emits `capability-mismatch` first. No diagnosis logic is copied.
3. **The failed call did not name the floor.** With the cloud in a cooldown the pool is empty, and the event already carried `localFloor` for `doGenerate`. It now does for `doStream` too. The silent case was the other one: the cloud is tried in this call and fails. `routerFailure` now emits the event for an exhausted pool when the diagnosis holds a `localFloor` reason. An exhausted pool with no such reason emits nothing, as before. A pinned call emits nothing, as before.
4. **Types and documents.** `CapabilityMismatchEvent.droppedReasons` is `ReadonlyMap<string, DropReason>`. `src/index.ts` exports `DropReason` and `DEFAULT_MIN_LOCAL_QUALITY`. The comment of `Config.minLocalQuality` states 0.5. A test pins the exported constant to that number.

### The error message today

`src/errors.ts` is untouched. Another branch changes it. `RouterError` builds its message from the reason and the attempt count only:

- Pool empty by policy alone: `ai-router: no-eligible-candidates (0 attempts)`, no cause.
- The cloud in a cooldown and a local model held back by the floor: the same text, `ai-router: no-eligible-candidates (0 attempts)`, no cause.
- Every candidate in a cooldown, nothing dropped by policy: the same text again, and no event.
- The cloud tried and failed, a local model held back by the floor: `ai-router: all-exhausted (1 attempts)`. The cause is the last provider error.

The message never names the floor. Only the event tells the cases apart.

### Known limit of `current`

`control.current` is computed outside any call, with no capability required. One call can disagree with it in two cases:

- A `quality` function that reads `ctx.required` gives a model another score for that call. The floor compares the score of the call.
- A call needs a capability that no cloud entry has. No cloud entry is eligible for that call, so the floor drops nothing, and a local model below the floor serves it. `current` still names a cloud model with `belowFloor: false`.

The comment of `ControlCurrent.belowFloor` in `src/index.ts` says the same.

### Tests of the review pass

The suite went from 1105 to 1116 tests, all green. `tests/local-floor.test.ts` holds 61.

- Red first, 8 tests. The stream half of two of them made them red: the exhausted pool with no floor reason, and the diagnosis under a `quality` function. The rest: the `NaN` cases at both layers (`resolveScore` in `tests/quality-override.test.ts`, `isBelowLocalFloor` with a raw score, and `aiRouter()` with `quality: () => NaN`), the stream diagnosis, the exhausted pool for `doGenerate` and for `doStream`, the exhausted pool with no floor reason, and the diagnosis under a `quality` function that reads the capabilities of the call.
- `with the cloud down, a weak cached local model does not serve` expected one event. It now expects exactly two, one per failed call.
- The progressive path at the default floor, in `tests/index-wiring.test.ts`: the cloud answers the first call, the preparation finishes, `upgrade` fires, and the next `doGenerate` goes to the local model first. bun has no WebGPU, so that attempt fails with the load error of the WebLLM client and the cloud answers. The test proves where the router sends the call. It does not prove an answer from a local engine.
- Two tests of `tests/index-wiring.test.ts` needed a catalog score to pass the default floor: `a finished preparation makes the target current` and `a preparation that gives up without an error`. They now give every local model 0.8 through a `quality` function. With the default floor moved to 0.75 in a throwaway run, the old file had 2 failures and the new file has none.
- `a change of belowFloor alone reaches a subscriber of current`. With `sameCurrent` blind to `belowFloor`, this test fails and no other test in the file does.
- The property test now runs 1000 cases with a random seed. Scores sit on the floor, 0.01 or 0.2 beside it, or anywhere. Each case has at least one local entry. The cooldowns are any subset, none, or the whole cloud. The oracle reads the generated data and calls no policy code. It asserts that no entry the floor holds back is a candidate, under any availability. Where every local entry serves now (about two cases in three) it asserts the exact set of candidates, so a local entry at or above the floor is among them. The floor changed the candidate list in 292 to 350 of 1000 cases over twelve random seeds, 316 on average. The test fails at 20 percent or less.
- Throwaway changes, each restored: the diagnosis with the catalog score (1 failure, the capabilities test), `>` in place of `>=` in `isBelowLocalFloor` (14, the property among them), the floor without the `cloudEligible` condition (15, the property among them), `cloudEligible` blind to the first pass (8, the property among them), and the old `<` comparison (1, the `NaN` test). Two more for `routerFailure`: an emit whenever policy dropped an entry (1, the test of the exhausted pool with no floor reason), and no pin guard (1 in the file, the test of the pinned call, and 2 in the suite). The test of the pinned call was green before the change, so this is its only red run.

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
- `docs/DESIGN.md:89`: `droppedReasons` is written as `Map<string, string>`. It is `ReadonlyMap<string, DropReason>`. No public document says when `capability-mismatch` fires, or that a `quality` function result outside 0 to 1 falls back to the catalog score.
- `src/pipeline/ranking.ts:18` and `src/pipeline/ranking.ts:65`: "a cached local (tier 1) still beats free cloud".
- `playwright/tests/cache-probe.pwtest.ts:53` and `:211`: the exact shape of `current`.
- `playwright/tests/cache-probe.pwtest.ts:87`: the router of `probe` has a cloud provider and no `minLocalQuality`. The default floor drops the cached SmolLM2 model, so the expectations at lines 210 and 211 fail. The WebLLM half of the file pins its model and is local only. No other file under `playwright/` builds a router with a cloud provider and a local engine.

## Board changes owed

1. **A stream with no candidate gives no diagnosis.** Done in the review pass, so no row is owed.
   The condition is met: `with the cloud down, a stream does not come from the weak cached local model` in `tests/local-floor.test.ts` calls `doStream` on an empty pool, expects one `capability-mismatch` event, and is green.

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

7. **`current` can disagree with one call.**
   What it is: `control.current` and `belowFloor` are computed with no capability required. A `quality` function that reads the capabilities of a call, or a call that needs a capability no cloud entry has, sends that call to another model than `current` names. See "Known limit of `current`" above.
   Default on silence: the behavior stays, and the comment of `ControlCurrent.belowFloor` states it.
   Cost if the default is wrong: low today, because every current cloud catalog entry lists tools. An interface shows a cloud model while a weak local model answers one call.
   Condition: human.

8. **The error of a failed call does not name the floor.**
   What it is: `RouterError` says `ai-router: no-eligible-candidates (0 attempts)` or `ai-router: all-exhausted (1 attempts)` when the floor held back a local model. Only the `capability-mismatch` event carries `localFloor`. `src/errors.ts` was outside the review pass, because another branch changes it.
   Default on silence: the message stays, and a caller reads the event.
   Cost if the default is wrong: a caller who logs only the error cannot tell "the floor held back your local model" from "nothing is configured for this call".
   Condition: a test where the cloud is in a cooldown and the floor holds back a local model expects the message of the `RouterError` to contain `minLocalQuality`, and goes green.

## Not run in this lane

`bun run gates`, the browser sweep and the mutation run. The mutation baseline is stale: this lane changed files in its scope.
