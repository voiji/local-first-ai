# AGENTS.md — coding rules for smart-llm

These rules apply to all code in `src/` and `scripts/`. They exist to keep
the codebase safe-by-default and easy to audit. CI enforces them.

## 1. No type assertions outside `src/dom-glue/`

`as Foo`, `as unknown as Foo`, `<Foo>x` — banned everywhere except:
- `src/dom-glue/**` — the bounded DOM-narrowing zone.
- `src/types/branded.ts` — exactly one brand-mint cast inside the smart constructor.

Enforced by `scripts/check-no-cast.ts`, run as part of `bun run lint`.

**If you need a new DOM thing:** add a typed accessor to `src/dom-glue/`
that returns `Result<T, ErrorTag>`. Don't cast at the call site.

**If you have a typed external value:** parse it through Valibot in
`src/schemas.ts`. The schema is the source of truth; types flow from
`v.InferOutput<>`.

**If you have an unstructured throw to read fields from heuristically:**
use `'k' in obj` + `typeof` narrowing inline (see `httpStatus` in
`src/errors.ts`). Valibot's whole-shape `safeParse` is wrong for this —
it loses valid fields when other fields are malformed.

## 2. Boundary inputs parse via Valibot

Every external input that MUST conform to a known shape crosses the
boundary via `v.safeParse`:
- User config → `ConfigSchema`
- Benchmark JSON files → `BenchmarkEntrySchema` (when added)
- Env vars → schema in `src/schemas.ts`

Past the parser, types are trusted. No defensive rechecks downstream.
Failure throws an `InvalidProviderConfigError` (or analogue) at the
boundary — never propagates as `Result` past the trust zone.

## 3. Pipeline returns `Result<T, RouterErrorClass>`

Internal pipeline stages (eligibility, policy, ranking, execution) return
`RouterResult<T>` from `src/result.ts`. Errors travel as values, not throws.
The single re-throw site is the AI SDK boundary in
`createLanguageModel().doGenerate()` — every other code path uses `match`
or `andThen` to compose.

## 4. IDs are branded

`ModelId` is a branded type. Mint via `modelId(s: string)` from
`src/types/branded.ts`; never cast a raw string into a `ModelId`. The
smart constructor returns `Result<ModelId, …>`; for trusted compile-time
constants, use `modelIdOrThrow` so bad data fails at module load.

`ProviderName` is a string literal union (no runtime brand needed) — the
type system already covers the misuse cases.

## 5. New DOM globals: extend `src/dom-glue/`

If `navigator.someThing` is needed, add a typed accessor returning
`Result<T, ErrorTag>` to `src/dom-glue/index.ts`. Update its README if
the abstraction style shifts.

---

## Why these rules

- Type assertions silently break invariants; banning them outside one
  bounded zone makes the unsafe surface auditable in seconds.
- Parse-don't-validate compresses the validation/typing/error paths into
  one place. Bugs in input handling stay near the boundary.
- Result-typed pipelines surface every failure mode in the type signature
  — there's no hidden throw to remember.
- Brand types prevent string-typed footguns (registry id ↔ pin id ↔
  user-supplied id confusion).

If a rule blocks legitimate work, the answer is to extend the dom-glue
allowlist or add a schema — not to add `// biome-ignore` or local casts.
