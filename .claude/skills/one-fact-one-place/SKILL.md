---
name: one-fact-one-place
description: Use to hunt and collapse duplicate derivations - one fact computed in two places where the copies can silently disagree. Run as a census over a codebase, or before/after any refactor that copies logic. Trigger: /one-fact-one-place, or asks like "find the clones", "why did these two disagree", "audit for drift", "is this derived twice".
---

# One fact, one place

## The defect

**One fact derived in two places, where the copies can disagree and the
disagreement is PLAUSIBLE rather than loud.**

Both copies compute something. Both read correctly in review. When they diverge,
the wrong one yields a *believable* answer — a slightly wrong width, a default that
exists, a count that looks right. That is why a green suite never catches this
class, and why it survives code review by competent people.

The second copy is almost always **correct when written**. It drifts because
something *else* moved. So "was this right when authored?" is the wrong question;
"what has to change for these to disagree?" is the right one.

Two censuses over one codebase found 51 instances. Six shipped as user-visible
defects, including wrong bytes written to a saved file.

## The cure, in order

1. **Delete the copy and derive from the source.** Always try this first.
2. **Collapse to one and let each caller pass what differs.** If two sites need
   *nearly* the same thing, the difference is usually a parameter.
3. **A mechanical link** (a `@mirrors path#symbol` annotation plus a comparator
   gate) — only when the copies genuinely cannot merge, e.g. one carries a
   written per-entry reason the other cannot express.
4. **A ratchet** — a down-only count, for debt too large to clear now.
5. **An allowlist entry with a written reason** — last resort, and see
   `/park-with-a-condition`: it needs a checkable retirement condition.

**Never an invalidation hook.** "When A changes, update B" is a THIRD thing to
keep in sync, and it fails the same way the first two did.

## When a copy legitimately stays

When the *divergence is the feature*. A frozen rectangle that deliberately stops
tracking its source — because the freeze is what the user asked for — is not a
duplicate derivation. Say so explicitly in the census so nobody "fixes" it.

## Where to look — search images from real findings

**Comments that claim the link.** Nearly every drift found sat under a comment
asserting it: *"Same predicate the selection uses"*, *"Matches the parser's copy"*,
*"copied verbatim from"*, *"Byte-for-byte the same derivation"*, *"If one
changes, change both"*. Five true sentences with nothing enforcing any of them.
**Grep the vocabulary of claimed agreement — it is the highest-yield search.**

**Lookalike predicates.** Two functions answering *almost* the same question,
diverging on a rare input. Look at `is*` / `can*` / `should*` / `needs*` /
`has*` with a near-twin. One pair differed only on an unresolvable member; the
reachable input was a null hole written by a recovery path. **No gate sees this
shape — it is found by reading pairs and asking for the disagreeing input.**

**Two encodings of one quantity.** A count of group sizes added to a count of
*excess* copies; a stamp range documented 0–255 that is 0–1. The arithmetic
looks fine until something enforces the other unit.

**Oracle-versus-production drift.** A reference implementation in tests that
clamps where production does not. No gate knows a file has a reference role.

**Facts that are not symbols.** Breakpoints, magic numbers with shared meaning,
string literals that must match a value elsewhere, paths asserted twice,
ordering assumptions. These cannot carry an annotation — a media query has no
declaration to name — so they need a grep-based ratchet or a shared token.

**Hand-maintained parallel arrays.** Any `NAMES` / `VALUES` / `REASONS` triple.
One such set silently disagreed about which gates need a browser and turned CI
red for seven consecutive pushes.

**Cross-language duplication.** A value in CSS and in TypeScript. Usually
invisible to every tool in the project.

**Doubles and stubs.** A test double of a type the project owns re-declares that
type's surface. When the real type widens, the double silently does not — and a
chained cast (`as unknown as T`) switches off the only check that would notice.

## Method

1. **Rank already-drifted first.** A copy that is *currently wrong* beats a copy
   that merely could be. Report those with what the user sees.
2. **Every finding needs a failure scenario**: which input makes the copies
   disagree, and what breaks when they do. A finding without one is a tidiness
   note — label it and rank it below. This is the difference between a census
   someone acts on and a list someone skims.
3. **Verify before listing.** Records go stale: items recorded as open are often
   already closed. Check the code, not the note.
4. **Grep finds the string, not the fact.** Two occurrences of `999px` are only a
   duplicate derivation if they derive the same thing — one was a breakpoint
   driving both halves through a variable, the other a border radius that
   happened to share a number.
5. **Keep a "checked and found clean" section.** It stops the next pass
   re-sweeping, which makes it the highest-value part of the document — and the
   least likely to ever be re-examined, so be sure of it.
6. **Fix what is cheap and clearly right; cost the rest.** A census whose
   findings are trustworthy is worth more than a half-finished sweep.

## Traps, each paid for

- **The fix ships with no oracle.** A collapse cited 25 existing tests; all 25
  called the *other* function, so inverting the new gate left them green. **When
  you collapse two derivations, the test must exercise the collapsed one** — and
  mutate it to prove that it does. See `/earn-the-green`.
- **The tooling reproduces the defect it targets.** Expect this and check for it:
  two drift gates shared a near-duplicate normaliser; a ratchet was nearly
  written as a ceiling instead of an equality; two ratchet files disagreed after
  a merge with neither side correct for the merged tree.
- **Merging is where cross-lane drift surfaces** — and the danger is the files
  that auto-merge QUIETLY, not the conflicts. One lane deleted a duplicated
  function while another annotated both copies as mirrors; both were correct
  alone, and taking the annotation side would have silently restored the deleted
  function. **Type-check after every merge, and read the quiet files.**
- **A ratchet means "do not add more", not "there are none."** Do not report a
  green ratchet as an absence of debt.
- **Collapsing can be the wrong call.** One "obvious" merge of two fallback
  paths would have moved inputs onto a path whose companion defect was
  knowingly unfixed — reintroducing a just-fixed bug. Check what each copy's
  callers depend on before merging them.

## Mechanising it afterwards

A census is a moment; gates are the durable half. Worth building, in rough order
of value per line:

- **duplicate declaration bodies**, hashed and ratcheted — and point it at
  `src/`, not only `tests/`. In one project every already-drifted finding lived
  in `src/`, where no duplication gate had ever looked.
- **`@mirrors path#symbol`** plus a comparator, for pairs that cannot merge.
  Annotate only genuine byte-identical pairs: an annotation on a near-twin is a
  false claim the gate then enforces forever.
- **chained-type-assertion ratchet**, since a laundering cast is how a double
  stops tracking what it doubles.
- **token/config parity**, for values that must match across files or languages.

Then report what the gates structurally *cannot* see — that list is as valuable
as the findings, and it is where the next census starts.
