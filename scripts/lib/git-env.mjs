/**
 * THE ONE PLACE A GATE DECIDES WHICH REPOSITORY IT IS ASKING ABOUT.
 *
 * Every gate in this repo asks git two separate questions and then joins the
 * answers: "which files are tracked" (`git ls-files`) and "where is the root"
 * (`git rev-parse --show-toplevel`, or a path derived from the script's own
 * location). Those two questions answer from DIFFERENT WORLDS when the
 * environment carries a repository redirection, because git is internally
 * inconsistent about which one wins:
 *
 *   $ cd A                                    # a worktree; A/only-in-A.txt tracked
 *   $ GIT_DIR=B/.git git rev-parse --show-toplevel
 *   /…/A                                      ← follows the WORK TREE, i.e. cwd
 *   $ GIT_DIR=B/.git git ls-files
 *   only-in-B.txt                             ← follows GIT_DIR, i.e. the INDEX
 *
 * Measured, not theorised, in the origin repo's fixture repos. So the file list
 * comes from one repository and the path root from another, the gate joins
 * them, and reads a path that does not exist:
 *
 *   $ cd <a linked worktree>
 *   $ GIT_DIR=<the main checkout>/.git node scripts/<a gate>.mjs
 *   Error: ENOENT: no such file or directory, open
 *   '<the linked worktree>/<a file the main checkout tracks and this one does not>'
 *
 * It only fires while the two indexes DIFFER — which is precisely a merge run
 * from a linked worktree, where git exports `GIT_DIR` to its hooks. A
 * merge-in-progress check is defeated by the same mechanism, one layer deeper:
 * under a leaked `GIT_DIR` the merge is invisible, because `rev-parse --verify
 * MERGE_HEAD` is asked of the OTHER repository, which is not mid-merge.
 *
 * ── WHY A MODULE, not a line in each script ─────────────────────────────────
 * Many gates had the defect. A private copy of the scrub per gate would be one
 * rule with many derivations, living inside the machinery built to hunt exactly
 * that. Same argument as `ratchet.mjs`'s.
 *
 * ── WHAT IS SCRUBBED, AND WHY THAT EXACT LIST ───────────────────────────────
 * `REDIRECTING` is every variable that moves git's idea of WHICH REPOSITORY or
 * WHICH OBJECT STORE to use. Dropping them makes discovery cwd-derived, which
 * is the world `--show-toplevel` and every script-location-derived `ROOT`
 * already describe. Agreement is the whole fix.
 *
 * `GIT_INDEX_FILE` is handled SEPARATELY and CONDITIONALLY, and the reason is
 * measured in both directions:
 *
 *   - It redirects `ls-files` on its own. With `GIT_DIR` scrubbed and
 *     `GIT_INDEX_FILE=B/.git/index`, `git ls-files` in A still printed
 *     `only-in-B.txt`. A `GIT_DIR`-only scrub therefore leaves the defect
 *     reachable through a second variable — and git exports BOTH to hooks in a
 *     worktree, so that is the common shape, not an exotic one.
 *
 *   - It cannot be scrubbed unconditionally. Git sets it to `…/.git/index.lock`
 *     for a `pre-commit` hook during `git commit -a`, and that lock IS the tree
 *     being committed. Measured: in a repo where `gone.txt` was deleted and
 *     committed with `-a`, `git ls-files` under the hook's own env printed
 *     `keep.txt`, while the same command with `GIT_INDEX_FILE` scrubbed printed
 *     `gone.txt  keep.txt` — a path no longer in the working tree. Every gate
 *     here reads the working-tree file for each indexed path, so an
 *     unconditional scrub would manufacture the exact ENOENT class this module
 *     exists to remove.
 *
 * So the rule is a property, not a name: THE INDEX MUST BELONG TO THE
 * REPOSITORY THE CWD IS IN. An index inside this worktree's own git dir is
 * kept, whatever it is called; one anywhere else is dropped.
 *
 * ── WHAT IS DELIBERATELY NOT SCRUBBED ───────────────────────────────────────
 * `GIT_AUTHOR_*`, `GIT_COMMITTER_*`, `GIT_EDITOR`, `GIT_REFLOG_ACTION`,
 * `GIT_EXEC_PATH`, `GIT_PREFIX`, `GITHEAD_*` — measured as the rest of what git
 * exports to a hook. None of them names a repository; dropping `GIT_EXEC_PATH`
 * in particular would change which git plumbing runs.
 *
 * ── THE SHELL HALF ──────────────────────────────────────────────────────────
 * A shell gate that locates a stamp with `git rev-parse --git-dir` is moved by
 * the same leak into another repository, and a verification stamp in the wrong
 * git dir verifies the wrong tree. Shell cannot import this file, so the list
 * lives once more in the shell half the gate runner and the stamp check source
 * (git-env.sh, beside this file). A fact stated twice with no mechanical link
 * drifts; repo-gates' own test suite asserts the two lists are identical.
 */
import { execFileSync } from 'node:child_process';
import { isAbsolute, resolve, sep } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

/**
 * Every variable that redirects git to a different repository or object store.
 * Scrubbed unconditionally. The origin repo mirrors it, with a parity test, in a shell twin.
 */
export const REDIRECTING = /** @type {const} */ ([
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_COMMON_DIR',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
]);

/** Kept iff it names an index inside the cwd's own git dir — see the header. */
export const CONDITIONAL = 'GIT_INDEX_FILE';

/** cwd -> scrubbed copy of `process.env`. */
const envCache = new Map();
/** cwd -> `--absolute-git-dir`, or `null` for "not in a repository". */
const dirCache = new Map();

/**
 * `base` with every redirecting variable, and the index, removed.
 *
 * @param {NodeJS.ProcessEnv} base
 * @returns {NodeJS.ProcessEnv}
 */
function withoutRedirection(base) {
  const env = { ...base };
  for (const name of REDIRECTING) delete env[name];
  delete env[CONDITIONAL];
  return env;
}

/**
 * This worktree's OWN git dir, derived from `cwd` and nothing else.
 *
 * PER-WORKTREE, and that is the point: in a linked worktree this is
 * `<main>/.git/worktrees/<name>`, not `<main>/.git`. Verification is a property
 * of a TREE, so a stamp written here
 * stamps one worktree and only that one — which a leaked `GIT_DIR` otherwise
 * silently moves, since `rev-parse --absolute-git-dir` echoes the leak back.
 *
 * Use `--git-common-dir` instead, through `git()` below, when you deliberately
 * want the SHARED dir — for example, so that a linked worktree resolves a file
 * kept in the main worktree's git dir rather than a path that never existed.
 *
 * @returns {string | null} `null` means "cwd is not inside a repository", which
 *   callers must report rather than paper over; nothing here guesses a root.
 */
export function worktreeGitDir(cwd = process.cwd()) {
  const key = resolve(cwd);
  if (dirCache.has(key)) return dirCache.get(key);
  let dir = null;
  try {
    dir = execFileSync('git', ['rev-parse', '--absolute-git-dir'], {
      cwd: key,
      env: withoutRedirection(process.env),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    dir = null; // not a repository, or git is unusable here — say so, do not guess
  }
  dirCache.set(key, dir);
  return dir;
}

/**
 * Is `named` the directory `dir`, or something inside it?
 *
 * @param {string} dir
 * @param {string} named
 */
function within(dir, named) {
  return named === dir || named.startsWith(dir + sep);
}

/**
 * The environment a git subprocess should run with, so that its answers
 * describe the repository `cwd` is in and no other.
 *
 * @param {string} [cwd] the directory the subprocess will run in.
 * @param {NodeJS.ProcessEnv} [base] the environment to scrub; defaults to this
 *   process's. Passing one is for callers that add variables of their own.
 */
export function gitEnv(cwd = process.cwd(), base = process.env) {
  const key = resolve(cwd);
  const cacheable = base === process.env;
  if (cacheable && envCache.has(key)) return envCache.get(key);

  const env = { ...base };
  for (const name of REDIRECTING) delete env[name];

  const index = env[CONDITIONAL];
  if (index !== undefined) {
    const dir = worktreeGitDir(key);
    // A relative GIT_INDEX_FILE is relative to the git invocation's cwd. If we
    // cannot place it, or it lands outside this worktree's git dir, it goes:
    // an unplaceable index is exactly the "two worlds" case, and the scrubbed
    // world is the one that agrees with ROOT.
    const named = isAbsolute(index) ? resolve(index) : resolve(key, index);
    if (dir === null || !within(dir, named)) delete env[CONDITIONAL];
  }

  if (cacheable) envCache.set(key, env);
  return env;
}

/**
 * The cwd a git invocation will really use: `opts.cwd`, as a path.
 *
 * `ExecFileSyncOptions.cwd` is `string | URL`, and `gitEnv` needs a path to
 * resolve `GIT_INDEX_FILE` against. A `file:` URL is converted rather than
 * rejected, because silently falling back to `process.cwd()` is how a scrub
 * ends up aimed at the wrong directory.
 *
 * @param {import('node:child_process').ExecFileSyncOptions['cwd']} cwd
 * @returns {string}
 */
function cwdPath(cwd) {
  if (cwd === undefined) return process.cwd();
  return typeof cwd === 'string' ? cwd : fileURLToPath(cwd);
}

/**
 * Run git with repository discovery forced to come from `cwd`.
 *
 * Signature deliberately mirrors the `execFileSync('git', args, opts)` call it
 * replaces — same throw-on-nonzero, same stdio, maxBuffer and input options —
 * so a migrated call site keeps its error handling. Returns whatever
 * `execFileSync` returns for the options given: a UTF-8 string by default,
 * `null` under `stdio: 'ignore'`.
 *
 * @param {string[]} args
 * @param {import('node:child_process').ExecFileSyncOptions} [opts]
 */
export function git(args, opts = {}) {
  const cwd = cwdPath(opts.cwd);
  return execFileSync('git', args, {
    encoding: 'utf8',
    ...opts,
    cwd,
    env: gitEnv(cwd, opts.env ?? process.env),
  });
}

/**
 * `git(...)` trimmed, for the one-line `rev-parse` reads that dominate callers.
 *
 * @param {string[]} args
 * @param {import('node:child_process').ExecFileSyncOptions} [opts]
 */
export function gitLine(args, opts = {}) {
  return String(git(args, { ...opts, encoding: 'utf8' })).trim();
}

/**
 * The work-tree root of the repository `cwd` is in.
 *
 * Callers used to spell this `execFileSync('git', ['rev-parse',
 * '--show-toplevel'])` with the ambient environment, which is the half of the
 * defect that LOOKED right: it was always the worktree the caller was in, and
 * the file list beside it was not.
 */
export function repoRoot(cwd = process.cwd()) {
  return gitLine(['rev-parse', '--show-toplevel'], { cwd });
}

/**
 * Which branch `cwd`'s worktree has checked out.
 *
 * THE FULL REF, compared whole. `symbolic-ref --short` shortens to the
 * shortest UNAMBIGUOUS name, so a tag called `main` makes the branch `main`
 * print as `heads/main`. `refs/heads/main` cannot be
 * spelled by anything but the branch. Detached HEAD has no symbolic ref at
 * all, so `branch` is `''`.
 *
 * One helper so that every gate that asks gets the same answer about which
 * branch HEAD is on. It does not say whether that branch is the integration
 * branch; callers compare it with MAIN_BRANCH.
 *
 * @param {string} cwd
 * @returns {{ branch: string }}
 */
export function headBranch(cwd) {
  let ref = '';
  try {
    ref = gitLine(['symbolic-ref', '--quiet', 'HEAD'], { cwd });
  } catch {
    ref = ''; // detached HEAD
  }
  return { branch: ref.replace(/^refs\/heads\//, '') };
}
