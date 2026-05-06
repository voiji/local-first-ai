# The additivity test for design cuts

When deciding whether to cut a feature from a v1 design, there's a cheap and reliable test: can it be added back later as a purely additive change?

If yes — the cut is safe. The thing you're removing today doesn't constrain what you can ship tomorrow.

If no — the cut is wrong, regardless of how well-justified it seems. The contract you'd break later is the contract you're shipping now. You can't actually un-cut it without forcing existing consumers to migrate.

This is the test that catches premature commitments and false simplifications.

## How it works

For each candidate cut, ask: in the world where v1 ships without this and v1.5 wants to add it back, does any consumer code break?

- Code that compiled in v1 still compiles in v1.5.
- Behavior consumers relied on in v1 still works in v1.5.
- The new feature appears as additional optional fields, additional methods, or new events — never as renames, narrower types, or changed defaults that affect existing call sites.

If all three hold, the cut is additive-safe. Ship without it.

## Worked examples

**`task` enum (cut, additive-safe).** Removing required upfront task declaration is fine because adding it back later is purely additive: an optional `task?: Task` config field that overrides the inferred capability requirements. Existing code without `task` keeps working; new code can opt in.

**`Signal<T>` contract (kept, NOT additive-safe to change).** The contract — `get()` returns immutable snapshots, `subscribe` fires only on change — looks like an internal detail but is actually a public commitment. Changing it later breaks every consumer that depended on the original semantics. Ship the right contract from day one.

**`limits.cost: 'medium'` default (kept as default, NOT additive-safe to relax).** Defaulting to `'medium'` excludes frontier-class cloud models. Relaxing this default later (say, to `'any'` for "consistency") would silently change consumer behavior on upgrade — calls that used to never hit Opus would suddenly start hitting it. Defaults are part of the contract; changing them later is breaking even if the type signature stays the same.

**Three local engines → WebLLM only (cut, additive-safe).** The consumer's API is `local: true`. Adding more engines internally is additive — `local: true` will pick from a wider pool — without any consumer code changing. The cut survives because the API didn't expose the engine choice.

**`ambition: 'default' | 'high'` narrowness (kept narrow, additive-safe to extend).** Two values are enough for v1. If v1.5 adds `'low'` for tiny-model use cases, existing code that uses `'default'` and `'high'` is unchanged. Extending an enum upward or downward is purely additive when callers don't rely on the enum being exhaustive.

## The reverse test

The same logic applied in reverse catches over-eager additions. When considering whether to add a new feature, ask: is removing it later safe?

If yes — addition is low-risk. You can experiment.

If no — addition is high-risk. Removal would break consumers; you'd be stuck supporting whatever shape you ship.

This catches additions disguised as small ones. A new method that takes a callback consumers might come to depend on; an event kind that becomes part of consumer telemetry pipelines; a config field that interacts subtly with other fields. Each looks small at addition time; each is sticky at removal time.

## Why this beats "design carefully and decide"

The honest version of every design cut decision is: you don't know whether v1.5 will need this. You're guessing. The additivity test acknowledges the guess and asks instead about the *cost of being wrong*.

If you cut something that's additive-safe and it turns out you needed it: small cost, easy fix.

If you cut something that's not additive-safe and it turns out you needed it: large cost, breaking change, migration pain.

The asymmetry tells you which guesses to take. Cuts that are additive-safe are cheap to make wrong. Cuts that aren't are expensive to make wrong. Bias toward making the cheap mistakes; protect against the expensive ones.

This is the test that lets you ship narrow without paranoia. Most cuts are additive-safe. The ones that aren't are exactly the ones you should think hardest about — and usually keep.
