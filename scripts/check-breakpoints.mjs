/**
 * BREAKPOINT RATCHET — `node scripts/check-breakpoints.mjs`.
 *
 * WHY THIS EXISTS. The other drift gates in this set are all equality checks
 * over SYMBOLS: a declaration body, a cast site, an annotated mirror. A
 * viewport breakpoint is not a symbol. It is a literal such as `640px` sitting
 * inside a media feature, and one copy of it can be a CSS `@media` rule while
 * another is the string argument to a JS matchMedia call — no gate over
 * declarations could see the second copy of that number at all.
 *
 * Some breakpoint duplication can be cured by collapsing to one shared media
 * query; some cannot, when one copy has to be a runtime string and the others
 * CSS, with no construct a stylesheet and a matchMedia call can share short
 * of generating one from the other. Where it cannot be collapsed to one
 * derivation, what is left is to stop it acquiring one more copy.
 *
 * WHAT IT CHECKS. Per distinct media feature — `min-width: 640px`,
 * `max-width: 820px` — the number of places it is written. The count may FALL
 * and may not RISE, and a breakpoint the baseline does not name at all is a
 * failure rather than a silent addition. `--write` may only ratchet down; the
 * refusal and the explicit `--raise-baseline` escape are
 * `scripts/lib/ratchet.mjs`, shared with the other ratchet gates rather than
 * re-derived here. `--write` also refuses a DIRTY tree, for the same reason:
 * a stamp that can say `-dirty` is a stamp that will. That refusal is printed
 * together with every other unmet precondition, not instead of them.
 *
 * WHAT IT IS BLIND TO — say it, do not let the green tick imply more:
 *   - **A CSS framework's own implicit breakpoints** (a utility class prefix
 *     tied to a width nowhere written as a media feature in this repo's own
 *     source). Agreement between one of those and a literal this gate counts
 *     is luck, not a checked fact.
 *   - **matchMedia on a non-literal.** A query assembled at runtime from
 *     parts is invisible; one held in a literal or a simple constant is not.
 *   - **Range syntax.** `(width >= 640px)` is legal CSS and is not matched by
 *     the pattern below.
 *   - **Whether two different numbers SHOULD be one.** No text scan can know
 *     that 820px and 900px were meant as the same breakpoint.
 *   - **`.md`**, deliberately: prose quotes breakpoint numbers constantly, and
 *     a gate that fires on narrative gets bypassed rather than fixed.
 *
 * Fails BROKEN — never quietly clean — if the scan finds NO breakpoints at
 * all, or if the baseline will not parse. "Found none" must never read as
 * "found no problem".
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeDecision } from './lib/ratchet.mjs';
import { NOT_OURS, ROOT, trackedFiles } from './lib/repo-root.mjs';

const BASELINE = 'scripts/breakpoint-baseline.json';
const SCANNED = /\.(?:css|svelte|vue|ts|tsx|js|jsx|mjs|html)$/;

/**
 * This file, excluded from its own scan.
 *
 * A detector that trips on its own source is the instrument being misaimed
 * rather than the code being wrong: the first version of this gate went green
 * while untracked and turned red the moment it was committed, counting the
 * `(min-width: 640px)` examples in its own explanation as more copies of the
 * breakpoint it was built to hold at a fixed count.
 *
 * The hole this opens, stated: a breakpoint written in THIS file is unheld. It
 * is a scanner, nothing renders from it, and the alternative — never spelling
 * a real breakpoint in the one document that explains which breakpoints exist
 * — buys nothing and costs the explanation.
 */
const SELF = 'scripts/check-breakpoints.mjs';

/**
 * A parenthesised width media feature, in CSS or in a matchMedia string —
 * `@media (min-width: 640px)` and a JS call like
 * `matchMedia('(min-width: 640px)')` are the same text and match the same
 * way, which is the point: the JS copy is the one no CSS-only scan could
 * reach.
 *
 * The parentheses are load-bearing. `min-width: 200px` as a plain CSS
 * PROPERTY is not a breakpoint, and prose like "below 640px both panels
 * collapse" is a comment about the rule, not a second copy of it. Match
 * declarations, not text.
 */
const FEATURE = /\(\s*(min|max)-width\s*:\s*(\d+(?:\.\d+)?)px\s*\)/gi;

const die = (...lines) => {
  for (const l of lines) console.error(l);
  process.exit(1);
};

let baseline;
try {
  baseline = JSON.parse(readFileSync(join(ROOT, BASELINE), 'utf8'));
} catch (err) {
  die(
    `check-breakpoints is BROKEN — ${BASELINE} will not parse as JSON.`,
    `  ${err instanceof Error ? err.message : String(err)}`,
    'A baseline that cannot be read is not an empty baseline.',
  );
}
if (!baseline.perBreakpoint || typeof baseline.perBreakpoint !== 'object') {
  die(`check-breakpoints is BROKEN — ${BASELINE} has no \`perBreakpoint\` object.`);
}

/**
 * A RECORDED RED ARM's stored broken copy, excluded from the scan.
 *
 * `scripts/red-arms/` holds the manifests of recorded red arms and any frozen
 * broken copy they keep: a byte copy of a source file with one deliberate
 * change, kept so a reader can see the red rather than take it on trust. It is
 * never built, never imported, and never edited — editing it would destroy the
 * thing it records.
 *
 * Counting it here is a false positive BY CONSTRUCTION. This gate refuses a
 * second place a number can be changed alone; a stored broken copy is a second
 * place the number appears and the one place nobody may change. Without this
 * line, every arm that records a component carrying a breakpoint reds the gate
 * forever, which pushes the next author away from recording evidence at all.
 *
 * THE TENSION THIS DOES NOT RESOLVE, stated because the exclusion hides it:
 * a stored broken copy IS a duplicate derivation. The narrower fix is a manifest
 * that stores a command REGENERATING the broken copy from current source (a red-arm
 * manifest's `mutate.broken_from`); this line is scoped to
 * this directory so it cannot quietly cover anything else.
 */
const RECORDED_ARM = /^scripts\/red-arms\//;

const files = trackedFiles((f) => f !== SELF && SCANNED.test(f) && !NOT_OURS.test(f) && !RECORDED_ARM.test(f));

const counted = new Map();
const sites = new Map();

for (const rel of files) {
  const text = readFileSync(join(ROOT, rel), 'utf8');
  const lines = text.split('\n');
  for (const [i, line] of lines.entries()) {
    FEATURE.lastIndex = 0;
    for (const m of line.matchAll(FEATURE)) {
      const key = `${m[1].toLowerCase()}-width: ${m[2]}px`;
      counted.set(key, (counted.get(key) ?? 0) + 1);
      if (!sites.has(key)) sites.set(key, []);
      sites.get(key).push(`${rel}:${i + 1}`);
    }
  }
}

// ponytail: only a SEEDED baseline makes zero suspicious. A repo that already
// had breakpoints does not lose all of them in one commit, so a seeded
// baseline going to zero is the walk breaking, not the tree changing. A repo
// that was never seeded (repo-gates ships an EMPTY baseline) may legitimately
// have none at all — a backend service with no CSS, say — and that is not a
// broken scanner. Upgrade path: once seeded, this reinstates the original
// die-on-zero protection unconditionally.
if (counted.size === 0 && Object.keys(baseline.perBreakpoint).length > 0) {
  die(
    'check-breakpoints is BROKEN — ZERO width media features found in the tree.',
    '',
    `The baseline beside this scan records ${baseline.baselineTotal} across`,
    `${Object.keys(baseline.perBreakpoint).length} breakpoint(s), and they do not disappear in one commit.`,
    'Either the scanned extensions changed, the tree moved, or the feature syntax',
    'did (CSS range syntax is not matched). Teach the scanner the new shape rather',
    'than letting an empty scan read as a clean one.',
  );
}
if (counted.size === 0) {
  console.log('breakpoints: 0 width media features found — nothing to hold yet.');
  // Nothing was compared with a baseline, so this run must not read as `ok`
  // in scripts/gates.sh: a `SKIP: ` last line is a `skip` row there.
  console.log('SKIP: 0 width media features in the tree and an empty baseline — nothing was held');
  process.exit(0);
}

/** Three sites, then a count — a breakpoint with many copies must not bury
 *  its own verdict under every path. */
const someSites = (key) => {
  const at = sites.get(key).slice(0, 3);
  const rest = sites.get(key).length - at.length;
  return at.join(', ') + (rest > 0 ? `, +${rest} more` : '');
};

const total = [...counted.values()].reduce((a, b) => a + b, 0);

// One pass: every unmet precondition together, and the stamp with the verdict.
// `writeDecision` REFUSES a dirty tree — that guard lives in ratchet.mjs so
// every write path gets it, not just this one. See its header.
const decision = writeDecision({
  argv: process.argv,
  previous: baseline.perBreakpoint,
  current: counted,
  allowlistPath: BASELINE,
  command: 'node scripts/check-breakpoints.mjs',
  unit: 'places written',
});
if (decision.write) {
  const stamp = decision.stamp;
  const perBreakpoint = {};
  for (const [key, n] of [...counted].sort()) perBreakpoint[key] = n;
  writeFileSync(
    join(ROOT, BASELINE),
    `${JSON.stringify({ _: baseline._, baselineTotal: total, baselineCommit: stamp, perBreakpoint }, null, '\t')}\n`,
  );
  console.log(`wrote ${BASELINE}: ${total} places across ${counted.size} breakpoints at ${stamp}.`);
  process.exit(0);
}

const failures = [];

for (const [key, n] of [...counted].sort()) {
  const allowed = baseline.perBreakpoint[key];
  if (allowed === undefined) {
    failures.push(
      `NEW BREAKPOINT  ${key}  (${n} place${n === 1 ? '' : 's'})`,
      `  at ${someSites(key)}`,
      '  A viewport breakpoint is a fact with no symbol, so nothing but this',
      '  gate holds it. Reuse one of the numbers already in the baseline, or —',
      `  if a new one really has to land — add it to ${BASELINE} with a reason.`,
    );
    continue;
  }
  if (n > allowed) {
    failures.push(
      `RATCHET BROKEN  ${key}  ${allowed} allowed, ${n} found`,
      `  at ${someSites(key)}`,
      '  The number may go down. It may not go up. Import or share the copy that',
      '  exists; a second place this number is written is a second place it can',
      '  be changed alone.',
    );
  } else if (n < allowed) {
    failures.push(
      `RATCHET SLACK  ${key}  ${allowed} allowed, ${n} found`,
      '  Copies went away — thank you. Commit that, then run',
      '  `node scripts/check-breakpoints.mjs --write` on the clean tree so the',
      '  baseline keeps describing it. That command cannot absorb an increase, and',
      '  it refuses to stamp a dirty tree.',
    );
  }
}

for (const key of Object.keys(baseline.perBreakpoint)) {
  if (counted.has(key)) continue;
  failures.push(
    `GONE  ${key}  (${baseline.perBreakpoint[key]} allowed, 0 found)`,
    '  The breakpoint is no longer written anywhere. Run --write on a clean tree',
    `  so ${BASELINE} stops claiming a number the tree does not contain.`,
  );
}

console.log(
  `breakpoints: ${total} place(s) across ${counted.size} distinct width breakpoint(s); ` +
    `baseline ${baseline.baselineTotal} at ${baseline.baselineCommit}.`,
);

if (failures.length > 0) {
  console.error('');
  for (const line of failures) console.error(line);
  console.error('');
  console.error("check-breakpoints FAILED. See this file's own header for what counts and why.");
  process.exit(1);
}
