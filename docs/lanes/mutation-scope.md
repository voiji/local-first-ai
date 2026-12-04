# Lane: mutation-scope

Board row ai-router-5gk. The lane also holds the merge of lane `router-rules`, so one mutation run covers both.

## What changed

17 files joined the `mutate` list in `stryker.config.json`: `src/index.ts`, the 14 cloud and shared adapter files, `src/adapters/prompt-api.ts` and `src/probes/device.ts`. 126 new tests pin their behavior.

| Group | Mutants | Score before | Score after |
|---|---|---|---|
| `src/index.ts` | 439 | 62.0% | 79.5% |
| Cloud and shared adapters (14 files) | 231 | 48.1% | 93.1% |
| `src/adapters/prompt-api.ts` | 54 | 35.2% | 83.3% |
| `src/probes/device.ts` | 113 | 62.8% | 95.6% |

The full run at c303a6a: 189 surviving of 2167 mutants across 38 files, 4 timeouts.

## Files left out, and why

- `src/adapters/transformers-js.ts`: the cache check needs the Cache API and the support check needs a browser.
- `src/adapters/webllm.ts`: the cache check needs IndexedDB.
- `src/probes/browser.ts`: it has no parameter through which a test can supply the cache probe or the device probe.
- `src/probes/cache.ts`: its open mutants all sit on the IndexedDB guard.

## Accepted survivors

`src/index.ts`, 90:

- 34 run only in a browser: the default engine loader and the worker forwarding.
- 31 are guards that the type checker needs and that no value reaches.
- 10 belong to an event that no caller can receive (suspected defect 1 below).
- 8 replace an absent key with an explicit `undefined`, which reads the same.
- 3 are reachable only through suspected defect 5 below.
- 4 change nothing a caller can observe.

Other new files, 30: 14 in the native and compatible adapters (each SDK reads an explicit `undefined` as absent), 2 in `cerebras.ts` (its catalog is empty), 9 in `prompt-api.ts` (browser guards and an unreachable catch), 5 in `device.ts` (covered by a later guard).

`src/pipeline/capability.ts`, 2: both sit on the system-message guard of the vision loop. The type checker needs the guard. It changes nothing at run time.

## Timeouts and machine load

Stryker counts a mutant that times out as killed. A first run under heavy load recorded 241 timeouts and scored `src/index.ts` at 90.7%. The same tests score 62.0% on a quiet machine. `timeoutMS` is now 30 seconds, and `docs/MUTATION.md` says to run on a quiet machine.

## Suspected defects found, not fixed

No committed test pins any of these.

1. The `prep-deferred` event fires inside `aiRouter()` before the caller holds `control`, so no caller can receive it.
2. `pickPrepTargets` ignores `availability.transformersJs`. A transformers.js model can become `current` while `candidates` lists it as not available.
3. With a loader that always throws, an `upgrade` event fires toward a model that does not fit the device.
4. `control.with({ pin })` on a healthy pinned model reports `degraded: true`.
5. `control.with({ privacy: 'local' })` on a cloud-only router throws a bare `Error` and skips the configuration check.

## Board changes owed

- Narrow ai-router-5gk to the four files left out. They need a browser run to test.
- New row for each of the five suspected defects above. Default: the behavior stays. Cost: low to medium each. Condition: human.
