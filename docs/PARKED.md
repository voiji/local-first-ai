# Parked items — the grammar, and why it is a grammar

A **parked item** is anything in this repo that says "later": a lint suppression
kept until a defect is fixed, a workaround kept until an upstream release, a
baseline number kept until a sweep clears it, a caveat kept until a measurement
lands.

Every one of them carries a machine-checkable condition, and
`scripts/check-parked-items.mjs` **fails the gate set when that condition comes
true**. Not when it is broken — when it is *fixed*, and the paperwork has not
caught up.

## The incident this replaces

In the repo this mechanism came from, a lint config carried an override with 25
lines of justification ending:

> THIS ENTRY EXPIRES WITH THE FIX. Branch `<x>` owns it; delete this override
> when that lands.

That branch was never created. The defect was fixed by another route, the rule
stopped firing, and the override outlived its reason by weeks — retired by hand
only because somebody read it.

The trigger was phrased against a **plan**. A plan is a thing that can
evaporate, and when this one did there was nothing left to evaluate. The
condition — *the rule no longer fires on this file* — had been true the whole
time, and nothing in that repo could tell.

So conditions are written against **what will be true**, never against **who
will do it**.

## The marker

One line, anywhere in a tracked text file:

```
PARKED[<condition>] <what is parked, and what retiring it means>
```

Both halves are required. A marker with no description fails: a condition with
no claim attached tells the next reader nothing about what retiring it costs.

In Markdown, fenced blocks are skipped — which is why this document can print
markers without the gate reading them as real ones.

## The grammar

| condition | satisfied (→ gate FAILS, retire it) when |
|---|---|
| `absent:<path>` | `<path>` is no longer a tracked file |
| `gone:<path>\|<regex>` | `<regex>` no longer matches anywhere in `<path>` |
| `atmost:<path>\|<regex>\|<n>` | `<regex>` matches `<path>` at most `n` times |
| `after:<YYYY-MM-DD>` | today is on or after that date |
| `oxlint-quiet:<rule>\|<glob>` | that oxlint rule reports nothing under `<glob>` **with every suppression of it removed** |
| `biome-quiet:<rule>\|<glob>` | that biome lint rule reports no errors and no warnings under `<glob>` |
| `biome-formatted:<glob>` | `biome format` would rewrite nothing under `<glob>` |
| `human` | never — see below |

`oxlint-quiet` rewrites `.oxlintrc.json` into a temporary config with the rule
forced to `error` and every `overrides` entry that touches it dropped, then lints
`<glob>` against that. Measured: passing `-D <rule>` on the command line does
**not** beat a suppressing `overrides` entry, and since the override is usually
the parked item itself, "would this fire if the suppression were gone" is the
only question worth asking.

`biome-quiet` reads biome's `--reporter=json` summary rather than its exit code,
because biome exits **0** while reporting 136 warnings — a gate that read the
exit code there would print `ok` over every deferral it was pointed at.

The three tool forms run the copy of oxlint or biome this repo installed (its
own bin under `node_modules`), never one a package runner would download. A
repo without that tool, an `oxlint-quiet` with no `.oxlintrc.json` to rewrite,
or a tool that cannot answer, makes the condition **NOT EVALUABLE** and fails
the gate with the reason: a condition nothing here can evaluate can never come
true and can never be seen not to.

Anything that is not in this table is refused when it is typed. There is no
production a branch name fits, which is how the incident above gets caught at
authoring time rather than weeks later.

Refused, with the reason printed:

```
PARKED[when fix/some-branch lands] the override
PARKED[after the next release] the workaround
PARKED[someday] tidy this up
```

## AIM THE CONDITION AT THE DEFECT, NOT AT A SPELLING OF IT

The grammar above checks that a condition is *evaluable*. It cannot check that it is
*aimed*. Both failures are silent and they fail in opposite directions — an unaimed
`gone:` either never ripens or ripens immediately while its subject is alive — so this
section is the part that costs money.

**Measured three times in one session, where this came from:**

1. A row about a script's identity check carried a `gone:` on the line that took the
   identity. The gate reported it **SATISFIED** — retire this row — while the subject
   sat alive. Two errors at once: escaping mangled the pattern, and the aim was wrong
   regardless, because the fix ADDS a watcher and removes nothing, so that `gone:` could
   never ripen even spelled correctly.
2. A row about a user-visible readout keyed on the code that produced the string. It
   reported **SATISFIED** the moment the feature re-landed — because a variable had been
   renamed. The user-visible string was identical and the defect was untouched. Nothing
   changed but a spelling.
3. A board row's condition keyed on a newline and two TAB characters. Re-emitting the
   allowlist it watched with 2-space indentation, byte-identical content, matched zero
   times and reported SATISFIED with all 358 sites alive.

### The rule

**Key on something that changes only when the defect changes.** In rough order of
robustness:

- a **user-visible string or template** with no variable in it — survives every rename;
- a **count** of the thing itself (`atmost:` on the subject, not on its container);
- a **file's existence** (`absent:`), when the fix deletes the file;
- a **code identifier**, LAST — it ripens on a rename, and a rename is not a fix.

And never key on **formatting**: indentation, line breaks, or anything a formatter owns.
A formatter's job is to change those, which makes the condition answer to the wrong tool.

### The check that catches it

Before committing a row, ask the two questions in order:

1. **"If someone FIXES this, does my pattern stop matching?"** If no, the condition never
   ripens and the row is immortal.
2. **"If someone RENAMES or REFORMATS something nearby, does my pattern stop matching?"**
   If yes, the condition ripens on a non-fix and the row retires while the defect lives.

Then — on the main branch, where board rows are written (see "Board writes happen on
the main branch only" below) — run
`node scripts/board-sync.mjs --write` and `node scripts/check-parked-items.mjs` and read
what it says about YOUR row — it evaluates conditions at authoring time, which is the
only reason all three instances above were caught before they shipped. A row that
reports SATISFIED the moment you write it is telling you the aim is wrong, not that the
work is done.

## TWO ROWS MAY NOT SHARE ONE `gone:` CONDITION

From a measured fail-open. Two open rows both carried one `gone:<file>|<function name>`:
one defect whose fix RENAMES that function, and a separate defect that merely lives in
the same file. The rename ripened **both**, so a row whose work had not started was
reported as "close this row".

Every other check here passed on it. Each condition was well-formed, aimed at a real
referent, and honestly satisfied. **The defect is only visible BETWEEN rows**, which is
why it needed its own check — `check-parked-items` refuses two open rows carrying the
same `gone:`.

**Why only `gone:`.** It is the form that is an IDENTITY CLAIM about one deletion, so two
rows claiming it means at most one is aimed at the defect and the other is aimed at a
SPELLING that happens to live nearby — the section above, between rows instead of within
one. The other forms are exempt by measurement, not caution: an `after:<date>` was
shared by twelve rows deliberately (one board review, not twelve dribbled ones) and pins
nothing to a referent; `atmost:` is a ratchet MILESTONE two rows can legitimately await,
where neither fix alone moves the number.

**If one fix really would retire both rows, they are ONE row.** Say so and merge them.

## The two places a condition can live

A marker in a tracked file, as above — and the **`board.condition` cell of an
open board row**: a `bd` issue labelled `board`, read through the tracked
snapshot `docs/board.jsonl` ("The board" below says how a row is written). Both are
read by `scripts/check-parked-items.mjs`, both take the same grammar, and both
are **evaluated**, not merely parsed. A board row whose condition comes true
fails the gate by row id, exactly as a marker fails it by file and line.

Where this came from, a board condition was once checked for syntax and then
thrown away. That is worth stating plainly because it was invisible: the same
string fired from a marker and did nothing from a cell, and nothing
distinguished them by looking.

### Writing a `|` in a board condition

Four of the eight conditions above separate their own arguments with `|` —
`gone:`, `atmost:`, `oxlint-quiet:` and `biome-quiet:`. A board condition is a
JSON string in `bd` metadata, not a Markdown cell, so it takes a **bare** `|`,
exactly as a marker does:

```
bd update <id> --metadata '{"board.condition":"gone:<path>|some-regex"}'
```

The Markdown escape `\|` is **refused by name** (`ESCAPED PIPE IN CONDITION`)
and the row counts as carrying no condition: nothing unescapes it, so it would
reach the evaluator as a path ending in a backslash.

This is worth its own paragraph because getting it wrong used to be silent and
then dangerous: a `\|` condition once arrived with the path ending in a
backslash, that path matched nothing in the repo, and the gate reported the
item **ALREADY SATISFIED** — telling a reader to retire a live deferral. A path
with no history behind it is now reported as NOT EVALUABLE instead, because
"I cannot tell" must never be rendered as "you may delete this".

### A shallow clone cannot answer `absent:` or `gone:` on a deleted file

Deciding whether a missing path was deleted or merely misspelt needs history.
In a depth-1 checkout there is none, so those conditions report **NOT EVALUABLE
HERE** — listed, counted, and not failed.

The installed CI workflow checks out with `fetch-depth: 0`, so CI and the merge
path reach the same verdict. One consequence, stated because it is a real
change in when work is interrupted: a condition can ripen on the main branch
and redden a pull request that never touched it. That is the gate doing its
job, but the author did not cause it, and the fix is to retire the ripe row
rather than to look for something wrong in the diff.

## The board: open work lives in `bd`

A **board row** is a `bd` issue carrying the label `board`. It owes four cells,
and they live in the issue's **metadata**, one key per cell, because metadata is
the one place a gate can read them back without parsing prose:

| cell | metadata key | notes |
|---|---|---|
| what it is | `board.what` | free text; the issue title is a short label for humans and is never read by a gate |
| default on silence | `board.default` | what happens if nobody acts |
| cost if the default is wrong | `board.cost` | |
| condition | `board.condition` | the grammar above, written bare — `gone:<path>\|<regex>` takes a plain pipe in `bd`, the Markdown escape is refused |

Add `needs-human` as a second label when the row is a question only the owner can
answer; `bd list --label board,needs-human` is the **Needs a human** list, and
each entry still carries its default on silence and the cost of that default being
wrong. A row is closed with `bd close <id> --reason "<what closed it>"` — on the
main branch, by the rule below.

```sh
bd list --label board --limit 0                    # the open board
bd list --label board,needs-human --limit 0        # what is waiting on the owner
bd show <id>                                       # prints the four cells (metadata)
bd create --title "<short label>" --labels board \
  --metadata '{"board.what":"…","board.default":"…","board.cost":"…","board.condition":"…"}' \
  --description "<context: where it was found, what measured it>"
bd update <id> --metadata '{"board.condition":"…"}' # edit one cell; other keys are kept
```

Write cells through `--metadata '<json object>'`, not `--set-metadata key=value`:
`bd` stores a `--set-metadata` value that parses as JSON (a number, `true`, `null`)
as that JSON type, and the gate refuses a cell that is not a string.

**The gates read a committed snapshot, not `bd` directly.** `docs/board.jsonl` is the
open board projected out of `bd export` — one line per open `board` issue, the four
cells verbatim, sorted by id. `node scripts/board-sync.mjs --write` rewrites it. It
exists because CI has no `bd` and no Dolt database, and so that every change to the
board shows up as a diff review can see. That diff is made on the main branch, in the
commit that applies a merged lane's owed changes (below), not in the lane's own diff:

- `parked-items` (`node scripts/check-parked-items.mjs`) counts and evaluates the
  snapshot's rows: `openRows` and `rowsWithoutCondition` against
  `scripts/board-baseline.json`, down-only by default, `--write --raise-baseline` with
  a written reason to raise. Every condition is evaluated; a ripe one fails the gate.
- `review-undone` (`node scripts/check-review-undone.mjs`) resolves a
  `-> board: "<phrase>"` disposition in a review or lane report against the
  snapshot's rows, and demands EXACTLY one occurrence.
- `board-sync` (`node scripts/board-sync.mjs`) compares the snapshot with `bd`. On the
  main branch — where merges are made and the gates command is the deciding run — a
  stale snapshot is a failure. On a lane branch it is reported as a `BYPASS` row,
  because every worktree shares ONE `bd` database, and a change made on the main
  branch after the lane branched is not this lane's to commit. Without `bd` on the
  PATH it fails, unless `BOARD_SYNC_BYPASS=1` says out loud that the snapshot was not
  compared. CI skips it by name: no `bd` there.

### Board writes happen on the main branch only

Every worktree shares ONE `bd` database, so a `bd create` or `bd close` made on a
lane is live in every tree at once, and a close stops travelling with the fix that
earned it. So **a lane never writes the board** — no `bd create`, `bd update` or
`bd close` on a board row, and `node scripts/board-sync.mjs --write` refuses off the
main branch. This section is the one place the rule is stated.

A lane records its board changes in its lane report, under a heading spelt exactly
`## Board changes owed`:

- each **new row**: its four cells (what it is, default on silence, cost if the
  default is wrong, condition from the grammar above), plus
  `needs-human` if it is a question for the owner;
- each **close**: the row's `bd` id, the reason, and the commit that fixes it;
- each **edit** to an open row: the id and the new cell text.

A lane review report cannot say `-> board: "<phrase>"` for a row that is only owed:
the phrase is in no row until the main branch applies it. The lane writes
`-> dismissed: owed under ## Board changes owed (<report path>)` instead, naming the
report that lists it.

Whoever merges applies them on the main branch right after the merge, so a close
lands with its fix: `bd create` / `bd close` / `bd update` as listed,
`node scripts/board-sync.mjs --write`, `node scripts/check-parked-items.mjs` (raise
with a written reason if the board grew), and rewrite each
`-> dismissed: owed under …` disposition to `-> board: "<cell text>"` quoting the
row just created. One commit carries the snapshot, the baseline and the rewritten
dispositions. Do it after the `--no-ff` merge and BEFORE the gates run: a row the
lane's fix ripened is red until its close is applied, so the main branch's gates
would fail on it too.

## A deferral may not rest on THE BOARD BEING FULL

Every form in the grammar above is a way of saying *when* a parked item stops
being parked. This section is about a non-reason for parking one in the first
place.

**"I measured this defect and did not board it because the board is down-only
and this lane closed no row" is REFUSED** as a `-> dismissed:` reason, by
`scripts/check-review-undone.mjs`. The board's row count is down-only BY
DEFAULT and not by law — `node scripts/check-parked-items.mjs --write
--raise-baseline` raises it with a written reason, and transcribing a measured
defect is legitimate growth.

**The rule, the census it was measured from, how it keys on the grounds clause
rather than on one phrasing, the measurement that fixes its window, and its one
stated limit all live in that script's own `BOARD-CAPACITY` section, and only
there.** This document points at it and deliberately does not restate it: a
second copy of a rule, in the file every lane reads, becomes the instruction
lanes actually follow, and it drifts.

**Why it belongs in this document at all.** In the origin repo a census found
363 `dismissed` against 76 boarded across 274 reports, and ~10 of those
dismissals named the board's ratchet as the reason. That is this document's
founding incident with the polarity reversed: a suppression outlived its fix
because its trigger was a PLAN, and these defects were never written down at
all because the place to write them down was declared full. Both are a
deferral with nothing that can bring it back, and in both the paperwork was the
only thing anyone could check.

## `human`, and why it is listed rather than refused

Some parked items really do wait on a person: a licensing call, a product
decision, a measurement too expensive to put on the push path. Those take the
literal condition `human`. They never ripen, so they can never fail this gate —
which makes `human` the bypass, and a bypass that leaves no trace is a forgery.

So the gate **lists every `human` item, by file and line, on every run**.

It does not *refuse* them, anywhere. A refusal with no checkable alternative to
offer manufactures proxy conditions, and a proxy dressed as an identity is the
lookalike-predicate defect. Listing puts the choice in front of a reviewer
instead; the count is the thing to drive down.

Separately, inside a **suppression file** an untagged deferral word ("expires",
"TODO", "follow-up", "temporarily", …) is a failure on its own — that is where
the exhibit lived. The list of those files is in
`scripts/check-parked-items.mjs`, written there by the installer from the lint
configs and allowlists this repo had; add one there when you add one. A
deferral word in the past tense or negated ("Was DEFERRED … 0 remaining", "the
allowlist that could not expire") is a record rather than a deferral and is
exempt.

## The board's size is a ratchet

`scripts/board-baseline.json` records how many board rows are open and how many
carry no condition. Both may fall and may not rise:
`node scripts/check-parked-items.mjs --write` lowers them;
`node scripts/check-parked-items.mjs --write --raise-baseline` raises them, on a
clean tree, with the reason written into that file. Raising it to record a
measured defect is legitimate growth (see "A deferral may not rest on THE BOARD
BEING FULL" above).

A new install starts with an empty board and an empty baseline, so the first row
ever added needs that raise. With no board row, no suppression file to scan and no parked marker but
the canary, the gate reports nothing to hold (a `skip`), not as a pass. Where the
installer listed a suppression file (a lint config or an allowlist), the gate
scans it and the canary and reads `ok`.

## What this gate cannot see

- **A deferral outside the suppression files with no marker on it.** The scan
  for untagged deferral words is scoped to the lint configs and allowlists. A
  "follow-up" written into a source comment or a spec is invisible here, on
  purpose: a repo-wide deferral-word scan fires on well over a thousand lines of
  narrative prose, and a gate that fires constantly gets bypassed.
- **Whether the description is true.** `after:2026-01-01` attached to a sentence
  about something else entirely parses, evaluates, and ripens on schedule.
- **Anything only eslint enforces.** `oxlint-quiet` shells oxlint, which costs
  about 0.2s. The eslint equivalent would put a second whole-repo eslint pass on
  the push path, so eslint-shaped conditions are `human` today and say why.

## This document's own parked item

PARKED[after:2099-01-01] Canary. `scripts/check-parked-items.mjs` refuses to report a clean board unless it finds this marker — "found no ripe items" and "found nothing at all" must never print the same way. Retiring it means the gate can go green having scanned zero files.

That canary is also the answer to the obvious objection: this gate's own
deferrals are expressible in its own syntax, or it would be the wrong design.
