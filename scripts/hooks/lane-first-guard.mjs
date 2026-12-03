/**
 * LANE-FIRST GUARD — a PreToolUse predicate that refuses an Edit/Write/MultiEdit
 * whose target is `src/` or `scripts/` IN THE MAIN CHECKOUT.
 *
 * ── The failure it exists to stop ────────────────────────────────────────────
 *
 * Lane-sized work gets done INLINE in the main checkout while lanes exist
 * specifically to prevent that: an inline run blocks the owner, who then cannot
 * work in a lane of their own. A rule that says "lane first" is written down and
 * re-asserted, and drifts anyway; a failure that recurs needs a MECHANISM, not
 * another restatement.
 *
 * ── Why this fires at keystroke one, and a commit-time gate does not ─────────
 *
 * A pre-commit check fires after the work exists, so it rejects finished work.
 * That is strictly worse than not catching it, because the effort is already
 * spent. Every other guard in `scripts/` is a gate for exactly that reason —
 * they check a tree that already exists. This one is not a gate and is
 * deliberately NOT in `scripts/gates.sh`; it is a per-edit predicate, and the
 * only useful moment for it is before the first byte is written.
 *
 * ── The predicate, in order ──────────────────────────────────────────────────
 *
 *   1. No file path in the payload              -> ALLOW  (nothing to judge)
 *   2. Target's directory is in no repository    -> ALLOW  (nothing claimed)
 *   3. Target is outside that repository's root  -> ALLOW
 *   4. Target's first path segment is not `src` or `scripts`  -> ALLOW
 *   5. Target is a `.md` file                                  -> ALLOW
 *   6. The repository is a LINKED worktree (a lane)            -> ALLOW
 *   7. `git rev-parse -q --verify MERGE_HEAD` succeeds         -> ALLOW
 *   8. otherwise                                               -> REFUSE (exit 2)
 *
 * `docs/` and `LANES.md` are allowed everywhere by step 4; any `.md` file is
 * allowed everywhere by step 5, INCLUDING under `src/` and `scripts/`.
 * Controller planning in the main checkout is legitimate work, and a guard that
 * blocked it would be switched off within a day.
 *
 * STEP 5 EXISTS BECAUSE STEP 4 ALONE REFUSES EVERY SPEC KEPT UNDER `src/`, while
 * the refusal message says specs are allowed: a module's `specs/<x>.md` under
 * `src/` has `src` as its first segment.
 *
 * WHY `.md` AND NOT A `specs/` DIRECTORY-NAME RULE, the other candidate. Three
 * reasons, in order of how badly the directory rule fails:
 *
 *   - It would still refuse a roadmap or a reflection a module keeps beside its
 *     code (`src/<module>/ROADMAP.md`). A guard that refuses an instruction
 *     written down in the same repository is the guard that gets switched off.
 *   - The markdown under the guarded roots is not confined to `specs/`: plans,
 *     READMEs, review notes and logs sit at module roots too. A rule that
 *     enumerates directory names has to be re-enumerated, and drifts.
 *   - The directory rule is a HOLE, not merely incomplete. It would allow
 *     a `.ts` helper in a `specs/` directory under `src/` — real code, at a
 *     guarded path. While no non-`.md` file sits under any `specs/` dir the hole
 *     is invisible, until the first one lands. `.md` cannot have that shape: a markdown file is never the
 *     code this guard protects.
 *
 * Step 7 is the ONE escape, and it is mechanical on purpose: resolving a merge is
 * the one time the controller legitimately edits these paths in the main
 * checkout. There is no prose justification to argue with, no env override, and
 * no judgement call — those are the escapes that get used for everything.
 *
 * Deliberately NOT escapes, so that the absence is on the record rather than
 * discovered later: a rebase, a cherry-pick, a bisect or a revert in progress.
 * Each of those also edits `src/` in the main checkout legitimately, and none of
 * them is covered. They are rare and the refusal names what to do, so the cost
 * of a false refusal is one message; widening the escape set without a measured
 * need is how an escape becomes the normal path.
 *
 * ── THE DECISION IS MADE FROM THE TARGET PATH, NEVER FROM `cwd` ──────────────
 *
 * A lane subagent's `cwd` can be the MAIN checkout while every edit it makes
 * lands in its own worktree. A cwd-based predicate would then refuse every lane
 * edit, i.e. invert itself into the exact blocker it is meant to remove. So
 * `cwd` is used for ONE thing only: resolving a relative `file_path` into an
 * absolute one. Repository discovery then runs from the nearest EXISTING
 * ancestor directory of that absolute target (a `Write` creates a file, and may
 * create its directory, so the target itself need not exist).
 *
 * ── Main worktree vs lane ───────────────────────────────────────────────────
 *
 * `--git-dir` and `--git-common-dir` are EQUAL in the main worktree and DIFFER in
 * a linked one. Both are asked through `scripts/lib/git-env.mjs`, whose header
 * documents the measured reason: a leaked `GIT_DIR` makes `rev-parse` answer
 * about a DIFFERENT repository, which would both misclassify main-vs-lane and
 * hide an in-progress merge from step 7.
 *
 * ── Exit codes, and the fail-open that is deliberate ────────────────────────
 *
 *   2  refuse — Claude Code feeds stderr back to the agent as a blocking reason.
 *   0  allow  — the verdict line goes to stdout, so every allow says WHICH of the
 *      allow paths it took. `ALLOWED because the check ran` and `ALLOWED because
 *      the check could not run` are both exit 0, and a guard whose two outcomes
 *      are indistinguishable is how an inversion arm passes on a crash instead of
 *      on the check.
 *
 * An internal error ALLOWS, loudly: the reason goes to stderr with the
 * `guard errored` token and the exit is 0. A guard bug must not wedge the
 * owner's editing, and `exit 1` is not an option here — Claude Code treats a
 * code other than 0 or 2 as a non-blocking error, which is a silent fail-open
 * arriving by accident. Node's own uncaught-exception exit is 1, so `main` is
 * wrapped and that path is unreachable.
 *
 * ── Wiring ───────────────────────────────────────────────────────────────────
 *
 * The predicate does nothing until it is registered as a PreToolUse hook
 * (matcher `Edit|Write|MultiEdit`) in `.claude/settings.json`, as
 * `node "$CLAUDE_PROJECT_DIR/scripts/hooks/lane-first-guard.mjs"`: Claude Code
 * runs a hook in the session's working directory, which need not be the project
 * root, and sets `CLAUDE_PROJECT_DIR` to the root. A per-user settings file
 * that does not register it switches it off for that user only.
 *
 * Shape and tone follow the VERIFY-OWED hook (`block-owed-verification.sh`):
 * the message tells the reader what to DO, not merely that they are blocked.
 */
import { existsSync, realpathSync, statSync } from 'node:fs';
import { dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import process from 'node:process';
import { git, gitLine } from '../lib/git-env.mjs';

/**
 * The path prefixes a lane owes. `src/` and `scripts/` are where the measured
 * drift happened; the fence is deliberately not wider.
 */
const GUARDED = ['src', 'scripts'];

/** Printed by every allow path, so an allow says which path it took. */
const OK = '[lane-first] allow';

/**
 * Read all of stdin.
 *
 * @returns {Promise<string>}
 */
function readStdin() {
  return new Promise((done, fail) => {
    let s = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (d) => {
      s += d;
    });
    process.stdin.on('end', () => done(s));
    process.stdin.on('error', fail);
  });
}

/**
 * The `file_path` an Edit/Write/MultiEdit payload names, or `null`.
 *
 * Returns `null` rather than throwing for every malformed shape: the hook sees
 * whatever the harness sends, and a payload it cannot read is not evidence that
 * a rule was broken.
 *
 * @param {string} raw
 * @returns {{ filePath: string | null, cwd: string }}
 */
function targetOf(raw) {
  /** @type {unknown} */
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { filePath: null, cwd: process.cwd() };
  }
  if (typeof parsed !== 'object' || parsed === null) return { filePath: null, cwd: process.cwd() };
  const payload = /** @type {Record<string, unknown>} */ (parsed);
  const cwd = typeof payload.cwd === 'string' && payload.cwd !== '' ? payload.cwd : process.cwd();
  const input = payload.tool_input;
  if (typeof input !== 'object' || input === null) return { filePath: null, cwd };
  const named = /** @type {Record<string, unknown>} */ (input).file_path;
  if (typeof named !== 'string' || named === '') return { filePath: null, cwd };
  return { filePath: named, cwd };
}

/**
 * The nearest existing directory at or above `start`, or `null` if none is.
 *
 * A `Write` may name a file inside a directory that does not exist yet, and
 * `git rev-parse` run with a non-existent `cwd` throws ENOENT rather than
 * answering — which is the crash species this guard must not have.
 *
 * @param {string} start
 * @returns {string | null}
 */
function nearestExistingDir(start) {
  let dir = start;
  for (;;) {
    try {
      if (existsSync(dir) && statSync(dir).isDirectory()) return dir;
    } catch {
      // unreadable (EACCES, a broken symlink): treat as absent and keep climbing
    }
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

/**
 * Is `rel` inside one of the guarded top-level directories?
 *
 * Segment-exact, not `startsWith`: a plain prefix test would also refuse a
 * `src-old` directory and a `scripts.md` file, and a guard that refuses the
 * wrong paths is the guard people disable.
 *
 * @param {string} rel repo-root-relative path, as `path.relative` returns it.
 */
function isGuardedPath(rel) {
  const segments = rel.split(sep);
  return segments.length > 1 && GUARDED.includes(segments[0]);
}

/**
 * Is `rel` a markdown file? Step 5 of the predicate — see the header for why the
 * exemption is by EXTENSION and not by a `specs/` directory name.
 *
 * THE CASE RULE IS PART OF THE RULE: the extension is lowercased before it is
 * compared, so `README.MD` and `Spec.Md` are exempt too. A case-sensitive test
 * would refuse a file the message promises to allow on a case-insensitive
 * filesystem, which is this guard's founding defect in a smaller costume.
 *
 * It CANNOT widen into a hole the way a directory rule can: the thing being
 * matched is the file's own extension, so no `.ts`, `.mjs` or `.svelte` beside a
 * spec is reachable through it. The arms pin that by inversion.
 *
 * @param {string} rel repo-root-relative path, as `path.relative` returns it.
 */
function isMarkdown(rel) {
  return extname(rel).toLowerCase() === '.md';
}

/** @typedef {{ code: 0 | 2, out: string, err: string }} Verdict */

/**
 * The whole predicate, as a pure-ish function of a payload: it shells out to
 * `git` but writes nothing and exits nothing, so the arms can call it directly
 * and `main` stays a thin wrapper.
 *
 * @param {string} raw the PreToolUse JSON payload
 * @returns {Verdict}
 */
function verdict(raw) {
  const { filePath, cwd } = targetOf(raw);
  if (filePath === null) return { code: 0, out: `${OK}: no file path in the payload — nothing measured`, err: '' };

  const named = isAbsolute(filePath) ? resolve(filePath) : resolve(cwd, filePath);
  const from = nearestExistingDir(dirname(named));
  if (from === null)
    return {
      code: 0,
      out: `${OK}: no existing directory above ${named} — nothing measured, nothing claimed`,
      err: '',
    };

  // EVERY PATH IS CANONICALISED BEFORE IT IS COMPARED. `git rev-parse` answers
  // with symlinks already resolved, while `file_path` need not be — on macOS
  // `/var` is a symlink to `/private/var`, so an uncanonicalised compare makes
  // `relative(root, target)` start with `..` and the guard reports "outside the
  // repository root" for a file plainly inside it. That is a fail-open, and it
  // is reachable in production by any checkout reached through a symlink.
  // `realpathSync` runs on the nearest EXISTING directory; the not-yet-created
  // tail is appended after.
  /** @type {string} */
  let real;
  try {
    real = realpathSync(from);
  } catch {
    real = from;
  }
  const target = resolve(real, relative(from, named));

  // `stdio` is pinned on every git call below. With the default, `execFileSync`
  // echoes a failing git's stderr to this process's stderr, so the EXPECTED
  // `fatal: not a git repository` would print above the allow line and read as an
  // error — measured from a terminal (it is invisible when stderr is a pipe, so
  // the harness never saw it and a human always would). Here it is captured on
  // the exception instead, where the branch that expects it already handles it.
  /** @type {import('node:child_process').ExecFileSyncOptions} */
  const PIPED = { stdio: ['ignore', 'pipe', 'pipe'] };

  /** @type {string} */
  let root;
  /** @type {string} */
  let gitDir;
  /** @type {string} */
  let commonDir;
  try {
    root = gitLine(['rev-parse', '--show-toplevel'], { cwd: real, ...PIPED });
    const dirs = String(
      git(['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir'], {
        cwd: real,
        ...PIPED,
      }),
    )
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (dirs.length !== 2)
      return {
        code: 0,
        out: `${OK}: git answered ${dirs.length} path(s) for --git-dir/--git-common-dir — nothing claimed`,
        err: '',
      };
    [gitDir, commonDir] = /** @type {[string, string]} */ (dirs);
  } catch {
    // `rev-parse` exits non-zero outside a repository. That is the honest
    // answer "this path is in no repository I can police", not an error.
    return {
      code: 0,
      out: `${OK}: ${real} is not a git repository — nothing measured, nothing claimed`,
      err: '',
    };
  }

  const rel = relative(root, target);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel))
    return { code: 0, out: `${OK}: ${target} is outside the repository root ${root}`, err: '' };
  if (!isGuardedPath(rel)) return { code: 0, out: `${OK}: ${rel} is outside src/ and scripts/`, err: '' };
  // ITS OWN TOKEN, DELIBERATELY. Routing `.md` through `isGuardedPath` instead
  // would print `is outside src/ and scripts/` for a path that is demonstrably
  // INSIDE `src/` — an allow line that lies about which branch it took, which is
  // the one thing an allow arm asserts against. Two allow paths that print the same text are two paths one
  // arm can pass on.
  if (isMarkdown(rel))
    return {
      code: 0,
      out: `${OK}: ${rel} is markdown under a guarded root — not the code this guard protects`,
      err: '',
    };

  if (resolve(gitDir) !== resolve(commonDir))
    return { code: 0, out: `${OK}: ${root} is a linked worktree (a lane)`, err: '' };

  try {
    gitLine(['rev-parse', '-q', '--verify', 'MERGE_HEAD'], { cwd: real, ...PIPED });
    return { code: 0, out: `${OK}: merge in progress (MERGE_HEAD present) in ${root}`, err: '' };
  } catch {
    // no MERGE_HEAD — the one escape is not available, so refuse
  }

  return { code: 2, out: '', err: refusal(target, root, rel) };
}

/**
 * The refusal text.
 *
 * It names the lane command and the path the work belongs at, because a guard
 * that only says "no" gets argued with, and the VERIFY-OWED hook this follows
 * tells the reader what to DO instead.
 *
 * @param {string} target
 * @param {string} root
 * @param {string} rel
 */
function refusal(target, root, rel) {
  const lane = `${root}-<lane>`;
  return [
    '🚫 BLOCKED: lane-first — this write targets a guarded path in the MAIN checkout.',
    '',
    `  target:         ${target}`,
    `  main worktree:  ${root}`,
    `  guarded path:   ${rel}`,
    '',
    'Lane-sized work belongs in a lane. Lanes exist so the owner can keep working',
    'in their own while this runs; an inline run in the main checkout blocks them.',
    '',
    'Do this instead:',
    '',
    '  scripts/lane.sh new <lane>     # worktree + its own node_modules + a port',
    `  # then dispatch the work there, and write ${lane}/${rel}`,
    '',
    'The ONE exception is mechanical, not a judgement call: a merge in progress',
    '(`git rev-parse -q --verify MERGE_HEAD` succeeds) is the one time the',
    'controller legitimately edits these paths here. No merge is in progress now.',
    '',
    'NOT blocked anywhere, including here: docs/, LANES.md, and ANY .md file —',
    'specs, plans and briefs under src/ and scripts/ included. The exemption is by',
    'EXTENSION, so a .ts beside a spec still lands here.',
    'Planning, briefing and reporting from the main checkout are legitimate work.',
  ].join('\n');
}

/**
 * Wrapped so no code path can exit 1: Claude Code reads a code other than 0 or 2
 * as a non-blocking error, which would be a silent fail-open. On an internal
 * error this ALLOWS and says so on stderr — see the header.
 */
async function main() {
  /** @type {Verdict} */
  let v;
  try {
    v = verdict(await readStdin());
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    process.stderr.write(`[lane-first] guard errored, not a verdict: ${why}\n`);
    process.exit(0);
  }
  if (v.out !== '') process.stdout.write(`${v.out}\n`);
  if (v.err !== '') process.stderr.write(`${v.err}\n`);
  process.exit(v.code);
}

await main();
