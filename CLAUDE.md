# smart-llm

Routing library producing a Vercel AI SDK `LanguageModelV3` that picks the best available model from configured cloud providers + local browser inference. Built on `ai@^6` / `@ai-sdk/provider@^3`.

## Read these first

1. **`AGENTS.md`** — five-rule code policy (no casts outside dom-glue, parse-don't-validate, Result-typed pipeline, branded IDs, dom-glue for DOM globals). CI enforces.
2. **`docs/DESIGN.md`** — locked architecture (Vercel AI SDK shape, three-zone safety model, capability inference, eligibility/policy/ranking pipeline). Source of truth for design questions.
3. **`docs/IMPLEMENTATION_PLAN.md`** — multi-slice build plan. The "Progress" header at the top tells you where we are.
4. **`docs/sessions/SESSION_1_LESSONS.md`** — process lessons from the Day-0 → Hour-4 build. Read before starting Slice 1+. Especially the "Pre-Slice-1 reading" section.

## Current state

SESSION_1 (Day 0 + Hours 1–4 + inserted Hour 2.5) complete. **Slice 1 is next.**

Slice 1 wires real `@ai-sdk/anthropic` and `@ai-sdk/openai` providers behind the routing pipeline:
- Capability inference from `doGenerate` options shape
- Eligibility filtering (privacy, ambition, capabilities)
- Ranking by quality score
- Failover on provider error
- A passing failover test against two real cloud providers

## Project conventions (quick reference)

- **Bun** runtime; `bun test`, `bun run lint`, `bun run typecheck`, `bun run ci`.
- **biome** for lint/format; **tsgo** (`@typescript/native-preview`) for typecheck; **tsup** for build.
- **better-result** for `Result<T, E>` (lowercase factories on `Result` namespace; `match({ ok, err })`; field access `.value`/`.error`).
- **Valibot** for boundary parsing (Config, JSON files). Heuristic field reads on unstructured throws use `'k' in obj` + `typeof` inline (see `httpStatus` in `src/errors.ts`).
- **Branded `ModelId`** via `modelId()` (Result-returning) or `modelIdOrThrow()` (compile-time-trusted).
- **Three commits per logical chunk; frequent and revertable.** Don't squash.

## Process expectations (from SESSION_1 lessons)

- Read `node_modules/<lib>/dist/*.d.ts` before writing tests against a new library — assumed-vs-actual API drift was the #1 plan-bug source last session.
- Use `expect(fn).toThrow(ErrorClass)`, NOT `toThrow('ErrorName')`. Bun matches strings against `.message`.
- When dispatching subagents, include an explicit per-file allowlist: "Files you may modify: X, Y. Anything else MUST be reported, not committed." Two implementers expanded scope without asking last session.
- Edit the plan file FIRST when reality diverges; quote it from dispatches.

## Gitignored

- `docs/superpowers/` — in-progress design specs and plans.
- `docs/patterns/` — auto-generated pattern essays from a background extension (stored at `~/my-dev/learnings/`).

## Don't

- Add casts outside `src/dom-glue/**` and `src/types/branded.ts`. CI script `scripts/check-no-cast.ts` enforces.
- Add `// @ts-expect-error` / `// biome-ignore` to bypass rules. If a rule blocks you, change the rule deliberately or rethink the approach.
- Modify `src/errors.ts` error class messages to make tests pass. Use `toThrow(Class)` instead.
