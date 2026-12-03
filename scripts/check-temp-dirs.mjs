#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
/**
 * TEST TEMP DIRECTORIES MUST GO THROUGH A HELPER THAT REMOVES THEM.
 *
 * ── The measurement that forced this ───────────────────────────────────────
 * In the origin repo `$TMPDIR` on a developer machine held 9.8 GB across 2951
 * entries, essentially all of it fixture directories minted by the repo's own
 * suites and never removed. A census with this script's scan rules found 41
 * files that minted a temp directory; 26 of them contained no removal call
 * anywhere in the file. The other 15 did contain one somewhere; whether it ran
 * on every path is exactly the question this gate exists to stop having to ask.
 *
 * It was not cosmetic. With the OS indexing that tree the box sat in I/O wait,
 * and two timing-sensitive suites that take about a minute healthy took ten to
 * twenty-five times as long and FAILED on timeouts. Both read as product
 * regressions and cost two gate cycles to attribute.
 *
 * So the defect is: timing-sensitive gates on a developer box are degraded by
 * test hygiene, and the degradation is INDISTINGUISHABLE from a real regression
 * without digging. Fixing the leakers without a mechanism resets a counter; the
 * mechanism is this file.
 *
 * ── Why the check is a BAN and not a "does it clean up" ────────────────────
 * The obvious gate is "a file that calls `mkdtempSync` must also register
 * cleanup". Every form of that is evaded by cleanup that never fires, and the
 * evasion is not hypothetical: the origin repo had a test file where one
 * function cleaned up in a `finally` TEN LINES BELOW another that did not, and
 * a "file contains rmSync" check would have passed that file.
 *
 * Banning the primitive has no such hole. There is exactly one way to get a
 * temp directory in a test, the helper that gives it to you registers it, and
 * the question "does this cleanup actually run" is asked once, in the reviewed
 * helpers, instead of once per call site forever.
 *
 * ── Why static and not a runtime snapshot ──────────────────────────────────
 * A runtime gate — snapshot `$TMPDIR`, run the suite, fail on growth — is a
 * flake machine: other worktrees run concurrently against the SAME `$TMPDIR`,
 * and the OS writes its own entries there continuously. It would fail on
 * another run's in-flight fixtures and pass on a leak that happened to be
 * swept. The static form answers the same question with no dependency on what
 * else is running.
 *
 * ── What it scans, and what it cannot see ──────────────────────────────────
 * The scan scope is `SCANNED` below; the banned tokens are `BANNED`. Both are
 * word-boundary IDENTIFIER matches — `\bmkdtemp` and `\btmpdir\b` — over the
 * source with comments stripped, so prose may name the call without tripping.
 *
 * MATCHING THE IDENTIFIER, NOT THE CALL, IS THE POINT, and the first version of
 * this file got it only half right. It looked for the substrings `mkdtemp` and
 * `tmpdir(`. Run as inversions, these all PASSED it:
 *   - `import { tmpdir as osTemp } from 'node:os'` + `mkdirSync(join(osTemp(),
 *     ...))`. Nothing in the file spelled `tmpdir(` or `mkdtemp`, and renaming
 *     an import is an ordinary thing to write, not an evasion.
 *   - `os.tmpdir ()` — one space.
 *   - `os.tmpdir` with its `()` on the next line.
 * Hence `\btmpdir\b`: it catches the alias at the import line, the spaced call
 * and the split call, because all three must still write the identifier once.
 * One more hole came out of the same session: a `/*` inside a STRING LITERAL
 * opened a comment that ran to the next `*!/` anywhere later in the file and
 * hid every line between. See `isCommentLine` below. (A multi-line
 * `mkdtempSync` call, by contrast, was always caught, because the identifier
 * still lands on one line.)
 *
 * It is lowercase `tmpdir` and not `TMPDIR` on purpose: a test may legitimately
 * read `env.TMPDIR` to place a lock directory, or pass `TMPDIR` to a child
 * process. Neither is a leak, and the match is case-sensitive.
 *
 * RESIDUES IT DOES NOT CATCH, stated rather than implied:
 *   - `process.env.TMPDIR`. The match is case-sensitive and lowercase on purpose
 *     (see just above), so `mkdirSync(join(env.TMPDIR ?? '/tmp', ...))` passes.
 *   - A hard-coded path. `mkdirSync('/tmp/x' + Date.now())` or a `/var/folders`
 *     literal reaches the same place with neither identifier.
 *   - A name assembled from pieces. `fs['mkd' + 'temp' + 'Sync'](...)` with
 *     `os['tmp' + 'dir']()`.
 *   - A wrapper OUTSIDE the test tree, and a shell `mktemp -d` anywhere. Only
 *     test files are scanned, because application code and scripts may use the
 *     OS temp dir legitimately; so a test-support wrapper kept beside the
 *     application code and imported from a test is invisible here. No `.sh`
 *     matches a scanned extension, and `\bmkdtemp` does not match `mktemp`.
 * The two middle ones are deliberate work to get around a named gate rather than
 * something someone writes by accident, which is the line this check is drawn
 * at. The last is a real residue and is written here because it is one.
 *
 * ── Fail closed ───────────────────────────────────────────────────────────
 * BROKEN (not pass) when:
 *   - an allowlisted helper is missing from the tree, or no longer itself
 *     contains `mkdtemp`. An allowlist entry exempting a file that no longer
 *     mints anything points at a ghost, and the next person to put
 *     `mkdtempSync` back at that path inherits silence.
 *   - no helper is allowlisted at all: a ban with nowhere to send the reader.
 *   - nothing at all was scanned, not even the allowlisted helpers. They are
 *     test files by the scan's own rule, so a scan that cannot see them is not
 *     looking where the tests are.
 *   - a file git tracks cannot be read. That is a tree mid-`git rm`, mid-rebase
 *     or mid-checkout, and the honest answer is "this scan did not happen",
 *     not an unhandled ENOENT stack trace.
 *   - an argument is not recognised, including `--root` with no value. See
 *     `resolveRoot`.
 *
 * ── The one empty state that is NOT broken: no test file yet ───────────────
 * A new project has a test runner and no tests. The helpers are present and
 * mint, the scan sees them, and there is nothing else in scope. That run exits
 * 0 and prints `holding nothing yet` instead of `ok`: it is informational, the
 * same shape as an unseeded ratchet, and it never claims a scan it did not do.
 * The first test file committed puts the gate to work with no further step.
 *
 * ── Two more limits, written down rather than implied ──────────────────────
 *   - IT SEES ONLY WHAT GIT TRACKS. A brand-new leaking test that has not been
 *     `git add`ed passes. The window is narrow — the gate stamp names HEAD, so
 *     the file has to be committed before the branch can claim the gate — but it
 *     is a real gap in a file whose virtue is stating its gaps.
 *   - THE EXTENSION LIST IS `SCANNED_EXT`. A test in a single-file-component
 *     format, or in any other language, is unscanned.
 */
import { git, repoRoot } from './lib/git-env.mjs';
import { isTestFile, NOT_OURS } from './lib/repo-root.mjs';

/**
 * Where to scan. `--root` exists for the inversion test, which builds throwaway
 * repos; everything else uses the enclosing worktree.
 *
 * ARGUMENT VALIDATION IS NOT CEREMONY HERE. `--root` with no value, `--root`
 * at a directory that does not exist, and `--root` at a directory that is not
 * a git repository would each refuse anyway, but with an unhandled stack trace
 * rather than with the `BROKEN —` sentence every other non-scan path prints. A
 * gate whose whole thesis is "a scan that did not happen is not a pass" should
 * say that in words on the input paths too: a stack trace reads as the tool
 * being broken, which invites a retry with the check skipped.
 */
const resolveRoot = () => {
  // EVERY ARGUMENT IS ACCOUNTED FOR, or the run refuses. `--root=/some/dir` —
  // the commonest GNU spelling — and any typo such as `--rooot /x` once fell
  // through to `git rev-parse --show-toplevel` and printed `ok` with a file
  // count for a tree the caller never asked about. That is
  // the worst outcome this file has: a green over the wrong subject. An
  // unrecognised argument now fails rather than being ignored, and `--root=`
  // is accepted as the same flag.
  const argv = process.argv.slice(2);
  const eq = argv.find((a) => a.startsWith('--root='));
  const unknown = argv.filter((a, n) => a !== '--root' && !a.startsWith('--root=') && argv[n - 1] !== '--root');
  if (unknown.length > 0)
    fail([
      `BROKEN — unrecognised argument(s): ${unknown.join(' ')}`,
      'Usage: node scripts/check-temp-dirs.mjs [--root <dir>]',
      'An ignored argument means this ran against something other than what was',
      'asked for, and printed ok. That is not a pass.',
    ]);
  if (eq) return validateRoot(eq.slice('--root='.length));
  const i = process.argv.indexOf('--root');
  if (i === -1) {
    try {
      return repoRoot();
    } catch (err) {
      fail([
        'BROKEN — could not find the repository root.',
        `  ${err instanceof Error ? err.message : String(err)}`,
        '`git rev-parse --show-toplevel` failed, so there is nothing to scan and no',
        'scan happened. Run this from inside the worktree, or pass --root <dir>.',
      ]);
      throw err; // unreachable — fail() exits; here so every path returns or throws.
    }
  }
  return validateRoot(process.argv[i + 1]);
};

/** The shared half of `resolveRoot`, so `--root X` and `--root=X` cannot differ. */
const validateRoot = (given) => {
  if (!given || given.startsWith('-'))
    fail([
      'BROKEN — --root was given without a directory.',
      `Saw: ${given === undefined ? '(end of arguments)' : given}`,
      'Usage: node scripts/check-temp-dirs.mjs [--root <dir>]',
      'A scan with no root is not a scan, and not a pass.',
    ]);
  if (!existsSync(given))
    fail([`BROKEN — --root ${given} does not exist.`, 'Nothing was scanned, which is not a pass.']);
  try {
    git(['rev-parse', '--git-dir'], { cwd: given, stdio: 'ignore' });
  } catch {
    fail([
      `BROKEN — --root ${given} is not inside a git repository.`,
      'This scan discovers files with `git ls-files`, so outside a repository it can',
      'see nothing. A scan of nothing is not a pass.',
    ]);
  }
  return given;
};

/**
 * The only files allowed to reach for the OS temp directory: `[path, why, how
 * a test uses it]`.
 *
 * One per test runner, and not one shared file, because runners have different
 * lifecycles: a unit-test runner can drain in an afterAll that a setup file
 * registers for every test file, while Playwright's cleanup has to be owned by
 * the MAIN process (a worker killed on a timeout cannot run its own).
 * Collapsing them would mean one runner getting cleanup that does not fire,
 * which is the bug, not the fix.
 *
 * WRITTEN BY THE INSTALLER, one row per helper it installed, which is one per
 * runner it detected. A repo that adds a runner later adds that runner's
 * helper and its row here, by hand, in one reviewable edit.
 */
const HELPERS = [
  [
    'tests/helpers/temp-dir.ts',
    'the unit-test helper — registry + afterAll drain + exit backstop',
    'tempDir(prefix)       from tests/helpers/temp-dir    (vitest)',
  ],
  [
    'tests/e2e/temp-dir.ts',
    'the Playwright helper — one run root, removed by global teardown',
    'e2eTempDir(prefix)    from tests/e2e/temp-dir        (Playwright specs)',
  ],
];

/**
 * The identifiers that mean "this file reached for the OS temp directory
 * itself". Word-boundary IDENTIFIER matches, not substrings — see the header for
 * the evasions the substring form let through when it was run as an inversion. `\bmkdtemp` has no trailing boundary so it also catches
 * `mkdtempSync` and `fs.promises.mkdtemp`; `\btmpdir\b` does have one, so a
 * longer identifier that merely contains the word is not flagged for it.
 */
const BANNED = [
  [/\bmkdtemp/, 'mkdtempSync / fs.promises.mkdtemp'],
  [
    /\btmpdir\b/,
    'os.tmpdir — including a renamed import, a spaced or split call, and a hand-rolled mkdirSync(join(tmpdir(), ...))',
  ],
];

/**
 * Read a file git tracks, or declare that the scan did not happen.
 *
 * A tree mid-`git rm`, mid-rebase or mid-checkout has paths in `ls-files` that
 * are not on disk. The honest answer there is BROKEN — not an unhandled ENOENT
 * stack trace, and emphatically not a `catch {}` that skips the file and still
 * prints `ok`, which is how a gate comes to police fewer files than it claims.
 */
const readTracked = (rel) => {
  try {
    return readFileSync(join(ROOT, rel), 'utf8');
  } catch (err) {
    fail([
      `BROKEN — ${rel} is tracked by git but could not be read.`,
      `  ${err instanceof Error ? err.message : String(err)}`,
      'That is a tree mid-rm, mid-rebase or mid-checkout. This scan did not happen,',
      'and a scan that did not happen is not a pass. Re-run on a settled tree.',
    ]);
    throw err; // unreachable — fail() exits; here so every path returns or throws.
  }
};

const fail = (lines) => {
  console.error(`temp-dirs: ${lines[0]}`);
  for (const l of lines.slice(1)) console.error(`  ${l}`);
  process.exit(1);
};

// Called here, below `fail`, not at its own declaration: `fail` is a `const`, so
// a call before this line would be a TDZ error instead of the BROKEN message.
const ROOT = resolveRoot();

/**
 * Is this line COMMENT, so prose may name the banned call without tripping the
 * gate? (Its siblings document this trap at length, and a check that punishes
 * writing it down teaches people not to write it down.)
 *
 * THE DECISION IS PER LINE AND CARRIES NO STATE, which is the whole design and
 * was arrived at by inversion. The obvious implementation — regex away
 * `/*...*!/` across the whole source, then `//` to end of line — is not merely
 * imprecise, it is a HOLE, because a `/*` inside a STRING LITERAL opens a
 * comment that runs to the next `*!/` anywhere later in the file and takes real
 * code with it. That is not an evasion anyone has to contrive: a test that
 * parses comments writes `raw.startsWith('/*', p)`, and in the origin repo that
 * one line hid 55 lines of a file from this scan. A `mkdtempSync` added
 * anywhere in that window would have been waved through, green.
 *
 * A trailing `//` on a line of real code IS still stripped, by `codeOf`. The
 * one cost of deciding per line is a false POSITIVE on a block-comment
 * CONTINUATION line that does not begin with `*` — unformatted prose, which a
 * formatter does not produce. For a BAN that is the safe direction: it fails
 * closed, loudly, and is fixed by rewording, whereas the state-carrying form
 * fails open and silently. String literals are otherwise NOT stripped: a banned
 * identifier inside a string is either an evasion (`fs['mkd' + 'temp' +
 * 'Sync']`) or a fixture body, and neither is waved through quietly.
 */
const isCommentLine = (line) => /^\s*(\/\/|\/\*|\*)/.test(line);

/**
 * A line's code half: '' if the whole line is comment, else what is left after
 * removing a leading one-line block comment, a leading block-comment CLOSE, and
 * anything from a `//` onward.
 *
 * THE FIRST TWO REMOVALS ARE A FIX, NOT A FLOURISH. Without them both of these
 * PASSED the gate — false NEGATIVES, failing OPEN:
 *
 *     /* note *!/ const d = mkdtempSync(join(tmpdir(), 'leak-'));
 *     *!/ export const d = mkdtempSync(join(tmpdir(), 'leak2-'));
 *
 * `isCommentLine` saw the leading `/*` and the leading `*` and returned '' for
 * a line carrying a real call. Stripping the two leading forms first keeps the
 * stateless per-line decision — the property that closes the string-literal
 * hole — while the code after them is still scanned.
 */
const codeOf = (line) => {
  const bare = line.replace(/^\s*\/\*.*?\*\//, '').replace(/^\s*\*\//, '');
  return isCommentLine(bare) ? '' : bare.replace(/(^|[^:])\/\/.*$/, '$1');
};

/**
 * What counts as a test file: `isTestFile`, the one definition the other
 * test-tree gates use, so "the test tree" means the same files to all of them.
 * That is a path under a `test`, `tests` or `__tests__` directory at any depth,
 * or a `.test.`/`.spec.` file wherever it lives. A runner that keeps its files
 * somewhere else is widened THERE, once.
 *
 * NOT the whole source tree: application code and scripts may use the OS temp
 * dir legitimately, and a ban there would be noise. The cost is the wrapper
 * residue stated in the header.
 */
const SCANNED_EXT = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const SCANNED =
  'git-tracked test files (a test/, tests/ or __tests__/ directory, a .test./.spec. name, or anything under a top-level e2e/) ending .ts/.js/.mjs/.cjs/.mts/.cts/.tsx/.jsx';

const tracked = git(['ls-files'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean);

// A top-level e2e/ directory is scanned whole, helpers included: isTestFile only
// sees a `.spec.`/`.test.` name there, so a non-spec helper beside the specs
// would mint a temp dir unseen. Widened HERE, not in isTestFile, because the
// other two test-tree gates (clones, type laundering) would then change scope.
const E2E_DIR = /^e2e\//;
const scanned = tracked.filter((f) => !NOT_OURS.test(f) && SCANNED_EXT.test(f) && (isTestFile(f) || E2E_DIR.test(f)));

// ── Fail closed: the allowlist must describe something real ────────────────
const allowed = new Set(HELPERS.map(([p]) => p));
if (HELPERS.length === 0)
  fail([
    'BROKEN — no helper is allowlisted.',
    'This gate bans the raw call and sends the reader to a helper that removes',
    'what it makes. With no helper there is nowhere to send them. Add one to',
    'HELPERS in scripts/check-temp-dirs.mjs.',
  ]);
for (const [path, why] of HELPERS) {
  const abs = join(ROOT, path);
  if (!existsSync(abs))
    fail([
      `BROKEN — allowlisted helper ${path} does not exist.`,
      `It is exempted here as: ${why}`,
      'An exemption pointing at a missing file grants permanent silence to whatever',
      'is written at that path next. Delete the entry or restore the helper.',
    ]);
  if (!readTracked(path).includes('mkdtemp'))
    fail([
      `BROKEN — allowlisted helper ${path} no longer calls mkdtemp.`,
      'It is exempted precisely because it is the one place that call belongs. A',
      'helper that no longer makes the call is not a helper, and the exemption is',
      'now a hole with nothing in it.',
    ]);
}

const subject = scanned.filter((f) => !allowed.has(f));

if (scanned.length === 0)
  fail([
    'BROKEN — scanned 0 files.',
    `Looked under ${ROOT} for git-tracked:`,
    `  ${SCANNED}`,
    'A scan of nothing is not a pass.',
  ]);

// The guard above does NOT cover this, which is why both exist: the
// allowlisted helpers count toward `scanned`, so a tree with no OTHER test file
// would print `ok ... 0 direct temp-dir calls` having read only the files it
// exempts. It is a new project's ordinary state, though, so it is not a
// failure either: it is SAID, in words that are not `ok`, and exits 0. The
// last line is `SKIP: `, which scripts/gates.sh renders as a `skip` row and
// records in the stamp; without it this run's row would read `ok` there.
if (subject.length === 0) {
  console.log(
    `temp-dirs: holding nothing yet — no test file in scope besides the ${allowed.size} ` +
      'allowlisted helper(s), so nothing was checked.',
  );
  console.log(`  In scope: ${SCANNED}.`);
  console.log('  The first one committed is scanned from then on. If this repo already has');
  console.log('  tests, they are somewhere this scope does not reach, and that is a gap.');
  console.log('SKIP: no test file in scope yet — nothing was checked for a direct temp-dir call');
  process.exit(0);
}

// ── The check ──────────────────────────────────────────────────────────────
const hits = [];
for (const rel of subject) {
  const lines = readTracked(rel).split('\n');
  for (const [token, what] of BANNED) {
    for (const [i, line] of lines.entries()) {
      if (token.test(codeOf(line))) hits.push({ rel, line: i + 1, token: token.source, what });
    }
  }
}

if (hits.length > 0) {
  const byFile = new Map();
  for (const h of hits) byFile.set(h.rel, [...(byFile.get(h.rel) ?? []), h]);
  fail([
    `${hits.length} direct temp-directory call(s) in ${byFile.size} file(s).`,
    ...[...byFile].flatMap(([rel, hs]) => [rel, ...hs.map((h) => `    :${h.line}  ${h.token}   (${h.what})`)]),
    '',
    'A test that mints its own temp directory is a test that leaks it, and enough',
    'leaked fixtures put a developer box in I/O wait, where timing-sensitive suites',
    'fail in a way that reads as a product regression. Use:',
    '',
    ...HELPERS.map(([, , use]) => `    ${use}`),
    '',
    'Each registers the directory; nothing else has to remember to.',
  ]);
}

console.log(
  `ok  ${subject.length} file(s) scanned for \\bmkdtemp and \\btmpdir\\b, 0 direct ` +
    `temp-dir calls; ${allowed.size} helper(s) allowlisted.`,
);
