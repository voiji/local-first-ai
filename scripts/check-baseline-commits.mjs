#!/usr/bin/env node
/**
 * EVERY RECORDED `baselineCommit` MUST BE REACHABLE FROM HEAD.
 *
 * ── THE DEFECT ─────────────────────────────────────────────────────────────
 *
 * A ratchet baseline records numbers and, beside them, the commit they were
 * measured at. In the origin repo one baseline carried a sha that still existed
 * in the clone (it was a branch's merge commit) but was NOT an ancestor of the
 * main branch, because the merge that brought the branch in was a squash and
 * the squash dissolved it. The number beside it was therefore attributed to a
 * tree nobody can check out, which is the defect `baselineStamp()` refuses
 * `-dirty` to avoid.
 *
 * It had already been fixed BY HAND in a sibling baseline ninety minutes
 * earlier, and the very next merge re-created it. A defect that is fixed by
 * hand and re-created by the next merge is a defect with no gate.
 *
 * ── WHY NOTHING CAUGHT IT, WHICH IS THE FINDING WORTH CARRYING ─────────────
 *
 * Every drift gate hunts a specific TOKEN: a path that must resolve, a count
 * that must not rise. A `baselineCommit` field is none of those shapes, so a
 * stale sha sat in tracked JSON with nothing aimed at it, in the very
 * machinery built to stop numbers drifting away from their measurements.
 *
 * The check is one `git merge-base --is-ancestor` per field. The cheapness is
 * the point: its absence is evidence about what the gate set COVERS, not about
 * what a gate costs.
 *
 * ── WHICH FILES IT GUARDS: DERIVED, NOT LISTED ─────────────────────────────
 *
 * Every `*.json` directly under `scripts/` that carries a key whose name ends
 * in `Commit`. That is every baseline a gate writes through `baselineStamp()`
 * or `writeDecision()` in the ratchet library, and any baseline a host
 * repo adds later in the same shape, with no list here to keep in step. The
 * INVENTORY printed on every run is the set that was actually checked.
 *
 * ── THE CEILING, STATED RATHER THAN DISCOVERED ─────────────────────────────
 *
 * This gate hunts a token too: a top-level-or-nested JSON key whose name ends
 * in `Commit`. A field named measuredAt holding a sha would still be
 * invisible, and the inventory is how a reader sees the set that is actually
 * covered rather than assuming it is complete.
 *
 * A key ending in `Commit` whose value is NOT commit-shaped is ALSO a refusal.
 * A commit field that names no commit is the failure one notch quieter than a
 * stale sha, and `undefined`/`""` compares false against every check.
 *
 * ── THE ONE VALUE THAT IS NOT A SHA AND IS NOT A REFUSAL: UNSEEDED ─────────
 *
 * A baseline that has never been written holds `null` for its commit and
 * nothing beside it: every sibling number is 0 (bar the schema/setting keys in
 * `NOT_A_MEASUREMENT`) and every sibling map or list is empty. That is how the
 * ratchet baselines are installed, and it claims nothing, so there is nothing to attribute to a tree. It is listed
 * as `unseeded` in the inventory, never counted as reachable. The moment a
 * number or an entry sits beside the `null`, it is a measurement with no
 * commit, and that is a refusal. See `unseeded` below.
 *
 * When EVERY field is unseeded no commit was checked at all, so the run does
 * not say `ok`: its last line is `SKIP: `, which scripts/gates.sh renders as a
 * `skip` row and records in the stamp. A mix of seeded and unseeded fields is
 * `ok`, with the unseeded ones listed.
 *
 * ── WHY THERE IS NO `--write` HERE ─────────────────────────────────────────
 *
 * Because the fix belongs to the gate that OWNS the baseline. Its `--write`
 * re-measures the numbers and re-stamps the commit together, on a clean tree.
 * A `--write` here could only rewrite the sha, leaving numbers measured at one
 * tree wearing the name of another, which is precisely the defect, laundered.
 * A gate that prints its own bypass is worse than no gate.
 *
 * So the remediation this gate prints is the owning gate's own command, and it
 * is DERIVED rather than tabulated: the baseline's path is looked up in the
 * scripts beside it, and that script is looked up in the `scripts` of
 * package.json. A hand-written file -> command table here would be one more
 * thing to keep in step with two others.
 *
 * ── AFTER A SQUASH MERGE ───────────────────────────────────────────────────
 *
 * A stamp written on a branch names a branch commit. Under `git merge --no-ff`
 * that commit stays reachable and this gate stays green. If a branch is ever
 * squashed or rebased, the stamp it carried dissolves and this gate reds on
 * the result, which is correct, and is the exact shape of the defect above.
 * The fix is then to re-run the owning gate's `--write` on the merged tree,
 * never to hand-edit the sha.
 *
 * ── SHALLOW CLONES ─────────────────────────────────────────────────────────
 *
 * `git merge-base --is-ancestor` cannot answer in a clone that has no history
 * to walk, and a red for that reason means nothing. So a field whose sha this
 * clone does not hold gets a LOUD skip when the clone is shallow, never a
 * quiet pass, and the other fields are still checked. A CI job that runs this
 * gate should fetch full history.
 */
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { git, gitLine, repoRoot } from './lib/git-env.mjs';

// REALPATH BOTH SIDES: `repoRoot()` comes back from git, which resolves symlinks
// (`/private/var/...` on macOS), while a path handed in by a caller does not
// (`/var/...`). Mixing them makes `path.relative` produce
// `../../../../../../../var/folders/...`, and every label this gate prints then
// names a file no reader can open — this gate's own subject, one level down.
const ROOT = realpathSync(repoRoot());
// `BASELINE_COMMITS_DIR` EXISTS FOR TESTS, and a normal run passes none. A test
// has to drive a directory of fixture JSON inside a throwaway repository,
// because every verdict here is a git answer about a sha and cannot be faked
// from a bare directory. A normal run reads `scripts/`.
const SCRIPTS = realpathSync(
  process.env.BASELINE_COMMITS_DIR ? path.resolve(process.env.BASELINE_COMMITS_DIR) : path.join(ROOT, 'scripts'),
);

/** A key whose NAME claims to hold a commit. See the ceiling note in the header. */
const COMMIT_KEY = /Commit$/;
/** What `baselineStamp()` writes: an abbreviated or full lowercase sha. */
const COMMIT_SHAPE = /^[0-9a-f]{7,40}$/;

/**
 * Is this `null` commit the never-written state, with nothing recorded beside
 * it?
 *
 * THE RULE IS ABOUT THE SIBLINGS, not about the `null`. A bare "null is fine"
 * would wave through the defect in its quietest form: numbers on disk and no
 * commit at all. So `null` passes only where there is nothing to attribute:
 * every sibling number holds 0 WHATEVER ITS KEY IS CALLED (`total`, `count`
 * and `baselineTotal` are all measurements), and every sibling object or array
 * is empty. The only numbers set aside are the documented metadata/setting keys
 * in `NOT_A_MEASUREMENT`.
 *
 * @param {unknown} value
 * @param {Record<string, unknown>} siblings the object the key sits in
 */
/** Keys that hold a number but record no measurement: a schema/format version
 *  and the one documented setting a shipped baseline carries (`minBody`, the
 *  minimum body length check-test-clones measures at). Everything else numeric
 *  beside a `null` commit counts. */
const NOT_A_MEASUREMENT = new Set(['_', '$schema', 'schema', 'schemaVersion', 'version', 'minBody']);

function unseeded(value, siblings) {
  if (value !== null) return false;
  for (const [key, v] of Object.entries(siblings)) {
    if (COMMIT_KEY.test(key)) continue;
    if (typeof v === 'number' && !NOT_A_MEASUREMENT.has(key) && v !== 0) return false;
    if (typeof v === 'object' && v !== null && Object.keys(v).length > 0) return false;
  }
  return true;
}

/**
 * Every `(file, jsonPath, value)` whose key name ends in `Commit`.
 *
 * Walks nested objects and arrays rather than only the top level: the installed
 * baselines are flat, and a gate that assumes that would stop seeing the field
 * the day one is not.
 *
 * @param {unknown} node
 * @param {string} at
 * @param {(jsonPath: string, value: unknown, siblings: Record<string, unknown>) => void} emit
 */
function walk(node, at, emit) {
  if (Array.isArray(node)) {
    for (const [i, v] of node.entries()) walk(v, `${at}[${i}]`, emit);
    return;
  }
  if (typeof node !== 'object' || node === null) return;
  for (const [key, value] of Object.entries(node)) {
    const here = at === '' ? key : `${at}.${key}`;
    if (COMMIT_KEY.test(key)) emit(here, value, /** @type {Record<string, unknown>} */ (node));
    else walk(value, here, emit);
  }
}

/**
 * How to re-stamp this baseline, derived — or an honest refusal to guess.
 *
 * ── WHY THIS IS NARROW ─────────────────────────────────────────────────────
 *
 * The first version asked "which script MENTIONS this file", and in the origin
 * repo it was wrong for five baselines of eight: a script that names a
 * baseline in prose, or lists it in an array it only reads, is not its owner.
 * This gate even recommended ITSELF, a gate with no `--write`.
 *
 * Mentioning a file is not owning it. What identifies an owner is that the path
 * is the subject of a top-level `const` DECLARATION — `const BASELINE = ...` —
 * which is how each ratchet gate spells the file it reads and writes, and which
 * no prose reference and no membership in a list can imitate.
 *
 * ── AND WHY IT STILL REFUSES TO GUESS ──────────────────────────────────────
 *
 * Because the remediation line is the part of a refusal a reader actually acts
 * on. So a command is printed ONLY when there is exactly ONE owner and that
 * owner has a ratchet write path at all (it imports the ratchet library). Zero
 * owners, two owners, or an owner with no `--write` each get a sentence that is
 * TRUE instead of a command that might not be: inventing a `--write` for a
 * gate that has none would send a reader to a flag that does not exist.
 *
 * @param {string} baselineRel  the baseline's repo-relative path
 * @returns {string[]} lines of remediation, already indented by the caller
 */
function remediationFor(baselineRel) {
  const base = path.basename(baselineRel);
  const GENERIC = [
    'Re-measure and re-stamp with the gate that OWNS this baseline, on a CLEAN tree:',
    'its `--write` re-measures the numbers and the commit together, through',
    "`baselineStamp()`. Which gate that is, is in this file's own `_` field and in",
    "`scripts/gates.sh`'s NAMES.",
  ];
  // The path as the subject of a top-level `const`, which is how a gate spells
  // the file it owns. See this function's header for the predicate this
  // replaces and what it got wrong.
  // Read the way a FORMATTER leaves the file as well as the way it ships: either
  // quote, a semicolon or none, and a declaration or an import wrapped over
  // several lines. A host formatter runs over this file and over the owner, and a
  // host that prefers double quotes turns
  // `'./lib/ratchet.mjs'` into `"./lib/ratchet.mjs"`.
  const declares = new RegExp(
    `^const\\s+\\w+\\s*=[^;]{0,200}['"\`][^'"\`\\n]*${base.replace(/\./g, '\\.')}['"\`]`,
    'm',
  );
  const importsRatchet = /^import\s[^'"`]*from\s*['"]\.\/lib\/ratchet\.mjs['"]/m;

  const OWNERS_DIR = path.join(ROOT, 'scripts');
  // `existsSync` rather than a bare `readdirSync`: a repository with no
  // `scripts/` directory is a legitimate state for a test, and an ENOENT here
  // would throw AWAY a refusal that has already been decided — the caller would
  // get a stack trace instead of the verdict plus whatever advice could be
  // derived. Advice is best-effort; the verdict is not.
  /** @type {{ rel: string, canWrite: boolean }[]} */
  const owners = [];
  for (const f of existsSync(OWNERS_DIR) ? readdirSync(OWNERS_DIR) : []) {
    if (!f.endsWith('.mjs') && !f.endsWith('.js')) continue;
    const text = readFileSync(path.join(OWNERS_DIR, f), 'utf8');
    if (declares.test(text)) {
      owners.push({ rel: path.join('scripts', f), canWrite: importsRatchet.test(text) });
    }
  }

  if (owners.length !== 1) return GENERIC;
  const [owner] = owners;
  if (!owner.canWrite) {
    return [
      `\`${owner.rel}\` owns ${baselineRel} and has NO \`--write\` path — that is`,
      "read that file's own `_` field for how it is meant to be updated. Whatever",
      'that is, it is not a hand-edited sha.',
    ];
  }

  /** @type {Record<string, string>} */
  let pkg = {};
  try {
    pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')).scripts ?? {};
  } catch {
    // No package.json to resolve through (a fixture repo). Fall through to the
    // `node <script>` form below, which is still a runnable remediation. A
    // THROW here would turn a refusal that has already been decided into a
    // crash, and the caller would lose the verdict along with the advice.
  }
  for (const [name, cmd] of Object.entries(pkg)) {
    if (cmd.includes(owner.rel)) {
      return ['Re-measure and re-stamp with the owning gate, on a CLEAN tree:', `    bun run ${name} --write`];
    }
  }
  return ['Re-measure and re-stamp with the owning gate, on a CLEAN tree:', `    node ${owner.rel} --write`];
}

/**
 * Did this git command exit 0?
 *
 * `git()` mirrors `execFileSync` and THROWS on a non-zero exit, which is right
 * for the reads whose failure is a bug. Here a non-zero exit is the ANSWER —
 * `cat-file -e` and `merge-base --is-ancestor` are both predicates — so the
 * throw is caught and turned back into the boolean git meant. stderr is
 * swallowed for the same reason: `fatal: Not a valid object name` printed above
 * this gate's own explanation reads as a crash, not as a verdict.
 *
 * @param {string[]} args
 */
function gitOk(args) {
  try {
    git(args, { stdio: ['ignore', 'ignore', 'ignore'] });
    return true;
  } catch {
    return false;
  }
}

const shallow = gitLine(['rev-parse', '--is-shallow-repository']) === 'true';
const head = gitLine(['rev-parse', 'HEAD']);

/** @type {{ file: string, jsonPath: string, value: unknown, siblings: Record<string, unknown> }[]} */
const fields = [];
for (const f of readdirSync(SCRIPTS)) {
  if (!f.endsWith('.json')) continue;
  // RELATIVE TO THE REPO ROOT, not hard-coded `scripts/`: under
  // `BASELINE_COMMITS_DIR` a `scripts/` prefix would name a file the reader
  // cannot open, which is the gate's own subject one level down.
  const rel = path.relative(ROOT, path.join(SCRIPTS, f));
  /** @type {unknown} */
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(path.join(SCRIPTS, f), 'utf8'));
  } catch {
    // Not this gate's job to say so — every owner refuses an unparseable
    // baseline by name, and a second voice saying it here would be a second
    // derivation of the same complaint.
    continue;
  }
  walk(parsed, '', (jsonPath, value, siblings) => fields.push({ file: rel, jsonPath, value, siblings }));
}

// ZERO FIELDS IS A REFUSAL, NOT A PASS.
//
// The honest answer when the walker finds nothing is "this did not measure", and
// the tempting answer is green: the empty set satisfies "every field is
// reachable" vacuously. A broken walker, a renamed key, a scan pointed at the
// wrong directory: each of those is this gate going quiet, and quiet must not
// read as coverage. An UNSEEDED baseline still carries its `baselineCommit`
// key, so a fresh install is not this case.
if (fields.length === 0) {
  console.error(
    `check-baseline-commits: REFUSED — no *Commit field found in ${path.relative(ROOT, SCRIPTS) || '.'}/*.json.`,
  );
  console.error('  Every ratchet baseline carries one, seeded or not, so zero means this gate');
  console.error('  examined nothing — not that nothing is wrong. A gate that passes having');
  console.error('  measured an empty set fails open; this one refuses instead.');
  process.exit(1);
}

/** @type {string[]} */
const failures = [];
/** @type {string[]} */
const skipped = [];
/** @type {string[]} */
const inventory = [];
/** @type {string[]} */
const unseededFields = [];

for (const { file, jsonPath, value, siblings } of fields) {
  const label = `${file} ${jsonPath}`;
  if (unseeded(value, siblings)) {
    unseededFields.push(`${label} = null — never written, and nothing is recorded beside it`);
    continue;
  }
  if (value === null) {
    failures.push(
      `${label} = null — but numbers or entries ARE recorded beside it.`,
      '  `null` is the never-written state and is accepted only while every sibling',
      '  number is 0 (bar schema/setting keys) and every sibling map or list is empty.',
      '  Here something was measured and no commit says where.',
      ...remediationFor(file).map((l) => `  ${l}`),
      '',
    );
    continue;
  }
  if (typeof value !== 'string' || !COMMIT_SHAPE.test(value)) {
    failures.push(
      `${label} = ${JSON.stringify(value)} — a key named *Commit that does not name a commit.`,
      '  Want a lowercase hex sha of 7-40 characters, which is what `baselineStamp()`',
      '  in scripts/lib/ratchet.mjs writes. A commit field holding anything else is the',
      '  same defect as a stale one, one notch quieter: nothing can check it.',
      '',
    );
    continue;
  }
  const known = gitOk(['cat-file', '-e', `${value}^{commit}`]);
  if (!known) {
    if (shallow) {
      skipped.push(
        `${label} = ${value} — NOT IN THIS CLONE, which is shallow. This run makes no`,
        '  claim about this field. Re-run where the history is complete (a CI checkout',
        '  needs full history for this gate).',
      );
      continue;
    }
    failures.push(
      `${label} = ${value} — NO SUCH COMMIT in this repository.`,
      '  The numbers recorded beside it were measured against a tree nobody can check',
      '  out.',
      ...remediationFor(file).map((l) => `  ${l}`),
      '',
    );
    continue;
  }
  const reachable = gitOk(['merge-base', '--is-ancestor', value, head]);
  if (!reachable) {
    failures.push(
      `${label} = ${value} — EXISTS but is NOT REACHABLE from HEAD.`,
      '  This is what a squash-merge or a rebase leaves behind: a branch commit that',
      '  was dissolved, still an object in this clone and on no branch. The stated',
      '  commit is not where the numbers were measured, and on a fresh clone the sha',
      '  will not exist at all.',
      '',
      ...remediationFor(file).map((l) => `  ${l}`),
      '  Never hand-edit the sha: that attaches a new name to old numbers, which is',
      '  the defect with a different value in it.',
      '',
    );
    continue;
  }
  inventory.push(`${label} = ${value}`);
}

// THE INVENTORY IS PRINTED ON EVERY RUN, pass included. The header says this
// gate hunts a key-name shape and therefore cannot claim to have found every
// commit-shaped field; printing the set it DID check is what turns that from a
// caveat a reader has to trust into a list a reader can read.
// Every field unseeded: nothing was compared with HEAD. See the header.
const nothingChecked = failures.length === 0 && unseededFields.length === fields.length;
const verdict = failures.length > 0 ? 'REFUSED' : nothingChecked ? 'nothing recorded yet' : 'ok';
console.log(
  `check-baseline-commits: ${verdict}` +
    ` — ${fields.length} field(s) named *Commit in ${path.relative(ROOT, SCRIPTS) || '.'}/*.json,` +
    ` checked against HEAD ${head.slice(0, 12)}`,
);
for (const line of inventory) console.log(`  reachable  ${line}`);
for (const line of unseededFields) console.log(`  unseeded   ${line}`);

if (skipped.length > 0) {
  console.error('');
  console.error('SKIPPED (not a pass — this run makes no claim about these):');
  for (const line of skipped) console.error(`  ${line}`);
}

if (nothingChecked) {
  console.log(`SKIP: all ${fields.length} *Commit field(s) are unseeded — no recorded commit was checked against HEAD`);
  process.exit(0);
}
if (failures.length === 0) process.exit(0);

console.error('');
for (const line of failures) console.error(line === '' ? '' : `  ${line}`);
console.error('A recorded number whose stated commit is not where it was measured cannot be');
console.error('checked by anyone — see `baselineStamp()` in scripts/lib/ratchet.mjs.');
process.exit(1);
