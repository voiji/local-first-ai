---
name: earn-the-green
description: Use when a check, test, probe, gate or CI run reports success and that success is about to be believed - before merging on it, reporting it, or closing work. Audits whether a green was EARNED. Trigger: /earn-the-green, or asks like "is this actually verified", "can we trust this pass", "prove the test works".
---

# Earn the green

A green is a claim. Most of the cost of a bad green is paid later, by someone
who trusted it.

This skill is the audit that turns a reported pass into evidence. It exists
because one long session produced **fifteen** distinct unearned greens — in
gates, probes, property tests, CI, and in the fixes written to close earlier
ones. Every single one was caught the same way: by asking what would make this
red, and then making that happen.

## The five questions, in order

Stop at the first one that fails. Each is cheap; the order is by how often it
catches something.

### 1. Did it RUN?

**The exit code is not the verdict. The run's own counts are.**

- A package-script run printed `error: Script not found` and **exited 0**.
- `grep -c` exits **1** when it finds zero matches, so a successful
  conflict resolution chained with `&&` silently skipped the commit after it.
- `biome check` exits **0** while reporting 136 warnings.
- A wrong subcommand prints usage and exits 0. A zero-test run reads as a pass.

Find the line where the tool states what it did — `N passed`, `M files`,
`0 findings` — and read that. If the tool prints no such line, that is itself
the finding.

**Never take an exit code through a pipe.** `cmd | head` reports head's status,
not cmd's. If you must pipe, capture the status first or use `PIPESTATUS`.

### 2. Did it MEASURE anything?

A check that found nothing to compare must not report success.

- A probe counted `FAIL` but not `VACUOUS`, so when the element it samples was
  never drawn it printed `0 FAIL` and exited 0 — structurally unable to fail on
  the bug it was written for.
- A probe accepted a scenario name that did not exist: one aim verdict, nothing
  typed, nothing compared, `0 FAIL`, exit 0. The record said "0 FAIL on all six
  scenarios". Five existed.
- A property test's PRNG had a period-2 low bit, so one of its two markers was
  **never once planted** across 2000 trials. A mutant that broke the predicate
  passed 90/90.

Ask: what is the vacuous path, and does it score? Can this report success having
compared zero things? For a randomised generator, **print the distribution** —
do not assume coverage you did not count.

### 3. Is it AIMED at the fact that is consumed?

The commonest shape: a test exercises a pure predicate ONE LAYER ABOVE where the
value is actually used.

- A refactor's 25 cited tests all called the *other* function. Inverting the new
  gate left every one of them green.
- A method existed with **no caller anywhere**, while the board recorded the row
  as fixed. A method with no caller reads identically to a fix from outside.
- A "fix" was written as prose in a diff; the old code was never replaced, the
  formatter removed the now-unused import, and the reported "3/3 green" measured
  the **old** oracle.

The test: **mutate the production code and watch this check go red.** If it
stays green, it is not aimed at that code. Pin the WIRING, not just the method.

### 4. Could it fail HERE?

A check that cannot go red in this environment is not a check in this
environment.

- A gate launching a browser passed locally forever and failed **every** CI run,
  because CI has no browsers. It could not fail on any machine that would have
  noticed.
- Forcing a lint rule on the command line does **not** beat a suppressing
  `overrides` entry — so a naive "turn the rule on and see" reports clean over
  every suppression it was built to retire.

Ask: what would have to be true for this to go red, and is that reachable from
where it runs?

### 5. Who reads the verdict?

- A real check sat **red for weeks** with genuine errors because it was a script
  nobody had registered in the gate set. A check nothing runs does not exist.
- Findings written to a session scratchpad are enforceable by nothing and are
  deleted with the session.

## Falsify, then falsify differently

Reverting your fix and watching red proves the check notices ABSENCE. It does
not prove the check discriminates.

**Also break it in a plausible, different way.** A recorder placed inside a
per-pointermove setter instead of at the gesture boundary is what someone would
write next — a suite that catches only deletion would pass it. Two falsifications,
two different signatures, is the standard.

## When a green and a red disagree, suspect the instrument

- Three bisect runs all went red — with a `TypeError` in the *test process*,
  meaning the spec never reached the product. Three red runs carrying zero
  information, which look exactly like a result. They were discarded.
- A unit test failed at load 12 and passed 3/3 at load **17**. The higher load
  falsified "it fails when busy" and forced a real cause: it stubbed
  `requestAnimationFrame` but not `performance.now`, so it measured the machine,
  not the tween. **Re-running at a harsher condition is how you tell a flake
  from a defect** — never by re-running until green.

## Audit the new gate against its own delivery

A detector is written by someone who has the blind spot it detects. That makes
the detector's own merge the densest place the defect hides — and in the session
this skill came from, **every mechanism built to catch a defect class contained
that class**:

- the gate runner enforcing "one fact, one place" derived *which gates need a
  browser* in two places, and CI was red for seven pushes on the disagreement
- the duplicate-derivation census shipped its own fix with **zero oracles**
- the anti-rot gate fired on its own merge, catching eighteen conditionless rows
  added by the four lanes merged alongside it
- the clone ratchet's two copies disagreed after a merge, neither side correct
  for the merged tree
- the drift guard refused the very documents that document drift
- this skill's first green-detector matched its own source, because its pattern
  necessarily contains the string it hunts

So: **run the new check against the commit that introduces it, and against the
tree it lands in, before trusting it anywhere else.** If it reports clean on its
own delivery, that is a result to be suspicious of, not relieved by.

## Compare by MEMBERSHIP, never by count

A suite reported identical totals to its baseline while the members had swapped:
one spec started passing, and a real regression started failing. A count is
structurally blind to a balanced miss-plus-add. **Diff the names.**

## Output

For each claim audited, state:

- the verdict line you read, quoted, and where it came from
- which of the five questions it passed, and which you could not answer
- the mutation you applied and what it did
- **CONFIRMED by execution** or **PLAUSIBLE from reading** — never blur them

An unaudited green is reported as unaudited. "Owed" means "not done".
