# THE SHELL HALF OF THE GIT-ENVIRONMENT SCRUB. Source it, do not execute it.
#
# Source it BEFORE the first git command — in particular before any
# `cd "$(git rev-parse --show-toplevel)"`, which is already cwd-derived and is
# the answer the rest of the script must agree with.
#
# WHY. The gate scripts locate a verification stamp with
# `git rev-parse --git-dir`. A GIT_DIR in the environment makes that echo the
# OTHER repository back (measured in the repo this came from:
# `GIT_DIR=B/.git git rev-parse --absolute-git-dir` in A prints `B/.git`), so
# the stamp for THIS worktree's run lands in a git dir that describes a tree
# nobody checked out. Git exports GIT_DIR to a hook run from a linked worktree,
# and the stamp check is a hook.
#
# THE LIST IS THE SAME LIST the node gates scrub (the git-env module in this
# directory, installed with any gate that imports it): every variable that
# moves git's idea of which repository or which object store to use. A fact
# stated twice with no mechanical link drifts, so repo-gates' own test suite
# fails if the two disagree by a single name.
#
# GIT_INDEX_FILE is NOT here, deliberately. Node scrubs it conditionally —
# only when it names an index outside this worktree's git dir — because git sets
# it to `.git/index.lock` for a `pre-commit` hook during `git commit -a`, where
# it is the tree being committed. No shell script here reads the index, so the
# condition has nothing to decide and the variable is left exactly as git set it.
unset GIT_DIR GIT_WORK_TREE GIT_COMMON_DIR GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES
