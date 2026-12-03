---
name: latent-affordances
description: Two-pass strategic reflection over a codebase — inventory what was actually built as general capabilities, find latent affordances (built-but-unleveraged reuse), surface convergence debt, and apply the "scissors test" (what new category of thought would the finished tool create). Grounded in full git history, not memory. Use when the user asks to reflect on what we've built/enabled, find unleveraged capabilities, do a strategic review of a project, ask "what should we build next" at the vision level, or invokes /latent-affordances.
---

# Latent Affordances — history-grounded strategic reflection

Produce a reflection that changes the roadmap, not a summary that flatters it.
The output is an argument about what the project *actually is*, what it has
already paid for but not spent, and what one-or-two things would create a new
category of thought for its users.

## The two-pass structure (do not collapse into one)

**Pass 1 — from working memory.** Before reading anything, write the reflection
from what you currently believe: what was built, what's latent, what's missing.
Commit to concrete claims (counts, names). This pass exists to be corrected.
*Fresh agent with no beliefs about this project?* Use the institutional memory
as your stand-in — the project memory notes (MEMORY.md + linked files) and
CLAUDE.md, and NOTHING else — then write Pass 1 from those. If neither exists,
say so and write Pass 1 from the repo README alone.

**Pass 2 — from evidence.** Then read the record and re-reflect:

```bash
git log --oneline --reverse            # the WHOLE history, oldest first — read ALL of it
```

Do not shortcut to recent commits — the oldest arcs are precisely where dormant
assets hide (memory decays with commit age; forgottenness ≈ dormancy). Also
skim: roadmap/architecture docs, design-doc trails in commits, and the module
inventory — EVERY core the repo has (src trees, lib trees), not just one.
Group commits into **arcs** (a sustained multi-commit effort toward one
capability), not features.

**Contamination rule.** If the history or docs contain a PRIOR run of this
reflection (a "REFLECTION" section, a commit naming theses/engines): treat it
as evidence that reflection happened, quarantine its content (skip reading the
section body), and disclose any accidental exposure in your output. Never let
the previous answer become this run's answer.

**The diff between passes is a first-class finding.** Whatever Pass 2 reveals
that Pass 1 forgot is, by construction, a *dormant asset* — paid for, absent
from the team's working model, and therefore the most likely site of unspent
leverage. Name these explicitly.

## The lenses (apply each, in order)

1. **Engine inventory.** Restate every arc as a *general capability* ("a rules
   engine: parse → evaluate → explain"), never a feature list ("dark mode"). Ask
   of each: what ELSE can this do that nothing currently asks it to do?
2. **Latent reuse, ranked.** Latent affordance = existing capability × unserved
   use-case, where the missing part is plumbing/UI, not physics. Rank by
   leverage (user value ÷ new machinery required). "Nearly free" beats "big".
3. **Convergence debt.** Find the same problem solved twice in different
   subsystems (history makes this visible; memory hides it). Each duplication
   is an unmade architectural decision — name the decision, don't just note it.
4. **Values archaeology.** Commit messages reveal the project's operating
   values (e.g. "honest degradation", "never guess before an irreversible
   op", "no silent failures"). These values are themselves a product differentiator — say what
   user-facing promise they add up to.
5. **The scissors test.** Scissors don't just cut — they create "cut" as a
   category people think in. Ask: if this tool were finished, what new way of
   thinking would it give its users? Phrase it as a short thesis ("every change is
   reversible"). Then sort all candidate work into: creates-the-category /
   completeness / dilutes-the-thesis (**non-goals — always name some**).

## Output contract

- Lead with the corrected inventory (Pass 2), flagging what Pass 1 missed.
- Latent-reuse list: ranked, each item = capability + unserved use-case + why
  it's cheap. No unranked laundry lists.
- One clear thesis (or two) from the scissors test, with the 2–3 gaps that
  stand between here and it, in leverage order.
- Explicit non-goals.
- Budget: ≈ a page per lens, ranked lists ≤ 8 items — selectivity IS the
  analysis; a laundry list means the ranking work wasn't done.
- **Persist it, twice.** (1) The full reflection goes into the project's
  durable doc (ROADMAP, ARCHITECTURE, docs/) with dates and commit anchors —
  an unrecorded reflection evaporates; ask where if no obvious home exists.
  (2) The Pass-1-vs-Pass-2 DIFF also goes into agent/project memory — the diff
  is a list of what memory failed to retain, so memory is where the fix belongs.

## Anti-patterns

- Feature tour instead of capability inventory (symptom: output mirrors the
  changelog).
- Claiming capability that isn't actually built — every inventory item needs a
  commit/file anchor.
- Skipping Pass 1 "to save time" — then the diff, the highest-signal finding,
  never exists.
- A missing-work list with no thesis: gaps only matter relative to the
  category the tool is trying to create.
- Scope creep past the product's station ("this is a todo app, not a
  compiler") — the thesis bounds ambition as much as it directs it.
