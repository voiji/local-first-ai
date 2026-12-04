#!/usr/bin/env node
/**
 * MUTATION SCORE — the `mutation-score` row in scripts/gates.sh.
 *
 * WHY THIS EXISTS. A test that passes says the code did not break the test. It
 * does not say the test can fail. Stryker answers the second question: it
 * writes one small bug (a MUTANT) into a source file, runs the suite, and a
 * mutant that no test notices SURVIVES. A surviving mutant is a line of
 * behaviour that nothing in the suite holds.
 *
 * A full run takes minutes, so it is not a gate row. `bun run mutation` is the
 * run. This file is the link between that run and the gate set: the surviving
 * counts are recorded per file in scripts/mutation-baseline.json, beside the
 * commit they were measured at, and this gate refuses a tree where that record
 * no longer describes the mutated source.
 *
 * WHAT IT DOES NOT DO, said precisely. It runs no mutant and no test. A green
 * row says: the mutated source files and stryker.config.json are byte-for-byte
 * what they were at the baseline commit, and a stamped report, if one is on
 * this machine, shows no file above its recorded count. It does NOT watch
 * `tests/`. A test that is weakened or deleted lets more mutants survive, and
 * this gate stays green until the next `bun run mutation`. Watching `tests/`
 * would make the row stale on nearly every commit, and a gate that is stale
 * every day gets bypassed.
 *
 * ── The scope is read, not restated ────────────────────────────────────────
 * The mutated file set is `mutate` in stryker.config.json, and the report path
 * is `jsonReporter.fileName` there. Both are read from that file. A second
 * list here could disagree with the one Stryker runs.
 *
 * ── The modes ────────────────────────────────────────────────────────
 *   (no flag)   the gate. STALE if a mutated file or the config changed since
 *               the baseline commit. RATCHET BROKEN if a stamped report at HEAD
 *               shows a file above its recorded count.
 *   --stamp     written by scripts/mutation.sh only. Names the commit and the
 *               sha256 of the report.
 *   --write     record the stamped report into the baseline. Down-only: a rise
 *               needs `--write --raise-baseline` and a reason in the file. The
 *               rule is in scripts/lib/ratchet.mjs.
 *
 * ── Before the first run ───────────────────────────────────────────────────
 * The baseline ships UNSEEDED (`baselineCommit` null, `perFile` empty). Nothing
 * is recorded, so nothing can be stale: the row ends with `SKIP: `, never `ok`.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitLine } from './lib/git-env.mjs';
import { writeDecision } from './lib/ratchet.mjs';
import { ROOT } from './lib/repo-root.mjs';

const BASELINE = 'scripts/mutation-baseline.json';
const CONFIG = 'stryker.config.json';
const STAMP = 'reports/mutation/stamp.json';
const COMMAND = 'node scripts/check-mutation.mjs';
/** A mutant in one of these states was not caught by any test. */
const NOT_CAUGHT = new Set(['Survived', 'NoCoverage']);

/** A mutant in one of these states ran against the tests (or had none to run against). */
const TESTED = new Set(['Killed', 'Timeout', 'Survived', 'NoCoverage']);

const die = (...lines) => {
  for (const l of lines) console.error(l);
  process.exit(1);
};

const readJson = (rel, what) => {
  try {
    return JSON.parse(readFileSync(join(ROOT, rel), 'utf8'));
  } catch (err) {
    return die(
      `check-mutation is BROKEN — ${rel} (${what}) will not parse as JSON.`,
      `  ${err instanceof Error ? err.message : String(err)}`,
    );
  }
};

const baseline = readJson(BASELINE, 'the baseline');
if (!baseline.perFile || typeof baseline.perFile !== 'object') {
  die(`check-mutation is BROKEN — ${BASELINE} has no \`perFile\` object.`);
}
const config = readJson(CONFIG, 'the Stryker configuration');
const mutate = config.mutate;
const reportPath = config.jsonReporter?.fileName;
if (!Array.isArray(mutate) || mutate.length === 0 || typeof reportPath !== 'string') {
  die(
    `check-mutation is BROKEN — ${CONFIG} must carry a non-empty \`mutate\` array and`,
    '`jsonReporter.fileName`. Without them this gate does not know what was measured.',
  );
}
if (mutate.some((g) => typeof g !== 'string' || g.startsWith('!') || g.includes(':'))) {
  die(
    `check-mutation is BROKEN — an entry of \`mutate\` in ${CONFIG} is a negation or a line range.`,
    'This gate turns each entry into one git pathspec, and it cannot do that for those forms.',
    'List the files or globs to mutate, without `!` and without `:line` ranges.',
  );
}
const pathspecs = [CONFIG, ...mutate.map((g) => `:(glob)${g}`)];

const reportHash = () =>
  createHash('sha256')
    .update(readFileSync(join(ROOT, reportPath)))
    .digest('hex');

// ── --stamp <commit> ─────────────────────────────────────────────────────────
// Called by scripts/mutation.sh alone, after a full run on a clean tree. The
// stamp names the commit AND the bytes of the report, so a report that another
// run overwrote is no longer the stamped one.
const stampAt = process.argv.indexOf('--stamp');
if (stampAt !== -1) {
  const commit = process.argv[stampAt + 1];
  if (!commit || !existsSync(join(ROOT, reportPath))) {
    die(`check-mutation: --stamp needs a commit and a report at ${reportPath}. No stamp was written.`);
  }
  writeFileSync(join(ROOT, STAMP), `${JSON.stringify({ commit, sha256: reportHash() })}\n`);
  console.log(`mutation: stamped the report at ${commit}.`);
  process.exit(0);
}

/**
 * The stamped report, or the reason there is none to use.
 *
 * @returns {{ counts: Map<string, number>, mutants: number } | { why: string }}
 */
function stampedReport() {
  if (!existsSync(join(ROOT, STAMP))) {
    return { why: `no stamp at ${STAMP}. Only a full \`bun run mutation\` on a clean tree writes one.` };
  }
  const head = gitLine(['rev-parse', '--short', 'HEAD']);
  const stamp = readJson(STAMP, 'the run stamp');
  if (stamp.commit !== head) {
    return { why: `the stamp names ${stamp.commit} and HEAD is ${head}. Run \`bun run mutation\` again.` };
  }
  if (!existsSync(join(ROOT, reportPath))) {
    return { why: `the stamp is at HEAD and the report ${reportPath} is missing.` };
  }
  if (stamp.sha256 !== reportHash()) {
    return {
      why: `${reportPath} is not the report that was stamped (another Stryker run wrote over it). Run \`bun run mutation\` again.`,
    };
  }
  const report = readJson(reportPath, 'the Stryker report');
  const counts = new Map();
  let mutants = 0;
  for (const [file, data] of Object.entries(report.files ?? {})) {
    const list = Array.isArray(data.mutants) ? data.mutants : [];
    // Ignored and CompileError mutants ran no test, so they are in neither number.
    mutants += list.filter((m) => TESTED.has(m.status)).length;
    counts.set(file, list.filter((m) => NOT_CAUGHT.has(m.status)).length);
  }
  if (mutants === 0) {
    die(
      `check-mutation is BROKEN — ${reportPath} holds ZERO mutants.`,
      'A report with nothing in it is not a report of nothing surviving.',
    );
  }
  return { counts, mutants };
}

const measured = stampedReport();
const sum = (values) => [...values].reduce((a, b) => a + b, 0);

// ── --write ──────────────────────────────────────────────────────────────────
if (process.argv.includes('--write') || process.argv.includes('--raise-baseline')) {
  const decision = writeDecision({
    argv: process.argv,
    previous: baseline.perFile,
    current: 'counts' in measured ? measured.counts : new Map(),
    allowlistPath: BASELINE,
    command: COMMAND,
    unit: 'surviving mutants',
    extra: [
      'why' in measured
        ? {
            phase: 'measure',
            lines: ['REFUSED — there is no measurement to record:', `  ${measured.why}`],
          }
        : null,
    ],
  });
  if (decision.write && 'counts' in measured) {
    const perFile = {};
    for (const [file, n] of [...measured.counts].sort()) perFile[file] = n;
    const record = {
      _: baseline._,
      baselineTotal: sum(measured.counts.values()),
      mutants: measured.mutants,
      baselineCommit: decision.stamp,
      perFile,
    };
    // `why` is a human's reason for a raise. It is carried forward, never written here.
    if (baseline.why !== undefined) record.why = baseline.why;
    writeFileSync(join(ROOT, BASELINE), `${JSON.stringify(record, null, 2)}\n`);
    console.log(
      `wrote ${BASELINE}: ${record.baselineTotal} surviving of ${record.mutants} mutants ` +
        `across ${measured.counts.size} files at ${decision.stamp}.`,
    );
  }
  process.exit(0);
}

// ── The gate ─────────────────────────────────────────────────────────────────
const failures = [];

if ('counts' in measured) {
  const total = sum(measured.counts.values());
  const score = (100 * (measured.mutants - total)) / measured.mutants;
  console.log(
    `mutation: the report at HEAD has ${total} surviving of ${measured.mutants} mutants ` +
      `(score ${score.toFixed(2)}%) across ${measured.counts.size} files.`,
  );
  for (const [file, n] of [...measured.counts].sort()) {
    const allowed = baseline.perFile[file];
    if (allowed === undefined) {
      failures.push(
        `NEW FILE  ${file}  (${n} surviving)`,
        `  The report has a file that ${BASELINE} does not name. Record it with`,
        `  \`${COMMAND} --write --raise-baseline\` on a clean tree, with the reason in \`why\`.`,
      );
    } else if (n > allowed) {
      failures.push(
        `RATCHET BROKEN  ${file}  ${allowed} allowed, ${n} surviving`,
        `  Open ${reportPath.replace(/\.json$/, '.html')} and read the new survivors. Write a test`,
        '  that fails on each one. The number may go down. It may not go up.',
      );
    } else if (n < allowed) {
      failures.push(
        `RATCHET SLACK  ${file}  ${allowed} allowed, ${n} surviving`,
        `  Fewer mutants survive. Run \`${COMMAND} --write\` on the clean tree to record it.`,
      );
    }
  }
  for (const file of Object.keys(baseline.perFile)) {
    if (measured.counts.has(file)) continue;
    failures.push(
      `GONE  ${file}  (${baseline.perFile[file]} allowed, not in the report)`,
      `  The file left the scope. Run \`${COMMAND} --write\` on a clean tree.`,
    );
  }
} else {
  console.log(`mutation: no report to compare (${measured.why})`);
}

if (baseline.baselineCommit === null) {
  if (failures.length > 0) {
    // An unseeded baseline and a stamped report: every file reads as NEW. That is
    // the seeding step, not a regression, so it is said once and plainly.
    console.log(`mutation: ${BASELINE} is unseeded. Seed it with \`${COMMAND} --write --raise-baseline\`.`);
  }
  console.log('SKIP: the mutation baseline is unseeded — nothing was held');
  process.exit(0);
}

try {
  gitLine(['cat-file', '-e', `${baseline.baselineCommit}^{commit}`], { stdio: ['ignore', 'pipe', 'ignore'] });
} catch {
  die(
    `check-mutation is BROKEN — ${BASELINE} names commit ${baseline.baselineCommit}, and this repository has no such commit.`,
    `Run \`bun run mutation\` on a clean tree, then \`${COMMAND} --write\`.`,
  );
}
const changed = gitLine(['diff', '--name-only', baseline.baselineCommit, '--', ...pathspecs]);
const untracked = gitLine(['ls-files', '--others', '--exclude-standard', '--', ...pathspecs]);
const stale = [...changed.split('\n'), ...untracked.split('\n')].filter(Boolean);
if (stale.length > 0) {
  failures.push(
    `STALE  ${stale.length} file(s) in the mutation scope changed since ${baseline.baselineCommit}:`,
    ...stale.map((f) => `  ${f}`),
    '  The recorded counts describe a tree that is gone. Commit the change, run',
    `  \`bun run mutation\`, then \`${COMMAND} --write\`, and commit the baseline.`,
  );
}

console.log(
  `mutation: baseline ${baseline.baselineTotal} surviving of ${baseline.mutants} mutants ` +
    `at ${baseline.baselineCommit}.`,
);

if (failures.length > 0) {
  console.error('');
  for (const line of failures) console.error(line);
  console.error('');
  console.error("check-mutation FAILED. See this file's own header for what it holds and what it does not.");
  process.exit(1);
}
