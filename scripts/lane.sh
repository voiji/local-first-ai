#!/usr/bin/env bash
# Parallel development lanes. Installed by `repo-gates`.
#
# A "lane" is a git worktree with its OWN node_modules and its OWN reserved
# port. Both are non-negotiable:
#
#   * node_modules is per-CHECKOUT, not per-branch. Two lanes sharing one
#     (symlink included) means the lane whose package.json differs gets
#     `Failed to fetch dynamically imported module` on every single spec — a
#     failure that reads exactly like a rendering regression and is not one.
#     `.git` IS shared, so the disk cost is only the install, and with a
#     content-addressed store (bun/pnpm) that is far less than `du` reports.
#
#   * Your test runner must read E2E_PORT. Two lanes on one port silently test
#     each other's tree. For Playwright:
#         use: { baseURL: `http://localhost:${process.env.E2E_PORT ?? 3000}` }
#         webServer: { port: Number(process.env.E2E_PORT ?? 3000) }
#
# Usage:
#   scripts/lane.sh new <lane> [branch] [base]  create the worktree, install, reserve a port
#                                       base defaults to HEAD (NOT the default
#                                       branch) — see the note at `worktree add`
#   scripts/lane.sh list                show lanes, ports, branches
#   scripts/lane.sh rm <lane>           remove the worktree (refuses if dirty)
#   scripts/lane.sh prune [--yes]       list lanes whose branch is merged into
#                                       LANE_MAIN; --yes removes them (via `rm`)
#                                       and deletes their branches
#
# Config: LANE_PORT_BASE (default 3200), LANE_EVIDENCE_DIR (default .evidence),
#         (a port with a live listener is refused; needs lsof, else not checked),
#         LANE_MAIN (the branch lanes merge into, default main),
#         LANE_DEV_MATCH (pgrep pattern for a lane's dev server, used ONLY when
#         lsof is missing; default "--port <port>"), LANE_SKIP_INSTALL=1
#         (create the worktree, skip the dependency install AND the clone below),
#         LANE_NO_CLONE=1 (skip the clone: run the plain install into an empty
#         node_modules)
#
# `new` first CLONES the main checkout's node_modules into the lane by reflink
# (APFS clonefile on macOS, `cp --reflink=always` on Linux) and then runs the
# install on that warm tree, so the install only reconciles the lane's own
# lockfile. A reflink costs no disk until one side writes and a write never
# reaches the other, so the lane still owns its tree. Where the filesystem
# cannot reflink, or the main checkout has no node_modules, it runs the plain
# install. It never makes a full copy or a symlink, and it prints which path ran.
set -euo pipefail

ROOT="$(git rev-parse --show-toplevel)"
PARENT="$(dirname "$ROOT")"
REPO="$(basename "$ROOT")"
PORT_BASE="${LANE_PORT_BASE:-3200}"
EVIDENCE_DIR="${LANE_EVIDENCE_DIR:-.evidence}"
MAIN="${LANE_MAIN:-main}"

# A deterministic port from the lane name. This hash DOES collide — the first
# two ad-hoc lanes ever created in the origin repo both landed on the same
# number, which is exactly the failure the header warns about. So the hash only
# PROPOSES: free_port steps off anything taken, and the port a lane actually got
# is read back from its own .lane-env rather than re-derived.
proposed_port() {
	echo $((PORT_BASE + $(printf '%s' "$1" | cksum | cut -d' ' -f1) % 60))
}

# Is any EXISTING lane already holding this port? .lane-env is the record of
# truth, so a stepped-off port stays visible to the next lane created.
port_taken() {
	local p="$1" f
	for f in "$PARENT/$REPO"-*/.lane-env; do
		[ -f "$f" ] || continue
		grep -qxF "export E2E_PORT=$p" "$f" && return 0
	done
	return 1
}

# The pids of any live listener on this port, one per line; empty when none.
# Prints nothing and returns 2 when lsof is missing: "no listener seen" and "did
# not look" must not read the same.
port_listeners() {
	command -v lsof >/dev/null 2>&1 || return 2
	lsof -nP -iTCP:"$1" -sTCP:LISTEN -t 2>/dev/null || true
}

free_port() {
	local port
	port="$(proposed_port "$1")"
	while port_taken "$port"; do port=$((port + 1)); done
	echo "$port"
}

# ONLY the recorded reservation, with no hash fallback. Anything destructive must
# use this: the hash fallback can name a port that a DIFFERENT lane stepped onto
# after a collision, and killing by a guessed port kills someone else's server.
# Never guess before an irreversible action — decline instead.
port_reserved() {
	local env="$PARENT/$REPO-$1/.lane-env"
	[ -f "$env" ] || return 0
	sed -n 's/^export E2E_PORT=//p' "$env" | head -1
}

# The lane's own .lane-env wins over the hash: once a collision has been stepped
# off, re-deriving from the name reports a port the lane is not using.
port_for() {
	local env="$PARENT/$REPO-$1/.lane-env"
	if [ -f "$env" ]; then
		sed -n 's/^export E2E_PORT=//p' "$env" | head -1
		return
	fi
	proposed_port "$1"
}

# The main checkout: the first entry of `git worktree list`. Not $ROOT, because
# `new` can run from inside another lane, and a lane's node_modules is not the
# one to clone.
main_checkout() {
	git worktree list --porcelain | sed -n '1s/^worktree //p'
}

# Clone the MAIN checkout's node_modules into the new worktree $1 by reflink.
# Returns 0 when the lane now holds a clone. Returns 1 otherwise, with NM_WHY
# saying why and NOTHING left at $1/node_modules: the install must never build
# on a half tree. Returns 2 when a failed clone left a partial tree that could
# NOT be removed (NM_WHY says so): the caller must stop and install nothing.
# NM_SRC is the clone source.
#
# EVERY STATUS IS CHECKED BY HAND. The caller runs this as `f || nm=$?`, and bash
# switches `set -e` OFF in a function called from a `||` list or an `if`, so a
# failing `rm` or `git` in here would otherwise be silent.
#
# REFLINK ONLY. A reflink is a copy-on-write clone: no disk until one side
# writes, and a write in one lane never reaches the other, so "each lane owns its
# node_modules" stays true. Never a symlink (that IS sharing), and never a full
# copy: `cp --reflink=auto` and a plain `cp -R` both make one without a word.
#
# macOS: `cp -c` is documented to fall back to copyfile(2) when the filesystem
# cannot clone, and it exits 0 when it does. Measured: on HFS+, FAT and ExFAT it
# made a full copy and exited 0. So the exit status proves nothing there, and the
# filesystem is asked FIRST: both ends must be APFS and on one device (clonefile
# cannot cross volumes). Linux: `--reflink=always` fails non-zero instead, and
# the exit status is the answer.
#
# NICED, NOT `taskpolicy -b` like the install: a clone writes metadata, no data
# (measured: -1 MiB of disk for 379 MiB of node_modules), so it cannot starve a
# sweep of I/O the way an install does, while the background I/O policy made the
# same clone take 25-80 s against 4 s (measured) and ate the gain.
#
# Symlinks: cp copies them as links, never follows them. npm, pnpm, bun and yarn
# write RELATIVE links inside node_modules (measured, workspace links included),
# so each stays inside the lane's own tree. LIMIT: a link a person made by hand
# (an absolute `ln -s` into main) is cloned as it is, and no install repairs it.
# LIMIT: the checks look at the top directory only; a foreign mount nested inside
# node_modules is copied in full for the bytes on that mount, not for the tree.
NM_WHY="" NM_SRC=""
clone_node_modules() {
	local dir="$1" main dst="$1/node_modules" rc=0
	NM_SRC=""
	if [ "${LANE_NO_CLONE:-}" = 1 ]; then
		NM_WHY="LANE_NO_CLONE=1"
		return 1
	fi
	main="$(main_checkout)" || main=""
	if [ -z "$main" ]; then
		NM_WHY="could not read the main checkout from git worktree list"
		return 1
	fi
	NM_SRC="$main/node_modules"
	if [ ! -d "$NM_SRC" ] || [ -L "$NM_SRC" ]; then
		NM_WHY="$main has no node_modules to clone"
		return 1
	fi
	if [ -e "$dst" ] || [ -L "$dst" ]; then
		NM_WHY="the new worktree already has a node_modules"
		return 1
	fi
	case "$(uname -s)" in
	Darwin)
		if [ "$(df -T apfs "$NM_SRC" "$dir" 2>/dev/null | tail -n +2 | wc -l | tr -d ' ')" != 2 ]; then
			NM_WHY="not on APFS, so no clonefile"
			return 1
		fi
		local dev_src dev_dst
		dev_src="$(stat -f %d "$NM_SRC")" || dev_src=""
		dev_dst="$(stat -f %d "$dir")" || dev_dst=""
		if [ -z "$dev_src" ] || [ "$dev_src" != "$dev_dst" ]; then
			NM_WHY="the main checkout is on another volume, and clonefile cannot cross volumes"
			return 1
		fi
		nice -n 19 cp -c -R "$NM_SRC" "$dst" || rc=$?
		;;
	Linux)
		nice -n 19 cp -R --reflink=always "$NM_SRC" "$dst" 2>/dev/null || rc=$?
		;;
	*)
		NM_WHY="no reflink clone known on $(uname -s)"
		return 1
		;;
	esac
	if [ "$rc" -ne 0 ]; then
		if ! rm -rf "$dst" || [ -e "$dst" ] || [ -L "$dst" ]; then
			NM_WHY="reflink clone failed, cp exit $rc, and the partial tree at $dst could not be removed"
			return 2
		fi
		NM_WHY="reflink clone failed, cp exit $rc: partial tree removed"
		return 1
	fi
	return 0
}

cmd_new() {
	local lane="${1:?lane name required}" branch="${2:-lane/$1}"
	local dir="$PARENT/$REPO-$lane" port
	[ -e "$dir" ] && {
		echo "lane exists: $dir" >&2
		exit 1
	}
	port="$(free_port "$lane")"
	# A port another lane has RESERVED was stepped off above. A port with a live
	# LISTENER is not stepped off, it is refused: whatever holds it (another
	# checkout's lane, a stray dev server) would be adopted or fought by this
	# lane's tests. Nothing exists yet at this point, so a refusal leaves no
	# worktree, no branch and no reservation behind.
	local pids rc=0
	pids="$(port_listeners "$port")" || rc=$?
	if [ "$rc" -eq 2 ]; then
		echo "  port check NOT made: lsof not found, so a live listener on $port would go unseen." >&2
	elif [ -n "$pids" ]; then
		echo "lane '$lane' would get port $port, but it already has a live listener (pid $(echo $pids | tr ' ' ',')):" >&2
		echo "  stop that process, create the lane under a different name, or set LANE_PORT_BASE to move the range." >&2
		exit 1
	fi
	if git show-ref --verify --quiet "refs/heads/$branch"; then
		git worktree add "$dir" "$branch"
	else
		# BASE ON THE INVOKING CHECKOUT'S HEAD, NOT THE DEFAULT BRANCH.
		#
		# In the origin repo this was `main`, silently, and it put five lanes
		# five merged PRs behind the branch they were dispatched from:
		# two hit avoidable merge conflicts whose "theirs" side read as a
		# deliberate revert of work it had simply never seen, and one was about to
		# "fix" a function that does not exist at `main`. Nothing warns — the
		# worktree looks correct and its tests pass, because they are the OLD
		# tests. A lane is for parallel work on what you are working on NOW; if you
		# want the default branch, pass it as the third argument.
		local base="${3:-HEAD}"
		local base_sha
		base_sha="$(git rev-parse --short "$base")"
		echo "  base   $base ($base_sha)"
		git worktree add -b "$branch" "$dir" "$base"
	fi
	# Its own install, and its own is the point.
	#
	# THROTTLED, ALWAYS. A browser suite is CPU-bound and a dependency install is
	# I/O-heavy; in the origin repo an install running beside a sweep pushed the
	# machine into pure I/O wait, and the sweep's timeouts read as product
	# regressions. Lane creation is never latency-critical, so throttle it rather
	# than forbid it, and throttle unconditionally: a conditional is one more
	# thing that can be wrong. `taskpolicy -b` is macOS's background policy — CPU
	# *and* I/O — and `nice` is the portable fallback.
	throttled() { if command -v taskpolicy >/dev/null 2>&1; then taskpolicy -b nice -n 19 "$@"; else nice -n 19 "$@"; fi; }
	if [ "${LANE_SKIP_INSTALL:-}" = 1 ]; then
		# No clone either: a cloned tree nobody reconciled against this lane's
		# lockfile would look like a working install.
		echo "LANE_SKIP_INSTALL=1 — no dependency install; this lane cannot run tests yet."
	else
		# The install ALWAYS runs, clone or not: the lane's lockfile can differ from
		# main's, and the install is what makes the tree match it.
		local nm=0
		clone_node_modules "$dir" || nm=$?
		case "$nm" in
		0) echo "node_modules: reflink clone of $NM_SRC, then bun install" ;;
		1) echo "node_modules: plain install ($NM_WHY)" ;;
		*)
			# A half tree is still there: an install would build on it and the
			# line above would lie. Stop, and say where everything is.
			echo "node_modules: $NM_WHY" >&2
			echo "  the partial tree is still at $dir/node_modules; no install was run." >&2
			echo "  the worktree is left at $dir: remove node_modules, then run bun install there." >&2
			exit 1
			;;
		esac
		(cd "$dir" && throttled bun install)
	fi
	# Exclude the env file via the WORKTREE's own exclude, not .gitignore: a lane
	# branched before that .gitignore entry existed would not have the rule, and
	# then `lane.sh rm`'s dirty-check trips on this script's own bookkeeping
	# forever. `--git-path` resolves the per-worktree git dir correctly.
	local excl
	excl="$(git -C "$dir" rev-parse --git-path info/exclude)"
	mkdir -p "$(dirname "$excl")"
	grep -qxF '.lane-env' "$excl" 2>/dev/null || echo '.lane-env' >>"$excl"
	# TWO heredocs, and the split is the point. The comment block is QUOTED
	# (<<'ENV'), so the shell leaves it alone. In the origin repo it shared one
	# unquoted heredoc with the exports, and the shell then RAN its backticks and
	# expanded its `$PATH`: every .lane-env held the user's whole PATH, and the
	# backtick text, which was the warning itself, was gone. Only the exports
	# below need expansion.
	cat >"$dir/.lane-env" <<'ENV'
# Source this before running anything in this lane:  . ./.lane-env
#
# THE `./` IS LOAD-BEARING. zsh's `.` searches $PATH and does NOT look in the
# current directory, so `. .lane-env` fails with "no such file or directory" and
# leaves LANE and E2E_PORT EMPTY — silently, because the message scrolls past and
# the shell carries on. The test runner then falls back to its default port,
# which is how two lanes end up on one port. bash's `.` does search `.`, which is
# why the bare form looks like it works.
ENV
	# LANE_BASE is the commit the lane started at. `prune` keeps a lane whose
	# tip still equals it: such a lane has done nothing yet, however merged its
	# base looks. See `lane_rows`.
	#
	# The git shim is sourced LAST and reads $LANE, so the exports above have to
	# come first. It refuses the discard forms that ate ~70 uncommitted lines
	# from a live worktree (scripts/git-guard.sh's header has the measurement).
	# Absolute path: a lane shell is used from subdirectories, and a relative
	# source line would silently do nothing from any of them — the worst shape
	# for a guard, since absence is indistinguishable from permission.
	local lane_base
	lane_base="$(git -C "$dir" rev-parse HEAD)"
	cat >>"$dir/.lane-env" <<ENV
export LANE=$lane
export LANE_BASE=$lane_base
export E2E_PORT=$port
export PS1="[$lane] \$PS1"
. $dir/scripts/git-guard.sh
ENV
	echo
	echo "lane '$lane' ready:"
	echo "  dir    $dir"
	echo "  branch $branch"
	echo "  port   $port"
	echo "  env    . ./.lane-env   (the ./ is required - zsh . does not search .)"
	echo
	# A dev server that outlives the shell that started it is worse than litter:
	# with Playwright's `reuseExistingServer`, the next run ADOPTS the stale
	# server instead of starting a fresh one, and tests the wrong tree.
	echo "  start the dev server so it dies with your shell, e.g."
	echo "    bun run dev --port $port --strictPort"
	# The moment a lane is created is the moment someone reads this output, so
	# say here which finished lanes are still on disk. Best effort: a missing
	# LANE_MAIN must not fail a lane that already exists.
	if git show-ref --verify --quiet "refs/heads/$MAIN"; then
		local done_count
		done_count="$(lane_rows 2>/dev/null | awk -F'\t' '$5 == "prune"' | wc -l | tr -d ' ')" || done_count=0
		if [ "${done_count:-0}" -gt 0 ]; then
			echo
			echo "  note   $done_count finished lane(s) still on disk: scripts/lane.sh prune"
		fi
	fi
}

# WHICH LANES ARE FINISHED. One row per lane worktree, tab-separated:
#   lane  dir  branch  tip  verdict  reason
# where verdict is `prune` or `keep`.
#
# A lane is finished when its branch was merged into LANE_MAIN with `--no-ff`.
# The facts, in order:
#
#   * the worktree is not locked and its directory exists;
#   * the tip is NOT the lane's recorded base (LANE_BASE in .lane-env): a lane
#     whose tip still equals its base has done nothing yet. This is the check
#     that protects a sibling lane created from a merged lane's tip a minute
#     ago, which every check below would call merged;
#   * the tip is an ancestor of LANE_MAIN: everything the lane holds is there;
#   * the tip is NOT on LANE_MAIN's first-parent line. This covers lanes created
#     before LANE_BASE existed: a new lane based on LANE_MAIN has a tip that IS
#     a LANE_MAIN commit. A fast-forwarded lane also fails it and is kept;
#   * the tree is clean.
#
# Anything else is kept, with the reason printed: before deleting a directory,
# keeping a finished lane is the cheap mistake.
#
# The first-parent list is read ONCE into a variable and handed to grep as a
# here-string. Piping it into `grep -q` dies of SIGPIPE under `pipefail` when
# grep exits at the first match, and the test then reads as "not found".
lane_rows() {
	local first_parent wt="" br="" flag="" d b f lane tip base line
	first_parent="$(git rev-list --first-parent "$MAIN")"
	row() { printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$lane" "$d" "$1" "$2" "$3" "$4"; }
	# The trailing blank line closes the LAST record: porcelain ends each
	# worktree with one, and a missing one would drop the final lane silently.
	{ git worktree list --porcelain; echo; } | while IFS= read -r line; do
		case "$line" in
		"worktree "*)
			wt="${line#worktree }"
			br="" flag=""
			;;
		"branch "*) br="${line#branch refs/heads/}" ;;
		locked*) flag="locked: \`git worktree unlock\` first if it is really finished" ;;
		prunable*) flag="directory is gone: \`git worktree prune\` clears the record" ;;
		"")
			d="$wt" b="$br" f="$flag" wt="" br="" flag=""
			[ -n "$d" ] && [ "$d" != "$ROOT" ] || continue
			case "$(basename "$d")" in "$REPO"-*) ;; *) continue ;; esac
			lane="$(basename "$d")"
			lane="${lane#"$REPO"-}"
			if [ -n "$f" ]; then
				row "${b:--}" - keep "$f"
				continue
			fi
			if [ -z "$b" ]; then
				row - - keep "detached HEAD: no branch to judge"
				continue
			fi
			tip="$(git rev-parse "refs/heads/$b")"
			base="$(sed -n 's/^export LANE_BASE=//p' "$d/.lane-env" 2>/dev/null | head -1)"
			if [ "$tip" = "$base" ]; then
				row "$b" "$tip" keep "no commits since the lane was created"
			elif ! git merge-base --is-ancestor "$tip" "$MAIN"; then
				row "$b" "$tip" keep "$(git rev-list --count "$MAIN..$tip") commit(s) not on $MAIN"
			elif grep -qxF "$tip" <<<"$first_parent"; then
				row "$b" "$tip" keep "no merge of its own: tip is on $MAIN's first-parent line (new lane, or fast-forwarded)"
			elif [ -n "$(git -C "$d" status --porcelain)" ]; then
				row "$b" "$tip" keep "uncommitted changes"
			else
				row "$b" "$tip" prune "merged into $MAIN"
			fi
			;;
		esac
	done
}

cmd_prune() {
	local apply=0 rows lane d b tip verdict reason before after removed=0
	[ "${1:-}" = "--yes" ] && apply=1
	if ! git show-ref --verify --quiet "refs/heads/$MAIN"; then
		echo "prune: no branch '$MAIN' to judge lanes against — set LANE_MAIN to the branch lanes merge into." >&2
		exit 1
	fi
	rows="$(lane_rows)"
	if [ -z "$rows" ]; then
		echo "no lane worktrees."
		return
	fi
	printf '%s\n' "$rows" | while IFS=$'\t' read -r lane d b tip verdict reason; do
		printf '  %-6s %-24s %-34s %s\n' "$verdict" "$lane" "$b" "$reason"
	done
	if [ "$apply" -eq 0 ]; then
		echo
		echo "dry run. scripts/lane.sh prune --yes removes the 'prune' rows."
		return
	fi
	# Free space, not `du`: a lane's node_modules may be block-shared with the
	# package manager's cache (see the header), so `du` overstates what removal
	# returns.
	before="$(df -k "$PARENT" | awk 'NR == 2 { print $4 }')"
	while IFS=$'\t' read -r lane d b tip verdict reason; do
		[ "$verdict" = prune ] || continue
		echo
		echo "== $lane"
		# The verdict above is a snapshot, and an agent can commit in the
		# meantime. Re-check the branch right before removing anything: a lane
		# that moved is judged again on the next run, not now.
		if [ "$(git rev-parse "refs/heads/$b")" != "$tip" ]; then
			echo "  kept: $b moved since the verdict; run prune again"
			continue
		fi
		# A subshell, because `cmd_rm` EXITS on refusal (dirty tree, unarchived
		# evidence, a failed `git worktree remove`). One refusal must not stop
		# the rest. stdin from /dev/null: the rows arrive on this loop's stdin,
		# and nothing inside `rm` gets to read them.
		if ! (cmd_rm "$lane" </dev/null); then
			echo "  kept: rm refused, see above"
			continue
		fi
		# Delete the branch ONLY if it still points at the commit the verdict
		# saw. `update-ref -d <ref> <old>` refuses otherwise, so a commit that
		# landed during the removal stays on its branch instead of dangling.
		# Not `git branch -d`, which judges against the CURRENT HEAD, and that
		# need not be LANE_MAIN.
		if ! git update-ref -d "refs/heads/$b" "$tip"; then
			echo "  branch $b kept: it moved during the removal"
			continue
		fi
		echo "  deleted branch $b (was ${tip:0:8})"
		removed=$((removed + 1))
	done <<<"$rows"
	after="$(df -k "$PARENT" | awk 'NR == 2 { print $4 }')"
	echo
	# The whole volume's free space, so anything else writing to the disk
	# meanwhile moves it too. It is an estimate, not a measurement of the lanes.
	echo "removed $removed lane(s); volume free space moved by $(((after - before) / 1024)) MiB (machine-wide)"
}

cmd_list() {
	printf '%-12s %-6s %-34s %s\n' LANE PORT BRANCH DIR
	git worktree list --porcelain | awk '/^worktree /{d=$2} /^branch /{b=$2; print d"\t"b}' |
		while IFS=$'\t' read -r d b; do
			lane="$(basename "$d" | sed "s/^$REPO-//")"
			[ "$d" = "$ROOT" ] && lane="(main)"
			printf '%-12s %-6s %-34s %s\n' "$lane" \
				"$([ "$lane" = "(main)" ] && echo "-" || port_for "$lane")" \
				"${b#refs/heads/}" "$d"
		done
}

cmd_rm() {
	local lane="${1:?lane name required}" dir="$PARENT/$REPO-${1}"
	[ -d "$dir" ] || {
		echo "no such lane: $dir" >&2
		exit 1
	}
	# Refuse rather than discard: a lane's uncommitted work is the expensive part.
	if [ -n "$(git -C "$dir" status --porcelain)" ]; then
		echo "lane '$lane' has uncommitted changes — commit or stash first:" >&2
		git -C "$dir" status --short >&2
		exit 1
	fi
	# RELEASE THE PORT, not just the reservation. A lane's dev server outlives its
	# worktree otherwise: `git worktree remove` then fails with "Directory not
	# empty" (the server's own files), the lane looks removed in `list`, and the
	# server keeps running forever. In the origin repo seventeen of these were
	# alive at once — five belonging to lanes deleted hours earlier — and the
	# contention turned a gate run into three failures at 260s PER TEST that all
	# passed in 11s in isolation. A machine-wide slowdown that reads as a code
	# regression is the expensive kind of wrong.
	#
	# AFTER THE DIRTY-CHECK, deliberately. In the origin repo this block first ran
	# before it, so a REFUSED removal still killed the lane's dev server: the
	# caller is told to commit or stash, does so, and finds the server gone for a
	# reason nothing announced. A refusal path must leave the world as it found
	# it. The only ordering this needs is to precede `git worktree remove`.
	#
	# `port_reserved`, not `port_for`: see its comment. A lane with no `.lane-env`
	# has no KNOWN port, and killing on the hash guess reaches another lane.
	#
	# REAPED BY PORT, NOT BY ARGV. Matching the COMMAND LINE misses a bare
	# `<pm> run dev` started inside a lane shell: it takes the lane's port from
	# E2E_PORT, binds it, and has no `--port` in its argv for any pattern to
	# match. `lsof` asks the kernel who holds the port instead, which cannot miss.
	#
	# A survivor is worse than litter, and three mechanisms — each harmless alone
	# — line up for it: `port_taken` reads `.lane-env` files, which are deleted
	# WITH the lane, so the port is RECYCLED to the next lane that hashes onto
	# it; Playwright's `reuseExistingServer` adopts whatever already answers on
	# the port; and `scripts/e2e-lease.sh` deliberately spares a listener that was
	# there before its run. Together those make lane B's suite run — green —
	# against lane A's DELETED tree.
	local port pids
	port="$(port_reserved "$lane")"
	if [ -z "$port" ]; then
		# No .lane-env, so this lane's port is not KNOWN, only guessable — and the
		# guess can name a port another lane stepped onto after a hash collision.
		echo "  no .lane-env — port unknown, not killing anything by guess."
		echo "  if this lane left a dev server behind, stop it yourself."
	else
		if command -v lsof >/dev/null 2>&1; then
			pids="$(lsof -nP -iTCP:"$port" -sTCP:LISTEN -t 2>/dev/null || true)"
		else
			# Honest degradation: say which listeners this cannot see rather than
			# report a clean removal that left one running.
			local match="${LANE_DEV_MATCH:---port $port}"
			echo "  lsof not found — matching argv '$match' instead, which MISSES a server with no port in its command line."
			pids="$(pgrep -f -- "$match" || true)"
		fi
		if [ -n "$pids" ]; then
			echo "  stopping lane dev server on port $port"
			# Unquoted on purpose: one pid per line, and every one of them holds
			# the port.
			# shellcheck disable=SC2086
			kill $pids 2>/dev/null || true
			sleep 1
		fi
	fi
	# The dirty-check above runs `git status`, which does NOT see IGNORED files —
	# and an evidence directory is typically gitignored. That is exactly where a
	# lane keeps its owed verification: screenshots, probe scripts, oracle logs.
	# In the origin repo that was 224 files across five lanes, and `rm` would
	# have deleted every one WITHOUT REFUSING, because the tree read as clean.
	# Archiving beats refusing: the evidence is precisely what nobody remembers
	# to rescue.
	#
	# Ask GIT what is untracked rather than asking `find` what exists. Files
	# committed before the ignore rule was added are TRACKED, present in every
	# checkout, and live in history — a `find`-based sweep copies those too and
	# reports rescuing files it did not rescue. A count that overstates what it
	# saved is worse than no count.
	evidence="$(git -C "$dir" ls-files --others --ignored --exclude-standard -- "$EVIDENCE_DIR" 2>/dev/null || true)"
	if [ -n "$evidence" ]; then
		archive="$ROOT/$EVIDENCE_DIR/archive-$(date +%F)-${lane}"
		archived=0
		while IFS= read -r rel; do
			[ -n "$rel" ] || continue
			mkdir -p "$archive/$(dirname "$rel")"
			cp "$dir/$rel" "$archive/$rel" 2>/dev/null && archived=$((archived + 1))
		done <<-EVIDENCE
			$evidence
		EVIDENCE
		# COMPARE BEFORE DESTROYING. In the origin repo this archived 7 files
		# from a lane whose evidence dir held 10, and the mismatch was noticed
		# only AFTER `git worktree remove` had deleted the source — so which 3
		# were dropped is now unknowable. A count printed after the fact is not
		# a check; the compare has to happen while the evidence still exists.
		#
		# TRACKED FILES ARE NOT OWED AN ARCHIVE, so they leave the count. They
		# live in git history, and the dirty-check above already refused any lane
		# where one differs from HEAD. Counting them made this compare fail in
		# EVERY lane once the evidence dir held a tracked file: `rm` refused every
		# lane, and finished worktrees piled up on disk.
		local tracked_present=0 t
		while IFS= read -r t; do
			[ -n "$t" ] && [ -f "$dir/$t" ] && tracked_present=$((tracked_present + 1))
		done <<-TRACKED
			$(git -C "$dir" ls-files -- "$EVIDENCE_DIR")
		TRACKED
		on_disk="$(find "$dir/$EVIDENCE_DIR" -type f 2>/dev/null | wc -l | tr -d " ")"
		on_disk=$((on_disk - tracked_present))
		echo "archived $archived of $on_disk untracked file(s) under $EVIDENCE_DIR ($tracked_present tracked, kept by git) -> ${archive#"$ROOT"/}"
		if [ "$archived" -ne "$on_disk" ]; then
			echo "" >&2
			echo "REFUSING to remove lane '$lane': $((on_disk - archived)) file(s) under" >&2
			echo "$EVIDENCE_DIR were NOT archived. git does not see them as untracked-and-ignored," >&2
			echo "which usually means they are TRACKED (committed before the ignore rule) — those" >&2
			echo "live in git history and the branch, so losing the worktree copy is safe — or that" >&2
			echo "something else is going on. Either way, decide before the directory is gone:" >&2
			echo "" >&2
			git -C "$dir" ls-files -- "$EVIDENCE_DIR" | sed "s|^|  tracked:   |" >&2
			echo "  archived:  $archive" >&2
			echo "" >&2
			echo "Re-run with LANE_RM_FORCE=1 to remove anyway." >&2
			[ "${LANE_RM_FORCE:-}" = "1" ] || exit 1
			echo "LANE_RM_FORCE=1 set — removing with $((on_disk - archived)) file(s) unarchived." >&2
		fi
	fi
	# Explicit, not left to `set -e`: `prune` calls this inside `if ! ( ... )`,
	# where bash switches `set -e` off. A failed remove then fell through to
	# "removed lane".
	git worktree remove "$dir" || {
		echo "git worktree remove failed for lane '$lane'" >&2
		exit 1
	}
	echo "removed lane '$lane'"
}

case "${1:-}" in
new) shift && cmd_new "$@" ;;
list) cmd_list ;;
rm) shift && cmd_rm "$@" ;;
prune) shift && cmd_prune "$@" ;;
*)
	awk 'NR > 1 { if (/^#/) print; else exit }' "$0"
	exit 1
	;;
esac
