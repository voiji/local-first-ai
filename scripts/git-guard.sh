# shellcheck shell=bash
# A `git` shim for lane shells. SOURCED, never executed — it defines one
# function and returns.
#
#   . scripts/git-guard.sh      (scripts/lane.sh writes this line into .lane-env)
#
# ── The two measured failures ───────────────────────────────────────────────
#
# 1. A reviewer pointed at a LIVE lane worktree ran `git checkout --` and
#      discarded ~70 uncommitted lines. There is no undo for that: the content
#      never entered the object database, so no reflog, no dangling blob,
#      nothing to recover. The only defence is refusing before the fact.
#
# 2. Backticks inside a `git merge -m` string were expanded by the shell, and
#      a commit message shipped with command output spliced into it.
#
# ── Why `-m` is refused outright for commit/merge, and not just backticks ───
#
# MEASURED WHILE BUILDING THIS, and it changes the answer: by the time a shell
# FUNCTION receives "$@", the shell has already done command substitution. For
# the exact failure above — `git merge -m "... `cmd` ..."` in double quotes —
# this function sees the OUTPUT, never the backtick. A backtick-only check
# would therefore refuse the safe form (a backtick that survived single quotes,
# which is literal text and harmless) and wave through the dangerous one. That
# is a guard aimed at the inverse of its own failure.
#
# So the refusal is structural: `-m` is refused for `commit` and `merge` in a
# lane, and the refusal names `-F <file>`. This blocks no normal work here —
# `git commit -F <file>`, never `-m`, is the rule this guard assumes. A literal
# backtick that did survive quoting gets its own sharper line, because it names a different mistake.
#
# ── Scope, stated plainly because overstating it is the failure mode ────────
#
# This guards an INTERACTIVE lane shell that has sourced `.lane-env`. It does
# NOT guard a tool, agent, or script that invokes `git` directly: a subagent's
# Bash tool starts a fresh non-interactive shell from the user profile and
# never sources `.lane-env`, and that subagent is exactly the actor that ran
# the `git checkout --` in failure 1. The guard is real for humans and for anything
# working inside a sourced lane shell; for everything else it is absent, and
# the lane doc says so rather than implying coverage it does not have.
#
# ACTIVE ONLY WHEN `$LANE` IS SET — that variable is set by `.lane-env` and by
# nothing else, so the guard cannot follow anyone into the main checkout's
# ordinary shell. Bypass, for the one time it is genuinely wrong:
# `GIT_GUARD_OFF=1 git ...`. An obvious, greppable hatch beats a guard people
# delete from their `.lane-env` (a hatch people can see is kept; a guard people dislike is deleted).

git() {
	if [ -z "${LANE:-}" ] || [ -n "${GIT_GUARD_OFF:-}" ]; then
		command git "$@"
		return $?
	fi
	_git_guard_check "$@" || return 1
	command git "$@"
}

# THE CHECK OWNS ITS OWN POSITIONAL PARAMETERS, so it can `shift` git's leading
# GLOBAL OPTIONS away before looking at the verb. `git()` above cannot: it has to
# hand the original "$@" to `command git` untouched.
#
# MEASURED, by a reviewer, on the first version of this file: `git -C .
# checkout -- f.txt` exited 0 and destroyed the dirty line. `-c` and
# `--no-pager` did the same. That is not a corner — failure 1, the founding incident, is a
# reviewer pointed at a worktree it was not `cd`'d into, and `git -C` is the
# first thing anything in that position reaches for. The guard covered the
# spelling a human types and missed the spelling the actual actor used.
#
# Shifting rather than scanning also fixes a false positive the scan would have
# had: `git -C . checkout main` must not read as `git checkout .`. The arms see
# only the arguments AFTER the verb, so the `.` belonging to `-C` is gone by
# then.
_git_guard_check() {
	while [ "$#" -gt 0 ]; do
		case "$1" in
		# Global options that take a SEPARATE value: drop both.
		-C | -c | --git-dir | --work-tree | --namespace | --super-prefix | --config-env | --exec-path)
			if [ "$#" -ge 2 ]; then shift 2; else shift; fi
			;;
		# `--opt=value` forms and value-less global flags: drop one.
		--no-pager | --paginate | -p | --bare | --literal-pathspecs | --no-optional-locks) shift ;;
		-*) shift ;;
		*) break ;;
		esac
	done

	local sub="${1:-}" a
	[ "$#" -gt 0 ] && shift
	case "$sub" in
	checkout)
		for a in "$@"; do
			case "$a" in
			--)
				_git_guard_refuse "git checkout -- <paths>" \
					"discards every uncommitted byte in those paths, unrecoverably — the content never reached the object database, so there is no reflog and no dangling blob." \
					"cp the file somewhere first (\`cp src/x /tmp/x\`), or commit it (\`git add -A && git commit -F msg.txt\`) and then reset. To switch branches, \`git checkout <branch>\` is untouched."
				return 1
				;;
			.)
				_git_guard_refuse "git checkout ." \
					"same discard as \`checkout -- .\`, just without the separator: every modified file in the tree, gone." \
					"cp what you want to keep, or commit first. \`git checkout <branch>\` and \`git checkout -b <branch>\` are untouched."
				return 1
				;;
			-f | --force)
				_git_guard_refuse "git checkout -f" \
					"throws away local modifications while switching, which is the same loss with a different spelling." \
					"commit or stash-by-copy first, then \`git checkout <branch>\` plainly."
				return 1
				;;
			esac
		done
		;;
	# `reset --hard` is the discard form people reach for FIRST, and it was
	# missing from the original list. `--merge` and `--keep` also overwrite
	# working-tree content. Plain `reset`, `--soft` and `--mixed` stay allowed —
	# `git reset <paths>` is the alternative this guard's own `restore --staged`
	# refusal points at, so refusing it would leave that refusal with nowhere to go.
	reset)
		for a in "$@"; do
			case "$a" in
			--hard | --merge | --keep)
				_git_guard_refuse "git reset $a" \
					"rewrites working-tree files from a commit, discarding every uncommitted change in them — the same unrecoverable loss as \`checkout --\`, with a different spelling." \
					"cp what you want to keep, or commit it first (\`git add -A && git commit -F msg.txt\`) so the reset is reversible. \`git reset\`, \`--soft\` and \`--mixed\` are untouched."
				return 1
				;;
			esac
		done
		;;
	# `switch` is `checkout`'s replacement and has its own discard spellings.
	switch)
		for a in "$@"; do
			case "$a" in
			--discard-changes | -f | --force)
				_git_guard_refuse "git switch $a" \
					"throws away local modifications while switching — \`--discard-changes\` is what \`checkout -f\` was renamed to." \
					"commit or \`cp\` first, then \`git switch <branch>\` plainly. \`git switch -c <branch>\` is untouched."
				return 1
				;;
			esac
		done
		;;
	restore)
		_git_guard_refuse "git restore" \
			"exists only to overwrite working-tree content from another revision. \`--staged\` is the one harmless form, and refusing it too costs a \`git reset\` instead." \
			"to unstage: \`git reset <paths>\`. To recover content: \`cp\` from a copy, or commit first and diff. Nothing in a lane needs \`restore\`."
		return 1
		;;
	stash)
		# READ-ONLY STASH SUBCOMMANDS ARE NOT REFUSED. `list` and `show` destroy
		# nothing, and they are exactly what someone reaches for AFTER a refusal —
		# a guard that blocks the recovery path is how guards get switched off.
		# Everything else (bare `stash` = push, `pop`, `drop`, `clear`, `apply`)
		# moves or discards uncommitted work and is refused.
		case "${1:-}" in
		list | show) ;;
		*)
			_git_guard_refuse "git stash" \
				"moves uncommitted work into a stack that the next worktree operation, prune, or hurried \`stash drop\` can lose — and in a lane, uncommitted work is the expensive part." \
				"commit it. A WIP commit on a lane branch is free and reversible: \`git add -A && git commit -F msg.txt\`. To park bytes outside git, \`cp -r\` them. \`git stash list\` and \`git stash show\` are not refused."
			return 1
			;;
		esac
		;;
	commit | merge)
		local is_m backtick=''
		for a in "$@"; do
			[ "$a" = "${a%\`*}" ] || backtick=1
		done
		for a in "$@"; do
			is_m=''
			case "$a" in
			--message | --message=*) is_m=1 ;;
			# Every OTHER long option is not -m. This arm must come before the
			# short-cluster one below: `-*m*` matches `--amend` too, and a guard
			# that refuses `git commit --amend` is a guard someone deletes today.
			--*) ;;
			# Short clusters: -m, -mMSG, -am, -sm. `-M` has no lowercase m and
			# is left alone.
			-*m*) is_m=1 ;;
			esac
			if [ -n "$is_m" ]; then
				if [ -n "$backtick" ]; then
					echo "git-guard: REFUSED — \`git $sub\` with a backtick in the message." >&2
					echo "  A backtick that survived quoting is a literal; one that did not was already" >&2
					echo "  expanded before this shell function saw it, and shipped command output into a" >&2
					echo "  commit message once. Neither belongs on a -m." >&2
				else
					echo "git-guard: REFUSED — \`git $sub -m\` in a lane." >&2
					echo "  A -m string is expanded by the shell before anything can inspect it: backticks" >&2
					echo "  in a \`git merge -m\` once spliced command output into a commit message, and no" >&2
					echo "  check reading the expanded argument could have seen it." >&2
				fi
				echo "  Instead: write the message to a file and \`git $sub -F <file>\`. That is the rule" >&2
				echo "  this guard assumes, so it refuses nothing you were meant to be doing." >&2
				echo "  Deliberate one-off: GIT_GUARD_OFF=1 git $sub -m ..." >&2
				return 1
			fi
		done
		;;
	esac
	return 0
}

_git_guard_refuse() {
	echo "git-guard: REFUSED — $1 inside lane '$LANE'." >&2
	echo "  Why: $2" >&2
	echo "  Instead: $3" >&2
	echo "  Deliberate: GIT_GUARD_OFF=1 git ..." >&2
}
