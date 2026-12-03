/**
 * Repo-wide constants and file lookup shared by the drift gates, with NO
 * dependency on `typescript`. Split out of `ts-decls.mjs` so a CSS-only gate
 * (`check-breakpoints.mjs`) does not force a repo with no TypeScript to
 * install it just to read a path constant — see that gate's header.
 */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { git } from './git-env.mjs';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Vendored or generated source, kept out of every drift gate's count. */
export const NOT_OURS = /^(?:reference|vendor|third_party)\//;

/** A path under a conventional test directory, at any depth. */
export const TEST_DIR = /(?:^|\/)(?:tests?|__tests__)\//;
/** A `*.test.*` / `*.spec.*` file, co-located or not. */
export const TEST_SUFFIX = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
/**
 * Is this a test file, by either convention this repo might use? The two
 * gates that scan only tests (`check-test-clones`, `check-type-laundering`)
 * used to hardcode a single `tests/` prefix; this is the generalisation named
 * in the port brief — `tests/**`, `test/**`, `__tests__/**`, or a `.test.`/
 * `.spec.` suffix wherever the file lives.
 *
 * ponytail: does not catch a framework-specific convention such as
 * `cypress/e2e/**` or `*.e2e.ts`. Widen this one regex when a host repo needs
 * it — every caller routes through it, so there is exactly one place to widen.
 */
export const isTestFile = (f) => TEST_DIR.test(f) || TEST_SUFFIX.test(f);

/**
 * Git-tracked files, optionally narrowed. Never vendored or generated source.
 *
 * Through `git()` from `git-env.mjs`, never a bare `execFileSync('git')`: a
 * leaked `GIT_DIR` (git exports it to hooks in a linked worktree) would
 * otherwise list ANOTHER repository's index while every read joins `ROOT`, and
 * a gate would print a green verdict about a tree it never scanned.
 */
export function trackedFiles(keep = () => true) {
  return git(['ls-files'], { cwd: ROOT, encoding: 'utf8' })
    .split('\n')
    .filter((f) => f && !NOT_OURS.test(f) && keep(f));
}

/** Every git-tracked file — of ANY type — whose TEXT contains `needle`. `-I`
 *  skips binaries, which matters for a repo that tracks large fixtures.
 *
 *  It exists so a gate can tell "this file has no annotation" apart from
 *  "this file is not one I can parse", instead of collapsing both into
 *  silence. */
export function trackedFilesByContent(needle) {
  try {
    // Same repository rule as `trackedFiles` above.
    return git(['grep', '-I', '-l', '--fixed-strings', '-e', needle, '--', '.'], {
      cwd: ROOT,
      encoding: 'utf8',
    })
      .split('\n')
      .filter((f) => f && !NOT_OURS.test(f));
  } catch (err) {
    // `git grep` exits 1 for "no match", which is a real answer, and >1 for a
    // real failure. Anything else must not read as "no annotations anywhere".
    if (/** @type {{ status?: number }} */ (err).status === 1) return [];
    throw err;
  }
}
