/**
 * CLONE RATCHET over the test tree — `node scripts/check-test-clones.mjs`.
 *
 * WHY THIS EXISTS. In the production app this gate was extracted from, a
 * duplicate-derivation census counted dozens of structurally-identical test
 * doubles of the same class scattered across the test tree — most of them
 * byte-identical once comments and whitespace were normalised away, several
 * of their headers claiming "copied verbatim from the original" when that had
 * since gone false.
 *
 * That is not a tidiness item. Each double defines what the thing it doubles
 * RETURNS, and a test asserting against its own double's idea of correct can
 * pass while the real implementation ships the wrong answer, because the
 * double it asks agrees with the bug. A copy is a place a contract can be
 * quietly redefined for one test.
 *
 * WHAT THIS GATE IS FOR, and what it is NOT for. It does not ask anyone to
 * collapse existing doubles in one pass — that can be substantial, real work.
 * It lands as a RATCHET at whatever today's counts are, not a ban. It exists
 * to stop the NEXT copy, and to keep the number of existing ones printed on
 * every run where it can only go down.
 *
 * WHAT COUNTS AS A CLONE.  A class, function, or `const f = (…) => …` under
 * the test tree whose NORMALISED body — re-printed from the TypeScript AST
 * with comments removed and whitespace collapsed, exactly the normalisation
 * `check-mirrors.mjs` compares by — is character-identical to another one's.
 * A family of n such declarations contributes n-1 "excess" copies; one of
 * them is the original.
 *
 * WHY A MINIMUM BODY LENGTH (`MIN_BODY`). Measured in the origin repo across
 * roughly 2000 declarations in the test tree, varying the minimum:
 *
 *       min len     families     excess copies
 *             0          177               383
 *           100          134               299
 *           200           86               206
 *       >>  300           57               144
 *           400           37                97
 *           600           17                32
 *          1200            5                 8
 *
 * Under 300 the list fills with three-line arrow helpers where re-deriving is
 * genuinely cheaper than sharing, and the gate becomes a wall nobody reads.
 * Over 400 it starts dropping real ones — a short byte-counting helper
 * copied five times is precisely the kind of thing that gets copied and then
 * silently re-defined. 300 is a reasonable default that keeps the smallest
 * family that is still a decision and drops the ones that are typing;
 * `MIN_BODY` below is a constant, not a measured fact about any one repo, so
 * adjust it for a host repo's own test style.
 *
 * WHY NOT jscpd. It is token-based, needs a config file and — the deciding
 * point — a new devDependency. `typescript` is already installed if a repo
 * ships `.ts`, and `scripts/lib/ts-decls.mjs` already produces exactly
 * "normalised declaration body" strings for `check-mirrors.mjs`; this gate is
 * a `Map` over them. ast-grep is structural but matches patterns WITHIN a file
 * and expresses no cross-file grouping, and would add a platform binary.
 *
 * WHAT IT IS BLIND TO — say it, do not let the green tick imply more:
 *   - Copies that differ by one identifier. The comparison is deliberately
 *     identifier-sensitive for the reason `check-mirrors.mjs`'s header gives,
 *     and an alpha-renaming comparator would call two copies that differ only
 *     in which variable they read "the same shape" and print a tick over the
 *     bug that distinction exists to catch.
 *   - Anything outside the test tree, by design — see `isTestFile` in
 *     `scripts/lib/repo-root.mjs` for what counts as a test file here.
 *   - Duplicated FACTS that are not declarations — the same literal re-typed
 *     in ten places is invisible here.
 *
 * FAILS BROKEN — never quietly clean — when it finds NO families at all: a
 * gate whose own scan silently stopped walking must not read as "nothing to
 * report".
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { writeDecision } from './lib/ratchet.mjs';
import { isTestFile } from './lib/repo-root.mjs';
import { bodyOf, declarationsOf, parse, ROOT, trackedFiles } from './lib/ts-decls.mjs';

const ALLOWLIST = 'scripts/test-clone-allowlist.json';
const MIN_BODY = 300;

const allow = JSON.parse(readFileSync(join(ROOT, ALLOWLIST), 'utf8'));

if (allow.minBody !== MIN_BODY) {
  console.error(
    `check-test-clones is BROKEN — MIN_BODY is ${MIN_BODY} but ${ALLOWLIST} was measured at ${allow.minBody}.`,
  );
  console.error('Every count in that file was produced at the other threshold, so comparing');
  console.error('them compares two different measurements. Re-run with --write, or put the');
  console.error('threshold back.');
  process.exit(1);
}

/** Declarations worth comparing: the things a test file copies wholesale. */
function isSubject(node) {
  if (ts.isClassDeclaration(node) || ts.isFunctionDeclaration(node)) return true;
  return ts.isVariableDeclaration(node) && !!node.initializer && ts.isFunctionLike(node.initializer);
}

const families = new Map();
let scanned = 0;

for (const rel of trackedFiles(isTestFile)) {
  const sf = parse(rel);
  for (const { name, node } of declarationsOf(sf)) {
    if (!isSubject(node)) continue;
    const body = bodyOf(node, sf);
    if (!body || body.length < MIN_BODY) continue;
    scanned++;
    const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
    if (!families.has(body)) families.set(body, []);
    families.get(body).push({ rel, line, name });
  }
}

// KEYED BY THE BODY, labelled by the declaration names.
//
// A label alone can collide — two unrelated families sharing a common helper
// name — and summing them into one entry would let a COLLAPSE in one family
// cancel a NEW, unrelated family with the same name, so the ratchet reads
// unchanged while a fresh copy lands. The body is what a family IS (a family
// is one distinct normalised body), so two unrelated families cannot share
// this key by construction.
//
// The cost, stated: editing a duplicated helper in lockstep across its copies
// changes the body and therefore the key, which reads as one entry going
// stale and another appearing. That is a deliberate raise (see
// `--raise-baseline`), and it is the moment someone should be told how many
// copies of the thing they just edited still exist.
const counted = new Map();
const examples = new Map();
const labelOf = new Map();
let familyCount = 0;

for (const [body, members] of families) {
  if (members.length < 2) continue;
  familyCount++;
  const label = [...new Set(members.map((m) => m.name))].sort().join('/');
  const key = `${label}@${createHash('sha256').update(body).digest('hex').slice(0, 8)}`;
  labelOf.set(key, label);
  counted.set(key, (counted.get(key) ?? 0) + members.length - 1);
  if (!examples.has(key)) {
    // Three sites, not all of them: a family with dozens of members would
    // otherwise print every path and bury its own one-line verdict.
    const at = members.slice(0, 3).map((m) => `${m.rel}:${m.line}`);
    const rest = members.length - at.length;
    examples.set(key, at.join(', ') + (rest > 0 ? `, +${rest} more` : ''));
  }
}

// ponytail: only a SEEDED allowlist makes zero suspicious — see the matching
// comment in check-breakpoints.mjs. A repo with no duplicated test helpers at
// all (a small or disciplined test tree) is not a broken scanner; a seeded
// repo whose families all vanish in one commit almost certainly is.
if (familyCount === 0 && Object.keys(allow.perLabel).length > 0) {
  console.error('check-test-clones is BROKEN — ZERO duplicate declarations found under the test tree.');
  console.error('');
  console.error('Either the AST shape changed, the walk stopped walking, or the test tree');
  console.error('moved. "Found none" must never read as "found no problem".');
  process.exit(1);
}
if (familyCount === 0) {
  console.log(`test clones: 0 duplicate declarations found among ${scanned} scanned — nothing to hold yet.`);
  // Nothing was compared with the allowlist, so this run must not read as `ok`
  // in scripts/gates.sh: a `SKIP: ` last line is a `skip` row there.
  console.log('SKIP: 0 duplicate test declarations and an empty allowlist — nothing was held');
  process.exit(0);
}

const total = [...counted.values()].reduce((a, b) => a + b, 0);

// `--write` rewrites the allowlist from the tree, so the counts have exactly
// ONE derivation — a separate generator would be a second copy of this
// detector. `writeDecision` is what stops it being a BYPASS: it may only
// ratchet down, and a run that would raise a count or add a family refuses
// and names them. See scripts/lib/ratchet.mjs.
// One pass: every unmet precondition together, and the stamp with the verdict.
const decision = writeDecision({
  argv: process.argv,
  previous: allow.perLabel,
  current: counted,
  allowlistPath: ALLOWLIST,
  command: 'node scripts/check-test-clones.mjs',
  unit: 'excess copies',
});
if (decision.write) {
  const perLabel = {};
  for (const [key, n] of [...counted].sort()) perLabel[key] = n;
  writeFileSync(
    join(ROOT, ALLOWLIST),
    `${JSON.stringify(
      {
        _: allow._,
        baselineTotal: total,
        baselineFamilies: familyCount,
        baselineCommit: decision.stamp,
        minBody: MIN_BODY,
        perLabel,
      },
      null,
      '\t',
    )}\n`,
  );
  console.log(`wrote ${ALLOWLIST}: ${total} excess copies in ${familyCount} families.`);
  process.exit(0);
}

const failures = [];

for (const [key, n] of [...counted].sort()) {
  const label = labelOf.get(key);
  const allowed = allow.perLabel[key];
  if (allowed === undefined) {
    failures.push(
      `NEW CLONE FAMILY  ${label}  (${n} excess cop${n === 1 ? 'y' : 'ies'})  ${key}`,
      `  at ${examples.get(key)}`,
      '  A second copy of a declaration is a second place its contract can be',
      '  redefined for one test. Extract it, or import the one that exists. If this',
      `  copy really has to land, add it to ${ALLOWLIST} with a written reason.`,
    );
    continue;
  }
  if (n > allowed) {
    failures.push(
      `RATCHET BROKEN  ${label}  ${allowed} allowed, ${n} found  ${key}`,
      `  at ${examples.get(key)}`,
      '  The number may go down. It may not go up.',
    );
  } else if (n < allowed) {
    failures.push(
      `RATCHET SLACK  ${label}  ${allowed} allowed, ${n} found  ${key}`,
      `  Copies went away — thank you. Run \`node scripts/check-test-clones.mjs --write\``,
      '  so the allowlist keeps describing the tree instead of drifting from it.',
      '  That command cannot absorb an increase; it refuses one by name.',
    );
  }
}
for (const key of Object.keys(allow.perLabel)) {
  if (counted.has(key)) continue;
  failures.push(
    `STALE ALLOWLIST ENTRY  ${key}`,
    '  No duplicate family with that body any more (collapsed, renamed, deleted,',
    `  or edited in lockstep). Run \`node scripts/check-test-clones.mjs --write\` — it`,
    '  can remove an entry, and refuses by name anything that would go up.',
  );
}

const top = [...counted]
  .sort((a, b) => b[1] - a[1])
  .slice(0, 3)
  .map(([key, n]) => [labelOf.get(key), n]);
console.log(
  `test clones: ${total} excess copies in ${familyCount} families, from ${scanned} declarations ` +
    `≥${MIN_BODY} chars under the test tree. Largest: ${top.map(([l, n]) => `${l} ×${n + 1}`).join(', ')}. ` +
    `Ratchet baseline ${allow.baselineTotal ?? '?'} at ${allow.baselineCommit ?? '?'}.`,
);

if (failures.length > 0) {
  console.error('');
  for (const line of failures) console.error(line);
  console.error('');
  console.error("check-test-clones FAILED. See this file's own header for what counts and why.");
  process.exit(1);
}
