---
name: park-with-a-condition
description: Use when deferring work, writing a TODO, adding a lint suppression or allowlist entry, recording a follow-up, or auditing a board/roadmap that keeps growing. Makes parked work come back instead of rotting. Trigger: /park-with-a-condition, or asks like "what did we forget", "why does this board only grow", "is this still needed".
---

# Park with a condition

Work that is deferred does not come back because someone remembers. It comes
back because something checks.

This skill exists because a board went **1420 → 3858 lines in twelve days**, and
an audit of the repository it belonged to found **75 open items, 23 of which had
no trigger that would ever bring them back.** Of every deferral parked in a
suppression file, **zero** had a condition a machine could evaluate.

## The rule

**A deferral names a CONDITION, never a PLAN.**

The exhibit, measured:

> `// THIS ENTRY EXPIRES WITH THE FIX. Branch `fix/<topic>` owns
> // it; delete this override when that lands.`

That branch was never created. The defect it parked was fixed by a different
route. The lint rule stopped firing. The override and its twenty-five lines of
justification sat there for weeks.

It survived because its trigger named a plan. **The plan evaporated; the
condition was satisfied; nothing ever evaluated the condition.** The condition it
should have named — *"when this rule stops firing on this file"* — had been true
for weeks and was checkable in one command.

Plans are hypotheses about the future. Conditions are facts about the present.
Only one of them can be tested today.

## Conditions that are checkable

Prefer, in this order:

- **a rule goes quiet** — this lint rule no longer fires on this file
- **a symbol is gone** — this function/flag/branch no longer exists in the tree
- **a file is gone**, or a path no longer resolves
- **a count reaches N** — a ratchet, a failure count, a clone family size
- **a test now passes** — named, not "the suite"
- **a date has passed** — weakest, but checkable; use only with one of the above
- **`human`** — explicitly a judgement call, with the question written out

Refuse at authoring time: "when X lands", "after the refactor", "once we have
time", "in a follow-up PR", anything naming a person or a branch.

**Verify the check actually checks.** Two traps measured while building one:
forcing a lint rule on from the command line does **not** beat a suppressing
`overrides` entry — and the override *is* the parked item, so the naive check
reports clean over everything it was built to retire. And a formatter exited 0
while reporting 136 warnings, so an exit-code check would have printed `ok` over
every deferral aimed at it. Read the tool's own output, not its status.

## Four cells, or it is not actionable

Every parked row owes:

1. **what it is** — the defect or decision, in one sentence
2. **the default on silence** — what happens if nobody ever acts
3. **the cost if that default is wrong** — who is hurt, how badly
4. **the condition** — from the list above

A row with the first three and not the fourth is the exhibit in table form. It
reads as diligence and behaves as rot.

## A board is not a log

Boards grow because lanes append and nothing retires. Split them:

- the **board** holds open rows only
- closed material moves to a dated **archive** nothing reads to make decisions

Then **count the board and make the count down-only.** A ratchet is itself a
condition: the number may fall and may not rise, so nobody can add one more
without closing one — and closing is the only way the figure moves. Grandfather
existing debt into the baseline with the reason written *in the baseline file*,
where the diff is the review.

The one thing that legitimately grows a board is **transcription** — recording
work that was already found but lived nowhere durable. Raise the baseline for
that, deliberately and in writing. Never raise it to unblock yourself.

## Durable, and NAMED

Two failures, both found by checking rather than assuming:

- The inventory of everything rotting was itself in a scratchpad keyed by a
  session id, due to be deleted that night. **Review reports, findings files and
  ledgers must live in the repository.** A report left in a session directory is
  enforceable by nothing and provable by no one.
- Once moved in, **nothing referenced it.** A document no always-loaded
  instruction names is a document a fresh session never opens. Point at it from
  the file every session reads.

Write findings to the durable file **as you go**, not at the end. Several agents
died mid-task in one session; the ones that had written incrementally lost
nothing, and the one that had not lost a completed five-of-six attribution.

## Patterns that work

- **Self-retiring entries.** An allowlist that detects its own stale rows and
  refuses to pass until they are deleted. Measured: this is what drove one
  ratchet *down* rather than up.
- **Conditions in the artifact, not the memory.** The stamp, the baseline file,
  the annotation — somewhere a gate reads.
- **Blocking beats warning.** The rotting entry was visible in plain text for
  weeks. Visibility is not a mechanism.

## The audit

Given a board, roadmap, config or codebase:

1. Grep the deferral vocabulary: `TODO`, `FIXME`, `expires`, `delete this when`,
   `until … lands`, `parked`, `deferred`, `owed`, `follow-up`, `left undone`.
2. For each: is there a condition, and is it checkable **today**?
3. **Evaluate every condition now.** Some are already satisfied — those are the
   rot, and they are the finding. Two were, in the first repository audited.
4. For each with no condition: write one, or say plainly it cannot have one and
   mark it `human` with the question.
5. Report: total parked · how many had a checkable condition · how many are
   **ripe right now** · how many have no default and no cost recorded.

A parked item nobody can retire is not deferred work. It is a decision nobody
made, written down as if someone had.
