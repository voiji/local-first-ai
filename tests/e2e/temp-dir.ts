/**
 * The ONE place a Playwright spec is allowed to mint a temp directory.
 *
 * The motivating measurement is in the header of `scripts/check-temp-dirs.mjs`,
 * which is its one home; read that first. In the origin repo the overwhelming
 * majority of the leaked entries came from e2e specs: each saved a download
 * into a fresh `mkdtempSync` directory and not one of them removed it
 * afterwards.
 *
 * WHY NOT A UNIT-TEST HELPER'S LIFECYCLE. A unit-test runner can drain in an
 * afterAll that a setup file registers for every test file. Playwright has no
 * equivalent: a hook registered in an imported module attaches to whichever
 * file is being collected, and a spec that times out can take its worker with
 * it. So the cleanup here is owned by the MAIN process instead of the workers:
 *
 *   - The config's `globalSetup` calls `createE2eTempRoot` once, which mints a
 *     single run root and publishes it in the environment. Playwright forks its
 *     workers AFTER globalSetup, so they inherit it. THIS REPO HAS TO ADD THAT
 *     CALL; the installer does not edit a Playwright config.
 *   - globalSetup returns `drop`, and Playwright treats a function returned from
 *     globalSetup as the global TEARDOWN. One `rmSync` of the run root at the
 *     end of the run removes every directory every worker made, including the
 *     ones belonging to a worker that was killed on a timeout. Mint the root
 *     FIRST in globalSetup and call `drop` if anything after it throws: a
 *     globalSetup that throws never returns its teardown.
 *
 * WHY A RUN ROOT RATHER THAN SWEEPING `$TMPDIR` BY PREFIX. Several runs can
 * share one machine and one `$TMPDIR`. A prefix sweep, or a before/after
 * snapshot diff, would delete (or blame) another run's in-flight fixtures. A
 * root minted per run is owned by exactly one run and can be removed without
 * asking what else is on the machine.
 *
 * HONEST LIMIT: a run whose MAIN process is SIGKILLed leaks exactly one
 * `e2e-run-*` root instead of several hundred scattered directories. That is a
 * bounded residue, and no sweeper is shipped for it.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process, { env } from 'node:process';

/** Where `createE2eTempRoot` publishes the run root for the workers to read. */
export const E2E_TMP_ROOT_ENV = 'E2E_TMP_ROOT';

/**
 * Mint this run's temp root and publish it. Call once, from globalSetup, and
 * return the `drop` it hands back so Playwright runs it as global teardown.
 */
export function createE2eTempRoot(): { root: string; drop: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'e2e-run-'));
  env[E2E_TMP_ROOT_ENV] = root;
  /**
   * A CLEANUP HICCUP MUST NOT BECOME THE FAILURE. `force: true` swallows a
   * missing path but not EBUSY or EPERM, which is reachable when several runs
   * share the machine. Thrown from the global teardown, that would red a run
   * whose specs all passed; thrown from a catch in globalSetup, it would
   * REPLACE the real setup error with a cleanup error. So it warns with the
   * path instead.
   */
  const drop = () => {
    try {
      rmSync(root, { recursive: true, force: true });
    } catch (err) {
      console.warn(
        `[temp-dir] the e2e run root could not be removed and is leaking. Remove it by ` +
          `hand:\n  ${root} (${err instanceof Error ? err.message : String(err)})`,
      );
    }
  };
  return { root, drop };
}

/**
 * The run root, minting a worker-local one if globalSetup never ran.
 *
 * THIS BRANCH IS FOR A CONFIG WITH NO globalSetup, or one whose globalSetup
 * does not call `createE2eTempRoot` — which is every config until this repo
 * adds the call. Without it `e2eTempDir` would throw on an unset environment
 * variable. Degrading to a worker-local root keeps the spec working, and the
 * `console.warn` is what makes the degradation visible rather than silent:
 * cleanup then depends on this process exiting normally, which is weaker than
 * the main-process teardown above. It is still a single registered root —
 * never a loose directory in `$TMPDIR`, which is the failure this module
 * exists to end.
 */
function e2eTempRoot(): string {
  const published = env[E2E_TMP_ROOT_ENV];
  if (published) return published;
  const { root, drop } = createE2eTempRoot();
  console.warn(
    `[temp-dir] ${E2E_TMP_ROOT_ENV} was not set, so no globalSetup called ` +
      `createE2eTempRoot. Minted a worker-local root at ${root}; it is removed when this worker ` +
      'exits normally, and leaks if the worker is killed.',
  );
  process.on('exit', drop);
  return root;
}

/**
 * A throwaway directory inside this run's root, for a download or a fixture.
 *
 * `prefix` is passed to `mkdtempSync` verbatim and must already end in the
 * separator you want (`'download-'`, not `'download'`) — the same contract as the
 * raw call this replaces, so the directory names in a trace are unchanged.
 */
export function e2eTempDir(prefix: string): string {
  return mkdtempSync(join(e2eTempRoot(), prefix));
}
