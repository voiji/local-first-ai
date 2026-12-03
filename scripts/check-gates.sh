#!/usr/bin/env bash
# The pre-push hook's ENTIRE job: confirm the gate set passed on this commit.
# Milliseconds, no network. Installed by `repo-gates`.
#
# The gates live in scripts/gates.sh because a long hook is incompatible with
# the git connection it holds open — see that file's header for the measured
# SIGPIPE failure.
#
# WHY IT COMPARES `HEAD` AND NOT GIT'S REF LIST. Git feeds a pre-push hook one
# line per pushed ref on stdin, which is the precise thing to check — but
# **lefthook does not forward that stdin to commands** (it consumes it itself).
# A version of this script that read stdin therefore saw ZERO lines and reported
# "nothing to gate — ok" for every push, silently APPROVING a push whose commit
# was never gated. That is a gate that fails OPEN, which is worse than no gate;
# it was caught only by falsifying the wrong-commit case, which passed when it
# should have refused.
#
# So this compares the stamp against HEAD. The trade is deliberate and it fails
# in the SAFE direction: pushing a ref other than the current HEAD is refused
# rather than waved through. For that (rare) case, and for housekeeping pushes
# like `git push --delete`, use git's own escape hatch, `git push --no-verify`.
# There is deliberately no custom env var — one obvious, greppable bypass beats
# two.
set -uo pipefail
# REPOSITORY DISCOVERY FROM CWD, BEFORE THE FIRST git COMMAND. A GIT_DIR in the
# environment makes `git rev-parse --git-dir` below name ANOTHER repository,
# and a stamp read from the wrong git dir vouches for a tree nobody checked
# out. See scripts/lib/git-env.sh.
. "$(dirname "${BASH_SOURCE[0]:-$0}")/lib/git-env.sh"
cd "$(git rev-parse --show-toplevel)"

stamp_file="$(git rev-parse --git-dir)/gates-ok"
head_sha="$(git rev-parse HEAD)"

if [ ! -f "$stamp_file" ]; then
	echo "pre-push: no gate stamp. Run 'bun run gates', then push." >&2
	echo "  (housekeeping pushes — deletes, other refs — want 'git push --no-verify'.)" >&2
	exit 1
fi

# First line is the commit; later lines are metadata (see the stamp block in
# scripts/gates.sh). `cat` would compare a multi-line file against a bare sha
# and fail for the wrong reason.
stamped="$(head -1 "$stamp_file")"
if [ "$stamped" != "$head_sha" ]; then
	echo "pre-push: the gate stamp does not name HEAD." >&2
	echo "  stamped: ${stamped:0:12}" >&2
	echo "  HEAD:    ${head_sha:0:12}" >&2
	echo "Re-run 'bun run gates', then push. (Or 'git push --no-verify' if you mean to skip.)" >&2
	exit 1
fi
skipped="$(sed -n 's/^skipped=//p' "$stamp_file")"
if [ -n "$skipped" ]; then
	echo "pre-push: gates stamped for ${head_sha:0:12}, but SKIPPED (no input here): $skipped" >&2
	echo "  Those rows measured nothing on the machine that stamped this." >&2
fi
bypassed="$(sed -n 's/^bypassed=//p' "$stamp_file")"
if [ -n "$bypassed" ]; then
	echo "pre-push: gates stamped for ${head_sha:0:12}, but BYPASSING: $bypassed" >&2
	echo "  This push carries NO claim from those gates. Report it that way." >&2
	exit 0
fi
echo "pre-push: gates stamped for ${head_sha:0:12} — ok."
