/**
 * The ONE place a unit test is allowed to mint a temp directory.
 *
 * WHY IT EXISTS. Fixture directories minted by a repo's own suites and never
 * removed fill `$TMPDIR`, and the resulting I/O wait makes timing-sensitive
 * gates fail in ways that read as product regressions. The measurement is in
 * the header of `scripts/check-temp-dirs.mjs`, which is its one home.
 *
 * So the defect this module closes is: **timing-sensitive gates on a developer
 * box are degraded by test hygiene, and the degradation is indistinguishable
 * from a real regression.**
 *
 * WHY A HELPER RATHER THAN "REMEMBER TO CLEAN UP". `scripts/check-temp-dirs.mjs`
 * bans `mkdtemp` and `tmpdir` in every test file except the helpers it
 * allowlists. A gate shaped as "a file calling `mkdtempSync` must also contain
 * `rmSync`" is evaded by an `rmSync` in a branch that never runs. Banning the
 * primitive is the only form of the check with no "but my cleanup is clever"
 * escape.
 *
 * CLEANUP RUNS TWICE, ON PURPOSE:
 *   1. An afterAll that calls `dropTempDirs`, in a setup file the test
 *      runner loads for EVERY test file (vitest: a file listed in
 *      `test.setupFiles`). THIS REPO HAS TO ADD THAT LINE; the installer does
 *      not edit a runner config. afterAll, not afterEach: a suite may mint
 *      one module-level scratch directory and share it across its tests, and
 *      afterEach would delete it out from under the second test.
 *   2. `process.on('exit')` below. Where a test worker is a real process, its
 *      exit drains the registry even if a file aborts hard enough that its
 *      afterAll never runs, and it is the only drain until the line in 1 is
 *      added. It cannot cover a SIGKILLed worker — nothing in-process can —
 *      and that residue is the honest limit of this module.
 *
 * Both drains call `splice(0)`, so running twice is not an error.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';

/** Every directory this process has minted and not yet removed. */
const made: string[] = [];

/**
 * A throwaway directory under the OS temp dir, registered for removal.
 *
 * `prefix` is passed to `mkdtempSync` verbatim, so it must already end in the
 * separator you want (`'fixture-'`, not `'fixture'`) — same contract as the
 * raw call this replaces, so a migrated call site keeps its directory name.
 */
export function tempDir(prefix: string): string {
  return tempDirUnder(tmpdir(), prefix);
}

/**
 * The same, but under a parent you choose.
 *
 * A test of a tool that resolves a file against the repo's own config needs
 * its fixture INSIDE the repo (a file in `$TMPDIR` is outside every `include`),
 * so a repo-root parent is a real requirement rather than a loophole. It is
 * still registered here, which is the whole point.
 */
export function tempDirUnder(parent: string, prefix: string): string {
  const dir = mkdtempSync(join(parent, prefix));
  made.push(dir);
  return dir;
}

/**
 * Remove everything minted so far. Idempotent; safe to call more than once.
 *
 * EACH DIRECTORY IS REMOVED IN ITS OWN TRY. `splice(0)` empties the registry
 * before any removal runs, so a single throwing `rmSync` in a bare loop would
 * abandon every directory after it with nothing left holding their paths —
 * neither the afterAll nor the exit backstop could retry them. `force: true`
 * already swallows a missing path, but not EBUSY or EPERM, which is reachable
 * here when a fixture is a real git repository or several runs share the
 * machine. One stubborn directory must cost one directory.
 *
 * A failure WARNS rather than throwing. Throwing from an afterAll would red
 * a suite that passed, for a reason that is not
 * about the suite — turning a cleanup hiccup into exactly the kind of
 * mystery-failure this module exists to stop. The warning names the path, so
 * the residue is visible rather than silent.
 */
export function dropTempDirs(): void {
  const failed: string[] = [];
  for (const dir of made.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch (err) {
      failed.push(`${dir} (${err instanceof Error ? err.message : String(err)})`);
    }
  }
  if (failed.length > 0)
    console.warn(
      `[temp-dir] ${failed.length} temp director(y|ies) could not be removed and are ` +
        `leaking. Remove them by hand:\n  ${failed.join('\n  ')}`,
    );
}

process.on('exit', dropTempDirs);
