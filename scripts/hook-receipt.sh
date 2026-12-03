#!/bin/sh
# HOOK RECEIPT — the `receipt` job of lefthook.yml's `commit-msg` stage.
#
# WHY THIS EXISTS. In the origin repo a commit was made with
# `git -c core.hooksPath=/dev/null commit`, on the judgement that hooks were
# irrelevant to a file no linter reads. They were not: that commit carried a
# path reference that resolved to nothing, the pre-commit check that would have
# caught it never ran, and `main` went red on the next full gate run. Every hook
# stage can be switched off from the command line by the person running the
# command, and nothing in the repo could afterwards tell a commit whose hooks
# ran from one whose hooks did not.
#
# This writes the missing fact into the commit itself.
#
# WHAT IT ATTESTS, exactly. Git runs the commit-stage hooks in a fixed order and
# aborts the commit if an earlier one exits non-zero: `pre-commit` (or, for a
# commit made by merging, `pre-merge-commit`), then `prepare-commit-msg`, then
# `commit-msg`. So this script running at all means the commit-stage hook ran
# AND EXITED 0. That implication is git's, not ours, and it is the whole
# mechanism: the receipt is a boolean about the stage, written by the last hook
# in the stage.
#
# WHAT IT CANNOT ATTEST, and why it is one job and not two. It does not name
# WHICH lefthook commands ran inside that stage. `LEFTHOOK_EXCLUDE=<command>`
# switches one command off and leaves this one running, so a receipt can be
# truthful about the stage and silent about a missing command. A sibling job
# cannot fix that — it would be excludable by exactly the same variable — so the
# honest move is to attest the stage and say the gap out loud rather than write
# a job list this script has no way to verify. What lefthook.yml declares is
# lefthook.yml's business, and that file is reviewed.
#
# TRAILER, NOT A NOTE OR A FILE. A trailer is part of the commit object: it
# travels on push, survives a fresh clone with nothing fetched, and cannot be
# added after the fact without rewriting the commit. `git notes` fails the first
# two (notes do not transfer on push by default and are trivially dropped); a
# file the hook maintains is not per-commit at all. The price of the trailer is
# that it must be written AT COMMIT TIME, which is why this is a hook and not a
# repair script.
#
# `git interpret-trailers` rather than an append: the append form puts the line
# in a new paragraph AFTER any trailers already there (`Co-Authored-By:` and the
# like), which stops git parsing those as trailers at all. `--if-exists replace`
# also makes the script idempotent under `git commit --amend`, which re-runs
# this stage.
set -eu

exec git interpret-trailers --in-place --if-exists replace \
	--trailer "Hook-Receipt: lefthook" "$1"
