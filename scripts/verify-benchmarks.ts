#!/usr/bin/env bun
/**
 * Verify that `data/benchmarks.json` matches the snapshot recorded in
 * `data/benchmarks.lock`. Computes sha256 of the file bytes and
 * compares to `lock.outputChecksum`. Fast (no network); confirms the
 * committed file hasn't been edited since the last refresh.
 *
 * Runs in `bun run ci` and as the `benchmarks-lock` row of the gate set
 * (scripts/gates.sh). The refresh script is rate-limited and runs
 * manually; this script only verifies what is in the repo.
 *
 * Exit codes:
 *   0  file matches lock
 *   1  drift detected
 *   2  missing files
 */
import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';

const REPO_ROOT = resolve(import.meta.dir, '..');
const OUTPUT_PATH = resolve(REPO_ROOT, 'data/benchmarks.json');
const LOCK_PATH = resolve(REPO_ROOT, 'data/benchmarks.lock');

async function sha256(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  if (!(await fileExists(OUTPUT_PATH))) {
    console.error(`[verify-benchmarks] missing: ${OUTPUT_PATH}`);
    console.error('Run: bun run refresh-benchmarks');
    process.exit(2);
  }
  if (!(await fileExists(LOCK_PATH))) {
    console.error(`[verify-benchmarks] missing: ${LOCK_PATH}`);
    console.error('Run: bun run refresh-benchmarks');
    process.exit(2);
  }

  const fileBytes = await readFile(OUTPUT_PATH, 'utf8');
  const fileChecksum = await sha256(fileBytes);
  const lockRaw = await readFile(LOCK_PATH, 'utf8');
  const lock = JSON.parse(lockRaw);
  const expected = lock.outputChecksum;
  if (typeof expected !== 'string') {
    console.error('[verify-benchmarks] lock missing outputChecksum field — re-run refresh-benchmarks');
    process.exit(2);
  }

  if (fileChecksum === expected) {
    console.log('[verify-benchmarks] OK — benchmarks.json matches lock');
    console.log(`  checksum: ${fileChecksum.slice(0, 16)}…`);
    return;
  }

  console.error('[verify-benchmarks] DRIFT — benchmarks.json sha256 does NOT match benchmarks.lock');
  console.error(`  file:     ${fileChecksum}`);
  console.error(`  expected: ${expected}`);
  console.error('\nEither someone edited benchmarks.json by hand, or the lock is stale.');
  console.error('To accept current file: bun run refresh-benchmarks (regenerates both).');
  console.error('To restore from lock:   git checkout data/benchmarks.json');
  process.exit(1);
}

await main();
