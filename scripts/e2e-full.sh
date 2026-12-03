#!/usr/bin/env bash
# The FULL Playwright sweep, and the only thing that writes an e2e stamp.
# Installed by `repo-gates`.
#
#   bash scripts/e2e-full.sh
#
# WHY A WRAPPER AND NOT JUST `playwright test`. The stamp says "a browser ran
# against this tree and found these counts". `playwright test foo.spec.ts`
# passes three tests and would write a stamp claiming the same thing — the exact
# lie scripts/check-e2e-freshness.mjs exists to prevent, manufactured by the
# gate's own plumbing. So the rule is structural rather than detected: this
# script takes NO arguments, so it cannot be a filtered run, and it is the only
# caller of `--stamp-from`. Every other way of invoking Playwright — targeted,
# grepped, sharded, by hand — stamps nothing and is unaffected by this file.
#
# It also takes the e2e lease, because a starved concurrent run fails UNIFORMLY
# in a way indistinguishable from a real regression (scripts/e2e-lease.sh's
# header), and stamping THAT would write a fake regression into the baseline.
set -uo pipefail
# REPOSITORY DISCOVERY FROM CWD, BEFORE THE FIRST git COMMAND. A `GIT_DIR` in
# the environment makes `git rev-parse --git-dir` below name ANOTHER repository,
# which puts this run's stamp in a git dir that describes a tree nobody checked
# out. See scripts/lib/git-env.sh.
. "$(dirname "${BASH_SOURCE[0]:-$0}")/lib/git-env.sh"
cd "$(git rev-parse --show-toplevel)"

if [ "$#" -ne 0 ]; then
	echo "e2e-full takes NO arguments — it is the FULL sweep, by construction." >&2
	echo "A filtered run must not be able to stamp: it verifies a few tests and the" >&2
	echo "stamp claims the suite. For a targeted run use \`npx playwright test <spec>\`," >&2
	echo "which stamps nothing." >&2
	exit 2
fi

git_dir="$(git rev-parse --absolute-git-dir)"
log="$git_dir/e2e-full.log"
report="$git_dir/e2e-full.json"

# THE LANE PORT, OR THE SWEEP MEASURES SOMEONE ELSE'S SERVER. A lane's
# `.lane-env` holds this worktree's reserved `E2E_PORT`, and sourcing it before
# running anything here is a habit, and a habit is not a mechanism. Unsourced,
# the run falls back to the shared default port, and Playwright's
# `reuseExistingServer: true` happily adopts whatever is on it, or starts a
# server that collides with another checkout's.
#
# Measured in the origin repo, on this file's own first sweep: 11.8 minutes
# producing 365 failures in a uniform ~1.1s each, the environmental signature,
# indistinguishable from a real regression until you dig, and it would have been
# STAMPED as 365 red and read as a catastrophic regression by the gate. A run
# that stamps a claim must not be able to silently aim at the wrong server.
# READ the value, do not `. .lane-env`: that file also sets PS1 from $PS1, which
# is unbound in a non-interactive shell, so sourcing it under `set -u` kills this
# script before the sweep starts (measured). `sed` out the one variable that
# matters, the same extraction the lane script itself uses.
if [ -z "${E2E_PORT:-}" ] && [ -f .lane-env ]; then
	lane_port="$(sed -n 's/^export E2E_PORT=//p' .lane-env | head -1)"
	if [ -n "$lane_port" ]; then
		export E2E_PORT="$lane_port"
	else
		echo "e2e-full: .lane-env exists but names no E2E_PORT — refusing to guess a port" >&2
		echo "for a run that writes a verification claim. Fix .lane-env, or set E2E_PORT." >&2
		exit 1
	fi
fi
if [ -n "${E2E_PORT:-}" ]; then
	echo "e2e-full: E2E_PORT=$E2E_PORT"
else
	echo "e2e-full: no E2E_PORT and no .lane-env — using DEFAULT_PORT from scripts/app-identity.mjs."
	echo "  Fine in the main checkout; in a lane it aims the sweep at another"
	echo "  checkout's server. A lane's .lane-env names the port this reads."
fi

started_at="$(git rev-parse HEAD)"
# WALL CLOCK, NOT A SHA, AND IT IS A SEPARATE FACT FROM `started_at`.
# `--started-at` answers "did the tree move under the run"; this answers "is the
# report this run's at all". A run that dies BEFORE Playwright writes its JSON
# leaves the PREVIOUS run's report on disk at the same path, and every other
# guard in --stamp-from reasons about the report's internal consistency or the
# tree — none of them asks whose run it describes. Measured in the origin repo:
# a re-entrant lease refusal exited before Playwright started, and a 16-hour-old
# report was stamped against the new HEAD.
started_epoch="$(date +%s)"
if [ -n "$(git status --porcelain)" ]; then
	echo "e2e-full: the tree is DIRTY. The stamp names a commit, and an uncommitted tree" >&2
	echo "is not one — a whole sweep of browser time would be recorded against content that" >&2
	echo "is not what a push sends. Commit first. (Same rule as scripts/gates.sh's stamp.)" >&2
	exit 1
fi

echo "e2e-full: sweeping at $(git rev-parse --short HEAD). Log: $log"

# ── THE DEV SERVER IS OURS, AND ITS LIFETIME IS OURS ─────────────────────────
#
# Letting Playwright own the server — `webServer` spawning it, and
# `reuseExistingServer: true` adopting whatever else happened to answer — cost
# the origin repo two kinds of run in one day. A FOREIGN server on the port
# produced a 120-second `config.webServer` timeout and a log naming nothing; and
# twice, a Playwright-owned dev server DIED mid-sweep and the sweep went on to
# report hundreds of "failures" that were a refused TCP connection. The one run
# that survived had its server started OUTSIDE the sweep, with Playwright merely
# reusing it.
#
# So that shape is the default here rather than something a caller has to know.
# Deterministic on purpose: check what is on the port, start one only if it is
# free, wait until it answers as OURS, and stop exactly the process this script
# started — BY PID. Never by port and never by name: killing by either has
# killed another lane's dev server. A server that was already up is adopted and
# left running; it is not ours to stop, and killing a developer's own
# long-lived server is silent loss.
#
# STARTED BEFORE THE LEASE IS TAKEN, deliberately. `scripts/e2e-lease.sh with`
# snapshots the port's listener before running "$@" and reaps only a listener
# that appeared SINCE — so a server that exists before that snapshot is
# protected from the reaper by construction. The cost is an idle dev server
# while this run queues behind another lane's lease.
port="${E2E_PORT:-$(node -e "import('./scripts/app-identity.mjs').then((m) => process.stdout.write(m.DEFAULT_PORT))")}"
if [ -z "$port" ]; then
	echo "e2e-full: no port. E2E_PORT is unset, there is no .lane-env, and DEFAULT_PORT in" >&2
	echo "  scripts/app-identity.mjs is empty. Refusing to guess a port for a run that writes a" >&2
	echo "  verification claim: state DEFAULT_PORT there, or set E2E_PORT." >&2
	exit 1
fi
export E2E_PORT="$port"
dev_log="$git_dir/e2e-full.dev.log"
dev_pid=''
stop_dev_server() {
	[ -z "$dev_pid" ] && return 0
	# Tolerates an already-dead pid: the whole point of this trap is the paths
	# where something went wrong, and `kill` on a corpse must not be the error.
	kill "$dev_pid" 2>/dev/null || true
	echo "e2e-full: stopped the dev server this run started (pid $dev_pid)."
	dev_pid=''
}
trap stop_dev_server EXIT INT TERM

node scripts/e2e-environment.mjs --serves "$port"
case $? in
0)
	echo "e2e-full: reusing the dev server that was already up — this run did not start it,"
	echo "  so it will still be running when this run ends."
	;;
3)
	# WHICH SERVER TO START. `E2E_DEV_CMD` first: one command line, run with
	# `exec` so the pid recorded below IS the server's and the stop-by-pid above
	# reaches it. A package-manager wrapper (`<pm> run dev`) forks the real
	# server as a child that a kill of the wrapper can leave behind, so name the
	# server binary itself. It sees the port as $E2E_PORT and $PORT. Otherwise a
	# local Vite, exactly as the origin repo starts it. Otherwise nothing is
	# guessed: the run stops and says what to set.
	if [ -n "${E2E_DEV_CMD:-}" ]; then
		PORT="$port" bash -c "exec $E2E_DEV_CMD" >"$dev_log" 2>&1 &
	elif [ -x ./node_modules/.bin/vite ]; then
		./node_modules/.bin/vite dev --port "$port" --strictPort >"$dev_log" 2>&1 &
	else
		echo "e2e-full: nothing is listening on :$port and there is no way to start this app's" >&2
		echo "  dev server that is not a guess (no E2E_DEV_CMD, no node_modules/.bin/vite)." >&2
		echo "  Start it on :$port yourself (it is adopted and left running), or set" >&2
		echo "  E2E_DEV_CMD to the server command line, reading the port from \$E2E_PORT." >&2
		exit 1
	fi
	dev_pid=$!
	echo "e2e-full: started the dev server, pid $dev_pid on :$port. Its output: $dev_log"
	echo "  (Playwright reuses it; it is stopped by pid when this run ends.)"
	waited=0
	until node scripts/e2e-environment.mjs --serves "$port" >/dev/null 2>&1; do
		if ! kill -0 "$dev_pid" 2>/dev/null; then
			echo "e2e-full: the dev server died ${waited}s after starting, before any test ran." >&2
			echo "  Its output is in $dev_log:" >&2
			tail -20 "$dev_log" >&2
			exit 1
		fi
		if [ "$waited" -ge 120 ]; then
			echo "e2e-full: the dev server on :$port never answered as this app within 120s." >&2
			echo "  Its output is in $dev_log:" >&2
			tail -20 "$dev_log" >&2
			exit 1
		fi
		sleep 2
		waited=$((waited + 2))
	done
	echo "e2e-full: dev server answered as this worktree's app after ${waited}s."
	;;
*)
	# --serves already said which process holds the port and why it must not be
	# swept against. Adding a second sentence here would be a second derivation
	# of that refusal; it would drift.
	exit 1
	;;
esac

# The JSON reporter, not the human summary, is what the counts come from. `list`
# stays for the log a person reads; `json` is parsed. Regexing "381 passed
# (12.2m)" out of a reporter's prose is a second derivation of the verdict that
# drifts the first time the reporter's format moves — and it would read a
# reporter-shaped `0` as a real zero. The JSON `stats` block is the run's own
# structured count, cross-checked against its exit code in --stamp-from.
#
# PROCESS SUBSTITUTION, NOT `| tee`, AND THIS IS LOAD-BEARING. Written as
# `... 2>&1 | tee "$log"` with `run_exit=${PIPESTATUS[0]}`, this script HANGS
# after the suite finishes and the stamp is never written — measured on the
# first real sweep in the origin repo. `e2e-lease.sh with` backgrounds a
# watchdog holding a `sleep`, which inherits this pipeline's stdout and stderr;
# `tee` never reaches EOF, the pipeline never completes and PIPESTATUS never
# resolves. Reproduced in isolation with a 15-line stub: the pipe form times
# out, the form below returns the inner exit code immediately. (The lease's
# watchdog now runs in its own process group and is killed with its `sleep`, so
# nothing it started holds this pipe once the run ends; this form stays because
# it does not depend on that.)
#
# Bash does not wait on a process substitution, so a lingering child cannot
# block this script; `$?` is the lease script's own exit, which is the suite's.
# The trade is that "$log" may still be flushing when this returns — harmless,
# because the COUNTS come from the JSON report, never from that log.
#
# E2E_LEASE_WATCHDOG_S: the lease's default watchdog would kill a long
# legitimate sweep minutes from the end. It fails closed, so nothing false gets
# stamped, but it costs a whole run to learn nothing. 3600s by default here;
# measure your own suite (the log's own summary line) and set it above that.
E2E_LEASE_WATCHDOG_S="${E2E_LEASE_WATCHDOG_S:-3600}" \
	PLAYWRIGHT_JSON_OUTPUT_NAME="$report" \
	bash scripts/e2e-lease.sh with e2e-full -- npx playwright test --reporter=list,json > >(tee "$log") 2>&1
run_exit=$?

echo
node scripts/check-e2e-freshness.mjs \
	--stamp-from "$report" \
	--run-exit "$run_exit" \
	--started-at "$started_at" \
	--started-epoch "$started_epoch"
stamp_exit=$?

# The suite's own verdict is what this script exits with. A red sweep is still a
# red sweep; whether a stamp was written is a separate fact, and --stamp-from
# says so out loud on its own line above.
if [ "$stamp_exit" -ne 0 ] && [ "$run_exit" -eq 0 ]; then exit "$stamp_exit"; fi
exit "$run_exit"
