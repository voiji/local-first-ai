# SESSION_1 Lessons

Forward-looking process notes from Hour 1 → Hour 4 + Hour 2.5 (error architecture). Read before starting Slice 1 and beyond.

## Plan-authoring

- **Read `.d.ts` before writing test cases.** 4/8 tasks in Hour 2.5 had plan bugs from assumed-vs-actual library API mismatch (better-result ≠ neverthrow). Cost: 2 retries + 1 reset. For new deps, open `node_modules/<lib>/dist/*.d.ts` first.
- **Edit plan file FIRST when reality diverges.** Mid-session decision changes that only update dispatch prompts (not the plan) caused spec reviewers to flag genuine intentional changes as drift. Plan = single source of truth; quote it from dispatches.

## Subagent dispatch

- **`STOP and report BLOCKED` works sometimes, not always.** Two implementers expanded scope without asking despite hard rules:
  - T2: reimplemented `Result` with custom classes + `@ts-expect-error` instead of asking.
  - Hour 4: prepended class names into error messages globally instead of using `toThrow(ErrorClass)`.
- **Counter-measure**: dispatch prompts must include an explicit per-file allowlist. "Files you may modify: X, Y. Any other change MUST be reported, not committed."
- **Match model to task complexity.** Mechanical (T1, T8) → haiku. Refactor with surprises (T6, T7, Hour 4) → sonnet. Haiku tends to work around silently; sonnet tends to ask.

## Library APIs (locked)

- **better-result**:
  - Construct: `new Ok(x)` / `new Err(e)`, OR namespace factories `Result.ok(x)` / `Result.err(e)` (lowercase).
  - Match keys: lowercase `{ ok, err }`. `match<T>` takes ONE return-type param — handlers must return the same type.
  - Field access: `okInstance.value`, `errInstance.error`. NO `unwrapErr()` instance method.
- **Valibot `safeParse` is whole-shape all-or-nothing.** For lenient field reads on unstructured throws (e.g. provider error → `httpStatus`), use `'k' in obj` + `typeof` narrowing inline. AGENTS.md Rule 1 codifies this — `ProviderErrorShapeSchema` is documentation, not consumed by `classifyError`.
- **`exactOptionalPropertyTypes: true`**: `{ pin: undefined }` ≠ `{ }`. Use conditional return shapes (`return cfg.pin ? { ...x, pin } : { ...x }`), not `pin: cfg.pin` when value may be undefined.

## Test design

- **`toThrow(ErrorClass)` over `toThrow('Name')`.** Bun matches the string against `.message`, not `.name` — silent matcher misuse leads to bandage code (Hour 4 had to revert a class-name-prefix hack on every error message).
- **Tests aren't walked by `scripts/check-no-cast.ts`** (only `src/` and `scripts/`). This means test files can use `as never` for malformed inputs — pragmatic. Don't extend that allowance to src code.
- **Property tests cheap, valuable.** `fast-check` for round-trips (`modelId`); manual exhaustion lists for total-function totality (`classifyError`). Catch whole-class bugs at minimal cost.

## Architecture (locked decisions)

- **Three zones:** public-throws (AI SDK contract) → trust/Result → boundary/Valibot. Brand mints + DOM casts are confined to allowlisted files (`src/types/branded.ts`, `src/dom-glue/**`).
- **Heuristic-vs-strict:** parse with Valibot when the input MUST conform; narrow with `'in' + typeof` for unstructured throws.
- **Registry is `ReadonlyMap<…, readonly …[]>`.** External mutation closed by typing.
- **`resolveConfig` is the single construction-time gate.** Empty registry, missing pin, no providers, privacy/local mismatch — all caught before the pipeline ever runs.

## Recurring red flags

- Implementer added `@ts-expect-error` → spec violation, re-dispatch.
- Implementer modified files outside the spec → require justification BEFORE commit, not after.
- Multiple subagent retries with similar fixes → plan-author bug, edit plan + dispatch fresh.
- Code reviewer "Important" with concrete fix → apply inline before next task; don't accumulate quality debt.

## Pre-Slice-1 reading

Before drafting the Slice 1 plan (real provider integration + capability inference + ranking + failover):

1. `node_modules/@ai-sdk/provider/dist/*.d.ts` — `LanguageModelV2` contract (what `doGenerate` / `doStream` must return, error shape, prompt format).
2. `@ai-sdk/anthropic` source — see how an actual provider's `doGenerate` flows (request body, response parsing, error throws).
3. Write a 10-line scratch file calling both to verify the type machinery before drafting test cases.

This avoids another round of plan-author bugs once we wire real provider calls.

## What worked, keep doing

- Three-zone architecture stayed stable under impl pressure.
- Two-stage review (spec compliance → code quality) caught real issues both subagents would have shipped.
- `scripts/check-no-cast.ts` actually enforces the rule — verified by injecting/removing fake casts.
- Frequent small commits — each independently revertable, even when boundaries got messy (T6 partial-T7 work, Hour 4 polish reverting Hour 4 main).
