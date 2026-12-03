#!/usr/bin/env bash
# block-owed-verification.sh — Claude Code PreToolUse(Bash) guard.
# Installed by repo-gates: its ai layer, or `--with-verify-owed` with --no-ai.
#
# WHY: A feature can pass every unit test (which mock the very thing that
# renders or persists) yet be broken in the real app, when its only true
# verification — a live/E2E pass driving trusted input and asserting
# user-visible output — was deferred ("verification owed") and never performed.
# This hook makes such an owed item literally un-mergeable: it blocks
# `git merge` / `git push` while any tracked doc still carries an active marker.
#
# CONVENTION:
#   Active owed item    ->  a line starting with  **VERIFY-OWED
#   Resolved (verified) ->  remove the line, or change it to  **VERIFY-DONE
#
# The `**` prefix matters: prose that merely MENTIONS the token ("was
# VERIFY-OWED", "resolve VERIFY-OWED -> DONE") has no leading `**` and is
# correctly ignored. Matching bare prose was a false positive that blocked
# clean merges.
#
# No-op for any command that is not a git merge/push, and for any repo carrying
# no marker — safe to enable globally. Fails OPEN on tooling error: never wedge
# someone's git over a hook bug.
#
# Override (a human decision): resolve the marker, or run the git command
# outside the agent.
set -uo pipefail

input="$(cat)"

# Extract the tool command from the PreToolUse JSON payload.
cmd="$(printf '%s' "$input" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const j=JSON.parse(s);process.stdout.write(((j.tool_input&&j.tool_input.command)||""))}catch(e){process.stdout.write("")}})' 2>/dev/null || true)"

# Only guard merges/pushes. Everything else passes through untouched.
case "$cmd" in
*"git merge"* | *"git push"*) : ;;
*) exit 0 ;;
esac

# Aborting a merge is not an integration of new work — let it through.
case "$cmd" in
*"git merge --abort"* | *"git merge --quit"*) exit 0 ;;
*) : ;;
esac

# The repository is the project's, not the hook's working directory: Claude Code
# can start a hook in the home directory, where a cwd-only lookup finds no
# repository and lets every merge and push through. CLAUDE_PROJECT_DIR is the
# project root Claude Code sets for every hook; the working directory is the
# fallback for a run without it.
root=""
if [ -n "${CLAUDE_PROJECT_DIR:-}" ]; then
	root="$(git -C "$CLAUDE_PROJECT_DIR" rev-parse --show-toplevel 2>/dev/null || true)"
fi
[ -z "$root" ] && root="$(git rev-parse --show-toplevel 2>/dev/null || true)"
[ -z "$root" ] && exit 0

# `([^-]|$)` after OWED so `**VERIFY-OWED (` and `**VERIFY-OWED:` match but NOT
# hybrids like `**VERIFY-OWED-RESOLVED`. Scratch/agent-report dirs are excluded:
# the token legitimately appears there as prose discussing the convention.
hits="$(cd "$root" && git grep -n -I -E -e '\*\*VERIFY-OWED([^-]|$)' -- '*.md' '*.markdown' '*.txt' ':(exclude).evidence/' ':(exclude).superpowers/' 2>/dev/null || true)"

if [ -n "$hits" ]; then
	{
		echo "BLOCKED: this repo carries an unresolved VERIFY-OWED marker."
		echo
		echo "A feature's real verification (live/E2E driving trusted input, asserting"
		echo "user-visible output — pixels / persisted-and-reloaded state) was deferred"
		echo "and never performed. Tests that mock the renderer or the store cannot see"
		echo "a 'state mutated but pixels did not' bug — do NOT merge on them."
		echo
		echo "Resolve each before merging/pushing: perform the verification, then remove"
		echo "the line or change VERIFY-OWED -> VERIFY-DONE."
		echo
		echo "Outstanding markers:"
		echo "$hits"
	} 1>&2
	exit 2
fi

exit 0
