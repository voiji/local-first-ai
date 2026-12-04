#!/usr/bin/env bash
# The pre-push gate set, run as a COMMAND rather than as a git hook.
#
# Installed by `repo-gates`. Edit the NAMES/CMDS arrays freely — they were
# generated from this project's package.json at install time, not carved in
# stone.
#
# WHY IT IS A COMMAND AND NOT A HOOK. Git resolves the remote refs BEFORE it
# invokes `pre-push`, so a long-running hook leaves that connection idle — and a
# push whose hook runs long is killed by SIGPIPE (exit 141) having transferred
# NOTHING, with every command reporting green and git printing no message at
# all, because a signalled process has none to print. Measured in the repo this
# came from: a stub hook containing only `sleep 120; exit 0` reproduces the 141;
# `sleep 40` does not. Nothing about the commands themselves is required.
#
# So the gates live here and the hook became a stamp check
# (scripts/check-gates.sh). Same coverage, no connection held open, and the push
# itself is milliseconds. It also keeps the reason for putting them in a hook at
# all: gates nothing runs become session artefacts — "they worked, and then no
# command ran them".
#
# Usage:  bun run gates   (then `git push`)
#         bash scripts/gates.sh --ci        (CI: no stamp, and the named skips below)
#         bash scripts/gates.sh --no-stamp  (every gate runs, nothing is written)
#         GATES_SERIAL=1 bash scripts/gates.sh   (no background gate: every row in series)
#         GATES_BG_NICE=<0-19> bash scripts/gates.sh   (niceness of the background gate)
#
# ── WHY CI RUNS THIS SCRIPT ─────────────────────────────────────────────────
# In the repo this came from, the CI workflow once ran four hand-copied
# commands while this file declared thirteen gates. Seven ran only on a
# developer's laptop and nowhere else, and nothing said so, because the two
# lists were two independent derivations of "the gate set" with no mechanical
# link.
#
# The hole was not theoretical. The stamp check fails closed, but its ENTIRE
# coverage depends on someone having typed the gates command. CI is the only
# path nobody can forget to walk, and it was running a strict subset.
#
# So CI invokes this script. There is ONE list of gates, in one file, and a gate
# added below runs in CI the moment it lands. The `--ci` flag does exactly two
# things: it skips the stamp (the stamp names a commit in a THROWAWAY runner's
# git dir, so writing one is meaningless there), and it skips the gates named in
# CI_SKIP_NAMES, BY NAME, WITH A REASON, and only after asserting each name is
# really a gate. A gate that cannot run in CI must be visible as a skipped row
# in the output; the thing this replaces was seven gates that were invisible in
# it.
set -uo pipefail
# REPOSITORY DISCOVERY FROM CWD, BEFORE THE FIRST git COMMAND. A GIT_DIR in the
# environment makes `git rev-parse --git-dir` below name ANOTHER repository,
# which puts this run's stamp in a git dir that describes a tree nobody checked
# out. See scripts/lib/git-env.sh.
. "$(dirname "${BASH_SOURCE[0]:-$0}")/lib/git-env.sh"
cd "$(git rev-parse --show-toplevel)"

NO_STAMP=0
CI_MODE=0
USAGE="Usage: gates.sh [--ci | --no-stamp]"
while [ "$#" -gt 0 ]; do
	case "$1" in
	--ci)
		CI_MODE=1
		NO_STAMP=1
		;;
	--no-stamp) NO_STAMP=1 ;;
	*)
		echo "gates: unknown argument '$1'. $USAGE" >&2
		exit 2
		;;
	esac
	shift
done

# WHERE bd OWNS THE GIT HOOKS (core.hooksPath = .beads/hooks) bd's shims run
# nothing when `bd` is not on PATH, the chained pre-commit and pre-push jobs
# included, so on such a machine a push with no gate stamp goes through. That is
# the documented residual, not something this script can close: it warns, here
# and again beside the stamp line, and never changes an exit status. One wording.
bd_warning=""
if [ "$CI_MODE" -eq 0 ] && ! command -v bd >/dev/null 2>&1; then
	hooks_dir="$(git rev-parse --git-path hooks)"
	for h in pre-commit pre-push; do
		if grep -q '^# --- BEGIN BEADS INTEGRATION' "$hooks_dir/$h" 2>/dev/null &&
			grep -q '^# repo-gates:lefthook-chain' "$hooks_dir/$h.old" 2>/dev/null; then
			bd_warning="repo-gates: bd is not on PATH.
  On this machine the pre-commit and pre-push checks did not run, so a push without a green gate stamp will not be refused here.
  Install bd or put it on PATH: brew install beads (https://github.com/gastownhall/beads)."
		fi
	done
fi
if [ -n "$bd_warning" ]; then echo "$bd_warning" >&2; fi

# Cheapest first, so a failure costs seconds rather than minutes.
NAMES=(dedupe-check biome-check slop-check no-cast ci-skips e2e-discovery e2e-freshness red-arms hook-receipts board-sync parked-items review-undone lane-pending breakpoints mirrors test-clones type-laundering baseline-commits temp-dirs mutation-score benchmarks-lock type-check test build check-bundle)
CMDS=(
	"bun dedupe --check"
	"bunx biome check"
	"bunx oxlint"
	"bun run lint:no-cast"
	"node scripts/check-ci-skips.mjs"
	"bash scripts/e2e-integrity.sh"
	"node scripts/check-e2e-freshness.mjs"
	"node scripts/check-red-arms.mjs"
	"node scripts/check-hook-receipts.mjs"
	"node scripts/board-sync.mjs"
	"node scripts/check-parked-items.mjs"
	"node scripts/check-review-undone.mjs"
	"node scripts/check-lane-pending.mjs"
	"node scripts/check-breakpoints.mjs"
	"node scripts/check-mirrors.mjs"
	"node scripts/check-test-clones.mjs"
	"node scripts/check-type-laundering.mjs"
	"node scripts/check-baseline-commits.mjs"
	"node scripts/check-temp-dirs.mjs"
	"node scripts/check-mutation.mjs"
	"bun run verify-benchmarks"
	"bun run typecheck"
	"bun run test"
	"bun run build"
	"bun run check-bundle"
)

# ── The CI skip list, and why it is asserted rather than trusted ────────────
# A gate named here does not run under `--ci`. Every entry carries a reason, in
# the parallel array below (one quoted string per name, same order), and the
# output prints "skip (ci)" for it — an absence you can SEE, which is the whole
# difference between this and a gate that is silently missing from the CI
# workflow.
#
# The assertion under it is the load-bearing part. Without it this list is a
# second description of the gate set, free to name a gate that no longer
# exists (skipping nothing, reading as coverage) or — the one that matters — to
# quietly acquire a gate someone found inconvenient in CI. A name here that is
# not in NAMES is a hard error, so the list cannot rot in either direction.
#
# The installer names a skip only for a gate it added that cannot run on a CI
# runner, and writes the reason beside the name. Two kinds of reason: the gate
# reads a per-worktree stamp a fresh clone cannot have, or it reads a tool a
# runner does not have (the issue tracker, say). Which of them are named depends
# on what was installed here; when none was added, the list is EMPTY. The installed workflow gives the gates full history and the
# commit a developer made, which is what the other gates the installer adds
# need. A gate that still cannot run on a runner (this project's `test` or
# `build` launching a browser, say) is yours to add here, with its reason;
# scripts/check-ci-skips.mjs refuses a browser gate that is missing from this
# list.
# Keep CI_SKIP_NAMES on ONE line; scripts/check-ci-skips.mjs reads it.
CI_SKIP_NAMES=(e2e-freshness board-sync)
CI_SKIP_WHY=(
	"reads a stamp in the WORKTREE's git dir, and a CI runner is a fresh clone that has never run a browser: the gate would fail closed on every run with a browser-reachable change, for a true reason that means nothing there. Same argument as --ci skipping the stamp WRITE. The e2e claim is checked where the e2e run can happen: a developer's machine, before a push."
	"compares the tracked board snapshot docs/board.jsonl with the bd database, and a CI runner has neither bd nor the Dolt data behind it (it lives under refs/dolt/data, which checkout does not fetch) - the gate would fail closed on every run, for a true reason that means nothing there. The snapshot CONTENT is still judged in CI, by parked-items and review-undone; only its agreement with bd is not, and that is decided where bd is: the gates command on the main branch before a push, which is strict about it."
)

# ── The background gate ────────────────────────────────────────────────────
# The installer may mark ONE gate here as allowed to run in the BACKGROUND, while
# the other gates run in series; it marks the project's unit-test gate, the slow
# one, and names none when the plan has no such gate. An empty BG_ROW is the
# serial runner, exactly. The marked gate starts before the first row, its output
# goes to $LOGDIR/<name>.log and not the terminal, and its row is printed at its
# OWN place in the table, with its real result and duration, waiting for it there
# if it has not finished. The job runs in its own process group. A row that fails
# stops the job (its whole group: TERM, then KILL after 5s) and the job is reported
# as stopped, never as ok. `--ci` and GATES_SERIAL=1 run every row in series.
# GATES_BG_NICE (0-19, default 0) sets the job's niceness. No row cache is read or
# written here, and no gate is prepared before the job starts: the gate must not
# depend on another row's output, nor write what another row reads.
#
# SIGNALS. Serial rows run in the foreground, as they always did: same stdin,
# terminal and process group, and the runner never signals one. Only the job is
# managed. While it runs, traps on EXIT, INT, TERM, QUIT and HUP stop it (its group:
# TERM, then KILL after 5s) and end the runner: 130 on INT, 143 on TERM, and by the
# same signal on HUP, and on QUIT where bash lets a script die of it (bash 3.2 does; bash
# 5.3 starts with QUIT ignored and ignores it again after `trap - QUIT`, so there the
# runner ends by `exit 131`, the status of a death by signal 3). Its row, at its turn, drops the traps; with no job
# there are none. Ctrl-C at a terminal reaches the running row directly: the row
# handles it, returns, and the runner stops the job at once. A signal sent to the
# runner's process alone is acted on when the current row returns, because bash runs
# a trap only after a foreground command ends; between rows at once, and while
# waiting for the job at its turn within 0.1s. One visible difference on Ctrl-\: the runner outlives
# the QUIT long enough to stop the job, so bash 3.2 prints `Quit: 3` (bash 5: `Quit`) for the row that
# died of it. Not reached: a process that leaves the job's group (setsid), and a
# runner killed by KILL, which no trap sees.
# GATES_TEST_BG_GRACE (whole seconds, default 5) shortens the grace; it exists for
# this script's tests only.
BG_ROW=test

# NAMES/CMDS and the skip pair are four hand-maintained arrays, which is four
# chances to fall out of step. A mismatch would run the wrong command under the
# right name, or skip a reasonless gate. Milliseconds to check; refuse to run
# rather than report on a set that does not exist.
if [ "${#NAMES[@]}" -ne "${#CMDS[@]}" ]; then
	echo "gates is BROKEN — ${#NAMES[@]} names but ${#CMDS[@]} commands." >&2
	exit 1
fi
if [ "${#NAMES[@]}" -eq 0 ]; then
	echo "gates is BROKEN — the gate set is EMPTY, which would report as a clean run." >&2
	exit 1
fi
if [ "${#CI_SKIP_NAMES[@]}" -ne "${#CI_SKIP_WHY[@]}" ]; then
	echo "gates is BROKEN — ${#CI_SKIP_NAMES[@]} CI skips but ${#CI_SKIP_WHY[@]} reasons." >&2
	echo "Every skip states why, or it is not a decision, it is an omission." >&2
	exit 1
fi
# The `-gt 0` guard is not defensive tidiness: under macOS's /bin/bash (3.2)
# with `set -u`, expanding an EMPTY array as "${A[@]}" is an unbound variable
# and kills the script before a single gate runs. An empty CI_SKIP_NAMES is this
# mechanism's intended END STATE (every gate runnable in CI), so without this
# the reward for finishing the job is a gate runner that will not start.
if [ "${#CI_SKIP_NAMES[@]}" -gt 0 ]; then
	for skip in "${CI_SKIP_NAMES[@]}"; do
		found=0
		for n in "${NAMES[@]}"; do [ "$n" = "$skip" ] && found=1; done
		if [ "$found" -eq 0 ]; then
			echo "gates is BROKEN — CI_SKIP_NAMES lists '$skip', which is not a gate." >&2
			echo "Either it was renamed (fix the entry) or deleted (delete the entry)." >&2
			exit 1
		fi
	done
fi

BG_NICE="${GATES_BG_NICE:-0}"
if ! [[ "$BG_NICE" =~ ^[0-9]+$ ]] || [ "$BG_NICE" -gt 19 ]; then
	echo "gates: GATES_BG_NICE must be a whole number from 0 to 19, not '$BG_NICE'." >&2
	exit 2
fi
BG_GRACE="${GATES_TEST_BG_GRACE:-5}"
if ! [[ "$BG_GRACE" =~ ^[0-9]+$ ]]; then
	echo "gates: GATES_TEST_BG_GRACE must be a whole number of seconds, not '$BG_GRACE'." >&2
	exit 2
fi
BG_IDX=""
if [ -n "$BG_ROW" ]; then
	for i in "${!NAMES[@]}"; do [ "${NAMES[$i]}" = "$BG_ROW" ] && BG_IDX="$i"; done
	if [ -z "$BG_IDX" ]; then
		echo "gates is BROKEN — BG_ROW names '$BG_ROW', which is not a gate." >&2
		echo "Either it was renamed (fix the entry) or deleted (empty BG_ROW)." >&2
		exit 1
	fi
fi

ci_skip_reason() {
	for j in "${!CI_SKIP_NAMES[@]}"; do
		if [ "${CI_SKIP_NAMES[$j]}" = "$1" ]; then
			printf '%s' "${CI_SKIP_WHY[$j]}"
			return 0
		fi
	done
	return 1
}

LOGDIR="$(git rev-parse --git-dir)/gates-logs"
mkdir -p "$LOGDIR"
started=$(date +%s)
failed=""
bypassed=""
skipped=""

BG_PID=""
BG_SECS=""
BG_STOPPED=0
# bg_done — exit 0 once the job's command has ended: the job writes its result file
# only then. bash reaps a finished job by itself, after which its pid, and so its
# group id, can belong to someone else, so a finished job is never signalled.
bg_done() { [ -n "$BG_SECS" ] && [ -s "$BG_SECS" ]; }
# bg_stop — stop the job while its command still runs: TERM to its group, then KILL
# once the grace has passed by the clock (SECONDS counts whole seconds, so 5s lasts 5
# to 6s); reap it and say nothing. Sets BG_STOPPED=1 when it had to stop it. A signal
# that lands between the job's `&` and `BG_PID=$!` finds it through $!, which is
# empty until then: the only other `&` is bg_turn's sleep, while BG_PID is set.
bg_stop() {
	local end
	if [ -z "$BG_PID" ] && [ -n "$BG_SECS" ]; then
		set +u
		BG_PID="$!"
		set -u
	fi
	if [ -n "$BG_PID" ] && [ -n "$BG_SECS" ]; then
		{
			if ! bg_done; then
				BG_STOPPED=1
				kill -TERM -- "-$BG_PID"
				end=$((SECONDS + BG_GRACE))
				while [ "$SECONDS" -le "$end" ] && kill -0 -- "-$BG_PID"; do sleep 0.1; done
				kill -KILL -- "-$BG_PID"
			fi
			wait "$BG_PID"
		} 2>/dev/null
		BG_PID=""
	fi
	[ -z "$BG_SECS" ] || rm -f "$BG_SECS"
	BG_SECS=""
}
# on_signal <status> <signal> — stop the job, then end: 130 on INT, 143 on TERM, and
# by the same signal again on QUIT and HUP, as the runner ends without a job. Further
# signals are ignored while the stop runs.
on_signal() {
	trap '' INT TERM HUP QUIT
	bg_stop
	trap - EXIT
	case "$2" in
	QUIT | HUP)
		trap - "$2"
		kill -"$2" "$$"
		;;
	esac
	exit "$1"
}
# bg_turn — the job's row, at its place: wait for the job, set `s` back by the job's
# duration so the row prints it, drop the traps (nothing is left to stop), and return
# the job's status. It waits in steps of 0.1s and not with one `wait`: bash 3.2 runs a
# trap that lands just before `wait` blocks only when the job ends (seen under load).
# Each step is a background sleep and a `wait`, as a foreground sleep can make bash
# drop a SIGINT that the sleep did not die of. BG_SECS is cleared first, so a signal
# in between never has bg_stop take $!, now that sleep's, for the job.
bg_turn() {
	local secs rc f
	while ! bg_done && kill -0 "$BG_PID" 2>/dev/null; do
		sleep 0.1 &
		wait "$!"
	done
	wait "$BG_PID" 2>/dev/null
	read -r secs rc <"$BG_SECS" || { secs=0; rc=1; }
	f="$BG_SECS"
	BG_SECS=""
	BG_PID=""
	rm -f "$f"
	trap - EXIT INT TERM HUP QUIT
	s=$(($(date +%s) - secs))
	return "$rc"
}

if [ "${GATES_SERIAL:-0}" != 0 ] || [ "$CI_MODE" -eq 1 ]; then
	BG_IDX=""
fi
if [ -n "$BG_IDX" ]; then
	BG_SECS="$(mktemp "$LOGDIR/.bg-secs.XXXXXX")" || BG_IDX=""
fi
if [ -n "$BG_IDX" ]; then
	# The traps exist only while the job runs: with no job this is the serial runner.
	trap 'bg_stop' EXIT
	trap 'on_signal 130 INT' INT
	trap 'on_signal 143 TERM' TERM
	trap 'on_signal 129 HUP' HUP
	trap 'on_signal 131 QUIT' QUIT
	# `set -m` gives the job its own process group, so one signal reaches its children.
	# On macOS bash's child can lose a race with the parent's setpgid and print `child
	# setpgid (<pid> to <pid>): Operation not permitted` here, rarely (12 in 4,000
	# launches); the job still leads its own group. Silencing it with a redirection
	# around the `&` would leave the runner's stderr open in the job.
	set -m
	(
		s=$(date +%s)
		nice -n "$BG_NICE" sh -c "${CMDS[$BG_IDX]} < /dev/null" >"$LOGDIR/$BG_ROW.log" 2>&1
		rc=$?
		echo "$(($(date +%s) - s)) $rc" >"$BG_SECS"
		exit "$rc"
	) </dev/null >/dev/null 2>&1 &
	BG_PID=$!
	set +m
fi

for i in "${!NAMES[@]}"; do
	name="${NAMES[$i]}"
	if [ "$CI_MODE" -eq 1 ] && reason="$(ci_skip_reason "$name")"; then
		printf '  %-22s skip (ci) — %s\n' "$name" "$reason"
		continue
	fi
	printf '  %-22s ' "$name"
	s=$(date +%s)
	if [ "$i" = "$BG_IDX" ]; then
		bg_turn
	else
		# `< /dev/null` so a gate that reads stdin cannot swallow the terminal's.
		sh -c "${CMDS[$i]} < /dev/null" >"$LOGDIR/$name.log" 2>&1
	fi
	code=$?
	if [ "$code" -eq 0 ]; then
		# A BYPASSED GATE MUST NOT PRINT `ok`. This loop redirects every gate's
		# stdout into $LOGDIR, so a gate that waives its own claim through an
		# escape hatch, however loudly it says so, says it into a file nobody
		# re-reads: the summary row reads `ok`, the stamp is byte-identical to an
		# honest one, and the push sails through.
		#
		# THE DETECTION IS THE GATE'S OWN LAST LINE, `BYPASS: <msg>`, and not a
		# name-plus-env-var pair written here, which would be a second derivation
		# of "this gate was bypassed" living in a different file from the gate that
		# knows. A gate that waives its own claim says so on its last line of
		# stdout, exits 0, and this loop renders and RECORDS it without knowing
		# the gate's name or its variable.
		if bypassmsg="$(tail -1 "$LOGDIR/$name.log" | sed -n 's/^BYPASS: //p')" && [ -n "$bypassmsg" ]; then
			printf 'BYPASS %3ss  — %s\n' "$(($(date +%s) - s))" "$bypassmsg"
			bypassed="$bypassed $name"
		# A GATE THAT MEASURED NOTHING MUST NOT PRINT `ok`. Same argument as the
		# bypass above, generalised: a gate whose last log line begins `SKIP: `
		# ran but had nothing to measure, and that absence belongs in the summary
		# where it can be SEEN, next to the `skip (ci)` rows.
		elif skipmsg="$(tail -1 "$LOGDIR/$name.log" | sed -n 's/^SKIP: //p')" && [ -n "$skipmsg" ]; then
			printf 'skip  %4ss  — %s\n' "$(($(date +%s) - s))" "$skipmsg"
			# RECORDED IN THE STAMP, for the same reason the bypass is. This skip is
			# MACHINE-dependent rather than declared (the gate found no input on
			# THIS machine), so CI_SKIP_NAMES is the wrong home for it and the stamp
			# is the right one — otherwise every fresh clone stamps a green that is
			# byte-identical to one where the gate ran.
			skipped="$skipped $name"
		else
			printf 'ok    %4ss\n' "$(($(date +%s) - s))"
			# A ROW'S `NOTICE: <msg>` LINES ARE PRINTED, one per line, under its
			# `ok`. A row can pass while telling the reader something it did
			# differently from a hand run, and its own output goes to $LOGDIR, so
			# without this the notice reaches nobody. The row writes it; nothing
			# here names a row or a variable.
			sed -n 's/^NOTICE: //p' "$LOGDIR/$name.log" | while IFS= read -r note; do
				printf '  (%s: %s)\n' "$name" "$note"
			done
		fi
	else
		printf 'FAIL  %4ss  (exit %s)\n' "$(($(date +%s) - s))" "$code"
		echo
		echo "--- last 25 lines of $LOGDIR/$name.log ---"
		tail -25 "$LOGDIR/$name.log"
		failed="$name"
		break
	fi
done

if [ -n "$failed" ]; then
	# FAIL-FAST REACHES THE BACKGROUND ROW: a row before its turn failed while the job
	# was still ours to wait for. Stop its group if it still runs, keep its log, and
	# say which of the two it was, because its own line was never printed.
	if [ -n "$BG_PID" ]; then
		# Read the job's recorded result BEFORE bg_stop removes it.
		bg_rc=""
		bg_done && read -r _ bg_rc <"$BG_SECS"
		bg_stop
		echo
		if [ "$BG_STOPPED" -eq 1 ]; then
			echo "  ($BG_ROW was running in the background and was stopped; partial log: $LOGDIR/$BG_ROW.log)"
		else
			echo "  ($BG_ROW finished in the background with exit ${bg_rc:-?}; its row was not reported, because an earlier row failed. Log: $LOGDIR/$BG_ROW.log)"
			if [ "${bg_rc:-0}" != 0 ]; then
				echo
				echo "--- last 25 lines of $LOGDIR/$BG_ROW.log ---"
				tail -25 "$LOGDIR/$BG_ROW.log"
			fi
		fi
	fi
	echo
	echo "gates FAILED at '$failed' after $(($(date +%s) - started))s. No stamp written; a push will be refused."
	exit 1
fi

if [ "$NO_STAMP" -eq 1 ]; then
	echo
	echo "gates passed in $(($(date +%s) - started))s (--no-stamp: nothing written)."
	exit 0
fi

# The stamp covers a COMMIT, so a dirty tree makes it a lie: the gates ran
# against content that is not what a push would send. Refuse rather than stamp
# something untrue.
if [ -n "$(git status --porcelain)" ]; then
	echo
	echo "gates passed in $(($(date +%s) - started))s, but the tree is DIRTY — no stamp written."
	echo "Commit first, then re-run: the stamp names a commit, and an uncommitted tree is not it."
	exit 1
fi

# The stamp records WHICH gates were bypassed or skipped, because a waiver that
# leaves no trace in the artifact is a forgery. scripts/check-gates.sh reads the
# first line as the commit and surfaces the other lines at push time, so the
# waiver travels with the claim instead of living in the memory of whoever
# typed the env var.
{
	git rev-parse HEAD
	[ -n "$bypassed" ] && echo "bypassed=${bypassed# }"
	[ -n "$skipped" ] && echo "skipped=${skipped# }"
} >"$(git rev-parse --git-dir)/gates-ok"
echo
if [ -n "$skipped" ]; then
	echo "gates SKIPPED (no input on this machine):${skipped}. Those rows measured nothing."
fi
if [ -n "$bypassed" ]; then
	echo "gates passed in $(($(date +%s) - started))s — stamped $(git rev-parse --short HEAD)," \
		"BYPASSING:${bypassed}."
	echo "This commit carries no claim from the bypassed gate(s). Say so wherever you report the work."
else
	echo "gates passed in $(($(date +%s) - started))s — stamped $(git rev-parse --short HEAD). Push away."
fi
if [ -n "$bd_warning" ]; then echo "$bd_warning" >&2; fi
