#!/usr/bin/env node
/**
 * Record an e2e spec's red arm by RUNNING it, broken and whole.
 *
 * Usage:
 *   node scripts/record-red-arm.mjs scripts/red-arms/<id>.manifest.json
 *
 * The manifest carries the AUTHORED half — the aiming guards, the covered sites,
 * the threshold, and which file to swap for which broken copy. This script
 * contributes only the MEASURED half, and `scripts/red-arm-record.mjs` refuses to
 * emit a record when the two runs do not actually constitute an arm. See that
 * module's header for the split of authority and every refusal.
 *
 * ── THIS SCRIPT PUTS A BROKEN FILE IN YOUR WORKING TREE ───────────────────
 *
 * For the length of one Playwright run, `mutate.path` holds deliberately broken
 * code. Everything below exists so that no way of dying leaves it there:
 *
 *   - the restore runs from a `finally`, from `die()`, and from SIGINT/SIGTERM
 *     handlers, because `die()` is `process.exit` and never runs a `finally`;
 *   - the path to the good bytes is printed BEFORE the swap, not only on the
 *     failure paths. A SIGKILL — a watchdog on a silent process, a
 *     terminal closing — runs no handler at all, and the only thing that helps
 *     then is a pointer the operator already has;
 *   - the restore is VERIFIED by SHA-256 rather than assumed, and a mismatch
 *     keeps the copy and says where it is.
 *
 * HONEST LIMIT: a SIGKILL mid-run still leaves the broken file in the tree. No
 * handler can run, so the mitigation is the printed pointer and nothing more.
 * Each arm is also silent for its whole duration (`spawnSync` captures output),
 * so a spec with a long timeout could outrun a silence watchdog. Streaming the
 * child through a `tee` pipeline is the obvious fix and is deliberately NOT
 * taken: a pipeline can hang after its suite has finished, and trading a visible
 * wait for an invisible hang is a bad trade.
 *
 * ── WHY `cp` AND NOT git ──────────────────────────────────────────────────
 *
 * `check-red-arms.mjs` forbids a registry entry whose `mutation.restore` names
 * `git checkout` / `restore` / `stash`, because `git checkout --` can discard
 * uncommitted lines. The RESTORE here is a byte copy
 * and nothing else. git is used only to MATERIALISE the broken copy from a
 * commit, which writes to a scratch path and never to a tracked file.
 *
 * ── THE LEASE ─────────────────────────────────────────────────────────────
 *
 * Playwright is CPU-bound and should run one suite at a time
 * (a single-holder lease around the run). Two concurrent suites starve each other into uniform
 * false failures — which, in THIS tool, would be recorded as a red arm. Run this
 * script inside such a lease, wrapping `node scripts/record-red-arm.mjs <manifest>`,
 * so both arms are taken inside ONE lease rather than one each: a lease dropped
 * between the arms would let another run start in the gap and poison the green run.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import process, { argv, exit } from 'node:process';
import { fileURLToPath } from 'node:url';
import { environmentCause } from './e2e-environment.mjs';
import { buildRecord, RedArmRefusal } from './red-arm-record.mjs';

// Anchored on the repo root, like `check-red-arms.mjs`, NOT on the process cwd:
// run from a subdirectory, a cwd-relative script reads the wrong spec source (and
// then refuses with a spurious "assertion is not in the spec") or writes the
// record outside the registry the gate reads.
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * THE REAL GIT DIR, because `.git` IS A FILE IN A WORKTREE.
 *
 * A manifest may name `broken_copy` under `.git/red-arms/`. That is a directory
 * in the main checkout and a small FILE in a linked worktree (it holds
 * `gitdir: …/.git/worktrees/<name>`), so joining it to `ROOT` from a linked worktree yields a
 * path whose parent is a regular file — and `mkdirSync(…, { recursive: true })`
 * cannot create a directory under one. It throws ENOTDIR.
 *
 * Without this no red arm can be recorded from a linked worktree — only from the
 * checkout that owns a real `.git` directory.
 *
 * `git rev-parse --absolute-git-dir` answers the real location in both layouts (the
 * checkout's own `.git`, or `…/.git/worktrees/<name>`), so a `.git/`-prefixed path
 * resolves against THAT instead of against `ROOT`. In the main
 * checkout the two answers coincide.
 *
 * It falls back to `ROOT/.git` rather than failing: this resolver also handles the
 * manifest path and `mutate.path`, neither of which is ever `.git`-prefixed, and a
 * repo with no reachable git is a problem the `git show` below reports in its own
 * words.
 */
const gitDir = (() => {
  const r = spawnSync('git', ['rev-parse', '--absolute-git-dir'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : join(ROOT, '.git');
})();

/** @param {string} p */
const at = (p) => {
  if (isAbsolute(p)) return p;
  if (p === '.git' || p.startsWith('.git/')) return join(gitDir, p.slice('.git'.length));
  return join(ROOT, p);
};

/** @param {string} p */
const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');

const manifestPath = argv[2];
if (!manifestPath) {
  console.error('usage: node scripts/record-red-arm.mjs <manifest.json>');
  exit(1);
}

/** @type {any} */
let manifest;
try {
  manifest = JSON.parse(readFileSync(at(manifestPath), 'utf8'));
} catch (err) {
  console.error(`record-red-arm: cannot read ${manifestPath} — ${/** @type {Error} */ (err).message}`);
  exit(1);
}

// A NAMED CONFIG THAT IS NOT THERE IS A REFUSAL, not a fallback to the default.
// Playwright takes an unreadable `--config` as a hard error, so this would surface
// anyway — but as two identical arms exiting non-zero, which `red-arm-record.mjs`
// reports as "the restore did not restore". Said here, it names the typo.
if (manifest.config && !existsSync(at(manifest.config))) {
  console.error(
    `record-red-arm: the manifest names \`config\`: ${manifest.config}, which does not exist.\n` +
      '               Refusing rather than silently recording two arms of the default config.',
  );
  exit(1);
}

const live = at(manifest.mutate.path);
const broken = at(manifest.mutate.broken_copy);

// ── Materialise the broken copy when it is not on disk ────────────────────
// The copy is a working artifact and is deliberately not committed — it is a
// large duplicate of a tracked file. That makes a manifest pointing at a
// session-scoped scratch path useless to the next run, which used to surface as a
// bare ENOENT out of `copyFileSync`. `broken_from` names the commit instead, so
// the arm is reproducible by anyone.
if (!existsSync(broken)) {
  const from = manifest.mutate.broken_from;
  if (!from) {
    console.error(
      `record-red-arm: ${broken} does not exist and the manifest names no \`mutate.broken_from\`\n` +
        '               to regenerate it from. Add one, or put the broken copy at that path.',
    );
    exit(1);
  }
  console.error(`record-red-arm: materialising the broken copy from ${from}…`);
  const show = spawnSync('git', ['show', from], {
    cwd: ROOT,
    encoding: 'buffer',
    maxBuffer: 256 * 1024 * 1024,
  });
  if (show.status !== 0) {
    console.error(`record-red-arm: \`git show ${from}\` failed — ${show.stderr?.toString() ?? ''}`);
    exit(1);
  }
  // MAKE THE DIRECTORY. The path is already resolved against the REAL git dir by
  // `at` above, which is what makes this reachable from a linked worktree at all.
  //
  // `recursive: true` creates MISSING parents, but in a worktree `.git` is not
  // missing, it is a regular FILE: mkdir under a file is ENOTDIR. The resolver in
  // `at` is the fix; this line only needs the leaf.
  mkdirSync(dirname(broken), { recursive: true });
  writeFileSync(broken, show.stdout);
}

/**
 * Run the spec once, inside the lease the CALLER already holds.
 *
 * `manifest.config` NAMES A SIBLING PLAYWRIGHT CONFIG, and without it this tool
 * cannot record an arm for a spec the DEFAULT config ignores.
 * The failure is the quiet kind: `playwright test <ignored spec>` discovers zero
 * tests, and a run of nothing is a run whose two arms agree, so the refusals in
 * `red-arm-record.mjs` fire on the wrong fact ("the mutation did not break the
 * spec") and the real reason — the spec was never executed — is nowhere in the
 * message. Absent, nothing changes: the default config is Playwright's own.
 * @returns {{ exitCode: number, output: string }} */
function runSpec() {
  const args = ['playwright', 'test'];
  if (manifest.config) args.push(`--config=${manifest.config}`);
  args.push(manifest.spec);
  const r = spawnSync('npx', args, {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  // stdout AND stderr: Playwright reports the assertion on stdout and harness
  // failures on stderr, and an arm that died in the harness must not read as a
  // clean red.
  return { exitCode: r.status ?? 1, output: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

const keep = `${live}.FIXED-${Date.now()}`;
copyFileSync(live, keep);
const keepHash = sha(keep);

// BEFORE THE SWAP, not after a failure: a SIGKILL runs no handler, and this line
// is then the only record of where the good bytes went.
console.error(`record-red-arm: ${live} is about to be REPLACED with broken code.`);
console.error(`record-red-arm: its good bytes are at ${keep} — restore with \`cp\` if this dies.`);

let restored = false;
/** Put the file back and verify it by hash. Safe to call more than once. */
function restore() {
  if (restored) return;
  restored = true;
  try {
    copyFileSync(keep, live);
    if (sha(live) === keepHash) rmSync(keep, { force: true });
    else console.error(`record-red-arm: ${live} NOT restored — good bytes kept at ${keep}`);
  } catch (err) {
    console.error(`record-red-arm: restore threw — good bytes kept at ${keep}`, err);
  }
}

/** @param {string} msg */
const die = (msg) => {
  restore(); // `process.exit` runs no `finally` — this is why restore() is its own function.
  console.error(`record-red-arm: ${msg}`);
  exit(1);
};

/** @param {NodeJS.Signals} sig */
const onSignal = (sig) => {
  console.error(`record-red-arm: caught ${sig} — restoring ${live} before exiting.`);
  restore();
  exit(130);
};
process.on('SIGINT', onSignal);
process.on('SIGTERM', onSignal);

let red;
let green;
try {
  copyFileSync(broken, live);
  if (sha(live) === keepHash) {
    die(
      `the broken copy ${broken} is byte-identical to ${live} — there is no mutation to run, ` +
        'so the "red" arm would be a second green one.',
    );
  }
  console.error('record-red-arm: running the BROKEN arm…');
  red = runSpec();

  copyFileSync(keep, live);
  if (sha(live) !== keepHash) {
    die(`RESTORE FAILED — ${live} does not match the copy taken at start. Good bytes: ${keep}`);
  }
  console.error('record-red-arm: running the RESTORED arm…');
  green = runSpec();
} finally {
  restore();
  process.off('SIGINT', onSignal);
  process.off('SIGTERM', onSignal);
}

try {
  const record = buildRecord({
    manifest,
    red,
    green,
    specSource: readFileSync(at(manifest.spec), 'utf8'),
    environmentCause,
  });
  const out = join('docs/oracles', `${manifest.id}.json`);
  writeFileSync(at(out), `${JSON.stringify(record, null, '\t')}\n`);
  console.error(`record-red-arm: wrote ${out}`);

  // A `.gitignore` may cover `docs/`. `check-red-arms` reads the registry through `git ls-files`, so an
  // un-force-added record is INVISIBLE to the gate: the writer says it wrote the
  // file, the commit silently drops it, and `gates` then fails with the same
  // "spec has no registry entry" message as before — pointing at the spec rather
  // than at the real problem. One check here costs less than that hunt.
  const ignored = spawnSync('git', ['check-ignore', '-q', out], { cwd: ROOT }).status === 0;
  const tracked = spawnSync('git', ['ls-files', '--error-unmatch', out], { cwd: ROOT }).status === 0;
  if (ignored && !tracked) {
    console.error(
      `record-red-arm: ${out} is covered by .gitignore and is NOT tracked yet.\n` +
        '               The gate reads the registry via `git ls-files`, so commit it with:\n' +
        `                   git add -f ${out}`,
    );
  }
} catch (err) {
  if (err instanceof RedArmRefusal) {
    console.error(`record-red-arm: REFUSED to record an arm.\n\n${err.message}`);
    exit(1);
  }
  throw err;
}
