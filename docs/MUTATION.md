# Mutation testing

Mutation testing measures whether the tests can fail. Stryker writes one small bug (a mutant) into a source file and runs the test suite. If a test fails, the mutant is killed. If every test passes, the mutant survives, and that line of behavior has no test that holds it.

The property tests in `tests/properties*.test.ts` use fast-check. A property test states a rule that must hold for every generated input. The surviving mutants show where a property or an example test is missing.

## Run it

```sh
bun run mutation                           # full run over the scope, about 20 minutes
bun run mutation --mutate src/health.ts    # one file, under a minute, writes no stamp
```

Stryker writes an HTML report. The `htmlReporter.fileName` field in `stryker.config.json` gives its path. Git does not track the report.

## Scope

The scope is the `mutate` list in `stryker.config.json`. It holds the logic modules: the pipeline, the router, the streaming failover, the configuration, the schemas, the quality lookups, the health records, the memory budget, the errors, the events, the preparation code (`prepare`, the prep trigger and the prep targets), the cross-tab coordination, the abort signal helper, and the branded types.

It also holds `src/index.ts`, the cloud adapters, the shared adapter code, the Prompt API adapter and the device probe.

Four files are outside the scope: the `transformers-js` and `webllm` adapters, and the browser and cache probes. Their open code needs a real browser (the Cache API, IndexedDB, WebGPU), and a unit test cannot drive it without module mocking.

Run the mutation run on a quiet machine. Stryker counts a mutant that times out as killed. Under heavy load a slow test run times out, and a mutant that survives then looks killed. A baseline written that way breaks later on a quiet machine. `timeoutMS` is 30 seconds for this reason.

Three mutants in `src/streaming.ts` end as `Timeout`, which counts as killed. Each one makes the read loop hang, so the result does not depend on the load of the machine.

## How the run works

Stryker has no test runner plugin for `bun test`. It uses its command runner, which runs one shell command for each mutant and reads the exit code. Stryker cannot learn which test covers which mutant, so each mutant runs the full suite. The suite takes 3 seconds.

The command in `stryker.config.json` does three things that a plain `bun test` does not do:

- It sets the lowercase `https_proxy` and `http_proxy` variables to a closed port. Without them, some tests call a real provider API, and a network failure reads as a killed mutant.
- It preloads `tests/helpers/mutation-seed.ts`, which gives fast-check a fixed seed. With a random seed, a mutant can die in one run and survive in the next run.
- It leaves out `tests/drift-referents.test.ts`. That test scans the repository, and it fails in the Stryker sandbox copy.

## The ratchet

`scripts/mutation-baseline.json` records the number of surviving mutants for each file, and the commit of the measurement. The `mutation-score` gate (`scripts/check-mutation.mjs`) runs no mutant. It fails in two cases:

- A file in the scope, or `stryker.config.json`, changed after the baseline commit. The record is stale.
- A stamped report on this machine shows more surviving mutants in a file than the record allows.

The gate does not watch `tests/`. If you weaken a test, the gate stays green until the next full run.

If the gate reports STALE, do these steps:

1. Commit your change.
2. Run `bun run mutation`. A full run on a clean tree writes a stamp.
3. Run `node scripts/check-mutation.mjs --write`.
4. Commit `scripts/mutation-baseline.json`.

If a count must rise, step 3 refuses. Write a test that kills the new survivors. If the rise is correct, add the reason to the `why` field of the baseline and run `node scripts/check-mutation.mjs --write --raise-baseline`.

## Mutants that stay alive

Some mutants cannot be killed. An equivalent mutant changes the code and not the behavior. For example, `>` and `>=` give the same result when the two sides add zero at the boundary. Other mutants change only the text of an error message, and the tests do not assert on message text. These mutants are part of the recorded counts.
