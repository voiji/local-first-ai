# Oxlint + the vendored `anti-slop` plugin

Installed by `repo-gates` because `oxlint` and `@oxlint/plugins` are both
dependencies of this repo. The plugin is a set of type-honesty rules; the
`slop-check` gate in `bun run gates` runs them:

```sh
bunx oxlint    # no type information, well under a second on most trees
```

## Why it is here

One defect shape keeps costing more than it looks like it should: a type
assertion launders a value past the compiler, a test double falls behind the
real type it stands in for, and nothing says so until a gate goes red *after* a
merge.

A stub that ends `return tool as unknown as RealType` is the usual carrier. The
compiler is blind to it **by construction**: the double assertion is an
instruction to stop checking. A typed lint pass can flag those casts, but as
warnings nobody has to act on. `anti-slop/no-chained-type-assertions` is the same
claim at error strength.

## The disposition — which rules are enforced, and why

The 15 rules split into two tiers.

**Enforced at `error`** — real type-honesty defects:

- `no-chained-type-assertions` — `src/**` only. The laundering rule.
- `no-runtime-typeof` — `src/**`. A `typeof` narrow without a parsed contract.
- `no-unknown-returns` — `src/**`. `unknown` leaking to a caller.
- `no-unsafe-dictionary-type` — `src/**`. `Record<string, unknown>` with no value contract.
- `no-conditional-empty-object-spread` — everywhere. A conditional spread that hides omission.
- `no-object-parameters` — everywhere. A broad `object` parameter.
- `no-reflect-get` — everywhere.

The four `src/**` rules live in one `overrides` entry in `.oxlintrc.json`. If
this repo's production code is somewhere else, change that entry's `files`: a
glob that matches nothing leaves those four rules checking nothing, and oxlint
does not say so.

**Off** — style opinions, kept off rather than half-adopted:

- `require-safety-comment-for-type-assertion` — a `SAFETY:` comment on every `as`
  is ceremony; the laundering rule above is the one that catches real breaks.
- `no-known-value-widening`, `no-shape-in-symbol-names`, `no-unknown-parameters`,
  `no-unknown-type-aliases`, `no-widen-then-assert`, `no-module-mocking`, `no-reflect-apply`.

Each "off" is written out in `.oxlintrc.json` rather than left implicit, so
re-enabling one is a one-line edit and the list of what exists is in the config.

Test code is not in the enforced tier for the laundering rule. Turning it on
there is right for a repo whose doubles are few; in a repo with many stub
factories the fix is a narrow-interface refactor of the production type, not a
per-cast rewrite, so it is a decision and not a default.

## Node version constraint

The plugin entry is a `.ts` file and oxlint loads it with the Node that runs it,
so it needs Node **≥22.18** (native type stripping). On Node 22.6 to 22.17 the
same thing works behind a flag:

```sh
NODE_OPTIONS="--experimental-strip-types --no-warnings" bunx oxlint
```

Bun strips types itself and needs neither.

## Keeping other tools off the vendored files

The plugin directory is kept verbatim so it stays diffable against its upstream,
which means it does not follow this repo's formatting. `.oxlintrc.json` ignores
it. If a formatter or another linter here walks the whole tree, add
`tools/oxlint/anti-slop/**` to its ignore list as well. The files import each
other with explicit `.ts` extensions, so a `tsc` program that includes them
needs `allowImportingTsExtensions`, or an `exclude` for the same directory.

## Provenance

Vendored from [`dmmulroy/anti-slop`](https://github.com/dmmulroy/anti-slop).
`oxlint` and `@oxlint/plugins` must be pinned to the **same exact version**, per
that project's instruction, so an upgrade moves both together: the plugin API
ships with the linter.

The `effect/` sub-plugin is installed only when `effect` is a dependency, and is
**not registered** by default — its rule is Effect architecture policy, which is
a choice for the repo to make.
