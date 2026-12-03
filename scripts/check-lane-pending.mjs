/**
 * LANE-PENDING GATE — `node scripts/check-lane-pending.mjs`, row `lane-pending`
 * in `scripts/gates.sh`.
 *
 * WHY THIS EXISTS. In the origin repo a lane landed its report under
 * `docs/lanes/` with four sections reading, verbatim:
 *
 *     MEASUREMENTS PENDING — this file is filled in as each run lands. Do not
 *     read a claim out of it that carries no run behind it.
 *
 * while a script in the same branch already asserted `~38 seconds (measured)`
 * in a comment. Neither statement was wrong. The doc was simply never filled in
 * after the runs happened, and the next agent to need those numbers re-derived
 * every one of them from scratch. That is the cost this gate exists to stop: a
 * placeholder outliving the measurement it was a placeholder FOR, silently,
 * because a placeholder looks exactly like prose to every other gate.
 *
 * ── WHAT IT SCANS, and why it reads the INDEX and not the filesystem ───────
 *
 * Every `.md` file git TRACKS under `docs/lanes/`, at any depth (a lane that
 * keeps its artefacts in a subdirectory is not a blind spot behind a confident
 * "N lane doc(s)" line).
 *
 * `git ls-files`, not `readdirSync`. Off the index, a scratch `.md` an agent
 * left in `docs/lanes/` would turn this gate red in that one worktree while
 * `git status` read clean (an ignored path) and NO COMMIT could fix it — only
 * deleting an untracked file. Reading the index makes this gate see exactly
 * what CI sees, and makes an untracked file a non-event.
 *
 * NOTHING TO SCAN IS A SKIP, NOT A PASS. With no `docs/lanes/` directory, or
 * one that tracks no `.md`, the gate has measured nothing; it says so in a
 * last line beginning `SKIP: `, which `scripts/gates.sh` renders as `skip`
 * rather than `ok`. A run that measured nothing must not read as a clean one.
 *
 * Measured in the origin repo over 25 tracked lane docs: 0 markers, 0.07s wall
 * (median of 5, node start and the `git ls-files` subprocess included).
 *
 * ── DESIGN CALL 1: which markers, and why these three ──────────────────────
 *
 * MARKERS = PENDING · TBD · TODO(measure) — ALL-CAPS, CASE-SENSITIVE, whole
 * word (TODO(measure) is matched literally).
 *
 * Case-sensitivity is not stylistic, it is the difference between a gate and a
 * nuisance. Measured over those 25 lane docs: a case-INSENSITIVE /pending/
 * matches 15 of them, 205 occurrences — "pendingCommitRev", "pending edits",
 * "commitPendingToWorker". A gate that fires on 15 of 25 healthy documents is a
 * gate that gets bypassed within a day, and a bypassed gate measures nothing at
 * all. ALL-CAPS `PENDING` matched none of them.
 *
 * `TBD` and `TODO(measure)` also matched none; they are here because they are
 * the two other spellings of the SAME sentence — "a number belongs here and I
 * have not taken it yet" — and adding them costs nothing while the count is
 * zero. Adding them later, after one had landed, would cost a ratchet.
 *
 * BARE `TODO` IS DELIBERATELY NOT A MARKER. It means something else everywhere:
 * work owed SOMEWHERE, by someone, eventually. That is a board item, and
 * `parked-items` / `review-undone` already own it. This gate is narrower and
 * should stay narrow: the marker has to say "a MEASUREMENT is owed HERE, in
 * this sentence, in place of a number that should be in it". `TODO(measure)`
 * says that; `TODO` does not. A gate that means two things is a gate whose
 * green means neither.
 *
 * ── DESIGN CALL 2: how a lane doc quotes a marker ──────────────────────────
 *
 * ONLY INSIDE A FENCED CODE BLOCK. Not inline backticks, not an indented
 * block, not prose.
 *
 * This exemption is forced: a gate's inversion output belongs, verbatim, in the
 * lane doc that ships it — and this gate's refusal output necessarily NAMES the
 * marker it refused. Without a quoting form, the gate's own verdict file could
 * not be written, which is the gate failing on the honest act it was built to
 * reward.
 *
 * Why a fence and not inline backticks: the failure form this was built for is
 * a table cell or a section body that says `PENDING` and nothing else, and a
 * cell can carry inline backticks trivially — exempting them would exempt the
 * exact shape being banned. A cell cannot carry a fenced block.
 *
 * THE FENCE RULE IS CommonMark's, NOT "a line starting with three backticks".
 * The first spelling of this gate tested `/^\s*```/` and toggled a boolean,
 * which had three defects that a code review found and the arms had not:
 *
 *   1. A 4-backtick block wrapping a 3-backtick line — the ORDINARY way to
 *      quote a fence in markdown, and therefore reachable by accident — toggled
 *      three times. TWO such blocks in one file summed to even, the file ended
 *      "not fenced" so the unterminated-fence refusal never fired, and every
 *      line BETWEEN the two blocks was silently exempt. Section-spanning, and
 *      no arm covered it.
 *   2. An indented ``` pair (4+ spaces) exempted prose that RENDERS as an
 *      ordinary paragraph, so the "a fence is visible in review" argument did
 *      not hold for that shape at all.
 *   3. A marker sharing a line with a delimiter was never scanned, because the
 *      toggle `continue`d before the marker loop.
 *
 * So: an opening fence is 3+ backticks OR 3+ tildes, indented less than 4
 * spaces, and — for backticks — carrying no backtick in its info string; it
 * RECORDS its character and its length; only a delimiter of the same character,
 * at least that long, with nothing after it, closes it. That one change kills
 * all three, and makes `~~~` quoting work correctly rather than false-positive.
 *
 * The info-string clause is the same defect found a second time, by a second
 * review pass, in the FIXED rule: without it, a paragraph beginning with an
 * inline ```` ```token``` ```` opened a fence over prose that CommonMark
 * renders as ordinary text. Every relaxation of this rule has turned out to
 * exempt something that renders as prose, which is why the rule is now the
 * spec's and not an approximation of it.
 *
 * THE OPENING DELIMITER LINE IS SCANNED; the closing one is not. A marker in an
 * info string (```` ```PENDING ````) is a marker in prose, not a quotation, so
 * it is refused. A closing fence in CommonMark may carry nothing but the
 * delimiter and whitespace, so there is no line for a marker to hide on.
 *
 * NOT A LOOPHOLE, AND SAYING SO HONESTLY: someone determined to dodge this can
 * wrap an unfilled section in a fence. That is true and unavoidable — every
 * escape hatch is one. What it is not is SILENT: a real fence renders as a code
 * block, so the dodge shows up in review as monospaced text sitting where a
 * measurement belongs. The gate buys "you cannot do it by accident", never
 * "you cannot do it". An UNTERMINATED fence is a refusal, not an exemption: a
 * file ending inside one would otherwise silence every line after it.
 *
 * ONE NARROWING WAS CONSIDERED AND REJECTED: refusing a fence whose every
 * non-blank line is a bare marker, on the theory that a quotation has context
 * around it and a dodge does not. It buys nothing. The dodger writes
 * `runtime: PENDING` inside the fence and is exempt again, while the honest
 * case it breaks is real — a verdict file listing this gate's three markers as
 * three bare lines in a fence is exactly the shape that rule would refuse. A
 * heuristic that fails the honest case and not the dishonest one is worse than
 * the stated bypass.
 *
 * ── WHAT IT STRUCTURALLY CANNOT SEE ────────────────────────────────────────
 *
 * A section left blank rather than marked, prose that promises a number without
 * naming one, and a filled-in number that is WRONG. It checks that no sentence
 * still announces itself as unmeasured. It cannot check that a measurement
 * happened, and a green here is never evidence that one did.
 *
 * It does not read a lane doc that was never added to the index, by design
 * (see above) — an unwritten measurement is not a marker, and an untracked file
 * is not a claim anyone can merge.
 *
 * And it scans only `.md`. A tracked `.json` artefact under `docs/lanes/` is
 * measurement DATA, where the marker words could legitimately be values; prose
 * is where a placeholder lies.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { git, repoRoot } from './lib/git-env.mjs';
import { fencedLines } from './lib/md-fence.mjs';

const ROOT = repoRoot();
const REL = 'docs/lanes';
const LANES = join(ROOT, REL);

/** Design call 1. Case-sensitive, ALL-CAPS, whole word. See the header. */
const MARKERS = [
  { name: 'PENDING', re: /\bPENDING\b/ },
  { name: 'TBD', re: /\bTBD\b/ },
  { name: 'TODO(measure)', re: /TODO\(measure\)/ },
];

/**
 * Design call 2's mechanics live in `scripts/lib/md-fence.mjs`, not here.
 *
 * `check-review-undone.mjs` needs the identical rule for the identical reason —
 * its own verdict file has to quote the bullets it refuses — and two copies of a
 * CommonMark fence rule is one fact with two derivations. That module's header
 * carries all four defects the two review passes found against the versions this
 * file used to inline.
 */

if (!existsSync(LANES)) {
  console.log(
    `SKIP: no ${REL}/ directory — there are no lane docs to scan for unfilled-claim markers, so this measured nothing.`,
  );
  process.exit(0);
}

/** The INDEX, not the filesystem — see the header. Recursive by nature. */
const files = git(['ls-files', '-z', '--', REL], { cwd: ROOT, encoding: 'utf8' })
  .split('\0')
  .filter((f) => f.endsWith('.md'))
  .sort();

if (files.length === 0) {
  console.log(
    `SKIP: git tracks no .md file under ${REL}/ — a comparator with nothing to compare has not passed, it has measured nothing.`,
  );
  process.exit(0);
}

const failures = [];
let sites = 0;

for (const f of files) {
  const lines = readFileSync(join(ROOT, f), 'utf8').split('\n');
  const { exempt, unterminatedAt } = fencedLines(lines);

  for (let i = 0; i < lines.length; i++) {
    if (exempt.has(i)) continue; // Fenced content — and the closing line — are exempt.
    const line = lines[i];
    for (const m of MARKERS) {
      if (!m.re.test(line)) continue;
      sites++;
      failures.push(`${f}:${i + 1}  unfilled-claim marker ${m.name}`, `  says:  ${line.trim().slice(0, 150)}`, '');
    }
  }

  if (unterminatedAt !== null) {
    sites++;
    failures.push(
      `${f}:${unterminatedAt}  UNTERMINATED code fence`,
      '  → everything after it is exempt from this gate, silently. Close it.',
      '',
    );
  }
}

if (failures.length > 0) {
  console.error('');
  for (const line of failures) console.error(line);
  console.error('A marker is a placeholder for a measurement. Either take the measurement and');
  console.error('write the number, or say in plain prose what was NOT measured and why — a');
  console.error('sentence a reader can act on, rather than a word that outlives its run.');
  // NB: no line of this message may START with a fence delimiter, because a
  // lane doc quoting this output pastes it INSIDE one — a leading delimiter
  // here would close that fence early and silence the rest of the quoting file.
  console.error("To QUOTE a marker (this gate's own verdict file has to), put it inside a");
  console.error('fenced code block — three backticks on their own line, above and below.');
  console.error('Inline backticks do NOT exempt it: a table cell can carry those, and a');
  console.error('cell reading `PENDING` is the exact shape being refused.');
  console.error('');
  console.error(`check-lane-pending FAILED — ${sites} site(s) across ${files.length} lane doc(s).`);
  process.exit(1);
}

console.log(
  `ok  ${files.length} tracked lane doc(s) under ${REL}/ (all depths), no unfilled-claim markers (${MARKERS.map((m) => m.name).join(', ')}).`,
);
