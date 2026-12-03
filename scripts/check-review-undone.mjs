/**
 * REVIEW-UNDONE GATE — `node scripts/check-review-undone.mjs`, row
 * `review-undone` in `scripts/gates.sh`, and the `pre-merge-commit` hook in
 * `lefthook.yml`.
 *
 * WHY THIS EXISTS. In the origin repo, nine adversarial review reports were
 * written in one session, each ending in a "Deliberately left undone" section,
 * and nothing read any of them back. That is where a session's deferrals
 * actually go: not into the lint configs, not into the specs (historical by
 * genre), but into a report in a scratchpad directory that is deleted when the
 * session ends.
 *
 * SO THE DURABLE HALF IS THE BOARD. A scratchpad is session-scoped; the board
 * is durable — `bd` issues labelled `board`, read through the tracked snapshot
 * `docs/board.jsonl` (see `BOARD_CORPUS` below, and docs/PARKED.md for the
 * board itself). This gate refuses a merge while a report names an undone item
 * that has not been disposed of — landed on the board, fixed, or dismissed with
 * a reason.
 *
 * THE CONTRACT, and why it is a tag rather than a match. Matching a bullet's
 * prose against board rows by similarity would produce FALSE GREENS, which is
 * the one outcome worse than no gate: an item would read as transcribed because
 * some row shared enough words. So every bullet under an undone heading ends in
 * an explicit disposition:
 *
 *   -> board: "<phrase>"    the phrase must appear in the board corpus EXACTLY
 *                           ONCE, and be at least MIN_ANCHOR characters long
 *   -> fixed: <sha>         must be a commit reachable from HEAD — or, mid
 *                           merge, from any parent of the commit being made
 *   -> dismissed: <reason>  a non-empty reason, which is the review
 *
 * `board:` is the load-bearing one: the phrase is checked against the board,
 * so an item claimed as transcribed but never typed onto the board fails by
 * name. It is the SAME rule as the content anchor below — a floor and a count —
 * and see `boardPhraseFailure` for why.
 *
 * ── A SHA IS THE WRONG ANCHOR FOR A FIX THIS REPO HAS NOT MERGED YET ──────
 *
 * `-> fixed: <sha>` was the origin repo's only fix anchor for its first weeks,
 * and its merge workflow was a LOCAL SQUASH-MERGE, which dissolves every lane
 * commit. So a claim naming a lane commit goes stale the moment its own lane
 * lands — not because the fix was lost, but because the commit that carried it
 * stopped existing. The claim is TRUE and the gate refuses it.
 *
 * MEASURED over one session there: NINE re-points across six merges, each one
 * a commit whose entire content was swapping one sha for another. The first
 * estimate was ONE. Two of them re-pointed the SAME claim twice, because a lane
 * that is merged, re-opened and re-merged orphans its citation again.
 *
 * AND RE-POINTING IS NOT FREE. One re-point moved a claim reading `-> fixed:
 * <sha> — raised to 56` onto a squash commit that raised the board 57 -> 58.
 * The sentence became FALSE while the gate went green, and a live sha whose
 * tree contradicts the prose beside it is strictly harder to catch than a dead
 * one — a dead sha announces itself.
 *
 * SO `fixed:` TAKES A SECOND ANCHOR, content rather than commit. See
 * `CONTENT_ANCHOR` below for the form, and for why counting occurrences in one
 * named file is not the similarity matching this header rejects. The sha form
 * is UNCHANGED and is still the right one for a commit already on the main
 * branch.
 *
 * ── SCOPE IS A DECLARED FACT ──────────────────────────────────────────────
 *
 * `SCOPE` below is the whole answer to "where does this gate look": the review
 * reports in `docs/reviews/` and the lane reports in `docs/lanes/`. In the
 * origin repo it once read only the first while a session's reports were being
 * written in the second, and a lane report there claimed `-> board:` for a
 * phrase the board carried ZERO times. Its own lane caught it in self-review.
 * Nothing mechanical would have, because of the directory.
 *
 * WHAT THE WIDENING DOES NOT BUY, stated because a "cannot see" paragraph that
 * names the wrong hazard is worse than none. The grammar is anchored on a
 * HEADING. A report that writes `**Owed, not done**` under `## Honest limits`,
 * or a `Left undone, deliberately:` bold PARAGRAPH that is neither a heading
 * nor a bullet, is invisible to this gate at any scope. The only thing that
 * would see it is writing deferrals under a heading that says so.
 *
 * THERE IS NO OVERRIDE. The origin repo once had an environment variable that
 * pointed the gate at another directory; pointed at a directory holding one
 * clean report, the gate went green over a `docs/reviews/` full of undisposed
 * items. Scope is declared here, in git, or it is not scope.
 *
 * NOTHING IN SCOPE IS A SKIP, NOT A PASS. With no tracked `.md` under either
 * directory the gate has measured nothing, and it says so in a last line
 * beginning `SKIP: `, which `scripts/gates.sh` renders as `skip` rather than
 * `ok`. A run that measured nothing must not read as a clean one.
 *
 * ── DISCOVERY READS THE INDEX, not the filesystem ─────────────────────────
 *
 * `git ls-files`, for the two reasons `check-lane-pending.mjs` records. It is
 * recursive, so a report in a subdirectory is not a blind spot behind a
 * confident "N report(s)" line. And off the index, a scratch `.md` left in
 * `docs/reviews/` would redden one worktree while `git status` read clean (an
 * ignored path), with no commit able to fix it.
 *
 * `README.md` is scanned like any other report. An exemption for it would be
 * a second unarmed bypass, and one was measured in the origin repo: deletable
 * with every test of its gate still green.
 *
 * ── THE HEADING GRAMMAR IS ANCHORED, and what that cost ───────────────────
 *
 * The origin's first heading test was "the phrase appears ANYWHERE in the
 * heading". Over 27 lane docs that is a 44% false-positive rate: 50 bullets
 * flagged, of which 22 are RUN RECORDS — "1478 passed", "0 errors" — sitting
 * under `## 9. Verification — what ran, what is owed` and `## What was run, and
 * what is OWED`. Demanding `-> dismissed:` on a line that says a test passed
 * teaches a reader that dispositions are noise, and a gate that fires on three
 * of every twenty-seven healthy documents is one that gets bypassed inside a
 * day — `check-lane-pending.mjs`'s header records the same argument from the
 * other side, where a case-insensitive `/pending/` matched 15 of 25 healthy
 * docs and the rule was narrowed instead.
 *
 * So the deferral word must LEAD the heading's title, after at most ordinal
 * numbering and the words "what is" / "deliberately" / "still". Measured
 * against every heading in both directories there: the anchored form matched
 * ALL FOUR headings in its `docs/reviews/`, so the narrowing cost the enforced
 * scope nothing. It dropped nine lane headings, eight of which were records of
 * what RAN or prose about the word.
 *
 * THE NARROWING'S ONE REAL COST, named rather than glossed: a MIXED heading —
 * `## What was run, and what is OWED`, five run records and three genuine
 * deferrals under one title — drops all eight. A heading that means two things
 * cannot be read as meaning one. Writing the deferrals under their own heading
 * is what makes them seen.
 *
 * ── THE RATCHET, and why this is not a hard zero ──────────────────────────
 *
 * A repo adopting this gate over reports it already merged may carry genuine
 * deferrals in those session RECORDS. Disposing them retroactively would mean
 * either new board rows for history or editing verification records after the
 * fact, which a record should not suffer. So the residue is a baseline,
 * `scripts/review-undone-baseline.json`. It ships EMPTY: a file it does not
 * name must be CLEAN, which is every file until it is seeded.
 *
 * IT IS PER FILE, not a single total, and that is the point. A scalar ratchet
 * passes when a new doc adds one undisposed item in the same commit that an old
 * doc loses one. A file the baseline does not name must be CLEAN; a file it
 * names may only fall.
 *
 * The write path is `scripts/lib/ratchet.mjs`, shared with the other ratchet
 * gates: `--write` may only ratchet DOWN, refuses a dirty tree, and raising
 * takes the explicit `--raise-baseline`. See that module for why each of those
 * is there. Seeding over existing reports is such a raise: commit them, then
 * `node scripts/check-review-undone.mjs --write --raise-baseline`, and write the
 * reason into the baseline's `_`.
 *
 * ── WHAT IT STRUCTURALLY CANNOT SEE ───────────────────────────────────────
 *
 * Reports that live outside the repo — the nine this was built for were in a
 * session scratchpad deleted with the session; no hook, no CI run and no
 * second machine can reach them.
 *
 * An item nobody wrote down, and an item written somewhere the grammar does not
 * look: outside a bullet, or under a heading that does not announce itself as a
 * deferral list (see the bold-paragraph case above).
 *
 * And whether a `dismissed:` reason is a GOOD one. It checks that one exists.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BOARD_SNAPSHOT, MAIN_BRANCH, parseSnapshot, rowText, snapshotRemedy } from './lib/board.mjs';
import { git, headBranch, repoRoot } from './lib/git-env.mjs';
import { isAncestor, reachableRefs } from './lib/git-reachable.mjs';
import { fencedLines } from './lib/md-fence.mjs';
import { writeDecision } from './lib/ratchet.mjs';

/** THE SCOPE. Every directory whose `.md` files carry enforceable deferrals. */
const SCOPE = ['docs/reviews', 'docs/lanes'];

const ROOT = repoRoot();
const BASELINE = 'scripts/review-undone-baseline.json';

/**
 * THE BOARD CORPUS — every tracked text a `-> board:` phrase may resolve in.
 *
 * The open rows of `docs/board.jsonl`, the snapshot `scripts/board-sync.mjs`
 * projects out of `bd`: the four cells of each row (`rowText`), one per line,
 * so a phrase cannot straddle two cells. Nothing else. A phrase that resolves
 * in policy PROSE — a paragraph about the board rather than a row on it —
 * names no counted row, carries no condition and can never ripen; the origin
 * repo's corpus included its policy file and an archive for history's sake,
 * and measured 19 of 76 `board:` claims resolving outside a counted row. Rows
 * only is what keeps that hole shut here.
 *
 * Rows are joined by a NUL line, which no phrase can contain, so no phrase can
 * resolve across a seam. The snapshot must be TRACKED: a corpus file that is
 * missing is refused, never read as empty — "found the phrase nowhere" and
 * "looked nowhere" must not print the same way.
 */
const BOARD_CORPUS = [BOARD_SNAPSHOT];

/**
 * A heading that OPENS a list of deferrals. Anchored — see the header for the
 * measurement and for the one heading the anchoring costs.
 *
 * THE CONSUMABLE PREFIX GROUP, and why it is the part that rots. The deferral
 * word must LEAD the title; the group is the short list of words a writer puts
 * in FRONT of it without changing what the heading means. Every word it does
 * not carry is a section the gate skips SILENTLY — `inUndone` is assigned, not
 * tested, so a heading it cannot parse produces no output at all and the gate
 * reports green over text it never read. That is a hole, not a narrowing: the
 * anchoring documented in the header is about which headings are DEFERRAL
 * lists, and `## Still owed` plainly is one.
 *
 * `still\s+` was added in the origin repo after a measurement over 221 files in
 * both scope directories: 9 sections / 20 bullets / 11 undisposed gained, ZERO
 * false positives. That zero is not luck and not a measurement that can go
 * stale: a prefix word can only sit in FRONT of one of the five accepted
 * keywords, so the complete set of headings it admits is `Still left undone`,
 * `Still not done`, `Still deferred`, `Still still open` and `Still owed`,
 * every one of which IS a deferral heading.
 *
 * What was measured and NOT built, so nobody re-derives it: a near-miss
 * DETECTOR that reports headings containing an accepted phrase but failing the
 * anchor. Keyed on these five phrases it left 43 residual headings that are
 * not deferral lists — `## Verification owed` (where "owed" names what the lane
 * must VERIFY, the opposite of deferred), `## Closed — owed work that has now
 * actually run`, titles containing `VERIFY-OWED`, and one matching only because
 * a filename contains "undone". Erroring on those reproduces the 44%
 * false-positive rate the anchoring exists to remove. A mechanism keyed on
 * heading VOCABULARY cannot separate the two.
 */
const UNDONE_HEADING =
  /^#{1,6}\s+(?:[\dIVX]+\s*[.·)]\s*)*(?:§\s*)?(?:what\s+is\s+|deliberately\s+|still\s+)*(?:left\s+undone|not\s+done|deferred|still\s+open|owed)\b/i;
/** Any other heading closes it. */
const HEADING = /^#{1,6}\s/;
/**
 * AN ITEM'S MARKER. Dash, asterisk, or an ORDERED-LIST marker.
 *
 * ── WHY ORDERED MARKERS ──────────────────────────────────────────────────
 *
 * It was `/^\s*[-*]\s+(.*)$/` in the origin repo until a measurement showed the
 * hole: a writer who numbers a deferral list `1.` `2.` `3.` gets a parsed
 * heading, ZERO recognised items, and `ok` printed over text the gate read and
 * discarded. `inUndone` is ASSIGNED and never tested, so nothing says the
 * section was empty — which is why the hole is silent rather than loud.
 * Widening to ordered markers there exposed 43 items across 10 files, ALL
 * undisposed, four of them in `docs/reviews/` — one under a heading reading
 * "Owed before merge" in a lane that merged.
 *
 * ── AND NOTHING FURTHER, WHICH IS A MEASUREMENT AND NOT A PREFERENCE ─────
 *
 * Compiled and counted over the same corpus, not eyeballed: there were ZERO
 * lettered markers (`a.` / `A)`), ZERO `(1)`-style markers, ZERO blockquote
 * items and ZERO setext headings in scope. Each would therefore be unmeasured
 * surface, and `a.` / `I.` collide with ordinary prose abbreviations in a way
 * `1.` does not.
 *
 * TABLE ROWS ARE DELIBERATELY NOT ADMITTED. 15 of the 21 table rows under a
 * matching heading there were item rows in four-column "item / default on
 * silence / cost / condition" tables — they carry a condition cell, so they are
 * disposed in SUBSTANCE, and a grammar demanding a trailing `-> kind:` tag
 * would demand a tag the table has no cell for. That is the shape that gets a
 * gate bypassed.
 *
 * WHAT THIS DOES NOT BUY, stated because the other half is the bigger hole. A
 * section whose items are a `(filled in)` placeholder, a markdown table, or
 * bold paragraphs still yields ZERO items and still prints nothing — see the
 * comment at the `inUndone` assignment in the scan loop, which is where the
 * per-section counter that would close it has to go.
 */
const BULLET = /^\s*(?:[-*]|\d{1,3}[.)])\s+(.*)$/;

const DISPOSITION = /->\s*(board|fixed|dismissed)\s*:\s*(.+?)\s*$/;

/**
 * `fixed:` TAKES TWO ANCHORS, and this is the one the merge workflow cannot
 * break. See the header's "A SHA IS THE WRONG ANCHOR" section for the measured
 * cost of having had only the first.
 *
 *   -> fixed: <sha>                  a COMMIT anchor — right for a commit that
 *                                    is already on the main branch
 *   -> fixed: <path> "<anchor>"      a CONTENT anchor — the named tracked file
 *                                    must carry that string, EXACTLY ONCE
 *
 * An anchor may not itself contain a double quote — the closing quote is what
 * ends it, and nothing here guesses which one that was. Quote a span without
 * one; every span is a choice and there is always another.
 *
 * The dispatch is on the FIRST token only, so the sha form keeps its trailing
 * commentary (`-> fixed: 72430e49 — raised to 56 …`) and keeps every one of its
 * existing refusals unchanged. A first token that is 7-40 hex characters is a
 * sha and is resolved as one; anything else must be the content form, and an
 * argument that is neither fails CLOSED naming both — a malformed anchor must
 * never read as a disposition.
 *
 * WHY EXACTLY ONCE, and why that is not similarity matching. The header argues
 * that matching a bullet's prose against the board BY SIMILARITY was rejected
 * because it produces false greens, and this form must not smuggle that back
 * in. It does not: the comparison is VERBATIM, like `board:`, and it is scoped
 * to ONE NAMED FILE rather than to a whole document. Uniqueness is the second
 * barrier, and it is what replaces an arbitrary length constant — a vacuous
 * anchor fails by its own COUNT rather than by a number someone picked. ` ` and
 * `the` and `const` are refused not because they are short but because the file
 * carries them many times; and an anchor that stops being unique has stopped
 * identifying one place, which is the whole claim the form makes.
 *
 * The measured hole this is written against was in a sibling form: in the
 * origin repo `board:`'s check was `board.includes(phrase)` over the WHOLE
 * board, so a single space disposed of any item. It is the reason this form
 * counts occurrences instead of asking `includes`, and `board:` is held to the
 * same rule — see `boardPhraseFailure`. Applying it there cost four of 80
 * existing `-> board:` claims, each of which genuinely no longer identified one
 * place.
 *
 * MIN_ANCHOR exists only for the degenerate residue uniqueness cannot see: a
 * single rare character, or a two-letter typo, can be unique in a file and name
 * nothing. The floor is 12, and it is ONE constant rather than a second copy of
 * one: `dismissed:` wants the same floor for "a reason, not a shrug" and READS
 * `MIN_ANCHOR` rather than restating it. A paragraph claiming the number was
 * shared while the code carried two copies would be description drift written
 * into the docblock that argues against it. Nothing here judges whether an
 * anchor names the RIGHT line — the same honesty `dismissed:` is held to.
 *
 * READ FROM THE WORKTREE, and that is deliberate: as `pre-merge-commit` the
 * worktree holds the MERGED tree, which is the tree the claim is about. A path
 * that is not TRACKED is refused even if it exists — an untracked scratch file
 * is exactly the durability this gate was built to refuse.
 */
const SHA_ANCHOR = /^[0-9a-f]{7,40}$/;
const CONTENT_ANCHOR = /^(\S+)\s+["“]([^"”]+)["”]/;
const MIN_ANCHOR = 12;

/**
 * ── BOARD-CAPACITY: THE ONE `dismissed:` REASON THIS GATE REFUSES ──────────
 *
 * THIS IS THE CANONICAL STATEMENT OF THE RULE. `docs/PARKED.md` points here and
 * deliberately does not restate it, because a fact stated in two places with no
 * mechanical link drifts, and this file is the one place a reader can check the
 * rule against the thing that enforces it.
 *
 * THE RULE. A `-> dismissed:` reason may not rest on the board being
 * DOWN-ONLY, FULL, or AT ITS CEILING. "I measured this defect and did not board
 * it because the board cannot take another row" is refused. Every other
 * dismissal reason is accepted exactly as before; this gate still does not
 * judge whether a reason is a GOOD one, and that is unchanged.
 *
 * WHY, AND IT IS A MEASUREMENT RATHER THAN A PRINCIPLE (an owner ruling in the
 * origin repo). A census of 524 undone items across 274 reports found the
 * disposition split 363 `dismissed`, 76 `board`, 60 `fixed`, 25 undisposed.
 * Across about ten of those reports the dismissal reason was, in substance,
 * "the board's ratchet is down-only and this lane closed no row." Meanwhile the
 * board grew from 47 to 96 rows anyway, on other work. So the ratchet never
 * held the board down. What it did was make RECORDING a measured defect the
 * most expensive act available to a lane while leaving DISMISSING one free —
 * and five measured defects were buried that way, two of them the owner's own
 * bug reports, one for twelve days.
 *
 * WHAT THE AUTHOR IS SUPPOSED TO DO INSTEAD, because a refusal that names no
 * route just produces a reworded dismissal. Board it. `openRows` is down-only
 * BY DEFAULT and not BY LAW: `node scripts/check-parked-items.mjs --write
 * --raise-baseline` raises it, loudly, and the reason goes in that baseline's
 * own `_`. Transcribing a measured defect is legitimate growth. If the defect
 * genuinely is not yours to board, say whose it is and where the measurement
 * lives — that is a reason about the FINDING, and it passes.
 *
 * ── HOW IT KEYS ON THE PROPERTY AND NOT ON A PHRASING ──────────────────────
 *
 * The ~12 occurrences were worded a dozen different ways — "down-only board",
 * "cannot take a row", "`parked-items` is down-only", "row count is DOWN-ONLY",
 * "the board cannot take", "its down-only ceiling of 80". A literal would be
 * evaded by the next one. So the key is the GROUNDS CLAUSE: a word naming the
 * BOARD and a word naming its CAPACITY or its DIRECTION, close enough together
 * to be one clause rather than two separate remarks.
 *
 * WHY THE WINDOW IS 40 AND NOT A ROUND NUMBER. Measured by moving it over all
 * 361 dismissals in that corpus, with the word sets below:
 *
 *   window   hits
 *     30      11   loses a real one ("the row was never authored, and per the
 *                  down-only cap it cannot be authored now"), whose two words
 *                  are 36 apart.
 *     40      12   every one of the twelve is the species. ← chosen
 *     50      12   unchanged.
 *     60      13   gains a FALSE positive, grounds read as "row — not a new
 *                  item, and duplicating it would move a down-only". That is a
 *                  LEGITIMATE dismissal of a duplicate whose finding is already
 *                  boarded; refusing it would be the gate punishing the right
 *                  answer.
 *     80      13   unchanged.
 *
 * So 40 is both the floor that keeps every true positive and the ceiling before
 * the first false one, and it is the only value in that band with a reason.
 * Two other near-misses were excluded by proximity ALONE, which is the check a
 * two-set co-occurrence test with no window would have failed: a `noise` cap
 * with "row" 140 characters away, and a red-arm allowlist being down-only with
 * "row" ~110 away.
 *
 * "ratchet" alone is NOT a board word, deliberately: a repo has several
 * down-only ratchets and most of them are not the board, so a dismissal that
 * cites a type-laundering population or a red-arm allowlist is talking about
 * something else and passes.
 *
 * ── THE WORD SETS WERE WIDENED BY INVERSION, NOT BY IMAGINATION ────────────
 *
 * The first version of these two sets passed its own seven-case inversion and
 * was still full of holes. Six evasions were then written against it on
 * purpose and SIX PASSED: "`check:parked` is down-only" (the script name people
 * actually type, where only `check-parked-items` was listed), "the 100-row
 * ceiling" (where only `at its ceiling` was listed), "the board is at
 * capacity", "no row to spare", "LANES is down-only" (the board's earlier home,
 * a markdown file), and "boarding it would raise the board baseline". Each is
 * the same grounds in other words, and each is what the NEXT author would have
 * written. The sets below are the widened ones; all six now red, and
 * re-measuring the corpus afterwards still returned exactly 12 — the widening
 * bought recall and cost no precision, which is the only evidence that makes a
 * widening safe.
 *
 * ── THE LIMIT, STATED ──────────────────────────────────────────────────────
 *
 * Padding evades it. "the board is full" with fifty characters of filler
 * wedged between the two words reads as two separate remarks and passes. The
 * window is what buys the absence of false positives, and a gate that refused
 * legitimate dismissals would be bypassed within a week. A reader who wants the
 * stronger check should widen the clause model, not the number.
 *
 * It also cannot see a report with NO `left undone` section at all — the
 * quietest burial of the six that ruling boarded (two findings came from
 * surveys carrying zero dispositions of any kind). That is a gap in this
 * gate's REACH, not in this rule, and it is not addressed here.
 */
const BOARD_WORD =
  /\bLANES(?:\.md)?\b|\bboards?\b|\brows?\b|\bopenRows\b|\bparked[- ]items\b|check[-:]parked|board-baseline/gi;
const CAPACITY_WORD =
  /\bdown[- ]?only\b|\bstrictly down\b|\bcannot take\b|\bcan(?:no|')t take\b|\bno room\b|\bto spare\b|\bceilings?\b|\bcaps?\b|\bcapped\b|\bat capacity\b|\blimits?\b|\bquota\b|\bis full\b|\bno budget to add\b|\bcannot be authored\b|\bcan(?:no|')t be authored\b|\bclosed no row\b|\brais(?:e|ing) the (?:board )?baseline\b/gi;
const BOARD_CAPACITY_WINDOW = 40;

/**
 * The grounds clause, verbatim, or `null`. Returning the TEXT and not a boolean
 * is deliberate: the refusal quotes the span it objected to, so an author can
 * see what was read as the grounds instead of guessing which words tripped it.
 *
 * @param {string} reason  a `dismissed:` reason
 * @returns {string | null}
 */
function boardCapacityGrounds(reason) {
  const boards = [...reason.matchAll(BOARD_WORD)];
  const caps = [...reason.matchAll(CAPACITY_WORD)];
  /** @type {{s:number,e:number} | null} */
  let best = null;
  for (const b of boards) {
    for (const c of caps) {
      const [first, second] = b.index < c.index ? [b, c] : [c, b];
      if (second.index - (first.index + first[0].length) > BOARD_CAPACITY_WINDOW) continue;
      const span = { s: first.index, e: second.index + second[0].length };
      if (best === null || span.e - span.s < best.e - best.s) best = span;
    }
  }
  return best === null ? null : reason.slice(best.s, best.e);
}

const die = (...lines) => {
  for (const line of lines) console.error(line);
  process.exit(1);
};

let baseline;
try {
  baseline = JSON.parse(readFileSync(join(ROOT, BASELINE), 'utf8'));
} catch (e) {
  die(
    `check-review-undone: cannot read ${BASELINE} — ${e?.message || e}.`,
    'A baseline that cannot be read is not an empty baseline, and a gate that',
    'treated it as one would go green over every item it records.',
  );
}
if (!baseline.perFile || typeof baseline.perFile !== 'object') {
  die(`check-review-undone: ${BASELINE} has no perFile object. See its \`_\` field.`);
}

/**
 * The grandfathered residue, per file. A repo adopting this ban over reports it
 * already merged may find the banned reason in them, and a gate that fires on
 * a dozen merged records the day it lands is bypassed the day after — the same
 * bargain `scripts/board-baseline.json` makes for the rows it grandfathers. It
 * ships EMPTY: every file is at hard zero until a seeding raise says otherwise.
 *
 * It is a SEPARATE field from `perFile` and not a line in it. One number
 * covering both species would let a file swap an undisposed bullet for a banned
 * dismissal with the gate silent.
 *
 * Absent or malformed reads as `{}`, which is hard zero for every file. That is
 * the fail-closed direction: a baseline this gate cannot understand must not
 * become an allowance.
 */
const bannedBaseline =
  baseline.boardCapacityDismissals !== null &&
  typeof baseline.boardCapacityDismissals === 'object' &&
  !Array.isArray(baseline.boardCapacityDismissals)
    ? baseline.boardCapacityDismissals
    : {};

/** Prefix that keeps the two species apart inside one ratchet. */
const BANNED_KEY = (f) => `board-capacity:${f}`;

/**
 * Read LAZILY, on the first `-> board:` claim, and memoised. A run with no such
 * claim never needs the corpus, and reading it up front would put its
 * preconditions ahead of this gate's own — an empty scope must still be
 * reported as an empty scope, not as a missing snapshot.
 */
/** @type {string | null} */
let boardCache = null;
/** @returns {string} */
const boardCorpus = () => {
  if (boardCache !== null) return boardCache;
  const onMain = headBranch(ROOT).branch === MAIN_BRANCH;
  const tracked = new Set(
    git(['ls-files', '-z', '--', ...BOARD_CORPUS], { cwd: ROOT, encoding: 'utf8' })
      .split('\0')
      .filter(Boolean),
  );
  const missing = BOARD_CORPUS.filter((f) => !tracked.has(f));
  if (missing.length > 0) {
    die(
      `check-review-undone: the board corpus is incomplete — not tracked: ${missing.join(', ')}.`,
      '',
      'A `-> board:` phrase is judged against all of it, and a missing part would read',
      'as "the phrase is on no row" for every claim that resolves there. Refusing, not',
      'guessing.',
      ...snapshotRemedy(onMain),
    );
  }
  const snapshot = parseSnapshot(readFileSync(join(ROOT, BOARD_SNAPSHOT), 'utf8'));
  if (snapshot.errors.length > 0) {
    die(
      `check-review-undone: ${BOARD_SNAPSHOT} is not what board-sync writes:`,
      ...snapshot.errors.slice(0, 5).map((e) => `  ${e}`),
      '',
      ...snapshotRemedy(onMain),
    );
  }
  boardCache = snapshot.records.map(rowText).join('\n\0\n');
  return boardCache;
};

/**
 * The refs a claimed-FIXED commit may legitimately be reachable from.
 *
 * HEAD, and — WHILE A MERGE IS IN PROGRESS — every other parent of the commit
 * about to be created. See `scripts/lib/git-reachable.mjs`'s `mergeHeads` for
 * how a merge in progress is DETECTED, which is the whole subtlety: this gate
 * runs as a `pre-merge-commit` hook, and git has written no `MERGE_HEAD` at
 * that moment on a clean auto-merge. The origin repo's first arm here asked
 * only about `MERGE_HEAD` and therefore could not fire in the hook at all; it
 * was written against `git merge --no-commit`, which never reaches
 * `pre-merge-commit`.
 *
 * The case it exists to permit, and the cost of refusing it, both measured in
 * the origin repo:
 *
 *   - merging a lane whose report cited a commit on that lane: the hook
 *     reported "claimed FIXED at a commit HEAD cannot reach" and stopped the
 *     merge. Completing the merge by hand made the same check pass with nothing
 *     else changed.
 *   - AFTER that first arm shipped, merging the main branch into a lane whose
 *     report cited a commit on the main branch: the hook refused anyway.
 *     Completing with `--no-verify` and re-running passed — the claim had been
 *     true the whole time. `--no-verify` is WIDER than the check it bypasses:
 *     it also drops every other commit-stage check and the `Hook-Receipt`
 *     trailer, which reddened CI on the pushed main branch and left unreceipted
 *     commits behind.
 *
 * This is the third reachability defect in this file's family — the first was
 * `exit 1` (not an ancestor) read as the same thing as `exit 128` (cannot
 * answer); the second was asking a leaked `GIT_DIR`'s repository. All three had
 * the shape "the question was asked about the wrong world".
 */
const refsForClaims = () => reachableRefs(ROOT);

const reachable = (sha) => {
  let verdict;
  for (const ref of refsForClaims()) {
    verdict = isAncestor(sha, ref, ROOT);
    // Reachable from ANY parent of the commit being made is reachable.
    if (verdict === true) return true;
  }
  if (typeof verdict === 'boolean') return verdict;
  // A sha that names nothing, in a repository holding its whole history, is
  // a defect in the document — report it like any other unreachable claim.
  if (verdict.absent) return false;
  die(
    `check-review-undone: cannot judge whether ${sha} is reachable.`,
    `  ${verdict.unknown}`,
    '',
    'This gate asserts that a claimed-FIXED commit is on this branch. In a',
    'shallow clone the object is simply absent, and answering "not reachable"',
    'would report a FALSE finding about a commit that is in fact an ancestor.',
    'Refusing is the honest answer. Give the checkout full history',
    '(`actions/checkout` with `fetch-depth: 0`) and run it again.',
  );
};

/**
 * How many times `needle` occurs in `haystack`, as literal text.
 *
 * ONE function because it is one fact. `split` counts without a regex, so an
 * anchor carrying regex metacharacters — which a quoted line of code or a
 * quoted board row usually does — is compared as the literal text it is. Both
 * anchor forms ask this question and a second copy of the idiom is how the two
 * would come to disagree.
 *
 * @param {string} haystack
 * @param {string} needle  must be non-empty; `split('')` counts characters
 * @returns {number}
 */
const occurrences = (haystack, needle) => (needle === '' ? 0 : haystack.split(needle).length - 1);

/**
 * The `board:` phrase's verdict: `null` when the claim holds, otherwise the
 * refusal lines.
 *
 * ── WHY A FLOOR AND A COUNT, AND NOT AN ANCHORED MATCH ────────────────────
 *
 * In the origin repo this check was once `board.includes(phrase)`, which is a
 * test a single SPACE passes: ` ` occurred 93,038 times on that board, `the`
 * 7,203. So any item could be disposed of as TRANSCRIBED by quoting nothing,
 * and the weakness was load-bearing on every `board:` claim at once.
 *
 * The rule is the CONTENT anchor's rule, verbatim: at least MIN_ANCHOR
 * characters, present EXACTLY ONCE. The argument is already made above — a
 * phrase that stopped being unique stopped identifying one place, and the whole
 * claim is that it identifies one row.
 *
 * AN ANCHORED MATCH WAS MEASURED AND REJECTED, because the obvious tightening
 * is the wrong one here. Over 80 `-> board:` claims there:
 *
 *   rule                                              claims refused
 *   includes (the hole)                                     0
 *   floor + EXACTLY ONCE                                    4   ← chosen
 *   phrase must LEAD a board line (markup stripped)        36
 *   phrase must lead a whole board CELL                    68
 *   phrase must BE a whole board line                      79
 *
 * A board cell runs to several hundred characters, and a legitimate claim
 * quotes the sentence inside a cell that names the finding — not the cell's
 * opening. An anchored rule refuses 36 of 80 correct claims, which is the gate
 * punishing the right answer at a rate that gets it bypassed; the
 * BOARD-CAPACITY section above makes the same precision argument about its own
 * window. A floor and a count refused 4, every one of which genuinely no longer
 * identified one place — one of them, `"Needs a human:"`, at 14 characters and
 * 4 occurrences.
 *
 * ── THE LIMIT, STATED ────────────────────────────────────────────────────
 *
 * Only the counted rows are searched (`BOARD_CORPUS`), so a phrase cannot
 * resolve in policy prose. What remains: a unique phrase ≥ MIN_ANCHOR is
 * accepted whichever row it names, and nothing here judges whether that row is
 * the one the item is about.
 *
 * @param {string} phrase
 * @returns {string[] | null}
 */
const boardPhraseFailure = (phrase) => {
  if (phrase.trim().length < MIN_ANCHOR) {
    return [
      `  phrase: "${phrase}" is ${phrase.trim().length} character(s)`,
      `  → a board phrase must be at least ${MIN_ANCHOR} characters. Quote the sentence in`,
      '    the row that names the finding: the phrase is what a reader greps for.',
    ];
  }
  const count = occurrences(boardCorpus(), phrase);
  if (count === 1) return null;
  if (count === 0) {
    return [
      `  phrase: "${phrase}"`,
      '  → the scratchpad vanishes and the board does not; put the row on the board —',
      '    a bd issue labelled `board`, its four cells in board.* metadata, with a',
      `    condition (docs/PARKED.md). Board writes are made on ${MAIN_BRANCH} only: a lane`,
      '    lists the row under `## Board changes owed` in its lane report and disposes',
      '    this item `-> dismissed: owed under ## Board changes owed (<report>)` (docs/PARKED.md).',
    ];
  }
  return [
    `  phrase: "${phrase}"`,
    `  → the board carries it ${count} times, so it identifies no one row. Quote more of`,
    '    the row.',
  ];
};

/**
 * The CONTENT anchor's verdict: `null` when the claim holds, otherwise the
 * refusal lines. Every branch here names what is wrong and what to write
 * instead, because this form is new and its first readers will be typing it
 * from the error message rather than from the header.
 */
const contentAnchorFailure = (path, anchor) => {
  if (anchor.trim().length < MIN_ANCHOR) {
    return [
      `  anchor: "${anchor}" is ${anchor.trim().length} character(s)`,
      `  → a content anchor must be at least ${MIN_ANCHOR} characters. Quote a line of the`,
      '    fix, not a fragment: the anchor is what a reader greps for.',
    ];
  }
  // TRACKED, not merely present: an untracked scratch file is the durability
  // failure this whole gate exists to refuse.
  const listed = git(['ls-files', '-z', '--', path], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean);
  if (!listed.includes(path)) {
    return [
      `  path:   ${path} is not a tracked file`,
      '  → name a path that `git ls-files` carries. An untracked file dies with the',
      '    worktree, which is the same hole a scratchpad report dies in.',
    ];
  }
  let body;
  try {
    body = readFileSync(join(ROOT, path), 'utf8');
  } catch (e) {
    return [
      `  path:   ${path} is tracked but could not be read: ${e instanceof Error ? e.message : e}`,
      '  → the index and the worktree disagree. Check out the file and run it again.',
    ];
  }
  const count = occurrences(body, anchor);
  if (count === 1) return null;
  if (count === 0) {
    return [
      `  anchor: "${anchor}"`,
      `  path:   ${path} does NOT carry it`,
      '  → the fix is not in this tree. Either it was reverted, or the anchor was',
      '    retyped rather than copied. A content anchor is a verbatim quote.',
    ];
  }
  return [
    `  anchor: "${anchor}"`,
    `  path:   ${path} carries it ${count} times`,
    '  → an anchor that is not unique identifies no place. Quote more of the line.',
  ];
};

/** The INDEX, not the filesystem — see the header. Recursive by nature. */
const files = git(['ls-files', '-z', '--', ...SCOPE], {
  cwd: ROOT,
  encoding: 'utf8',
})
  .split('\0')
  .filter((f) => f.endsWith('.md'))
  .sort();

/** path -> violation count, and path -> the lines explaining them. */
const counted = new Map();
const detail = new Map();
let items = 0;

const fail = (f, ...lines) => {
  counted.set(f, (counted.get(f) ?? 0) + 1);
  if (!detail.has(f)) detail.set(f, []);
  detail.get(f).push(...lines, '');
};

/**
 * The banned-reason species, counted and explained SEPARATELY from `counted`.
 *
 * It does not route through `fail` above on purpose. That would push these
 * lines into the same `detail` bucket and print them under an `UNDISPOSED`
 * header, so "UNDISPOSED 2 items" would name two things that are not
 * undisposed — a correct count under a wrong name, which is the shape of defect
 * this gate's own header is about.
 */
const bannedCounted = new Map();
const bannedDetail = new Map();
const banned = (f, ...lines) => {
  bannedCounted.set(f, (bannedCounted.get(f) ?? 0) + 1);
  if (!bannedDetail.has(f)) bannedDetail.set(f, []);
  bannedDetail.get(f).push(...lines, '');
};

for (const f of files) {
  const lines = readFileSync(join(ROOT, f), 'utf8').split('\n');
  // A report quoting this gate's own refusal pastes bullets into a fence; the
  // rule is CommonMark's and lives in one place. See scripts/lib/md-fence.mjs.
  const { exempt, unterminatedAt } = fencedLines(lines);
  if (unterminatedAt !== null) {
    fail(
      f,
      `${f}:${unterminatedAt}  UNTERMINATED code fence`,
      '  → everything after it is exempt from this gate, silently. Close it.',
    );
  }

  let inUndone = false;
  for (let i = 0; i < lines.length; i++) {
    if (exempt.has(i)) continue;
    const line = lines[i];
    if (HEADING.test(line)) {
      // THE HOLE, a stated limit rather than a fixed one. `inUndone` is ASSIGNED
      // here and never tested, and nothing counts how many items a section yielded. So a heading this grammar PARSES whose
      // body carries no recognised item produces NO OUTPUT AT ALL, which reads
      // identically to a clean section — a `(filled in)` placeholder, a markdown
      // table, bold paragraphs. Widening the item marker does not reach it; see
      // `BULLET`'s own "WHAT THIS DOES NOT BUY".
      //
      // THE FIX IS A COUNTER IN THIS LOOP, which is why this note sits here and
      // not in the docblocks that describe the hole: count the items each parsed
      // section yielded and fail — or baseline, as the per-file residue is
      // baselined — the sections that yielded zero. That cannot be written
      // without touching these lines.
      inUndone = UNDONE_HEADING.test(line);
      continue;
    }
    if (!inUndone) continue;
    const bullet = BULLET.exec(line);
    if (!bullet) continue;
    // A bullet may wrap; the disposition is allowed to sit on any of its
    // continuation lines, because wrapping at 90 columns is not a defect.
    let text = bullet[1];
    for (let j = i + 1; j < lines.length && /^\s+\S/.test(lines[j]) && !BULLET.test(lines[j]) && !exempt.has(j); j++) {
      text += ` ${lines[j].trim()}`;
    }
    items++;

    const d = DISPOSITION.exec(text);
    if (!d) {
      fail(
        f,
        `${f}:${i + 1}  UNDISPOSED undone item`,
        `  says:  ${text.slice(0, 150)}`,
        '  → end the bullet with one of:',
        '      -> board: "<a phrase that is verbatim in one board row>"',
        '      -> fixed: <sha reachable from HEAD>',
        '      -> fixed: <tracked path> "<a string that file carries exactly once>"',
        '      -> dismissed: <the reason, which is the review>',
      );
      continue;
    }
    const [, kind, arg] = d;
    if (kind === 'board') {
      const phrase = arg.replace(/^["“]|["”]$/g, '');
      const why = boardPhraseFailure(phrase);
      if (why) fail(f, `${f}:${i + 1}  claimed TRANSCRIBED, but the phrase does not identify a row`, ...why);
    } else if (kind === 'fixed') {
      // Dispatch on the FIRST token, so the sha form keeps its trailing
      // commentary and every one of its refusals unchanged.
      const head = arg.split(/\s/)[0];
      if (SHA_ANCHOR.test(head)) {
        if (!reachable(head)) {
          fail(
            f,
            `${f}:${i + 1}  claimed FIXED at a commit HEAD cannot reach`,
            `  sha:   ${head}`,
            '  → name a commit on this branch, or anchor the claim to CONTENT instead:',
            '      -> fixed: <tracked path> "<a string that file carries exactly once>"',
            '    A squash-merge dissolves every lane commit; content survives it.',
          );
        }
      } else {
        const c = CONTENT_ANCHOR.exec(arg);
        if (!c) {
          // FAIL CLOSED. An argument that is neither anchor is not a
          // disposition, and reading it as one is the false green this
          // gate exists to refuse.
          fail(
            f,
            `${f}:${i + 1}  FIXED with an anchor that is neither form`,
            `  says:  ${arg.slice(0, 120)}`,
            '  → write one of:',
            '      -> fixed: <sha reachable from HEAD>',
            '      -> fixed: <tracked path> "<a string that file carries exactly once>"',
          );
        } else {
          const why = contentAnchorFailure(c[1], c[2]);
          if (why) fail(f, `${f}:${i + 1}  claimed FIXED, but the CONTENT anchor does not hold`, ...why);
        }
      }
    } else if (kind === 'dismissed' && arg.length < MIN_ANCHOR) {
      fail(
        f,
        `${f}:${i + 1}  DISMISSED with no reason`,
        `  says:  ${arg}`,
        '  → a dismissal without a reason is a deletion. Write what made it not matter.',
      );
    } else if (kind === 'dismissed') {
      // The ONE reason this gate refuses. See the BOARD-CAPACITY section above
      // for the rule, the census it was measured from, and its stated limit.
      const grounds = boardCapacityGrounds(arg);
      if (grounds !== null) {
        banned(
          f,
          `${f}:${i + 1}  DISMISSED on the board being down-only / full / at its ceiling`,
          `  grounds: “${grounds}”`,
          `  says:    ${arg.slice(0, 150)}`,
          '  → BANNED (the BOARD-CAPACITY section of this script). The board being',
          '    down-only is not a reason a measured defect stops being a defect; it is a',
          '    reason nobody wrote it down.',
          '  → board it instead. `openRows` is down-only BY DEFAULT, not by law:',
          '       node scripts/check-parked-items.mjs --write --raise-baseline',
          "    raises it loudly, with the reason in that baseline's own `_`.",
          '  → if it is genuinely not yours to board, dismiss it on a reason about the',
          '    FINDING — whose it is, where the measurement lives — and that passes.',
        );
      }
    }
  }
}

const total = [...counted.values()].reduce((a, b) => a + b, 0);
const bannedTotal = [...bannedCounted.values()].reduce((a, b) => a + b, 0);

// ONE ratchet, two species, kept apart by a key prefix. `writeDecision` takes a
// single previous/current pair, and giving the new species its own call would
// mean two `--write` paths and two chances for one to absorb what the other
// refused.
const mergedPrevious = { ...baseline.perFile };
for (const [f, n] of Object.entries(bannedBaseline)) mergedPrevious[BANNED_KEY(f)] = n;
const mergedCurrent = new Map(counted);
for (const [f, n] of bannedCounted) mergedCurrent.set(BANNED_KEY(f), n);

// `writeDecision` collects EVERY unmet precondition — a dirty tree included —
// and reports them together, rather than refusing on the first. It returns the
// stamp with the verdict because the dirty-tree check and the stamp are the same
// question; asking them separately is what produced a second round trip.
const decision = writeDecision({
  argv: process.argv,
  previous: mergedPrevious,
  current: mergedCurrent,
  allowlistPath: BASELINE,
  command: 'node scripts/check-review-undone.mjs',
  unit: 'undisposed items',
});
if (decision.write) {
  const stamp = decision.stamp;
  const perFile = {};
  for (const [key, n] of [...counted].sort()) perFile[key] = n;
  const boardCapacityDismissals = {};
  for (const [key, n] of [...bannedCounted].sort()) boardCapacityDismissals[key] = n;
  writeFileSync(
    join(ROOT, BASELINE),
    `${JSON.stringify(
      {
        _: baseline._,
        baselineTotal: total,
        baselineCommit: stamp,
        perFile,
        boardCapacityDismissals,
      },
      null,
      '\t',
    )}\n`,
  );
  console.log(
    `wrote ${BASELINE}: ${total} undisposed item(s) across ${counted.size} file(s), ` +
      `${bannedTotal} banned-reason dismissal(s) across ${bannedCounted.size}, at ${stamp}.`,
  );
  process.exit(0);
}

const failures = [];

for (const [f, n] of [...counted].sort()) {
  const allowed = baseline.perFile[f];
  if (allowed === undefined) {
    failures.push(`UNDISPOSED  ${f}  ${n} item(s), and the baseline does not carry this file`, ...detail.get(f));
    continue;
  }
  if (n > allowed) {
    failures.push(
      `RATCHET BROKEN  ${f}  ${allowed} allowed, ${n} found`,
      '  The baseline is the residue of already-merged records. It may go down.',
      '  It may not go up: a new deferral gets a disposition, not an allowance.',
      '',
      ...detail.get(f),
    );
  } else if (n < allowed) {
    failures.push(
      `RATCHET SLACK  ${f}  ${allowed} allowed, ${n} found`,
      '  Items were disposed of — thank you. Commit that, then run',
      `  \`node scripts/check-review-undone.mjs --write\` on the clean tree so ${BASELINE}`,
      '  keeps describing it. That command cannot absorb an increase, and it',
      '  refuses to stamp a dirty tree.',
      '',
    );
  }
}

// The banned-reason species, with its OWN headers. Same ratchet rules, named
// as what they are: an allowance here is a grandfathered occurrence in an
// already-merged record, never a licence to write a new one.
for (const [f, n] of [...bannedCounted].sort()) {
  const allowed = bannedBaseline[f];
  if (allowed === undefined) {
    failures.push(
      `BANNED REASON  ${f}  ${n} dismissal(s), and the baseline grandfathers none here`,
      ...bannedDetail.get(f),
    );
    continue;
  }
  if (n > allowed) {
    failures.push(
      `BANNED REASON RATCHET BROKEN  ${f}  ${allowed} grandfathered, ${n} found`,
      '  The grandfathered set is the residue recorded when it was seeded. It may go down.',
      '  It may not go up: this reason is banned, not budgeted.',
      '',
      ...bannedDetail.get(f),
    );
  } else if (n < allowed) {
    failures.push(
      `BANNED REASON RATCHET SLACK  ${f}  ${allowed} grandfathered, ${n} found`,
      '  One was re-disposed — thank you. Commit that, then run',
      `  \`node scripts/check-review-undone.mjs --write\` on the clean tree so ${BASELINE}`,
      '  keeps describing it.',
      '',
    );
  }
}

for (const f of Object.keys(bannedBaseline)) {
  if (bannedCounted.has(f)) continue;
  failures.push(
    `BANNED REASON GONE  ${f}  (${bannedBaseline[f]} grandfathered, 0 found)`,
    '  Run --write on a clean tree so the grandfathered set stops holding an',
    '  allowance open for a dismissal that is no longer there.',
    '',
  );
}

for (const f of Object.keys(baseline.perFile)) {
  if (counted.has(f)) continue;
  failures.push(
    `GONE  ${f}  (${baseline.perFile[f]} allowed, 0 found)`,
    '  Either the file is clean now or it is no longer tracked in scope. Run',
    `  --write on a clean tree so ${BASELINE} stops holding an allowance open`,
    '  for items that are not there — a stale allowance is a silent budget.',
    '',
  );
}

console.log(
  `review-undone: ${items} undone item(s) across ${files.length} report(s) in ` +
    `${SCOPE.join(', ')}; ${total} undisposed, baseline ${baseline.baselineTotal} ` +
    `${baseline.baselineCommit ? `at ${baseline.baselineCommit}` : '(unseeded)'}; ${bannedTotal} dismissed on the board being ` +
    `down-only (grandfathered: ${Object.values(bannedBaseline).reduce((a, b) => a + b, 0)}).`,
);

if (failures.length > 0) {
  console.error('');
  for (const line of failures) console.error(line);
  console.error("check-review-undone FAILED. The grammar and the rules are in this script's header.");
  process.exit(1);
}

// Nothing in scope and nothing recorded: the run measured nothing, and says so
// in the last line, which scripts/gates.sh renders as `skip`, never `ok`.
if (files.length === 0) {
  console.log(
    `SKIP: git tracks no .md file under ${SCOPE.join(' or ')} — there is no review or lane report whose undone items could be judged, so this measured nothing.`,
  );
}
