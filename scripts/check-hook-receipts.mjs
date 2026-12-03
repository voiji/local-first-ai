/**
 * HOOK-RECEIPTS GATE — the `hook-receipts` row in `scripts/gates.sh`.
 *
 * WHY THIS EXISTS. In the origin repo a commit was made with
 * `git -c core.hooksPath=/dev/null commit`, on the judgement that hooks were
 * irrelevant to a file no linter reads. They were not: that commit carried a
 * path reference that resolved to nothing, the pre-commit check that would have
 * caught it never ran, and `main` went red on the next full gate run. No rule
 * would have stopped it — every hook stage can be switched off from the command
 * line by whoever types the command — and afterwards nothing in the repo could
 * tell a commit whose hooks ran from one whose hooks did not.
 *
 * `scripts/hook-receipt.sh` writes that fact into the commit. This refuses a
 * branch carrying a commit that does not have it.
 *
 * ── WHAT THE RECEIPT ATTESTS ───────────────────────────────────────────────
 *
 * Exactly one thing: `commit-msg` ran. Git runs the commit-stage hooks in a
 * fixed order — `pre-commit` (or, for a commit made by merging,
 * `pre-merge-commit`), then `prepare-commit-msg`, then `commit-msg` — and
 * aborts the commit if an earlier one exits non-zero. So a commit carrying the
 * trailer is a commit whose commit-stage hook ran and exited 0. That implication
 * is git's own ordering, and it is the entire mechanism.
 *
 * It does NOT attest which lefthook commands ran inside that stage. See the
 * header of `scripts/hook-receipt.sh` for why a job list cannot be written
 * honestly by a sibling job, and the ceilings section below for what that costs.
 *
 * ── STORAGE: A TRAILER, AND WHAT IT CANNOT SURVIVE ─────────────────────────
 *
 * The receipt is the `Hook-Receipt:` trailer in the commit message, so it is
 * part of the commit OBJECT. It travels on push, it is present in a fresh clone
 * that fetched nothing extra, and it cannot be bolted on afterwards without
 * rewriting the commit — which is the property `git notes` lacks (notes do not
 * transfer on push by default and are dropped without a trace) and which a file
 * the hook maintains cannot have at all, being one file for all of history.
 *
 * What it cannot survive is a history rewrite. `git rebase` and `git cherry-pick`
 * copy a commit message verbatim and run no commit-stage hook, so a replayed
 * commit arrives carrying a receipt it did not earn — measured in an isolated
 * repo, with real divergence: the new sha carried the old trailer.
 * `git commit --amend` is the inverse and worse: it DOES re-run the stage, so
 * amending an originally bypassed commit mints a receipt for it. That is why
 * `--amend` is NEVER the fix for a commit this gate names, and why nothing
 * printed below suggests it.
 *
 * ── THE CUTOFF, AND WHY THE WALK IS `--ancestry-path` ──────────────────────
 *
 * The cutoff is the commit that installed the `commit-msg` stage: every commit
 * that descends from it must carry a receipt, and it and everything before it
 * is not asked. A SHA, not a date: a date has to be compared against a commit
 * timestamp, which is attacker- and rebase-controlled, and which drifts against
 * the thing actually being asked about (did this commit's tree have the hook).
 *
 * It comes from one of two places, and every run prints which. CUTOFF below,
 * when it holds a full sha, is used as written — a constant in this file, so
 * that moving it is a reviewed diff. When it is empty the cutoff is DERIVED:
 * the oldest commit in HEAD's history that added `scripts/hook-receipt.sh`.
 * That is the same fact read from history instead of written down, and it is
 * the default because the sha of the commit that lands an install does not
 * exist yet when the install is written. It is the weaker of the two: it is
 * recomputed from whatever history this clone has, and where two branches each
 * added the file it picks one, so commits descending only from the other are
 * not walked. Pin the sha it prints into CUTOFF to stop depending on it.
 * In a SHALLOW clone it is not derived at all: the boundary commit looks like it
 * added every file, so the derivation would name the clone's own HEAD and the run
 * would say `ok` having walked nothing. That run ends with a `SKIP:` line instead.
 *
 * The walk is `git log --ancestry-path CUTOFF..HEAD` — commits that are
 * DESCENDANTS of the cutoff and ancestors of HEAD. Plain `CUTOFF..HEAD` would
 * also list commits made on branches that forked BEFORE the cutoff and were
 * merged in afterwards; those were made in worktrees whose checked-out
 * lefthook.yml had no `commit-msg` stage, so they could not have receipts, and
 * refusing them would red every branch in the repo on the day this landed.
 * `--ancestry-path` excludes them structurally, with no exemption code to get
 * wrong. Measured in an isolated repo: the plain walk listed the pre-cutoff
 * branch's commit, the ancestry-path walk did not, and the merge commit that
 * brought it in was listed and receipted by both.
 *
 * NO CUTOFF AT ALL IS NOT A PASS AND NOT A RED. With CUTOFF empty and the hook
 * script in no commit yet (an install not committed), nothing can say which
 * commits predate the hook: refusing all of history would red a repository for
 * commits that could never have had a receipt, and printing `ok` would be a
 * green about nothing. That run prints a `SKIP:` line saying no commit was
 * measured.
 *
 * ── DECLARED EXCEPTIONS, AND THE ONE RULE THAT MAKES THEM SAFE ─────────────
 *
 * `scripts/hook-receipt-exceptions.json` names commits that carry no receipt
 * and will not be rewritten. An allowlist on a no-bypass gate could excuse
 * every future bypass, so one rule prevents that, and it is the whole design:
 *
 *   AN ENTRY IS HONOURED ONLY FOR A COMMIT THAT IS ALREADY AN ANCESTOR OF
 *   THE PUBLISHED REF (PUBLISHED_REF below).
 *
 * SAID PRECISELY, because the loose version of this sentence is a defect: what
 * is checked is ancestry of the remote-tracking ref AS THIS CLONE LAST FETCHED
 * IT. That is a LOCAL ref. It is stale until the next fetch, and
 * `git update-ref` moves it with no network and no push. So the rule is NOT "a
 * bypass cannot be pre-approved" — locally it can, by separately forging a ref
 * nobody reads. What closes it is that a CI run fetches the ref fresh from the
 * remote, so a locally-forged publication reds there by name, in this gate, on
 * the push. The property the rule really buys is therefore: AN ENTRY THAT
 * SURVIVES CI NAMES A COMMIT THAT IS GENUINELY ON THE PUSHED BRANCH.
 *
 * With that said, the consequence holds: the list can only durably excuse
 * history that is expensive to rewrite — never a fresh local `--no-verify`, for
 * which the honest fix (re-make the commit with hooks running) is still
 * available, and which this gate therefore keeps refusing by name. The
 * publication check is `scripts/lib/git-reachable.mjs`'s `isAncestor`, so its
 * tri-state is honoured: if the published ref is absent, or the question cannot
 * be answered here (a shallow clone), the entry is NOT honoured. Unknowable is
 * not the same as yes.
 *
 * Every honoured exception is PRINTED, with its reason, on every run. An
 * exception that passes silently is indistinguishable from a receipt. An entry
 * that excused nothing in this walk prints nothing, because "honoured" there
 * would be a claim about no commit: a branch forked before the declared commit
 * landed has no row for it at all.
 *
 * The list is ratcheted: `maxEntries` must equal the number of entries, so
 * growth and slack are both refused and an addition is two deliberate edits in
 * one reviewable diff. There is no `--write` path, deliberately — see that
 * file's `_` for why.
 *
 * WHAT THE EXCEPTION LIST DOES NOT PREVENT, in the same spirit as the ceilings
 * below:
 *
 *   - Someone can push with `--no-verify` and then add an entry. The rule does
 *     not make that impossible, it makes it a committed, counted, printed act.
 *   - Someone can move the remote-tracking ref by hand and have an entry
 *     honoured locally for a commit that was never pushed (above). CI's fresh
 *     fetch is what catches it, which means a LOCAL green here is weaker
 *     evidence than a CI green — the only place in this gate where that is
 *     true, and it is stated rather than left to be discovered.
 *
 * ── WHAT THIS CANNOT SEE ───────────────────────────────────────────────────
 *
 * In one sentence: the receipt is written by a hook, so anyone who can switch
 * the hook off can also write the trailer by hand — this makes a bypass VISIBLE
 * to whoever looks, it does not make one impossible.
 *
 * Specifically, and each of these is a real hole rather than a theoretical one:
 *
 *   - `LEFTHOOK_EXCLUDE=<command> git commit` switches one pre-commit command
 *     off and leaves the receipt job running. The commit gets a truthful
 *     receipt that is silent about the missing command. This gate cannot
 *     distinguish that commit from a clean one.
 *   - A `Hook-Receipt: lefthook` line typed into a commit message by hand is
 *     indistinguishable from one the hook wrote. Nothing signs it, and nothing
 *     could without a key the committer does not hold.
 *   - A rebased or cherry-picked commit inherits its receipt (above).
 *   - Commits on branches that forked before the cutoff are never checked, by
 *     design (above). That set is fixed and shrinks to nothing as those
 *     branches land or die; it does not grow.
 *   - `git commit --no-verify` is git's own documented bypass and produces an
 *     unreceipted commit, which is exactly what this refuses. That is the case
 *     it DOES catch, and it is here so the list is not read as covering
 *     everything.
 *
 * ── CI ─────────────────────────────────────────────────────────────────────
 *
 * This gate needs history. A depth-1 checkout has no cutoff to walk from, so
 * there it measures nothing and says so: the skip is printed as the last line
 * of output, a leading `SKIP: `, so that a runner which reads a gate's last
 * line can show a run that measured nothing as a skip and not as a pass. A CI
 * checkout that fetches full history (`fetch-depth: 0` for `actions/checkout`)
 * runs the gate for real, and the origin repo's CI did go red here, naming a
 * bypassed commit on its main branch.
 *
 * The exception list's publication check needs the published ref to resolve.
 * A full-history `actions/checkout` fetches every branch as a remote-tracking
 * ref, which creates it. If a runner ever lacks the ref, every entry goes
 * unhonoured and CI reds by name rather than passing silently: fail-closed,
 * which is the only direction a bypass check may fail.
 *
 * One path this DOES cover that nothing else does: a host's "Merge pull
 * request" button builds its merge commit server-side, where no local hook
 * runs. Such a commit has no receipt, so the next local gate run on that
 * branch refuses it by name.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoRoot, git as runGit } from './lib/git-env.mjs';
import { isAncestor } from './lib/git-reachable.mjs';
import { selfCheck } from './lib/hook-receipts-selfcheck.mjs';

/**
 * The commit receipts are owed FROM — see the header. Empty means "derive it
 * from history, and say so"; a full sha pins it. Edit it here, in a reviewed
 * diff. There is no environment override: a wrong cutoff exempts everything
 * before it, so an override would be a bypass that leaves no trace outside one
 * shell.
 */
const CUTOFF = '';

/** The hook script whose first commit is the derived cutoff. */
const RECEIPT_HOOK = 'scripts/hook-receipt.sh';

/**
 * The ref an exception entry must be reachable from. Filled in by the
 * installer, and likewise a CONSTANT with no environment override: an override
 * here would be the bypass itself — pointing it at HEAD would honour every
 * listed local commit, with no trace outside one shell's environment.
 *
 * This is a local remote-tracking ref and is forgeable by hand — see the
 * header. A constant does not change that; it changes who can do it silently,
 * since a moved ref is at least a thing CI's own fetch disagrees with, and an
 * environment variable is not.
 */
const PUBLISHED_REF = 'origin/main';

/** Where the declared exceptions live, relative to the repository root. */
const EXCEPTIONS_FILE = 'scripts/hook-receipt-exceptions.json';

const SHA40 = /^[0-9a-f]{40}$/;

const git = (args) => runGit(args, { encoding: 'utf8', maxBuffer: 1024 * 1024 * 64 }).trimEnd();

/**
 * Parse and VALIDATE the exception list. Pure: text in, verdict out.
 *
 * Returns no entries at all whenever anything is wrong, rather than the subset
 * that parsed. A half-honoured list is the worst outcome available: the gate
 * would excuse some commits while reporting the file as broken, and the broken
 * half is exactly where the mistake is.
 *
 * @param {string} text  the file's contents, or `''` for "no such file"
 * @param {string} path  for the messages
 * @returns {{ entries: {sha: string, subject: string, reason: string}[], maxEntries: number|null, offenders: string[] }}
 */
export function parseExceptions(text, path) {
  const no = (offenders) => ({ entries: [], maxEntries: null, offenders });

  if (text.trim() === '') return { entries: [], maxEntries: 0, offenders: [] };

  let doc;
  try {
    doc = JSON.parse(text);
  } catch (e) {
    return no([`${path}: NOT VALID JSON — ${e instanceof Error ? e.message : String(e)}`]);
  }
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc))
    return no([`${path}: must be a JSON OBJECT with \`maxEntries\` and \`entries\``]);

  const offenders = [];
  const { maxEntries, entries } = doc;

  if (!Number.isInteger(maxEntries) || maxEntries < 0)
    offenders.push(`${path}: \`maxEntries\` must be a non-negative INTEGER, got ${JSON.stringify(maxEntries)}`);
  if (!Array.isArray(entries)) offenders.push(`${path}: \`entries\` must be an ARRAY`);
  if (offenders.length > 0) return no(offenders);

  const seen = new Set();
  for (const [i, entry] of entries.entries()) {
    const at = `${path} entries[${i}]`;
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      offenders.push(`${at}: must be an object with \`sha\`, \`subject\` and \`reason\``);
      continue;
    }
    const { sha, subject, reason } = entry;
    if (typeof sha !== 'string' || !SHA40.test(sha))
      offenders.push(
        `${at}: \`sha\` must be a FULL 40-character lower-case hex sha — ` +
          `no prefixes, no wildcards, no refs (a prefix is a wildcard). Got ${JSON.stringify(sha)}`,
      );
    else if (seen.has(sha)) offenders.push(`${at}: DUPLICATE sha ${sha.slice(0, 8)}`);
    else seen.add(sha);

    if (typeof subject !== 'string' || subject.trim() === '')
      offenders.push(`${at}: \`SUBJECT\` must be the commit's own subject line, for recognition`);
    if (typeof reason !== 'string' || reason.trim() === '')
      offenders.push(
        `${at}: \`REASON\` must be written and non-empty. An exception with no reason ` +
          'is an allowlist entry: nothing a reviewer can weigh.',
      );
  }
  if (offenders.length > 0) return no(offenders);

  // THE RATCHET, both directions. See the file's own `_` for why slack is
  // refused and not merely reported: unused headroom is a pre-approved bypass.
  if (entries.length > maxEntries)
    return no([
      `${path}: the list GREW — ${entries.length} entries against \`maxEntries\`: ${maxEntries}.`,
      '  This ratchet is down-only. If the addition is genuinely published history that',
      `  will not be rewritten, raise \`maxEntries\` to ${entries.length} in the SAME commit;`,
      '  the diff is the review, and there is deliberately no --write that could do it for you.',
    ]);
  if (entries.length < maxEntries)
    return no([
      `${path}: SLACK — ${entries.length} entries against \`maxEntries\`: ${maxEntries}.`,
      `  Lower \`maxEntries\` to ${entries.length}. Headroom nobody is using is a bypass`,
      '  pre-approved for a commit that does not exist yet.',
    ]);

  return { entries, maxEntries, offenders: [] };
}

/**
 * Say WHICH not-yes a publication answer was. Four answers, four sentences,
 * kept apart all the way to the printed line: collapsing them is the defect
 * the header of `scripts/lib/git-reachable.mjs` describes, and the one that matters
 * most here is `unknown` — an entry must never be honoured because the question
 * could not be asked.
 *
 * @param {false|{absent: true}|{unknown: string}|{noref: string}} verdict
 */
function notPublished(verdict) {
  if (verdict === false) return `it is NOT an ancestor of ${PUBLISHED_REF} — an exception cannot be pre-approved`;
  if (verdict && 'noref' in verdict) return `${verdict.noref} does not resolve here, so publication is unknowable`;
  if (verdict && 'unknown' in verdict) return `publication is unknowable here (${verdict.unknown})`;
  return 'the sha names no object in this repository';
}

/**
 * The verdict, as a pure function of the walk, the list and a publication
 * predicate. Pure so that `scripts/lib/hook-receipts-selfcheck.mjs` can assert
 * the ancestor rule without a repository — and so that the rule which makes an
 * exception an exception is in one place, asserted, rather than tangled into
 * the printing.
 *
 * `published` is asked ONLY about a sha that is both unreceipted and listed:
 * the cheap checks come first, and an entry outside this walk must not even
 * provoke the question.
 *
 * @param {object} args
 * @param {{sha: string, receipt: string, subject: string}[]} args.rows
 * @param {{sha: string, subject: string, reason: string}[]} args.entries
 * @param {(sha: string) => true|false|{absent: true}|{unknown: string}|{noref: string}} args.published
 */
export function decide({ rows, entries, published }) {
  const byShaAndMaybe = new Map(entries.map((e) => [e.sha, e]));
  const honoured = [];
  const unreceipted = [];
  const offenders = [];

  for (const row of rows) {
    if (row.receipt !== '') continue;
    const entry = byShaAndMaybe.get(row.sha);
    if (entry === undefined) {
      unreceipted.push({ ...row, listedButNot: null });
      continue;
    }
    if (entry.subject !== row.subject) {
      offenders.push(
        `${EXCEPTIONS_FILE}: the SUBJECT recorded for ${row.sha.slice(0, 8)} is not this commit's.`,
        `  the file says: ${entry.subject.slice(0, 100)}`,
        `  the commit says: ${row.subject.slice(0, 100)}`,
        '  Either the sha is a mis-paste naming a commit nobody reviewed, or the subject',
        '  drifted from it. Both are reasons to re-read the entry rather than trust it.',
      );
      unreceipted.push({ ...row, listedButNot: 'its recorded subject does not match this commit' });
      continue;
    }
    const verdict = published(row.sha);
    if (verdict === true) {
      honoured.push({ ...row, reason: entry.reason });
      continue;
    }
    unreceipted.push({ ...row, listedButNot: notPublished(verdict) });
  }

  return { honoured, unreceipted, offenders };
}

// ── THE GATE ITSELF ─────────────────────────────────────────────────────────
// Everything below runs only as a script. The two functions above take their
// inputs as arguments and are handed to the self-check from here, so the rule
// that makes an exception an exception is asserted without a repository.

/**
 * The gate's own parser assertions, INLINE, before anything is measured: a
 * verdict from a gate whose own parser is wrong measures nothing, and a check
 * wired into a list can fall out of the list. Costs microseconds; see
 * `scripts/lib/hook-receipts-selfcheck.mjs`.
 */
try {
  selfCheck({ parseExceptions, decide });
} catch (e) {
  console.error('check-hook-receipts SELF-CHECK FAILED — this gate cannot be trusted to measure.');
  console.error(String(e instanceof Error ? (e.stack ?? e.message) : e));
  process.exit(1);
}

const ROOT = repoRoot();

// PARSED BEFORE THE CUTOFF CHECK, deliberately. A malformed exception list must
// never be able to hide behind a shallow-clone SKIP: the skip means "this run
// measured no commits", not "this run read nothing".
let exceptionsText = '';
try {
  exceptionsText = readFileSync(join(ROOT, EXCEPTIONS_FILE), 'utf8');
} catch {
  // Absent file == no exceptions. Strictly stronger than inventing any, and
  // loud: deleting it makes the gate refuse the declared commits by name.
}
const list = parseExceptions(exceptionsText, EXCEPTIONS_FILE);
if (list.offenders.length > 0) {
  console.error('');
  for (const line of list.offenders) console.error(line);
  console.error('');
  console.error('check-hook-receipts FAILED — the declared-exception list is not well-formed, so');
  console.error('no exception is honoured and this run cannot speak for the commits it names.');
  process.exit(1);
}

// WHICH CUTOFF — see the header. A pinned sha is used as written. Anything else
// is derived from history, and the run SAYS it derived it: a cutoff nobody
// wrote down must not read like one somebody reviewed. A `NOTICE: ` line, so
// that a runner which keeps a gate's output in a log still shows it.
let cutoff = CUTOFF;
if (!SHA40.test(CUTOFF)) {
  // `:/` anchors the path at the repository root whatever the cwd is. The
  // default order is newest first, so the last line is the oldest add.
  let adds = [];
  try {
    adds = runGit(['log', '--diff-filter=A', '--format=%H', '--', `:/${RECEIPT_HOOK}`], {
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .split('\n')
      .filter(Boolean);
  } catch {
    // No commit at all yet: HEAD names nothing, so there is nothing to walk.
  }
  if (CUTOFF !== '') console.log(`CUTOFF is ${JSON.stringify(CUTOFF)}, not a full 40-character sha — ignored.`);
  // A SHALLOW clone cannot be trusted to derive: git reports the boundary
  // commit as adding every file, so the "oldest add" is the clone's own HEAD,
  // nothing follows it, and the run would print `ok` having measured nothing.
  let shallow = false;
  try {
    shallow =
      runGit(['rev-parse', '--is-shallow-repository'], { stdio: ['ignore', 'pipe', 'ignore'] }).trim() === 'true';
  } catch {
    // Cannot ask: fall through to the derivation, as before.
  }
  if (shallow) {
    console.log('This is a SHALLOW clone and no cutoff is pinned: the cutoff cannot be derived from');
    console.log('truncated history (git shows the boundary commit as adding every file). Fetch full');
    console.log('history (`git fetch --unshallow`, or `fetch-depth: 0` in CI), or pin CUTOFF in');
    console.log('scripts/check-hook-receipts.mjs to a full sha.');
    console.log('SKIP: shallow clone, cutoff not derivable — NO commit was checked for a Hook-Receipt trailer');
    process.exit(0);
  }
  if (adds.length === 0) {
    // NOT A PASS, and not a refusal of all of history either.
    console.log(`No cutoff is pinned and no commit in this history adds ${RECEIPT_HOOK}, so nothing`);
    console.log('can say which commits predate the commit-msg hook. Commit the install, or pin');
    console.log('CUTOFF in scripts/check-hook-receipts.mjs to a full sha.');
    console.log('SKIP: no cutoff — NO commit was checked for a Hook-Receipt trailer');
    process.exit(0);
  }
  cutoff = adds[adds.length - 1];
  console.log(
    `NOTICE: cutoff ${cutoff.slice(0, 8)} is DERIVED (no sha pinned in CUTOFF): the oldest commit that added ${RECEIPT_HOOK}.`,
  );
}

try {
  runGit(['cat-file', '-e', `${cutoff}^{commit}`], { stdio: 'ignore' });
} catch {
  // NOT A PASS. A shallow clone has no cutoff to walk from, so this run
  // measured nothing. It is the LAST line printed, with a leading `SKIP: `, so
  // a runner that reads a gate's last line can render a skip row — the absence
  // has to travel with the result, or a fresh clone reports a green
  // byte-identical to one where the gate ran.
  console.log(`SKIP: cutoff ${cutoff.slice(0, 8)} not in this clone (shallow? no history to walk)`);
  process.exit(0);
}

const US = '\x1f';
const rows = git([
  'log',
  '--ancestry-path',
  `--format=%H${US}%(trailers:key=Hook-Receipt,valueonly,separator=%x1e)${US}%s`,
  `${cutoff}..HEAD`,
])
  .split('\n')
  .filter(Boolean)
  .map((line) => {
    const [sha, receipt, subject] = line.split(US);
    return { sha, receipt: receipt.trim(), subject };
  });

/**
 * Is `sha` published? Resolved once per run, and the three not-yes answers stay
 * three different answers all the way to the printed line — collapsing them is
 * the defect the header of `scripts/lib/git-reachable.mjs` describes.
 */
let refMissing = null;
try {
  runGit(['rev-parse', '--verify', '--quiet', `${PUBLISHED_REF}^{commit}`], {
    cwd: ROOT,
    stdio: 'ignore',
  });
} catch {
  refMissing = PUBLISHED_REF;
}
const published = (sha) => (refMissing === null ? isAncestor(sha, PUBLISHED_REF, ROOT) : { noref: refMissing });

const { honoured, unreceipted, offenders } = decide({ rows, entries: list.entries, published });

// PRINTED ON EVERY RUN, LOUDLY. An exception that passes silently is
// indistinguishable from a receipt. On stdout, so that the last-line SKIP
// contract still holds and a passing run still writes nothing to stderr.
for (const [i, h] of honoured.entries()) {
  console.log('');
  console.log(`EXCEPTION HONOURED (${i + 1} of ${honoured.length})  ${h.sha.slice(0, 8)}  has NO Hook-Receipt trailer`);
  console.log(`  says:       ${h.subject.slice(0, 120)}`);
  console.log(`  published:  it is an ancestor of ${PUBLISHED_REF}, re-checked on this run`);
  console.log(`  declared:   ${EXCEPTIONS_FILE}`);
  for (const line of h.reason.split('\n')) console.log(`  reason:     ${line}`);
}
if (honoured.length > 0) console.log('');

if (unreceipted.length > 0 || offenders.length > 0) {
  console.error('');
  for (const r of unreceipted) {
    console.error(`${r.sha.slice(0, 8)}  no Hook-Receipt trailer`);
    console.error(`  says:  ${r.subject.slice(0, 120)}`);
    if (r.listedButNot) console.error(`  LISTED in ${EXCEPTIONS_FILE} but NOT honoured: ${r.listedButNot}`);
  }
  for (const line of offenders) console.error(line);
  console.error('');
  console.error('A commit without this trailer was made with its commit-stage hooks switched');
  console.error('off — `--no-verify`, `core.hooksPath`, `LEFTHOOK=0`, or a server-side merge.');
  console.error('Nothing lefthook.yml declares for the commit stage ran against it.');
  console.error('');
  console.error('IF THE COMMIT IS NOT YET PUSHED, the honest fix is the only fix: re-make it');
  console.error('with hooks on. `git rebase` will NOT fix it (a replayed commit copies the');
  console.error('message, so it inherits nothing and is still bare), and `git commit --amend`');
  console.error('is WORSE than the gap — it re-runs the commit stage and mints a receipt the');
  console.error('original never earned, which is manufactured evidence.');
  console.error('');
  console.error(`IF THE COMMIT IS ALREADY AN ANCESTOR OF ${PUBLISHED_REF} and rewriting published`);
  console.error(`history is the wrong trade, declare it in ${EXCEPTIONS_FILE}: the exact`);
  console.error('40-char sha, its subject, and a written reason, with `maxEntries` raised in the');
  console.error('same commit. Entries are re-checked for publication on every run and printed');
  console.error('with their reason, so a declared bypass stays visible. A commit that is NOT on');
  console.error(`${PUBLISHED_REF} cannot be declared — that is the whole rule, and it is why this`);
  console.error('list cannot excuse a fresh local bypass.');
  console.error('');
  console.error(
    `check-hook-receipts FAILED — ${unreceipted.length} of ${rows.length} commit(s) after ${cutoff.slice(0, 8)}.`,
  );
  process.exit(1);
}

const receipted = rows.length - honoured.length;
console.log(
  rows.length === 0
    ? `ok  no commits after cutoff ${cutoff.slice(0, 8)} on this branch (nothing to receipt).`
    : honoured.length === 0
      ? `ok  ${rows.length} commit(s) after cutoff ${cutoff.slice(0, 8)}, every one carries a Hook-Receipt trailer.`
      : `ok  ${rows.length} commit(s) after cutoff ${cutoff.slice(0, 8)}: ${receipted} carry a Hook-Receipt trailer, ${honoured.length} excused by a declared exception (printed above, with the reason).`,
);
