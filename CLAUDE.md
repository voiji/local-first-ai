# smart-llm

Routing library producing a Vercel AI SDK `LanguageModelV3` that picks the best available model from configured cloud providers + local browser inference. Built on `ai@^6` / `@ai-sdk/provider@^3`.

## Read these first

1. **`AGENTS.md`** — five-rule code policy (no casts outside dom-glue, parse-don't-validate, Result-typed pipeline, branded IDs, dom-glue for DOM globals). CI enforces.
2. **`docs/DESIGN.md`** — locked architecture (Vercel AI SDK shape, structural-vs-editorial split, capability inference, eligibility/policy/ranking pipeline). Source of truth for design questions.
3. **`docs/IMPLEMENTATION_PLAN.md`** — slice + phase build log. "Progress" header at top tells you where we are.
4. **`docs/QUALITY_DATA.md`** — multi-source benchmark recipe + refresh workflow (3 scripts, in order: `refresh-benchmarks` → `refresh-catalogs` → `refresh-local-catalogs`). Env-var notes for AA / provider keys.
5. **`docs/sessions/SESSION_1_LESSONS.md`** — process lessons from Day-0 → Hour-4. Especially the "Pre-Slice-1 reading" section.

## Current state

1.0.0 staged in `package.json`; all CI green. Phases A–G + F.1/F.2 landed:
- A/B: structural-vs-editorial reframe + `Config.quality` polymorphic override
- C/D/D.2: multi-source registry (AA + HF) + refresh-script orchestrator
- E: version bump + CHANGELOG
- G: `qualitySource: 'unknown'` sentinel; editorial removed from include.json
- F.1/F.2: webllm catalog auto-curated from MLC; transformers-js catalog refactored to JSON

Library defaults are benchmark-only — every catalog `quality` traces to AA or HF v2 (or `'unknown'` when no benchmark covers). `npm publish` ready when you decide.

## Follow-up to verify in a session with provider API keys

`src/adapters/*-include.json` was stripped to `{id, aaSlug, baseModelId?}`
only — every capability field (contextWindow, tools, vision, costTier,
typicalFirstTokenMs, frontier) is now expected to derive from AA
(`aaPricePerMTok` → costTier, `aaTimeToFirstTokenSeconds` →
typicalFirstTokenMs) or each provider's `/models` listing
(contextWindow, tools, vision).

The committed cloud catalogs are stale relative to this change — they
still carry capability fields that came from the previous include.json.
Next run of `bun run refresh-catalogs` will re-derive them; some
provider listings may NOT expose every capability, in which case
the generator will skip those entries.

What to do next session (needs `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`,
`GROQ_API_KEY`, `GOOGLE_API_KEY`, `CEREBRAS_API_KEY`, `NVIDIA_API_KEY`,
`OPENROUTER_API_KEY`, `HYPERBOLIC_API_KEY`, `MISTRAL_API_KEY`,
`SAMBANOVA_API_KEY`, `GITHUB_TOKEN`, plus `AA_API_KEY`):

1. `bun run refresh-catalogs` — see which entries drop.
2. For each provider that lost entries: inspect its `/models` response
   to see if the missing fields are extractable. Add extraction to
   `scripts/provider-probes.ts` or restore the field to include.json.
3. Re-run `bun run ci` to confirm catalogs are still well-formed.

## Refresh workflow (when registry data ages)

```sh
bun run scripts/refresh-benchmarks.ts        # full crawl: every AA + every HF v2 model → data/benchmarks.json + data/benchmarks.lock
bun run scripts/refresh-catalogs.ts          # provider /models + benchmarks → cloud catalogs (needs provider API keys)
bun run scripts/refresh-local-catalogs.ts    # iterate benchmarks.json; intersect with MLC + onnx-community → webllm + transformers-js catalogs
bun run verify-local-catalogs                # drift detector: HEADs each local catalog repo, fails on 307/404
bun run ci                                   # lint + tsc + tests + build + check-bundle (guards against accidentally bundling benchmarks)
```

`data/` is outside the published package — `package.json`'s `files` field whitelists only `dist/`. `benchmarks.json` (~1.5 MB) stays in the repo for refresh reproducibility but never ships to consumers. `check-bundle` enforces this on every CI run.

Full notes in `docs/QUALITY_DATA.md`.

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
