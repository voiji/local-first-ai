#!/usr/bin/env node
/**
 * E2E FRESHNESS — the `e2e-freshness` row in scripts/gates.sh.
 *
 * WHY THIS EXISTS. In the repo this came from, the main branch's Playwright
 * suite was 28% red for four days (108 failed / 280 passed) and nothing could
 * say so. The suite was not in CI (deliberately, at ~35 min per push) and it
 * was not in the gate set. So every green gate run reported on every branch
 * during those four days was HONEST and SILENT about the browser. Nobody lied;
 * there was simply nothing connecting "this branch is verified", as asserted in
 * commit messages and PR bodies and by a passing gate run, to whether a browser
 * had ever run against it. "Verified" was asserted in three places and linked to
 * nothing. This gate is the link.
 *
 * WHAT IT DOES NOT DO, said precisely, because a gate that is believed to cover
 * more than it does is the failure it exists to prevent: it does not run a
 * browser and it does not check BEHAVIOUR. The suite runs exactly as often as
 * it did before — by hand, `bash scripts/e2e-full.sh`. What changes is that a
 * branch can no longer CLAIM verification it does not have. This gate checks
 * the claim, not the thing.
 *
 * ── The hard design question: what counts as stale ─────────────────────────
 * Strict ancestry — any new commit invalidates the stamp — is the obvious rule
 * and it is the wrong one. It would demand a full sweep per commit, which
 * nobody will pay, so the gate would be routed around (bypassed, or worse,
 * deleted) inside a day. A gate people turn off covers nothing.
 *
 * So staleness is judged by whether anything that can reach the BROWSER has
 * changed since the stamped commit. A docs-only or gate-only commit keeps the
 * stamp valid; a source change invalidates it. An over-broad set makes this
 * gate noise and it gets bypassed; an under-broad one makes it a lie. Both
 * failure modes are arguments for writing the reason down next to the path
 * rather than keeping the list in someone's head.
 *
 * THE SET ITSELF — `WATCHED`, each entry carrying the reason it is in it, and
 * `MAX_COMMITS` with the measurement that chose it — lives in
 * scripts/lib/browser-reach.mjs, not below, so a second browser gate asks the
 * same question of the same set. This paragraph deliberately does not restate
 * the numbers: a hand-copy of a figure is how figures go stale.
 *
 * ── Fail closed ───────────────────────────────────────────────────────────
 * No stamp is a FAIL, not a pass, as soon as there is something to hold: a
 * recorded baseline and a browser-reachable change since it. An unparseable
 * stamp is a FAIL that says BROKEN rather than stale, because "the format
 * changed" and "the browser is out of date" want different actions from the
 * reader. A gate that can pass having checked nothing is worse than no gate.
 *
 * ── Before the first sweep ────────────────────────────────────────────────
 * scripts/e2e-baseline.json ships UNSEEDED (`maxFailed` and `baselineCommit`
 * both null): the installer has never seen this project's browser run. With no
 * stamp and no baseline there is nothing recorded to be stale against, so the
 * row says how to seed and ends with `SKIP: `, never `ok`. Once seeded, the
 * baseline's commit is a tree a full sweep was measured against, carried in the
 * repository rather than in one worktree's git dir: a worktree with no stamp of
 * its own is then owed a run exactly when something the browser can reach
 * changed since that commit.
 *
 * ── The escape hatch ──────────────────────────────────────────────────────
 * `E2E_FRESHNESS_BYPASS=1` — loud, named, never the default, and it prints
 * exactly which claim it is switching off. There are legitimate reasons to push
 * without a fresh run (a docs branch during a suite outage, a hotfix to
 * something the browser cannot reach, a machine with no browser). One obvious,
 * greppable bypass beats a gate people delete.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { environmentFailure, environmentFailureReport } from './e2e-environment.mjs';
import { changedWatched, dirtyWatched, MAX_COMMITS } from './lib/browser-reach.mjs';
import { gitLine, git as gitRaw, worktreeGitDir } from './lib/git-env.mjs';
import { writeDecision } from './lib/ratchet.mjs';

const git = (...args) => gitLine(args);
const ROOT = git('rev-parse', '--show-toplevel');
// PER-WORKTREE, and that is the point. Verification is a property of a TREE,
// not of a branch name: a stamp in the main checkout's git dir says nothing
// about a branch built in a lane. In a worktree `--absolute-git-dir` is
// `.../.git/worktrees/<lane>`, so a lane's e2e run stamps the lane and only the
// lane. Same place scripts/gates.sh puts its own.
//
// VIA THE SHARED HELPER, because raw `rev-parse --absolute-git-dir` ECHOES A
// LEAKED `GIT_DIR` BACK: with `GIT_DIR=<main>/.git` in the environment, a lane
// answers `<main>/.git`. This line decides where a verification claim is
// recorded, so the leak would move a lane's stamp into the main checkout.
// scripts/lib/git-env.sh does the same for scripts/gates.sh, so the two stamps
// stay in the same git dir.
const GIT_DIR = worktreeGitDir();
if (GIT_DIR === null) {
  console.error('check-e2e-freshness BROKEN — this is not inside a git repository.');
  console.error('The stamp is per-worktree and there is no worktree to stamp, so nothing');
  console.error('was checked. That is not a pass.');
  process.exit(1);
}
const STAMP = join(GIT_DIR, 'e2e-ok');
const BASELINE = join(ROOT, 'scripts/e2e-baseline.json');
const RUNNER = 'bash scripts/e2e-full.sh';
const COMMAND = 'node scripts/check-e2e-freshness.mjs';
const SEED = `${COMMAND} --write --raise-baseline`;
const BYPASS_LINE = '  or:     E2E_FRESHNESS_BYPASS=1 bun run gates   (says out loud that the claim does not hold)';

const fail = (lines) => {
  console.error('');
  for (const line of lines) console.error(line);
  console.error('');
  process.exit(1);
};

// ── stamp format: ONE writer and ONE reader, in this file ──────────────────
// The runner (scripts/e2e-full.sh) does not know this format; it hands over the
// report and shells back into `--stamp-from` below. Two places spelling out the
// same five keys would be one fact with two derivations, inside the gate meant
// to stop exactly that.
const STAMP_KEYS = /** @type {const} */ (['sha', 'passed', 'failed', 'skipped', 'at']);

function readStamp() {
  if (!existsSync(STAMP)) return { missing: true };
  const raw = readFileSync(STAMP, 'utf8');
  /** @type {Record<string, string>} */
  const kv = {};
  for (const line of raw.split('\n')) {
    if (line.trim() === '') continue;
    const m = /^([a-z]+)=(.+)$/.exec(line);
    if (!m) return { broken: `unparseable line: ${JSON.stringify(line)}`, raw };
    kv[m[1]] = m[2];
  }
  for (const k of STAMP_KEYS) {
    if (kv[k] === undefined) return { broken: `missing key '${k}'`, raw };
  }
  if (!/^[0-9a-f]{40}$/.test(kv.sha)) return { broken: `'sha' is not a full SHA: ${kv.sha}`, raw };
  const nums = {};
  for (const k of ['passed', 'failed', 'skipped']) {
    if (!/^\d+$/.test(kv[k])) return { broken: `'${k}' is not a number: ${kv[k]}`, raw };
    nums[k] = Number(kv[k]);
  }
  if (nums.passed === 0) {
    // A zero-test run reads as a pass everywhere else. It is a broken harness,
    // never a result.
    return { broken: `'passed' is 0 — a run that verified nothing is not a run`, raw };
  }
  return { sha: kv.sha, at: kv.at, ...nums };
}

// ── --stamp-from: called by scripts/e2e-full.sh, never by a human ──────────
if (process.argv.includes('--stamp-from')) {
  const argOf = (flag) => {
    const i = process.argv.indexOf(flag);
    if (i === -1 || !process.argv[i + 1]) {
      console.error(`check-e2e-freshness --stamp-from: missing ${flag}`);
      process.exit(2);
    }
    return process.argv[i + 1];
  };
  const reportPath = argOf('--stamp-from');
  const runExit = Number(argOf('--run-exit'));
  const startedAt = argOf('--started-at');
  const startedEpoch = Number(argOf('--started-epoch'));

  const refuse = (why) => {
    console.error(`e2e-full: NO STAMP WRITTEN — ${why}`);
    console.error('The run itself still told you what it found; what is refused is the CLAIM.');
    process.exit(1);
  };

  if (!existsSync(reportPath)) refuse(`Playwright wrote no JSON report at ${reportPath}`);
  let report;
  try {
    report = JSON.parse(readFileSync(reportPath, 'utf8'));
  } catch (err) {
    refuse(`the JSON report did not parse: ${err.message}`);
  }
  const stats = report.stats;
  if (!stats || typeof stats.expected !== 'number' || typeof stats.unexpected !== 'number') {
    refuse('the JSON report carries no usable `stats` block');
  }

  // WHOSE RUN IS THIS? Asked before anything reasons about the counts, because a
  // report from another run is not a weaker measurement, it is somebody else's.
  //
  // Playwright writes this JSON when it FINISHES, so a run that dies before it
  // starts — a lease refusal, a webServer failure, a missing browser, Ctrl-C —
  // leaves the PREVIOUS run's report sitting at the same path. Every other guard
  // below asks whether the report is internally consistent (counts vs exit code)
  // or whether the tree moved; not one asks whether the report describes THIS
  // run. MEASURED in the origin repo: a re-entrant lease refusal exited in under
  // a second and a 16-hour-old report was stamped against the new HEAD, claiming
  // `394 passed, 1 failed` for a sweep that never ran. It cleared the exit-code
  // cross-check by coincidence — the stale report's single failure agreed with
  // the refusal's non-zero exit.
  //
  // The report's OWN `stats.startTime` is the comparison, not the file's mtime:
  // mtime is metadata any copy or checkout rewrites, while `startTime` is the
  // run's own claim about itself, which is the same reason the counts come from
  // `stats` rather than from the reporter's prose.
  const reportStart = Date.parse(stats.startTime ?? '');
  if (!Number.isFinite(reportStart)) {
    refuse(
      'the JSON report carries no parseable `stats.startTime`, so there is no way to tell ' +
        'whether it describes this run or a previous one left at the same path',
    );
  }
  if (!Number.isFinite(startedEpoch)) {
    refuse('--started-epoch was not a number, so the report could not be attributed to this run');
  }
  // No skew allowance. Both clocks are this machine's, read seconds apart, and
  // `startTime` is necessarily AFTER the shell captured `started_epoch` — the
  // shell reads it before launching Playwright. A tolerance here would only buy
  // back the exact case this refuses.
  if (reportStart < startedEpoch * 1000) {
    refuse(
      `the JSON report is from a PREVIOUS run — it started ${stats.startTime}, before this ` +
        `run did (${new Date(startedEpoch * 1000).toISOString()}). Playwright writes its ` +
        'report on finish, so this run produced none: it died before the suite began. ' +
        "The stamp is refused rather than inheriting the old run's counts.",
    );
  }

  // FIRST, BEFORE THE COUNTS MEAN ANYTHING. A run whose dev server died reports
  // counts that are well-formed and entirely false — measured in the origin
  // repo, a run stamped `94 passed, 300 failed` in which 300 of 300 failures
  // were a refused TCP connection. Every check below this line reasons about
  // those counts, so the question "are they a measurement at all" has to be
  // settled above it.
  const env = environmentFailure(report);
  if (env) refuse(environmentFailureReport(env));
  const passed = stats.expected;
  // A flaky test FAILED at least once. Folding it into `failed` rather than
  // dropping it keeps the stamp honest when retries are turned on.
  const failed = stats.unexpected + (stats.flaky ?? 0);
  const skipped = stats.skipped ?? 0;

  // THE CROSS-CHECK, and it is the load-bearing part of this branch. Playwright
  // exits 0 if and only if nothing failed — so a report whose counts disagree
  // with the process's own verdict is a report this script does not understand,
  // and the safe move is to write nothing. It also catches the case that reads
  // as green everywhere: `No tests found` exits 1 with zero failures.
  if (runExit === 0 && failed !== 0) refuse(`playwright exited 0 but the report says ${failed} failed`);
  if (runExit !== 0 && failed === 0) {
    refuse(
      `playwright exited ${runExit} but the report says 0 failed — most likely it found no tests, or was interrupted`,
    );
  }
  if (passed + failed + skipped === 0) refuse('the run contains no tests at all');

  // The stamp names a COMMIT, so a tree that moved or is dirty makes it a lie —
  // the same rule scripts/gates.sh applies to its own stamp, and for a whole
  // sweep of wall clock it is not hypothetical.
  const head = git('rev-parse', 'HEAD');
  if (head !== startedAt) {
    refuse(`HEAD moved during the run (${startedAt.slice(0, 12)} -> ${head.slice(0, 12)})`);
  }
  // NAMED, because "the tree is dirty" after a sweep of wall clock sends the
  // reader hunting: the usual culprit is an untracked directory the run itself
  // wrote (Playwright's test-results/), which `git status` counts as dirty.
  const dirtyLines = String(gitRaw(['status', '--porcelain']))
    .split('\n')
    .filter((l) => l !== '');
  if (dirtyLines.length > 0) {
    const shown = dirtyLines.slice(0, 5).map((l) => l.slice(3));
    const more = dirtyLines.length > shown.length ? ` (and ${dirtyLines.length - shown.length} more)` : '';
    const untracked = dirtyLines.some((l) => l.startsWith('??'))
      ? ' An untracked path counts: commit it, or add it to .gitignore if the run wrote it.'
      : '';
    refuse(`the tree is dirty — the run was not against a commit. Dirty: ${shown.join(', ')}${more}.${untracked}`);
  }

  writeFileSync(
    STAMP,
    `sha=${head}\npassed=${passed}\nfailed=${failed}\nskipped=${skipped}\nat=${new Date().toISOString()}\n`,
  );
  console.log(
    `e2e stamped ${head.slice(0, 12)} — ${passed} passed, ${failed} failed, ${skipped} skipped. ` +
      `Written to ${STAMP}.`,
  );
  process.exit(0);
}

// ── the gate ───────────────────────────────────────────────────────────────
const allow = JSON.parse(readFileSync(BASELINE, 'utf8'));
// UNSEEDED is one exact shape, both fields null, the way the file ships. Any
// other non-number is BROKEN: a `maxFailed` lost to a bad edit must not read
// as "nothing recorded yet", which would quietly switch the regression check off.
const unseeded = allow.maxFailed === null && allow.baselineCommit === null;
if (typeof allow.maxFailed !== 'number' && !unseeded) {
  fail([
    `check-e2e-freshness is BROKEN — ${BASELINE} has no numeric 'maxFailed'.`,
    'Without it there is no regression check, and this gate would be measuring only staleness.',
    '(The unseeded state is `maxFailed` and `baselineCommit` BOTH null, as the file ships.)',
  ]);
}

const stamp = readStamp();

if (process.env.E2E_FRESHNESS_BYPASS) {
  console.log('');
  console.log('  ⚠  E2E FRESHNESS BYPASSED (E2E_FRESHNESS_BYPASS is set).');
  console.log('');
  console.log('  Nothing here checked that a browser has run against this tree.');
  console.log('  This commit, this push and this PR do NOT carry a claim of e2e verification,');
  console.log('  whatever their message says. Say so wherever you claim the work is done.');
  console.log(
    stamp.missing
      ? '  There is no e2e stamp for this worktree at all.'
      : stamp.broken
        ? `  The stamp that exists is BROKEN: ${stamp.broken}`
        : `  Last recorded run: ${stamp.sha.slice(0, 12)} at ${stamp.at} (${stamp.passed}/${stamp.failed}/${stamp.skipped}).`,
  );
  console.log('');
  // LAST LINE, and the prefix is the contract: scripts/gates.sh reads it to
  // render a visible BYPASS row and to record the waiver in its own stamp,
  // which scripts/check-gates.sh then surfaces at push time.
  console.log('BYPASS: E2E_FRESHNESS_BYPASS set — no e2e sweep claim on this tree');
  process.exit(0);
}

const head = git('rev-parse', 'HEAD');
const short = (sha) => sha.slice(0, 12);
const commitExists = (sha) => {
  try {
    git('cat-file', '-e', `${sha}^{commit}`);
    return true;
  } catch {
    return false;
  }
};
const isAncestor = (sha) => {
  try {
    git('merge-base', '--is-ancestor', sha, head);
    return true;
  } catch {
    return false;
  }
};
const show = (list) =>
  list
    .slice(0, 10)
    .map((f) => `    ${f}`)
    .concat(list.length > 10 ? [`    … and ${list.length - 10} more`] : []);

if (stamp.missing && process.argv.includes('--write')) {
  fail([
    'e2e freshness: --write needs a stamp to write FROM, and this worktree has none.',
    `  looked in: ${STAMP}`,
    '',
    `  Run \`${RUNNER}\` on a clean committed tree first; it records the stamp this reads.`,
  ]);
}

if (stamp.missing && unseeded) {
  console.log('e2e freshness: no stamp for this worktree, and scripts/e2e-baseline.json is unseeded.');
  console.log('  No full browser sweep has ever been recorded here, so there is no claim to be');
  console.log('  stale against and nothing to hold. Seed it once, on a clean committed tree:');
  console.log(`    ${RUNNER}`);
  console.log(`    ${SEED}`);
  console.log('  then commit scripts/e2e-baseline.json. From then on a browser-reachable change');
  console.log('  with no fresh stamp is red.');
  console.log(`SKIP: no e2e sweep recorded yet — seed with ${RUNNER}, then ${SEED}`);
  process.exit(0);
}

if (stamp.missing) {
  // SEEDED, NO STAMP: the baseline's commit is the recorded sweep. Owed exactly
  // when something the browser can reach changed since it.
  const base = String(allow.baselineCommit);
  if (!commitExists(base) || !isAncestor(base)) {
    fail([
      'e2e freshness: NO STAMP for this worktree, and the baseline commit is not behind HEAD.',
      `  looked in: ${STAMP}`,
      `  baseline:  ${base}  (${commitExists(base) ? 'not an ancestor of HEAD' : 'not in this repository'})`,
      '',
      'No browser run recorded anywhere covers this tree, so this branch cannot claim e2e',
      'verification. A missing measurement is not a passing one.',
      '',
      `  fix:    ${RUNNER}          (takes the e2e lease; see its header for cost)`,
      BYPASS_LINE,
    ]);
  }
  const { changed, touched } = changedWatched(base, head);
  const dirty = dirtyWatched();
  const distance = Number(git('rev-list', '--count', `${base}..${head}`));
  if (touched.length > 0 || dirty.length > 0) {
    fail([
      'e2e freshness: NO STAMP for this worktree, and the browser can reach what changed',
      `since the baseline's sweep at ${base} (${distance} commit${distance === 1 ? '' : 's'} back).`,
      `  looked in: ${STAMP}`,
      '',
      ...(touched.length > 0
        ? [`  changed since ${base} (${touched.length} of ${changed.length} changed files):`, ...show(touched)]
        : []),
      ...(dirty.length > 0 ? ['  uncommitted in the working tree:', ...show(dirty)] : []),
      '',
      '  Why these paths: see WATCHED in scripts/lib/browser-reach.mjs.',
      '',
      `  fix:    ${RUNNER}          (takes the e2e lease; see its header for cost)`,
      BYPASS_LINE,
    ]);
  }
  if (distance > MAX_COMMITS) {
    fail([
      "e2e freshness: NO STAMP for this worktree, and the baseline's sweep is too old to trust.",
      `  baseline: ${base}  — ${distance} commits back, and the limit is ${MAX_COMMITS}`,
      '',
      `  fix:    ${RUNNER}          (takes the e2e lease; see its header for cost)`,
    ]);
  }
  console.log(
    `e2e freshness OK: no stamp in this worktree, but nothing the browser can reach changed ` +
      `since ${base} (${distance} commit${distance === 1 ? '' : 's'} back), where the recorded ` +
      `sweep had ${allow.maxFailed} failing. That run still covers this tree.`,
  );
  console.log(`NOTICE: no e2e stamp in this worktree; covered by the baseline's sweep at ${base}`);
  process.exit(0);
}

if (stamp.broken) {
  fail([
    'e2e freshness: the stamp is BROKEN, not stale.',
    `  ${stamp.broken}`,
    `  file: ${STAMP}`,
    '',
    'This is a FORMAT problem, not an out-of-date run: something wrote a stamp this',
    'gate cannot read, so it cannot tell you anything about the browser. Deleting the',
    `file and re-running \`${RUNNER}\` is the fix; if the format changed deliberately,`,
    'change it in scripts/check-e2e-freshness.mjs, which is its only writer and reader.',
  ]);
}

// The stamped commit has to still exist here — a rebase, an amend, or a stamp
// carried in from another repo leaves a sha nothing can diff against.
if (!commitExists(stamp.sha)) {
  fail([
    'e2e freshness: the stamped commit is not in this repository.',
    `  stamped: ${short(stamp.sha)}`,
    `  HEAD:    ${short(head)}`,
    '',
    'Most likely a rebase or amend rewrote it. Nothing can be diffed against a commit',
    `that does not exist, so the recorded run covers nothing here. Re-run \`${RUNNER}\`.`,
  ]);
}

if (stamp.sha !== head && !isAncestor(stamp.sha)) {
  fail([
    'e2e freshness: the stamp is from a different line of history.',
    `  stamped: ${short(stamp.sha)}  (not an ancestor of HEAD)`,
    `  HEAD:    ${short(head)}`,
    '',
    'The run happened, but not on anything this tree contains — a rebase, a reset, or',
    'a branch switch. "Nothing relevant changed since" has no meaning across that gap,',
    `so the age rule below is not even applied. Re-run \`${RUNNER}\`.`,
  ]);
}

const { changed, touched } = changedWatched(stamp.sha, head);
const distance = stamp.sha === head ? 0 : Number(git('rev-list', '--count', `${stamp.sha}..${head}`));

// A dirty tree is the same staleness one step earlier: edit src/, do not
// commit, run gates, and a commit-only check would call the stamp fresh for
// content the browser has never seen. `dirtyWatched` carries the reason it uses
// two plumbing commands rather than `status --porcelain`.
const dirty = dirtyWatched();

if (touched.length > 0 || dirty.length > 0) {
  fail([
    'e2e freshness: STALE — the browser has not seen this tree.',
    `  stamped: ${short(stamp.sha)} at ${stamp.at}  (${stamp.passed} passed, ${stamp.failed} failed, ${stamp.skipped} skipped)`,
    `  HEAD:    ${short(head)}  — ${distance} commit${distance === 1 ? '' : 's'} later`,
    '',
    ...(touched.length > 0
      ? [
          `  changed since the stamp, and the browser can reach it (${touched.length} of ${changed.length} changed files):`,
          ...show(touched),
        ]
      : []),
    ...(dirty.length > 0
      ? [
          ...(touched.length > 0 ? [''] : []),
          '  uncommitted in the working tree, and the browser can reach it:',
          ...show(dirty),
        ]
      : []),
    '',
    '  Why these paths: see WATCHED in scripts/lib/browser-reach.mjs — each entry',
    '  carries the reason a change to it can change what the browser does. A commit',
    '  touching nothing in that set leaves the stamp valid.',
    '',
    `  fix:    ${RUNNER}          (takes the e2e lease; see its header for cost)`,
    BYPASS_LINE,
  ]);
}

if (distance > MAX_COMMITS) {
  fail([
    'e2e freshness: STALE — the stamp is too old to trust, regardless of what changed.',
    `  stamped: ${short(stamp.sha)} at ${stamp.at}`,
    `  HEAD:    ${short(head)}  — ${distance} commits later, and the limit is ${MAX_COMMITS}`,
    '',
    `  Nothing in WATCHED changed across those ${distance} commits, so the path rule alone`,
    '  would still call this fresh. This is the backstop against exactly that: a long',
    '  series of individually-safe commits drifting forever. MAX_COMMITS in',
    '  scripts/lib/browser-reach.mjs says how it was chosen.',
    '',
    `  fix:    ${RUNNER}          (takes the e2e lease; see its header for cost)`,
  ]);
}

// ── the regression ratchet ─────────────────────────────────────────────────
// One pass: every unmet precondition together, and the stamp with the verdict.
// Unseeded, `previous` is empty, so the first write reads as an ADD and needs
// `--raise-baseline`, the same seeding rule as every other ratchet here.
const decision = writeDecision({
  argv: process.argv,
  previous: unseeded ? {} : { failed: allow.maxFailed },
  current: { failed: stamp.failed },
  allowlistPath: 'scripts/e2e-baseline.json',
  unit: 'failing e2e tests',
  command: COMMAND,
});
if (decision.write) {
  writeFileSync(
    BASELINE,
    `${JSON.stringify({ ...allow, maxFailed: stamp.failed, baselineCommit: decision.stamp }, null, '\t')}\n`,
  );
  console.log(
    `wrote scripts/e2e-baseline.json: maxFailed ${allow.maxFailed} -> ${stamp.failed}. ` +
      'Update its `why` to say which tests are still red.',
  );
  process.exit(0);
}

if (unseeded) {
  console.log(
    `e2e freshness OK: ${stamp.passed} passed, ${stamp.failed} failed, ${stamp.skipped} skipped ` +
      `at ${short(stamp.sha)} (${stamp.at}), ${distance} commit${distance === 1 ? '' : 's'} back, ` +
      'nothing the browser can reach changed since. No baseline is recorded, so no failure ' +
      `count is held: seed it with \`${SEED}\` and commit the file.`,
  );
  console.log(`NOTICE: scripts/e2e-baseline.json is unseeded; the regression ratchet holds nothing until ${SEED}`);
  process.exit(0);
}

if (stamp.failed > allow.maxFailed) {
  fail([
    'e2e freshness: REGRESSION — the recorded run has more failures than the baseline.',
    `  baseline: ${allow.maxFailed} failing, recorded at ${allow.baselineCommit}`,
    `  stamped:  ${stamp.failed} failing at ${short(stamp.sha)} (${stamp.passed} passed, ${stamp.skipped} skipped)`,
    '',
    '  The stamp is FRESH — this is not staleness. The suite ran against this tree and',
    `  ${stamp.failed - allow.maxFailed} more test${stamp.failed - allow.maxFailed === 1 ? '' : 's'} failed than the recorded state allows.`,
    '',
    '  Fix the test, or, if the new red is understood and deliberate, raise the baseline',
    '  explicitly — a separate, signed act, never a side effect:',
    `    ${SEED}   (then write the reason into 'why')`,
  ]);
}

if (stamp.failed < allow.maxFailed) {
  // NOT a failure — see scripts/e2e-baseline.json's `_` for why this one
  // direction diverges from the other ratchets: e2e counts are not a
  // deterministic function of the tree, and demanding equality would flip the
  // gate red every time a flaky red happened to pass.
  console.log(
    `e2e freshness: RATCHET SLACK — ${stamp.failed} failing, baseline allows ${allow.maxFailed}. ` +
      `Tests went green; run \`${COMMAND} --write\` so the baseline keeps ` +
      'describing the suite instead of drifting from it. (Not a failure: e2e counts flake, ' +
      'deterministic counts do not.)',
  );
}

console.log(
  `e2e freshness OK: ${stamp.passed} passed, ${stamp.failed} failed, ${stamp.skipped} skipped ` +
    `at ${short(stamp.sha)} (${stamp.at}), ${distance} commit${distance === 1 ? '' : 's'} back, ` +
    `nothing the browser can reach changed since. Baseline allows ${allow.maxFailed} failing.`,
);
