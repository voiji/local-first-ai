import process from 'node:process';
import { git } from './git-env.mjs';

const isShallow = (cwd) => {
  try {
    return (
      git(['rev-parse', '--is-shallow-repository'], {
        cwd,
        encoding: 'utf8',
      }).trim() === 'true'
    );
  } catch {
    return null; // we are already in the dark; say so rather than guess
  }
};

/**
 * Is `sha` an ancestor of `ref`?
 *
 * TRI-STATE on purpose. `git merge-base --is-ancestor` exits 1 for "no" and
 * 128 for "I cannot answer" — and 128 covers two situations a caller must not
 * confuse: the sha names nothing (a typo in a document), or the object is
 * simply absent because the clone is shallow. Collapsing either into `false`
 * does not report a weaker fact, it reports a DIFFERENT one: "this commit is
 * not in your history" when the truth may be "your history is not here".
 *
 * That is not hypothetical. A gate in the origin repo collapsed all three, and
 * its ancestry arm could not pass in CI at all, because CI checked out at
 * depth 1. It went unseen for days only because every sha-bearing claim it had
 * met until then was carried by its baseline. The first live one turned the
 * main branch red with a finding false in the scarier direction: it named a
 * reachable commit unreachable, and read as a document defect rather than a
 * gate defect.
 *
 * @returns {true | false | { absent: true } | { unknown: string }}
 *   - `true` / `false` — answered.
 *   - `{ absent: true }` — the sha names no object, in a repository that has
 *     its whole history. That is a fact about the sha, and a real finding.
 *   - `{ unknown }` — the question cannot be answered here. Carries git's own
 *     stderr, so a caller can refuse as BROKEN and say why.
 */
export function isAncestor(sha, ref = 'HEAD', cwd = process.cwd()) {
  try {
    git(['merge-base', '--is-ancestor', sha, ref], {
      cwd,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    return true;
  } catch (e) {
    if (e?.status === 1) return false;
    const shallow = isShallow(cwd);
    if (shallow === false) return { absent: true };
    const stderr = (e?.stderr || '').toString().trim();
    return {
      unknown:
        `git merge-base --is-ancestor ${sha} ${ref} exited ${e?.status ?? '?'}` +
        (stderr ? `: ${stderr}` : '') +
        (shallow === null
          ? ' (could not determine whether the repository is shallow)'
          : ' (the repository is a shallow clone)'),
    };
  }
}

/**
 * A `GITHEAD_<sha>` variable name, sha-1 or sha-256. The sha is in the NAME;
 * the VALUE is the ref name the user typed (`side`, `feature/x`), which is
 * no use for ancestry and is deliberately not read.
 */
const GITHEAD = /^GITHEAD_([0-9a-f]{40}|[0-9a-f]{64})$/;

/**
 * The commits that will be parents of a merge commit about to be created,
 * besides HEAD. Empty when no merge is in progress.
 *
 * ── WHY THIS IS NOT JUST `MERGE_HEAD` ──────────────────────────────────────
 *
 * A gate that runs as a `pre-merge-commit` hook sees HEAD still at the
 * PRE-merge commit, so a sha that arrives with the incoming branch is
 * unreachable from HEAD and reachable from the commit about to exist. Asking
 * only about HEAD refuses exactly the case such a gate exists to permit, and a
 * `MERGE_HEAD` arm is the obvious answer to that.
 *
 * **That arm cannot fire in the hook.** MEASURED with git 2.56.0, in two
 * scratch repos:
 *
 *   - CLEAN auto-merge (`git merge --no-ff side`, no conflict): git runs
 *     `pre-merge-commit`, and inside it `git rev-parse --verify --quiet
 *     MERGE_HEAD` exits 1 — **there is no MERGE_HEAD**. `.git` holds
 *     `AUTO_MERGE` (a TREE, not a commit) and `ORIG_HEAD` (which is HEAD).
 *     The only thing naming the incoming commit is the environment:
 *     `GITHEAD_b2ea6ff…=side`.
 *   - CONFLICTED merge, resolved, then `git commit`: that is an ordinary
 *     commit, so git runs `pre-commit` (not `pre-merge-commit`), and there
 *     MERGE_HEAD IS set and no `GITHEAD_*` is exported.
 *
 * So the two arms cover two DIFFERENT paths and neither is redundant. git
 * writes merge state only when it stops — on conflict, `--no-commit`, or
 * after a hook refuses. The last one is a trap for anyone verifying by hand:
 * once `pre-merge-commit` has refused, MERGE_HEAD exists, and re-running the
 * gate passes through the OLD arm. That is not evidence the hook would pass.
 *
 * The origin repo's first `MERGE_HEAD` arm was written against
 * `git merge --no-commit`, which never fires `pre-merge-commit` at all — a
 * fixture world the hook never has. Its cost, measured on a real merge: the
 * hook refused a true claim, `--no-verify` was the only escape, and it is WIDER
 * than the check it bypasses — it also drops every other commit-stage check and
 * the `Hook-Receipt` trailer, which reddened CI on the pushed main branch and
 * left unreceipted commits across the live branches.
 *
 * ── WHY EACH SHA IS RE-VERIFIED IN `cwd`'s REPOSITORY ───────────────────────
 *
 * `GITHEAD_*` is inherited environment, and gates get run against throwaway
 * fixture repos. If any gate run is ever a descendant of a `git
 * merge` process, these variables name commits that do not exist in the
 * repository being judged. An unverified sha handed to `isAncestor` would come
 * back `{ absent: true }` — a finding about the REF that a caller reads as a
 * verdict about the CLAIM. Dropping unknown shas silently is what keeps
 * "no merge in progress ⇒ behaviour unchanged" true even under a leaked
 * environment.
 *
 * `^{commit}` is part of that check, not decoration: a sha naming a tree or a
 * blob is not a merge parent.
 *
 * This arm is also strictly better than `MERGE_HEAD` for an OCTOPUS merge —
 * `rev-parse MERGE_HEAD` resolves only the first line of that file, while git
 * exports one `GITHEAD_` per head.
 *
 * @param {string} [cwd]
 * @param {NodeJS.ProcessEnv} [env] the environment to read `GITHEAD_*` from.
 *   `process.env` by design: `gitEnv`'s scrub shapes what a git SUBPROCESS
 *   sees and deliberately keeps `GITHEAD_*` (it names no repository), so this
 *   is the same list git handed the hook.
 * @returns {string[]} refs — `'MERGE_HEAD'` and/or verified shas.
 */
export function mergeHeads(cwd = process.cwd(), env = process.env) {
  const refs = [];
  // ASK GIT, do not look for `.git/MERGE_HEAD`. In a worktree `.git` is a FILE
  // and the ref lives under `.git/worktrees/<name>/`, so a path check is false
  // in every linked worktree.
  try {
    git(['rev-parse', '--verify', '--quiet', 'MERGE_HEAD'], { cwd, stdio: 'ignore' });
    refs.push('MERGE_HEAD');
  } catch {
    // No merge state written. Says nothing about whether a merge is underway.
  }
  for (const name of Object.keys(env)) {
    const m = GITHEAD.exec(name);
    if (!m) continue;
    const sha = m[1];
    try {
      git(['rev-parse', '--verify', '--quiet', `${sha}^{commit}`], { cwd, stdio: 'ignore' });
    } catch {
      continue; // not a commit in THIS repository — see the header
    }
    if (!refs.includes(sha)) refs.push(sha);
  }
  return refs;
}

/**
 * The refs a commit claimed to be on this branch may legitimately be reachable
 * from: HEAD, plus every other parent of a merge commit about to be created.
 *
 * With no merge in progress this is exactly `['HEAD']` — byte-identical to
 * asking about HEAD alone, which is the property that keeps the fix from
 * widening any gate outside a merge.
 *
 * @param {string} [cwd]
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string[]}
 */
export function reachableRefs(cwd = process.cwd(), env = process.env) {
  return ['HEAD', ...mergeHeads(cwd, env)];
}
