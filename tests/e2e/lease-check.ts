/**
 * The e2e LEASE CHECK, for this project's Playwright globalSetup to call
 * FIRST, before any server check or warmup:
 *
 *     import { assertLeaseHeldByThisRun } from './lease-check';
 *     export default async function globalSetup() {
 *       assertLeaseHeldByThisRun();
 *       // ...
 *     }
 *
 * Installed by `repo-gates`, which does not write or edit a globalSetup or a
 * Playwright config; the line above is yours to add.
 *
 * WHY IT EXISTS. scripts/e2e-lease.sh exists because a browser suite is
 * CPU-bound, and two lanes running it at once starve each other into uniform
 * false failures. Its `status` only diagnoses; it takes nothing. In the repo
 * this came from, one lane read "free" from `status`, ran `playwright test`
 * directly (which takes nothing either), and ran concurrently with a lane that
 * HAD taken the lease with `with`. Neither convention nor a `status` read can
 * stop that. This check can, because it runs inside the process Playwright
 * actually starts.
 *
 * THE MECHANISM. `e2e-lease.sh with` exports `E2E_LEASE_LOCK`, the lock
 * DIRECTORY it holds, whose `holder` file is
 * `holder pid started(epoch) started(iso) marker`. The `marker` field is `live`
 * ONLY when `with` wrote it — a standalone `acquire` leaves it empty because
 * that pid (its own subshell) is meaningless the instant it returns. So `live`
 * plus "the recorded pid is an ancestor of this process" together are what
 * distinguish "a lease is actually holding THIS run open" from "a lease exists,
 * for some unrelated reason". The exported path is corroborated the same way,
 * never trusted: a process that outlived its `with` still carries it, and the
 * holder it names is then dead, gone or someone else's.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pid as currentPid, env } from 'node:process';

/**
 * Escape hatch, named in every refusal below: a human debugging one spec by
 * hand — e.g. after an `acquire`/`release` pair run outside `with`, which
 * scripts/e2e-lease.sh's own header documents as the OTHER form — must not be
 * locked out of their own machine just because this check cannot see their
 * reason.
 */
export const LEASE_BYPASS_ENV = 'E2E_LEASE_BYPASS';
const WITH_FORM = 'bash scripts/e2e-lease.sh with <holder> -- <playwright command>';

/**
 * Is `ancestorPid` an ancestor of `pid` (or `pid` itself)? Walks the process
 * tree via one `ps` call rather than checking `process.ppid` directly, because
 * `e2e-lease.sh with`'s shell process is not necessarily the DIRECT parent of
 * this one — a package-manager runner can each add a layer — but it stays alive
 * as an ANCESTOR for exactly the run's lifetime (it blocks on `"$@"` before its
 * EXIT trap releases the lease), which is what makes this check sound: this
 * process existing at all proves the ancestor is still running.
 */
function isAncestor(ancestorPid: number, pid: number): boolean {
  if (!(ancestorPid > 0)) return false;
  let ppidOf: Map<number, number>;
  try {
    ppidOf = new Map(
      execFileSync('ps', ['-eo', 'pid,ppid'], { encoding: 'utf8' })
        .split('\n')
        .slice(1) // header row
        .map((line) => line.trim().split(/\s+/).map(Number))
        // A row without both columns is dropped: `get` then gives undefined
        // for that pid, which ends the walk as a missing row always did.
        .flatMap(([p, pp]) => (p !== undefined && pp !== undefined && Number.isFinite(p) ? [[p, pp] as const] : [])),
    );
  } catch {
    return false; // `ps` unavailable — the caller's overall check fails closed
  }
  let cur = pid;
  for (let hops = 0; hops < 64 && cur > 1; hops++) {
    if (cur === ancestorPid) return true;
    const next = ppidOf.get(cur);
    if (next === undefined) return false;
    cur = next;
  }
  return false;
}

/**
 * Refuses (throws) unless THIS process is inside an `e2e-lease.sh with`
 * invocation that holds the lease right now.
 */
export function assertLeaseHeldByThisRun(): void {
  if (env[LEASE_BYPASS_ENV]) {
    console.warn(`[lease-check] ${LEASE_BYPASS_ENV} set — skipping the e2e lease check.`);
    return;
  }
  const lockDir = env.E2E_LEASE_LOCK;
  const holderFile = lockDir ? path.join(lockDir, 'holder') : '';
  if (!lockDir || !existsSync(holderFile)) {
    throw new Error(
      '[lease-check] no e2e lease is held by this run. Playwright here runs ONE AT A TIME, ' +
        `repo-wide — run it via \`${WITH_FORM}\` (bash scripts/e2e-full.sh does), or set ` +
        `${LEASE_BYPASS_ENV}=1 if you have taken the lease another way (e.g. a standalone ` +
        '`acquire`/`release` pair) and know this is safe.',
    );
  }
  const [holder, pidRaw, , , marker] = readFileSync(holderFile, 'utf8').trim().split(' ');
  const pid = Number(pidRaw);
  if (marker !== 'live' || !isAncestor(pid, currentPid)) {
    throw new Error(
      `[lease-check] the e2e lease is held by '${holder ?? '?'}' (pid ${pidRaw ?? '?'}), not ` +
        'by this run. Concurrent Playwright runs starve each other into uniform false ' +
        `failures — wait for it, run this suite via \`${WITH_FORM}\`, or set ` +
        `${LEASE_BYPASS_ENV}=1 if you know this refusal is wrong.`,
    );
  }
}
