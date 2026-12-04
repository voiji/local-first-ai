#!/usr/bin/env bash
# The mutation test run, and the only thing that writes a mutation stamp.
#
# Usage:  bun run mutation                      full run over the scope in stryker.config.json
#         bun run mutation --mutate src/x.ts    a filtered run: a report, and NO stamp
#
# WHY A WRAPPER AND NOT JUST `stryker run`. `scripts/check-mutation.mjs --write`
# records the surviving-mutant counts into a tracked baseline beside a commit.
# A report from a filtered run counts a few files, and a report from a dirty tree
# counts a tree no commit names. The stamp is what says "this report is the full
# scope, measured at this commit", so only a full run on a clean tree writes one.
set -uo pipefail
. "$(dirname "${BASH_SOURCE[0]:-$0}")/lib/git-env.sh"
cd "$(git rev-parse --show-toplevel)"

STAMP="reports/mutation/stamp.json"
rm -f "$STAMP"

head_before="$(git rev-parse --short HEAD)"
dirty_before="$(git status --porcelain)"

bunx stryker run "$@"
status=$?
if [ "$status" -ne 0 ]; then
	echo "mutation: stryker exited $status. No stamp was written." >&2
	exit "$status"
fi

if [ "$#" -gt 0 ]; then
	echo "mutation: this run had arguments ($*), so it can be a filtered run. No stamp was written."
	exit 0
fi
if [ -n "$dirty_before" ] || [ -n "$(git status --porcelain)" ]; then
	echo "mutation: the tree is DIRTY, so no commit names what was measured. No stamp was written."
	echo "mutation: the report is still at reports/mutation/mutation.html."
	exit 0
fi
if [ "$(git rev-parse --short HEAD)" != "$head_before" ]; then
	echo "mutation: HEAD moved during the run. No stamp was written." >&2
	exit 1
fi

# The stamp is written by the gate script, which also hashes the report: a stamp
# that named only the commit would still vouch for a report that a later, direct
# `stryker run --mutate one-file` overwrote.
node scripts/check-mutation.mjs --stamp "$head_before" || exit 1
node scripts/check-mutation.mjs
