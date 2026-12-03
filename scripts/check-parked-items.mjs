/**
 * PARKED-ITEM GATE — `node scripts/check-parked-items.mjs`.
 *
 * WHY THIS EXISTS. In the repo this came from, a lint config carried an
 * override whose own justification said "THIS ENTRY EXPIRES WITH THE FIX.
 * Branch <x> owns it; delete this override when that lands." That branch was
 * never created. The defect was fixed by another route, the rule stopped
 * firing on the file, and the override plus 25 lines of justification sat in
 * the config for weeks until a human happened to read them.
 *
 * THE DEFECT IS NOT "someone forgot". It is that the trigger was phrased against
 * a PLAN — "when branch X lands" — instead of against a CONDITION — "when the
 * rule stops firing on this file". A plan is a thing that can evaporate; when it
 * did, nothing was left that could be evaluated. The condition, meanwhile, had
 * been true for weeks and nobody could tell, because nothing in this repo could
 * read a sentence and decide whether it had come true.
 *
 * SO THE SYNTAX IS THE MECHANISM. A parked item here carries a machine-checkable
 * condition, in a grammar this file defines and `docs/PARKED.md` documents. A
 * condition that does not parse is REFUSED — which is how "when branch X lands"
 * gets refused, for free, at the moment someone types it: there is no production
 * in the grammar that a branch name fits.
 *
 * WHEN A CONDITION IS SATISFIED, THIS GATE FAILS. That is the inversion that
 * matters. Every other gate in this set fails when the tree is wrong; this one
 * fails when the tree has become RIGHT and the paperwork has not caught up. A
 * suppression that suppresses nothing, a workaround whose bug is fixed, a
 * caveat whose measurement has landed — each is a live claim about this system
 * that is no longer true, which is `description-drift`'s most dangerous species.
 *
 * WHAT IT IS BLIND TO — say it, do not let the green tick imply more:
 *   - Items that carry no marker. The untagged scan below runs over
 *     SUPPRESSION_FILES only (the lint configs and the ratchet allowlists,
 *     where the exhibit lived and where a deferral is always a suppression with
 *     a retirement condition). A `follow-up` written into a source comment or
 *     a spec is invisible here, deliberately: a repo-wide deferral-word scan
 *     fired on ~1400 lines of narrative prose where it was measured, and a gate
 *     that fires constantly is a gate that gets bypassed.
 *   - Whether the prose is TRUE. `condition: after:2026-01-01` next to a
 *     description of something entirely different parses, evaluates, and ripens
 *     on schedule. The condition is checkable; the claim it is attached to is
 *     not, same as every other description in a repo.
 *   - `human` items, by construction. They never ripen. Each one is LISTED by
 *     file and line on every run — not refused anywhere, because a refusal with
 *     no checkable alternative to offer manufactures proxy conditions, and a
 *     proxy dressed as an identity is the lookalike-predicate defect: a check
 *     that accepts something shaped like the real thing.
 *   - Anything only eslint enforces. `oxlint-quiet` and `biome-quiet` shell
 *     tools that answer in ~0.2s. The eslint equivalent would put a second
 *     whole-repo eslint pass on the push path — measured over `tests/` alone it
 *     costs more than everything else here — so eslint-shaped conditions are
 *     `human` today and say why on the line.
 *
 * THE CANARY. `docs/PARKED.md` carries one marker whose condition is a date far
 * enough out that it cannot ripen. If the scan does not find it, the walk is
 * broken and this exits 1 rather than reporting a clean board — the failure
 * mode of a discovery check that found nothing and said nothing (measured in
 * the repo this came from: ~8 hours of green over a dead test suite), applied
 * to itself. "Found no ripe items" and "found nothing at all" must never print
 * the same way.
 *
 * WHAT A FRESH INSTALL LOOKS LIKE. The board ships empty and its baseline at
 * 0 rows, so an empty board is the unseeded state, not a broken one: the
 * empty-board BROKEN below fires only once the baseline has recorded rows. A
 * run with no board rows, no marker but the canary and no suppression file to
 * scan measured nothing, and says so on a `SKIP:` last line.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BOARD_SNAPSHOT, MAIN_BRANCH, parseSnapshot, snapshotRemedy } from './lib/board.mjs';
import { git, headBranch, repoRoot } from './lib/git-env.mjs';
import { classifyBoard, makeEvaluator, parseCondition } from './lib/parked-evaluate.mjs';
import { selfCheck } from './lib/parked-selfcheck.mjs';
import { writeDecision } from './lib/ratchet.mjs';

const ROOT = repoRoot();

/**
 * A RIPE ROW ON A LANE STAYS RED; only the advice changes. Board writes are
 * made on the main branch only (`docs/PARKED.md`), so a lane whose fix ripens a row
 * cannot close it — and must not be told to. The red is honest: the row IS
 * ripe in this tree. The advice is to record the close where it is applied
 * from. The main branch is detected by full ref, through the one helper
 * `board-sync` uses.
 */
const ON_MAIN = headBranch(ROOT).branch === MAIN_BRANCH;

/** The marker. Uppercase and bracketed so it cannot collide with prose. */
/**
 * EVERY marker on a line, not the first. `g` + a lookahead that stops the prose
 * capture at the next `PARKED[` instead of `(.*)$` swallowing it.
 *
 * It had to become all-of-them because of where some suppressions live: a JSON
 * allowlist's note field is ONE physical line carrying several paragraphs, so a
 * second parked item in the same note was invisible here — and the untagged
 * scan below could not catch it either, since that skips any line containing
 * `PARKED[` at all. One deferral per line was an assumption about formatting,
 * not about parked items, and a JSON allowlist is the file that found it: it
 * grew a second deferral inside the note that already carried the first one's
 * marker.
 */
const MARKER = /PARKED\[([^\]]*)\]\s*(.*?)(?=\s*PARKED\[|$)/g;

/** Documented in `docs/PARKED.md`; that file's canary is what proves this runs. */
const DOC = 'docs/PARKED.md';
const CANARY_CONDITION = 'after:2099-01-01';

/**
 * Where an UNTAGGED deferral is a hard error. Scoped, not repo-wide: see the
 * blindness list above. Everything here is a suppression or a baseline — a place
 * whose entire purpose is "this is allowed for now", which is a parked item
 * whether or not it says so.
 *
 * Written by the installer: the lint configs and ratchet allowlists that
 * existed when it ran. A file named here and not tracked FAILS (below), so a
 * rename cannot quietly drop a file out of the scan; a suppression file added
 * later is yours to add.
 */
const SUPPRESSION_FILES = [
  '.oxlintrc.json',
  'biome.json',
  'scripts/test-clone-allowlist.json',
  'scripts/type-laundering-allowlist.json',
  'scripts/e2e-baseline.json',
];

/**
 * The words that mean "later". Deliberately narrow: `owed` and `not done` are
 * omitted because, where this was measured, they overwhelmingly described
 * verification debt in narrative, not a suppression, and SUPPRESSION_FILES is
 * where this scan runs.
 */
const DEFERRAL_WORDS =
  /\b(?:expires?|expiring|will expire|delete (?:this|it) (?:when|once)|remove (?:this|it) (?:when|once)|TODO|FIXME|for now, until|temporarily|follow-?up|deferred|parked)\b/i;

/**
 * A deferral word in the PAST or NEGATED is a record, not a deferral: "Was
 * DEFERRED (2026-07) … 0 remaining" and "the allowlist that could not expire"
 * are both correct prose that this scan would otherwise fire on forever. The
 * negation has to attach to the deferral word — a bare `not` anywhere on the
 * line would exempt "TODO: do not ship this" — which is the same discipline
 * the drift-referents test applies with its absence markers.
 */
const SETTLED =
  /\b(?:was|were|no longer|already|not|never)\s+(?:\w+\s+)?(?:deferred|expires?|expired|expire|parked|a TODO|remaining|done)\b/i;

/**
 * A path is not a sentence: a token that is exactly a tracked file (or the doc
 * named above) is dropped before the word scan, so a file named after a
 * deferral word, or a list of this gate's own scripts, is not read as prose. A
 * string that merely looks like a path, and names no tracked file, is kept.
 */
function withoutPaths(text, trackedFiles) {
  const unquoted = text.replace(/(["'`])([^"'`]*)\1/g, (q, _mark, path) => (trackedFiles.has(path) ? '' : q));
  return unquoted.replace(/[^\s"'`,;()[\]{}]+/g, (t) => (t === DOC || trackedFiles.has(t) ? '' : t));
}

const tracked = git(['ls-files'], {
  cwd: ROOT,
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
})
  .split('\n')
  .filter(Boolean);
const trackedSet = new Set(tracked);

/** Text this gate can read. Binaries and fixtures carry no markers. */
const TEXT = /\.(?:ts|tsx|js|mjs|cjs|svelte|css|md|json|jsonc|sh|yml|yaml|html)$/;

// --------------------------------------------------------------- scanning ---

/**
 * Markdown fences are skipped so `docs/PARKED.md` can show what a BAD marker
 * looks like without this gate reading the example as a real one. Without it the
 * documentation of the grammar could not contain the grammar.
 */
function linesOf(rel) {
  const raw = readFileSync(join(ROOT, rel), 'utf8').split('\n');
  if (!rel.endsWith('.md')) return raw.map((text, i) => ({ text, line: i + 1 }));
  const out = [];
  let fenced = false;
  for (let i = 0; i < raw.length; i++) {
    if (/^\s*```/.test(raw[i])) {
      fenced = !fenced;
      continue;
    }
    if (!fenced) out.push({ text: raw[i], line: i + 1 });
  }
  return out;
}

/** @returns {{rel:string,line:number,condition:string,prose:string}[]} */
function findMarkers() {
  const found = [];
  for (const rel of tracked) {
    if (!TEXT.test(rel)) continue;
    if (rel === 'scripts/check-parked-items.mjs') continue; // this file names the grammar
    let text;
    try {
      text = readFileSync(join(ROOT, rel), 'utf8');
    } catch {
      continue;
    }
    if (!text.includes('PARKED[')) continue;
    for (const { text: lineText, line } of linesOf(rel)) {
      for (const m of lineText.matchAll(MARKER)) {
        found.push({ rel, line, condition: m[1].trim(), prose: m[2].trim() });
      }
    }
  }
  return found;
}

// ------------------------------------------------------------- conditions ---

/**
 * The evaluator lives in `scripts/lib/parked-evaluate.mjs` (one evaluator, two
 * gates: `board-sync` asks it too). Bound here to this tree and its file list.
 */
const { evaluate, shallow: SHALLOW } = makeEvaluator({ root: ROOT, trackedSet });

// ------------------------------------------------------------------ board ---

/**
 * The board is the durable half of every deferral this project makes — a
 * scratchpad review report vanishes with its session, the board does not. So
 * the board is measured here, on the same two axes and with the same RATCHET
 * rule `scripts/lib/ratchet.mjs` already applies to clones and laundering:
 * a count may go DOWN, never up.
 *
 * `openRows` is the size of the board. In the repo this came from, a Markdown
 * board went 1420 -> 3858 lines in twelve days with nothing printing how big
 * it was.
 *
 * `rowsWithoutCondition` is the useful half. A row that says what it is, what
 * happens on silence and what that costs — but not what would make it stop
 * being open — is the exact shape of the exhibit: a deferral with no trigger.
 *
 * ── THE BOARD IS NOT MARKDOWN ─────────────────────────────────────────────
 *
 * A board row is a `bd` issue labelled `board`, its four cells in metadata,
 * and this gate reads the tracked projection of those issues —
 * `docs/board.jsonl`, written and checked against `bd` by
 * `scripts/board-sync.mjs`. `scripts/lib/board.mjs` owns the format and why it
 * is a tracked file and not a `bd` call. Where this was measured, the board
 * had been the four-column tables of a Markdown file, and nearly every defect
 * its reader ever had was a defect of reading Markdown: a table header nothing
 * keyed on, `\|` read as a cell break, a three-column table read as a
 * malformed cell. Board membership is a `bd` LABEL, so there is no table
 * header to mis-key; and a cell is a JSON string, so there is no pipe to
 * escape.
 *
 * The classification (`classifyBoard`): a backticked condition is unwrapped,
 * prose outside the backticks is MALFORMED and counts as no condition, a
 * condition the grammar refuses counts as no condition. Two more refusals:
 *   - a condition still carrying the Markdown escape `\|` is refused by name.
 *     Metadata is not Markdown; `gone:<path>\|<re>` there names a path ending
 *     in a backslash, which reads as a false ripe.
 *   - a row missing `what`, `default` or `cost` fails the gate.
 *     `docs/PARKED.md` says a row owes four cells. Not ratcheted: the board
 *     starts empty, so there is no grandfathered row to hold.
 */
const BOARD = BOARD_SNAPSHOT;
const BOARD_BASELINE = 'scripts/board-baseline.json';

// ------------------------------------------------------------------- main ---

const markers = findMarkers();
const failures = [];

// The walk proved itself, or nothing below it means anything.
if (!markers.some((m) => m.rel === DOC && m.condition === CANARY_CONDITION)) {
  console.error(`check-parked-items is BROKEN — the canary in ${DOC} was not found.`);
  console.error('');
  console.error(`${DOC} carries \`PARKED[${CANARY_CONDITION}]\` precisely so that a`);
  console.error('scan finding nothing cannot read as a board with nothing on it. Either');
  console.error('the marker syntax changed, the fence-skipping ate it, or the walk');
  console.error('stopped walking.');
  process.exit(1);
}

/**
 * `human` items are the escape hatch, and a bypass that leaves no trace is a
 * forgery (`scripts/gates.sh` records every BYPASS in its stamp for that
 * reason). They are not REFUSED anywhere — a refusal with no checkable
 * alternative to offer just manufactures proxy conditions, and a proxy dressed
 * as an identity is the lookalike-predicate defect. They are LISTED,
 * every run, by file and line, so choosing one over a checkable condition is a
 * thing a reviewer sees rather than a thing they would have to go looking for.
 */
const humans = [];
/** Conditions this CHECKOUT cannot decide (a shallow clone). Reported, never failed. */
const unknowable = [];
let pending = 0;
for (const m of markers) {
  const refusal = parseCondition(m.condition);
  if (refusal) {
    failures.push(
      `${m.rel}:${m.line}  condition NOT CHECKABLE`,
      `  stated:  "${m.condition}"`,
      `  why:     ${refusal}`,
      '  → restate it as something this gate can evaluate, or the item will rot the',
      '    way the .oxlintrc.json override did.',
      '',
    );
    continue;
  }
  if (!m.prose) {
    failures.push(
      `${m.rel}:${m.line}  marker carries NO DESCRIPTION`,
      `  stated:  "PARKED[${m.condition}]" and nothing else`,
      '  → say what is parked, on the same line. A condition with no claim attached',
      '    tells the next reader nothing about what retiring it means.',
      '',
    );
    continue;
  }
  const { state, checked } = evaluate(m.condition);
  if (state === 'human')
    humans.push(`${m.rel}:${m.line}  ${m.prose.length > 160 ? `${m.prose.slice(0, 160)}…` : m.prose}`);
  else if (state === 'pending') pending++;
  else if (state === 'unknowable') {
    unknowable.push(`${m.rel}:${m.line}  condition NOT EVALUABLE HERE — ${checked}`);
  } else if (state === 'broken') {
    failures.push(
      `${m.rel}:${m.line}  condition NOT EVALUABLE`,
      `  stated:  "${m.condition}"`,
      `  checked: ${checked}`,
      '  → the condition parses but names something this repo does not have, so it',
      '    can never come true and can never be seen not to. That is the exhibit',
      '    with better grammar. Fix the path, or install the tool it asks.',
      '',
    );
  } else {
    failures.push(
      `${m.rel}:${m.line}  condition SATISFIED`,
      `  stated:  "${m.prose}"`,
      `  checked: ${checked}`,
      '  → retire the entry, or restate the condition',
      '',
    );
  }
}

// Untagged deferrals, in the narrow set of files where one is always a
// suppression. This is the half that catches the NEXT exhibit at the moment it
// is typed, rather than the ones already wearing a marker.
for (const rel of SUPPRESSION_FILES) {
  if (!trackedSet.has(rel)) {
    failures.push(
      `SUPPRESSION_FILES names ${rel}, which is not tracked.`,
      '  → it was renamed or deleted; fix this list in scripts/check-parked-items.mjs.',
      '  An unchecked file in a list of checked files reads as coverage nobody has.',
      '',
    );
    continue;
  }
  for (const { text, line } of linesOf(rel)) {
    if (text.includes('PARKED[')) continue;
    if (SETTLED.test(text)) continue;
    // A line POINTING AT a file is not a deferral, `docs/PARKED.md` included:
    // without this, citing the grammar fails the gate that describes it.
    const hit = DEFERRAL_WORDS.exec(withoutPaths(text, trackedSet));
    if (!hit) continue;
    failures.push(
      `${rel}:${line}  deferral with NO CONDITION`,
      `  says:    ${text.trim().slice(0, 140)}`,
      `  word:    "${hit[0]}"`,
      `  → add a PARKED[<condition>] marker on this line (grammar: ${DOC}), or drop`,
      '    the word. This file is a suppression list; "later" here needs a trigger.',
      '',
    );
  }
}

// The board, as a ratchet. `--write` may only lower these, the same rule
// scripts/lib/ratchet.mjs applies to every other baseline in this set.
const baseline = JSON.parse(readFileSync(join(ROOT, BOARD_BASELINE), 'utf8'));
// The gate checks ITSELF before it checks anything else. A few milliseconds,
// and it runs wherever this gate runs — see scripts/lib/parked-selfcheck.mjs for
// why it is inline rather than a gate row of its own.
try {
  selfCheck({ classifyBoard, evaluate, parseCondition, shallow: SHALLOW, makeEvaluator, withoutPaths, DEFERRAL_WORDS });
} catch (err) {
  console.error('check-parked-items is BROKEN — its own self-check failed.');
  console.error('');
  console.error(err instanceof Error ? err.message : String(err));
  console.error('');
  console.error('Every assertion in that file is a defect this gate has actually shipped.');
  console.error('A verdict from a gate whose own parser is wrong measures nothing.');
  process.exit(1);
}

// ── THE SNAPSHOT IS READ STRICTLY, or nothing below it means anything ──────
//
// `parseSnapshot` refuses every deviation from what `board-sync --write` emits.
// A board this gate cannot read must not be reported on, and a MISSING snapshot
// is the same claim: the board did not empty itself.
let boardText;
try {
  boardText = readFileSync(join(ROOT, BOARD), 'utf8');
} catch {
  console.error(`check-parked-items is BROKEN — ${BOARD} cannot be read.`);
  console.error('');
  console.error('The board lives in bd and every gate reads it from that tracked snapshot.');
  for (const l of snapshotRemedy(ON_MAIN)) console.error(l);
  process.exit(1);
}
const snapshot = parseSnapshot(boardText);
if (snapshot.errors.length > 0) {
  console.error(`check-parked-items is BROKEN — ${BOARD} is not what board-sync writes:`);
  for (const e of snapshot.errors.slice(0, 10)) console.error(`  ${e}`);
  console.error('');
  for (const l of snapshotRemedy(ON_MAIN)) console.error(l);
  process.exit(1);
}
const board = classifyBoard(snapshot.records);

// ── THE BOARD WALK PROVES ITSELF, exactly as the marker walk above does ──────
//
// Without this the accounting is VACUOUSLY SATISFIABLE: an empty snapshot gives
// openRows, boardPending, humanRows and withoutCondition all zero, the tally
// computes 0 === 0, both down-only ratchets accept 0, and the gate prints
// `ok 0 open board rows` and exits GREEN — the discovery failure this file's
// header cites. "Found no ripe rows" and "found no rows" must never print the
// same way.
//
// ONLY ONCE THE BASELINE HOLDS ROWS. The board ships empty with a baseline of
// 0, and a board that has never held a row is the unseeded state, not a broken
// projection: there is nothing it could have lost. That run is not reported as
// a pass either — it ends on a `SKIP:` line when nothing else was measured.
//
// THE COST, stated: a board legitimately drained to zero rows after the
// baseline recorded some meets this die, and it must not be a dead end. The
// default stays (a snapshot written from the wrong bd database looks exactly
// like this), and the way out is explicit and greppable:
//
//     node scripts/check-parked-items.mjs --write --accept-empty-board="<why>"
//
// on a clean tree. The reason is required and is written into the baseline's
// `note` field, so the diff that empties the board carries its own review.
const EMPTY_FLAG = '--accept-empty-board';
const emptyArg = process.argv.find((a) => a === EMPTY_FLAG || a.startsWith(`${EMPTY_FLAG}=`));
const emptyReason = emptyArg === undefined ? null : emptyArg.slice(EMPTY_FLAG.length + 1).trim();
if (emptyArg !== undefined && !process.argv.includes('--write')) {
  console.error(`${EMPTY_FLAG} qualifies \`--write\`; it does nothing on its own.`);
  process.exit(1);
}
if (emptyArg !== undefined && !emptyReason) {
  console.error(`${EMPTY_FLAG} needs a reason, written ${EMPTY_FLAG}="<why the board is empty>".`);
  console.error('It is recorded in the `note` field of the board baseline.');
  process.exit(1);
}
if (emptyArg !== undefined && board.openRows > 0) {
  console.error(`${EMPTY_FLAG} is for an EMPTY board, and ${BOARD} holds ${board.openRows} open row(s).`);
  process.exit(1);
}
const acceptEmpty = emptyArg !== undefined;
if (board.openRows === 0 && baseline.openRows > 0 && !acceptEmpty) {
  console.error(`check-parked-items is BROKEN — ${BOARD} holds 0 open rows.`);
  console.error('');
  console.error(`There were ${baseline.openRows} open rows at the baseline and boards do not`);
  console.error('empty themselves. Either the snapshot was written from the wrong bd database,');
  console.error('the `board` label was dropped, or the projection stopped projecting — and every');
  console.error('count this gate reports about the board would now be 0, which passes every check');
  console.error('below it. A run that measured nothing must not read as a clean one.');
  console.error('');
  console.error('If the board really is empty (every row closed in bd, and `node scripts/board-sync.mjs');
  console.error('--write` run on main), say so out loud, on a clean tree:');
  console.error(`    node scripts/check-parked-items.mjs --write ${EMPTY_FLAG}="<reason>"`);
  console.error("The reason is recorded in the baseline's `note` field.");
  process.exit(1);
}

// ── `--list-unconditioned`: THE DEBT MADE WORKABLE ──────────────────────────
//
// The accounting below prints how MANY rows carry no condition. It never printed
// WHICH, except as the first 8 offenders inside a failure block that only
// appears when the figure has already gone UP. So, where this was measured,
// the 32 grandfathered rows were countable and not enumerable, and a person
// who wanted to work them down had no list to work from. A number nobody can
// turn into rows is a number nobody can lower — which is the same shape as the
// exhibit this gate exists for: visible, and not actionable.
//
// `human` rows are listed by file and line on every run, on the argument that
// a bypass leaving no trace is a forgery. The conditionless rows are the larger
// bypass; this is that promise kept for them.
//
// It is a LISTING, not a verdict: it prints and exits 0, before the ratchet and
// before any failure, so it can be run on a red tree while working the debt
// down. The ratchet is unchanged and still the thing that gates.
if (process.argv.includes('--list-unconditioned')) {
  console.log(
    `${board.withoutCondition} of ${board.openRows} open ${BOARD} rows carry NO condition ` +
      `(baseline ${baseline.rowsWithoutCondition}). Each needs a condition from ${DOC}:`,
  );
  for (const o of board.offenders) console.log(`  ${o}`);
  console.log('');
  console.log(`${board.humanRows.length} further row(s) say \`human\` — listed by a plain run; they never ripen.`);
  process.exit(0);
}

// One pass: `writeDecision` reports every unmet precondition together (the
// dirty tree among them) and hands back the stamp with the verdict.
const decision = writeDecision({
  argv: process.argv,
  previous: { openRows: baseline.openRows, rowsWithoutCondition: baseline.rowsWithoutCondition },
  current: { openRows: board.openRows, rowsWithoutCondition: board.withoutCondition },
  allowlistPath: BOARD_BASELINE,
  unit: 'board rows',
  command: 'node scripts/check-parked-items.mjs',
});
if (decision.write) {
  const record = {
    _: baseline._,
    openRows: board.openRows,
    rowsWithoutCondition: board.withoutCondition,
    baselineCommit: decision.stamp,
  };
  if (acceptEmpty) record.note = `${EMPTY_FLAG}: ${emptyReason}`;
  writeFileSync(join(ROOT, BOARD_BASELINE), `${JSON.stringify(record, null, '\t')}\n`);
  console.log(`wrote ${BOARD_BASELINE}: ${board.openRows} open rows, ${board.withoutCondition} without a condition.`);
  process.exit(0);
}

if (board.openRows > baseline.openRows) {
  failures.push(
    `${BOARD} has GROWN — ${board.openRows} open rows, baseline ${baseline.openRows}.`,
    '  The number may go down. It may not go up: a board nothing prints the size of',
    '  grows unseen.',
    ...(ON_MAIN
      ? [
          '  → close rows in bd and re-sync (`node scripts/board-sync.mjs --write`), or raise with',
          '    node scripts/check-parked-items.mjs --write --raise-baseline and a reason.',
        ]
      : [
          "  → a lane does not close rows: list closes under `## Board changes owed` in this lane's",
          '    report (docs/PARKED.md), or raise with --write --raise-baseline and a reason.',
        ]),
    '',
  );
}
if (board.withoutCondition > baseline.rowsWithoutCondition) {
  failures.push(
    `${BOARD} gained a row with NO CONDITION — ${board.withoutCondition}, baseline ${baseline.rowsWithoutCondition}.`,
    '  Every open row needs four cells: what it is, the default on silence, the cost',
    `  if that default is wrong, and a condition from ${DOC} in board.condition.`,
    '  A row with the first three and not the fourth is the exhibit in table form.',
    '',
    ...board.offenders.slice(0, 8).map((o) => `  ${o}`),
    '',
    ...(ON_MAIN
      ? ['  → bd update <id> --metadata \'{"board.condition":"…"}\', then node scripts/board-sync.mjs --write.']
      : [
          '  → a lane does not edit board rows: list the condition under `## Board changes owed`',
          `    in this lane's report (docs/PARKED.md); ${MAIN_BRANCH} applies it after the merge.`,
        ]),
    '',
  );
}

// ── Every open row owes FOUR cells, not one ──────────────────────────────────
// Not ratcheted: the board starts empty, so this is a plain refusal. See the
// board section above.
if (board.missingCells.length > 0) {
  failures.push(
    `${BOARD} has ${board.missingCells.length} empty or missing cell(s) — a row owes what it is, the`,
    '  default on silence and the cost of that default being wrong, as well as a condition.',
    ...board.missingCells.map((m) => `  ${m}`),
    '',
  );
}

// ── Board rows are EVALUATED, not merely parsed ─────────────────────────────
//
// Where this was measured, a board condition was once checked for GRAMMAR and
// never run. The grammar half does real work — it is what refuses "when branch X lands" at the
// moment someone types it — but it is the half that catches a bad promise, not
// the half that catches a kept one. `docs/PARKED.md`'s founding incident is a
// condition that had been TRUE for weeks with nothing able to notice, and a
// board that only parses reproduces exactly that for every row on it.
let boardPending = 0;
/** Rows whose condition came TRUE, or cannot be evaluated: a bucket of their own,
 *  because a row in neither `pending` nor `human` nor `conditionless` makes the
 *  tally short and the accounting then reports BROKEN over a real finding —
 *  measured, the first time a board row was made to ripen. */
// ── TWO ROWS MAY NOT SHARE ONE CONDITION, and this fails OPEN without it ──
//
// Measured in the repo this came from. Two open rows both carried one
// `gone:<file>|<function name>`: one defect whose fix renames that function,
// and a separate defect that merely lives in the same file. Renaming the
// function ripened BOTH — so a row whose work had not started was reported as
// "close this row".
//
// That is the fail-open direction this whole file exists to forbid, and it is
// invisible to every other check here: each condition is individually
// well-formed, correctly aimed at a real referent, and honestly satisfied. The
// defect is only visible BETWEEN rows.
//
// ONLY `gone:` IS CHECKED, and the other two forms are exempt BY MEASUREMENT,
// not by caution. Narrowing this was the second half of the work: the first
// version flagged all three forms and immediately reported two deliberate,
// documented sharings, which is a gate that would be bypassed on day one.
//
//  - `after:<date>` was shared by TWELVE rows on purpose: "a single shared date
//    means one deliberate board review rather than fifteen dribbled ones." A
//    date pins nothing to a referent, so sharing one cannot mis-ripen anything
//    — every one of those rows is re-read together.
//  - `atmost:` is a RATCHET MILESTONE and is legitimately shared: two rows
//    waited on one failure count reaching 0, and NEITHER fix alone gets the
//    number to 0, so neither can retire the other.
//  - `gone:` is the one that is an IDENTITY CLAIM about a specific deletion.
//    Two rows claiming the same deletion means at most ONE of them is aimed at
//    it; the other is aimed at a SPELLING that happens to live nearby, which is
//    exactly what docs/PARKED.md's "AIM THE CONDITION AT THE DEFECT, NOT AT A
//    SPELLING OF IT" forbids. This check is that section, enforced between rows
//    instead of within one.
{
  const byCondition = new Map();
  for (const row of board.conditioned) {
    const key = row.condition.trim();
    if (!key.startsWith('gone:')) continue;
    if (!byCondition.has(key)) byCondition.set(key, []);
    byCondition.get(key).push(row.id);
  }
  const shared = [...byCondition.entries()].filter(([, lines]) => lines.length > 1);
  if (shared.length > 0) {
    for (const [condition, lines] of shared) {
      console.error(`${BOARD}  SHARED CONDITION on rows ${lines.join(', ')} — ${condition}`);
      console.error(
        '  One fix would ripen all of them. If that is true they are ONE row; if it is',
        '\n  not, each needs a condition naming its OWN defect. A condition shared by two',
        '\n  fixes identifies neither, and the row whose work is undone retires silently.',
      );
    }
    process.exit(1);
  }
}

const RIPE_ADVICE = ON_MAIN
  ? [
      '  → close the row (bd close <id> --reason "<what closed it>") and re-sync',
      '    (node scripts/board-sync.mjs --write), or restate the condition.',
    ]
  : [
      `  → this is a lane, and board writes are made on ${MAIN_BRANCH} only. List this close under`,
      "    `## Board changes owed` in the lane's report, with the fixing commit;",
      `    ${MAIN_BRANCH} applies it with bd after the merge. Or restate the condition (same list).`,
    ];

let boardRipe = 0;
for (const row of board.conditioned) {
  const { state, checked } = evaluate(row.condition);
  const what = row.what.length > 110 ? `${row.what.slice(0, 110)}…` : row.what;
  if (state === 'pending') {
    boardPending++;
    continue;
  }
  if (state === 'unknowable') {
    // Counted with the pending ones so the tally still accounts for every
    // row, and listed separately so nobody reads it as "checked".
    boardPending++;
    unknowable.push(`${BOARD} ${row.id}  condition NOT EVALUABLE HERE — ${checked}`);
    continue;
  }
  boardRipe++;
  failures.push(
    `${BOARD} ${row.id}  board condition ${state === 'broken' ? 'NOT EVALUABLE' : 'SATISFIED'}`,
    `  row:     ${what}`,
    `  stated:  "${row.condition}"`,
    `  checked: ${checked}`,
    ...(state === 'broken'
      ? ['  → fix the condition; an unevaluable one is a row with no trigger wearing the costume of one.']
      : RIPE_ADVICE),
    '',
  );
}

// ── THE ACCOUNTING AND THE LISTINGS RUN ON BOTH PATHS ───────────────────────
//
// Where this was measured they once sat BELOW `process.exit(1)`, so on a RED
// run there was no marker `human` list, no board `human` list, no accounting
// assertion, and a FAILED line quoting marker counts only — silent about 65
// board rows, 12 of them `human` and 51 with no condition at all.
//
// That is the forgery gap closed on the green path and left open on the path a
// human actually reads. `docs/PARKED.md` argues a bypass leaving no trace is a
// forgery; a bypass that leaves a trace only when nothing else is wrong is the
// same forgery with better manners. Everything below prints first, whatever the
// verdict turns out to be.

// The three figures are not the same shape: a checkable row was RUN and is not
// yet ripe; a `human` row can never ripen and is listed instead; a row with no
// condition at all was read for grammar and nothing more. A green line that
// lets a reader believe 65 rows were evaluated claims 63 measurements nobody
// took, which is the species of drift this gate exists to catch.
//
// They are asserted to ACCOUNT FOR the board, because a summary that does not
// add up is how a whole category goes missing from a report without anybody
// noticing — the board's `human` rows were exactly that until this line existed.
// (The walk itself is proved above; this only checks the buckets agree.)
const tally = boardPending + boardRipe + board.humanRows.length + board.withoutCondition;
if (tally !== board.openRows) {
  console.error(
    `check-parked-items is BROKEN — ${board.openRows} open rows but ${tally} accounted for` +
      ` (${boardPending} pending + ${boardRipe} ripe/unevaluable + ${board.humanRows.length} human + ${board.withoutCondition} conditionless).`,
  );
  process.exit(1);
}

// `ok` is a VERDICT word and only a green run may use it; a red run prints the
// same figures under `--` so the lines cannot be quoted out of context as a
// pass. Same information either way.
const red = failures.length > 0;
const tag = red ? '--' : 'ok';
const say = (line) => (red ? console.error : console.log)(`${tag}  ${line}`);
say(`${markers.length} parked item(s): ${pending} pending, ${humans.length} human (never ripens).`);
for (const h of humans) say(`  human  ${h}`);
say(
  `${board.openRows} open board rows, was ${baseline.openRows}; ` +
    `${board.withoutCondition} carry no condition, was ${baseline.rowsWithoutCondition}.`,
);
say(
  `${boardPending} board row(s) EVALUATED and not yet ripe; ` +
    (boardRipe > 0 ? `${boardRipe} RIPE or unevaluable (listed above); ` : '') +
    `${board.humanRows.length} \`human\` (never ripens, listed below); ` +
    `${board.withoutCondition} with NO condition — never checked, grammar only.`,
);
for (const r of board.humanRows) {
  say(`    human  ${BOARD} ${r.id}  ${r.what.length > 150 ? `${r.what.slice(0, 150)}…` : r.what}`);
}
if (unknowable.length > 0) {
  say(
    `${unknowable.length} condition(s) NOT EVALUABLE HERE — a shallow clone cannot answer ` +
      `"was this path ever tracked". The deciding run is a full checkout.`,
  );
  for (const u of unknowable) say(`  unknowable  ${u}`);
}

if (failures.length > 0) {
  console.error('');
  for (const line of failures) console.error(line);
  console.error(
    `check-parked-items FAILED — ${markers.length} marker(s) scanned, ${pending} still pending, ` +
      `${humans.length} human; board ${board.openRows} rows, ${boardPending} evaluated, ` +
      `${board.humanRows.length} human, ${board.withoutCondition} with no condition.`,
  );
  process.exit(1);
}

// A GREEN THAT MEASURED NOTHING IS NOT `ok`. An unseeded board (0 rows, a
// baseline of 0), no marker but this gate's own canary, and no suppression file
// to scan: nothing here was a claim about this repo. `scripts/gates.sh` renders
// a `SKIP:` last line as a `skip` row and records it in its stamp.
if (
  board.openRows === 0 &&
  SUPPRESSION_FILES.length === 0 &&
  markers.every((m) => m.rel === DOC && m.condition === CANARY_CONDITION)
) {
  console.log(
    'SKIP: nothing to hold yet — 0 board rows (baseline 0), no parked marker but the canary, no suppression file',
  );
}
