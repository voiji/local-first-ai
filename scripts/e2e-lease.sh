#!/usr/bin/env bash
# A single-holder lease for running a CPU-bound suite on this machine.
# Installed by `repo-gates`.
#
# WHY THIS EXISTS. Two lanes running a browser suite at once starve each other's
# dev server, and a starved run fails UNIFORMLY in a way that mimics a real
# regression. Those false failures are expensive precisely because they are
# indistinguishable from findings until you dig.
#
# `mkdir` is the lock because it is atomic on every filesystem that matters —
# `[ -e ] && touch` is not, and this has to hold under two agents racing.
#
# Usage:
#   scripts/e2e-lease.sh acquire [holder] [timeout_s]   block until free (default 3600s)
#   scripts/e2e-lease.sh release [holder]               release (refuses another holder's lease)
#   scripts/e2e-lease.sh status
#   scripts/e2e-lease.sh force                          drop any lease (say why, out loud)
#   scripts/e2e-lease.sh with <holder> -- <cmd...>      acquire, run, always release
#
# PREFER `with`: it releases on every exit path AND its lease is reaped the
# moment its process dies. A standalone `acquire` can only be reaped by age.
set -euo pipefail

# THE DEV-SERVER PORT, read from the one module that owns it
# (scripts/app-identity.mjs). A default typed here as well, in the reaper and in
# the pre-run snapshot, could drift from the one the suite uses, and this script
# would reap a listener on one port while the suite ran on another.
#
# RESOLVED LAZILY, AND NEVER FATALLY. A top-level assignment would run under
# `set -euo pipefail` for EVERY subcommand, `release` and `status` included,
# neither of which has any use for a port, and a failed command substitution
# exits the shell where it stands. A `release` that exits before `rm -rf "$LOCK"`
# does not fail loudly: it leaves the lock held by a run that is over, and the
# only thing that clears it is the age reap, with every other lane's e2e blocked
# meanwhile. The substitution has several ordinary ways to fail (node not on
# PATH in that shell, the module being rewritten as this runs, a checkout path
# containing a quote) and none of them are worth that.
#
# So: only the `with` path resolves it, once, and a failure degrades to a port
# nothing can listen on (the reap turns itself off and says so) rather than
# taking the lock down with it. An EMPTY DEFAULT_PORT (the project never stated
# one) degrades the same way: a guessed port is never handed to `kill -9`.
# `${E2E_PORT:-...}` still short-circuits, so inside a lane this spawns nothing.
LEASE_PORT=''
resolve_lease_port() {
	LEASE_PORT="${E2E_PORT:-$(node -e "import('$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/app-identity.mjs').then((m) => process.stdout.write(m.DEFAULT_PORT))" 2>/dev/null || true)}"
	if [ -z "$LEASE_PORT" ]; then
		echo "e2e-lease: could not read the dev-server port from scripts/app-identity.mjs (unset E2E_PORT, empty DEFAULT_PORT, or no node) — the stray-listener reap is OFF for this run, and the lease still releases normally." >&2
		LEASE_PORT='none'
	fi
}

# ONE LOCK PER REPOSITORY, NOT PER CHECKOUT. The lease exists to serialise
# browser runs across every worktree on the machine, so its name must be the
# same from the main checkout and from every lane. A lane's top-level directory
# is named after the lane, so its basename would give each lane a lock of its
# own and the lease would exclude nothing. The common git dir is shared by all
# of them; its parent is the main checkout.
common_git_dir="$(git rev-parse --git-common-dir 2>/dev/null)" &&
	common_git_dir="$(cd "$common_git_dir" 2>/dev/null && pwd -P)" || common_git_dir=''
REPO="$(basename "$(dirname "${common_git_dir:-/repo/.git}")")"
LOCK="${TMPDIR:-/tmp}/${REPO}-e2e.lock"
HOLDER_FILE="$LOCK/holder"
# Past this, a lease is abandoned rather than busy. Set it above your longest
# plausible suite.
STALE_AFTER="${E2E_LEASE_STALE_AFTER:-7200}"

# RE-ENTRANCE, WHICH IS A DEADLOCK AND NOT A WAIT.
#
# In the origin repo a full-sweep script that takes this lease ITSELF was run
# under `e2e-lease.sh with`. The inner acquire sat in the loop below waiting
# for a lease its own parent was holding and would not release until the inner
# one returned. It blocked for 29 minutes and read as a healthy run the whole
# time; the only tell was a 0-byte log. Blocking looks exactly like working.
#
# WHY AN EXPORTED MARKER AND NOT PROCESS ANCESTRY. Ancestry is precisely what
# breaks in the orphaned-dev-server failure (see reap_stray_port_listener's
# header), and a `with` that backgrounds "$@" hands out a process tree whose
# shape is not worth re-deriving. An exported variable is inherited by the
# whole tree by construction.
#
# SCOPE, HONESTLY: this catches re-entrance under `with`. It does NOT catch a
# standalone `acquire` followed later by a nested one in the same shell —
# `acquire` exits without a child to export into.
#
# THE MARKER IS CORROBORATED, NEVER TRUSTED. Any orphaned dev server or
# backgrounded agent started under `with` carries the marker for its whole
# life; a first version that trusted it refused the lease to such a survivor
# after the wrapper was long gone, naming a holder that was neither alive nor
# an ancestor. A guard against a 29-minute deadlock that can instead deny the
# lease FOREVER is a worse trade. So three things must all hold, and any one
# failing means the marker is stale: the lock exists, the named holder is
# alive, and it is genuinely an ancestor. Ancestry here only NARROWS a refusal;
# failing to establish it degrades to the old blocking behaviour, never to a
# false refusal.
_lease_holder_pid() {
	printf '%s' "${E2E_LEASE_HELD_BY:-}" | sed -n 's/.*(pid \([0-9][0-9]*\)).*/\1/p'
}

_lease_is_ancestor() {
	local target="$1" p="$$" up
	while [ "$p" -gt 1 ] 2>/dev/null; do
		[ "$p" = "$target" ] && return 0
		up="$(ps -o ppid= -p "$p" 2>/dev/null | tr -d ' ')"
		[ -z "$up" ] && return 1
		[ "$up" = "$p" ] && return 1
		p="$up"
	done
	return 1
}

refuse_reentrance() {
	local holder="$1" hpid
	[ -z "${E2E_LEASE_HELD_BY:-}" ] && return 0
	hpid="$(_lease_holder_pid)"
	if [ ! -d "$LOCK" ] ||
		[ -z "$hpid" ] ||
		! kill -0 "$hpid" 2>/dev/null ||
		! _lease_is_ancestor "$hpid"; then
		unset E2E_LEASE_HELD_BY
		return 0
	fi
	echo "e2e-lease: RE-ENTRANT acquire — refusing to deadlock." >&2
	echo "  already held by this process tree: $E2E_LEASE_HELD_BY" >&2
	echo "  asking for it again:               $holder (pid $$)" >&2
	echo "  Waiting here cannot succeed: the holder is an ancestor of this process and will not" >&2
	echo "  release until this returns." >&2
	echo "  Fix: drop the outer wrapper. scripts/e2e-full.sh takes the lease itself, so run it" >&2
	echo "  directly (\`bash scripts/e2e-full.sh\`) instead of under \`e2e-lease.sh with\`." >&2
	exit 1
}

acquire() {
	local holder="${1:-$(basename "$PWD")}" timeout="${2:-3600}" waited=0
	refuse_reentrance "$holder"
	while ! mkdir "$LOCK" 2>/dev/null; do
		# Two reap rules, because the two ways to take a lease record two
		# different KINDS of pid.
		#
		# The first version checked `kill -0` on the pid recorded at acquire
		# time, for every lease. For a standalone `acquire` that pid is the
		# script's own subshell, which has already exited by the time anyone
		# else looks — so every lease was instantly "stale" and the lock
		# excluded nothing. Caught only by making it fail on purpose: laneB took
		# the lease straight out from under laneA.
		#
		# Age alone is too patient: a DEAD holder blocked three lanes for nearly
		# two hours before someone forced it by hand.
		#
		# So: distinguish the two modes rather than assume a pid always means
		# something. `with` runs the command as this very process, so its pid IS
		# live for exactly as long as the suite is, and it records a `live`
		# marker to say the pid can be trusted. Standalone `acquire` records no
		# marker and keeps the age rule, because there its pid is meaningless.
		if [ -f "$HOLDER_FILE" ]; then
			local started now hpid marker
			hpid="$(cut -d' ' -f2 "$HOLDER_FILE" 2>/dev/null || echo 0)"
			marker="$(cut -d' ' -f5 "$HOLDER_FILE" 2>/dev/null || echo '')"
			started="$(cut -d' ' -f3 "$HOLDER_FILE" 2>/dev/null || echo 0)"
			now="$(date +%s)"
			# Trust the pid ONLY when the holder said it is trustworthy.
			if [ "$marker" = live ] && [ "$hpid" -gt 0 ] 2>/dev/null &&
				! kill -0 "$hpid" 2>/dev/null; then
				echo "reaping lease whose holder process ($hpid) is gone: $(cat "$HOLDER_FILE")" >&2
				rm -rf "$LOCK"
				continue
			fi
			if [ "$started" -gt 0 ] 2>/dev/null && [ $((now - started)) -gt "$STALE_AFTER" ]; then
				echo "reaping lease abandoned $(((now - started) / 60))m ago: $(cat "$HOLDER_FILE")" >&2
				rm -rf "$LOCK"
				continue
			fi
		fi
		[ "$waited" -ge "$timeout" ] && {
			echo "timed out after ${timeout}s waiting for: $(cat "$HOLDER_FILE" 2>/dev/null)" >&2
			exit 1
		}
		sleep 5
		waited=$((waited + 5))
	done
	# Field 5 is the liveness marker, set only by `with` (see the reaper above).
	echo "$holder $$ $(date +%s) $(date -u +%FT%TZ) ${LEASE_PID_IS_LIVE:-}" >"$HOLDER_FILE"
	echo "e2e lease acquired by $holder"
}

release() {
	local holder="${1:-$(basename "$PWD")}"
	[ -d "$LOCK" ] || {
		echo "no lease held"
		return 0
	}
	local cur
	cur="$(cut -d' ' -f1 "$HOLDER_FILE" 2>/dev/null || echo '')"
	if [ -n "$cur" ] && [ "$cur" != "$holder" ]; then
		echo "lease is held by '$cur', not '$holder' — refusing to release someone else's run" >&2
		exit 1
	fi
	rm -rf "$LOCK"
	echo "e2e lease released by $holder"
}

# Backstop for an orphaned dev server. It must never depend on process
# ancestry, since ancestry is exactly what breaks in that failure: it targets
# whatever is LISTENING on the port instead.
#
# Only reaps a listener that is NEW since this run started (a different pid, or
# none before) — a pid that was ALREADY there is left alone. Playwright's
# `reuseExistingServer` intentionally leaves an already-running dev server up;
# killing one because it happened to be on this port is silent loss of a
# developer's own long-lived server, not a fix.
reap_stray_port_listener() {
	local pre="$1" port="$LEASE_PORT" now
	[ "$port" = none ] && return 0
	command -v lsof >/dev/null 2>&1 || return 0
	now="$(lsof -nP -iTCP:"$port" -sTCP:LISTEN -t 2>/dev/null | head -1 || true)"
	[ -z "$now" ] && return 0
	[ -n "$pre" ] && [ "$now" = "$pre" ] && return 0
	echo "e2e-lease: reaping stray listener on port $port (pid $now) this run left behind" >&2
	kill -9 "$now" 2>/dev/null || true
}

# The watchdog is its OWN PROCESS GROUP (started under `set -m` below), so this
# kills the subshell AND the `sleep` it holds. Killing only the subshell
# orphans the `sleep`, which keeps every descriptor it inherited open for the
# whole watchdog bound (see the comment where it is started).
stop_watchdog() {
	[ -n "${watchdog_pid:-}" ] || return 0
	{
		kill -9 -- "-$watchdog_pid" || kill -9 "$watchdog_pid" || true
		wait "$watchdog_pid" || true
		# Again, once the subshell is reaped and can fork nothing more: a `sleep`
		# forked a moment before the first signal is not in the first signal's
		# reach for good, and a `sleep` still between its fork and its exec
		# swallows a TERM that this shell's TERM trap made it inherit. So the
		# signal is KILL, which no trap can swallow, and the group lives as long
		# as one member does, so this finds what the first missed.
		kill -9 -- "-$watchdog_pid" || true
	} 2>/dev/null
	watchdog_pid=""
}

with_cleanup() {
	# ONCE PER RUN, whatever the exit path. `trap with_cleanup EXIT INT TERM` is
	# never disarmed, so on Ctrl-C bash runs the INT trap and then the EXIT trap
	# — the whole body twice. The second pass is not idempotent: the port reaper
	# compares against the SAME snapshot, so any listener that appeared in
	# between gets `kill -9`'d — including another lane's dev server, since by
	# then this run's own lease was already released — and the second `release`
	# can `exit 1` from inside an EXIT trap. A sentinel rather than
	# `trap - EXIT INT TERM`: it holds even if a future caller re-arms the traps.
	[ -n "${cleaned_up:-}" ] && return 0
	cleaned_up=1
	# Ctrl-C on the wrapper does not reach a BACKGROUNDED "$@" (job control
	# excludes background jobs from a terminal's SIGINT) — forward it
	# explicitly, or the suite keeps running unattended after the wrapper has
	# already released the lease.
	if [ -n "${cmd_pid:-}" ] && kill -0 "$cmd_pid" 2>/dev/null; then
		kill -TERM "$cmd_pid" 2>/dev/null || true
	fi
	stop_watchdog
	reap_stray_port_listener "${pre_existing_port_pid:-}"
	release "$holder"
}

case "${1:-status}" in
force)
	rm -rf "$LOCK"
	echo "lease forcibly dropped"
	;;
acquire) shift && acquire "$@" ;;
release) shift && release "$@" ;;
status)
	if [ -d "$LOCK" ]; then echo "HELD: $(cat "$HOLDER_FILE" 2>/dev/null)"; else echo "free"; fi
	;;
with)
	shift
	holder="${1:?holder required}"
	shift
	[ "${1:-}" = "--" ] && shift
	# This process runs the suite, so its pid is live for exactly the suite's
	# lifetime — that is what makes it safe to reap on.
	resolve_lease_port
	LEASE_PID_IS_LIVE=live acquire "$holder"
	# Exported only AFTER the lease is ours, and only on the `with` path, which
	# is the one that has a child to hand it to. Anything under "$@" that asks
	# for this lease again is re-entrant by construction — see refuse_reentrance.
	export E2E_LEASE_HELD_BY="$holder (pid $$)"
	# Where the lock is, for a check INSIDE the run (tests/e2e/lease-check.ts) to
	# read the holder file without deriving the lock's name a second time.
	export E2E_LEASE_LOCK="$LOCK"
	# Snapshot BEFORE running: this is what lets the reaper tell "this run's own
	# orphan" apart from "a dev server that was already here".
	pre_existing_port_pid=""
	if [ "$LEASE_PORT" != none ] && command -v lsof >/dev/null 2>&1; then
		pre_existing_port_pid="$(lsof -nP -iTCP:"$LEASE_PORT" -sTCP:LISTEN -t 2>/dev/null | head -1 || true)"
	fi
	trap with_cleanup EXIT INT TERM
	"$@" &
	cmd_pid=$!
	# WATCHDOG, last resort: only fires if "$@" is STILL running at the
	# deadline, never a blind kill of a finished run. Says out loud what it
	# killed and why.
	watchdog_bound_s="${E2E_LEASE_WATCHDOG_S:-1800}"
	# THE WATCHDOG GETS NO STDIO, SAYS NOTHING ITSELF, AND DIES WITH ITS SLEEP.
	# It holds a `sleep`. Redirecting fd 0-2 is not enough: the `sleep` also
	# inherits every OTHER descriptor open here, such as the pipe a caller's
	# `> >(tee ...)` gave this script, and `kill "$watchdog_pid"` kills the
	# subshell while orphaning the `sleep`, which then holds that pipe for the
	# FULL watchdog bound. Any caller reading this script through a pipe then
	# hangs for the bound on a command that finished in milliseconds, with
	# the stamp already written (measured). So the watchdog is its own process
	# group (`set -m` around the one spawn), and stop_watchdog signals the group.
	# The message moves to the main process, which sees the marker.
	watchdog_marker="${LOCK}.watchdog.$$"
	rm -f "$watchdog_marker"
	set -m
	(
		sleep "$watchdog_bound_s"
		if kill -0 "$cmd_pid" 2>/dev/null; then
			: >"$watchdog_marker"
			kill -9 "$cmd_pid" 2>/dev/null || true
		fi
	) </dev/null >/dev/null 2>&1 &
	watchdog_pid=$!
	set +m
	set +e
	wait "$cmd_pid"
	cmd_exit=$?
	# Silenced, or bash prints its own "Terminated: 15 (sleep ...)" job notice
	# over this run's output.
	stop_watchdog
	set -e
	if [ -f "$watchdog_marker" ]; then
		rm -f "$watchdog_marker"
		echo "e2e-lease: WATCHDOG fired after ${watchdog_bound_s}s — '$*' (pid $cmd_pid) was still running. Killed so the lease can release; port ${LEASE_PORT} is reaped on the way out too. Deliberately long run? Rerun with E2E_LEASE_WATCHDOG_S=<seconds>." >&2
	fi
	exit "$cmd_exit"
	;;
*)
	awk 'NR > 1 { if (/^#/) print; else exit }' "$0"
	exit 1
	;;
esac
