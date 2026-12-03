/**
 * The shared RATCHET decision for every gate that keeps a baseline.
 *
 * WHICH GATES, AND WHY THAT IS NOT WRITTEN DOWN HERE. A hand-copied list of the
 * importers goes stale the moment a gate lands — the origin repo's copy of this
 * line named five gates while seven imported it. So no count and no list live
 * in this file. The importers ARE the answer, and
 * `grep -l 'lib/ratchet.mjs' scripts/*.mjs` is how to ask. Same rule as the
 * gate set itself: what the set is, is `NAMES` in `scripts/gates.sh`, and that
 * is the only place it is written down.
 *
 * WHY IT IS A MODULE, not copied per gate: two hand-maintained copies of
 * "what `--write` is allowed to absorb" would be one rule with two
 * derivations — the same reason `ts-decls.mjs` is a module rather than
 * pasted into each consumer.
 *
 * THE RULE. `--write` may only ratchet DOWN: lower a count, drop an entry
 * that is gone. If regenerating would RAISE a count or ADD an entry, it
 * writes nothing, names every one of them, and exits 1. Raising is still
 * possible — a re-measurement legitimately moves numbers — but it is a
 * second, explicitly typed flag, `--raise-baseline`, which prints what it is
 * raising. A number that goes up is then always either a hand edit or a
 * command with "raise" in its name, never a side effect of tidying.
 *
 * Earlier versions of these gates exited 0 from `--write` BEFORE running any
 * violation check, and printed their own remediation line telling a reader to
 * run exactly that — so the documented way to clear a failure also absorbed
 * any NEW violation introduced in the same run. A gate that prints its own
 * bypass is worse than no gate.
 */
import { gitLine } from './git-env.mjs';

const RAISE = '--raise-baseline';

/**
 * The commit the counts were measured against, or a REFUSAL.
 *
 * WHY IT IS COMPUTED AND NOT CARRIED FORWARD. Copying `baselineCommit`
 * verbatim out of the old file while recomputing the count means every run
 * prints a fresh number attributed to a stale commit. A stated number that
 * does not match its measurement is the whole subject this module exists to
 * close.
 *
 * WHY IT REFUSES A DIRTY TREE. Returning `<sha>-dirty` names no tree anybody
 * can check out, printed beside numbers it does not account for. A stamp
 * that can say `-dirty` is a stamp that will.
 *
 * It lives HERE rather than in one gate because EVERY write path routes through
 * this one function. A guard per gate would be one copy of the rule per
 * importer, in the machinery built to delete exactly that, and all but one of
 * them would have been missing on the day it landed. The importers are not
 * enumerated here — see this module's own top header for why that sentence was
 * removed rather than corrected.
 *
 * SINCE `writeDecision` LANDED THIS IS THE SINGLE-CHECK FORM AND NO GATE CALLS IT. Every
 * write path reaches the same rule through `writeDecision`, which collects this
 * precondition with the others and reports them in ONE pass. It is kept, and
 * exported, for two reasons: the refusal is reachable on its own for anything
 * that wants just the stamp, and `baselineStamp` is the name this repository's
 * prose uses — baselines, gate headers and tests say it.
 * It cannot drift from the collecting path because it does not restate the rule:
 * it calls `dirtyTreeBlocker()` and prints what comes back.
 *
 * THE COST, stated: `--write` is the documented step right after a collapse,
 * and the collapse is usually still uncommitted when you reach for it. The
 * workflow is commit-then-write, and the baseline update is then its own
 * reviewable diff — which is what a stamp naming a real commit buys.
 */
export function baselineStamp() {
  const blocker = dirtyTreeBlocker();
  if (blocker) {
    for (const line of blocker.lines) console.error(line);
    process.exit(1);
  }
  return gitLine(['rev-parse', '--short', 'HEAD']);
}

/**
 * ── ONE PASS: EVERY UNMET PRECONDITION, NOT THE FIRST ──────────────────────
 *
 * MEASURED: updating ONE baseline took FOUR round-trips. Each `--write` refused
 * for one reason, each refusal was correct, and every one of the four was
 * knowable at the first attempt — the build was made at an ancestor rather than
 * at HEAD; the numbers would go UP; `why` was unchanged; the working tree was
 * dirty. A re-run of a gate that measures a build costs a full build.
 *
 * Nothing about the rules changed. What changed is that the preconditions are
 * now COLLECTED and reported together, so a caller fixes them in one pass. Each
 * refusal keeps its own explanation attached to its own condition: those
 * sentences are the most valuable thing in this file and several have been
 * quoted back by reviewers, so they are moved verbatim and not paraphrased.
 *
 * ── WHY THE ORDER IS LOAD-BEARING AND NOT COSMETIC ─────────────────────────
 *
 * The fix sequence is: edit the reason -> commit -> rebuild at the NEW head ->
 * run with the flag. Printed in any other order a one-pass report produces a
 * second round trip anyway: a caller who rebuilds BEFORE committing has paid
 * for a stamp that names an ancestor the moment the commit lands. So a blocker
 * carries a PHASE and the report is sorted by it, rather than appearing in
 * whatever order the checks happen to run.
 *
 *   edit     something to change in a file   (the reason has not moved)
 *   commit   something to commit             (the tree is dirty)
 *   measure  something to re-measure         (the build is not at HEAD)
 *   declare  something to type on the command (`--raise-baseline`)
 *
 * @typedef {object} Blocker
 * @property {'edit'|'commit'|'measure'|'declare'} phase
 * @property {string[]} lines  the refusal's own explanation, verbatim
 */

/** Sort key for {@link Blocker}. The comment above says why this order. */
const PHASE_ORDER = /** @type {const} */ ({ edit: 0, commit: 1, measure: 2, declare: 3 });

/**
 * The dirty-tree precondition as a Blocker, or `null`.
 *
 * The TEXT lives here and only here, and `baselineStamp()` above prints it by
 * calling this. Two copies of a refusal is one rule with two derivations, in the
 * module whose header argues against exactly that.
 *
 * @returns {Blocker | null}
 */
export function dirtyTreeBlocker() {
  if (gitLine(['status', '--porcelain']) === '') return null;
  const head = gitLine(['rev-parse', '--short', 'HEAD']);
  return {
    phase: 'commit',
    lines: [
      `REFUSED — the working tree is dirty, so ${head} does not name the tree`,
      'these numbers were measured against, and `-dirty` names no tree at all.',
      '',
      'Commit the change first, then run the same --write again on the clean',
      'tree. The baseline update is then its own diff, which is the review.',
    ],
  };
}

/**
 * Is a measurement ABOVE its baseline?
 *
 * ONE DERIVATION, used by the write path's RAISED test and by every gate's own
 * verdict. They have to agree: a gate whose `--write` thinks a number rose while
 * its verdict thinks it did not would either refuse a legitimate write or record
 * a rise as a fall. Two hand-written `>` comparisons is that disagreement
 * waiting to happen — one rule with two derivations, inside the machinery built
 * to stop exactly that.
 *
 * `noise` is the per-key upward tolerance a NOISY quantity may declare; it
 * defaults to 0, which is the plain down-only rule.
 *
 * @param {number} measured
 * @param {number} baseline
 * @param {number} [noise]
 */
export function exceeds(measured, baseline, noise = 0) {
  return measured > baseline + noise;
}

/**
 * ── A RATCHET ON A NOISY QUANTITY ──────────────────────────────────────────
 *
 * A down-only ratchet absorbs noise in exactly ONE direction, and that is not a
 * property anybody notices until it fires. Measured in the origin repo: a
 * bundle-size baseline was seeded from one build, its file said a down-only
 * ratchet "absorbs that silently and correctly", and the next build read a few
 * bytes HIGHER — and the gate refused, correctly, by its own rule. The claim was
 * refuted within the hour by the machinery it was written about.
 *
 * The rule that was missing is: a ratchet on a noisy quantity must tolerate that
 * quantity's spread. It was then applied BY HAND, by re-seeding from the higher
 * reading — which works, and which nothing enforces, and which the next person
 * seeding a noisy row will not know to do.
 *
 * SO IT IS A DECLARED FIELD, NOT A SENTENCE. A baseline may carry
 * `"noise": { "<key>": <bytes> }`, and that key then tolerates growth of up to
 * that many units before the gate reds. Seeding from the maximum stops being
 * necessary: any seed inside the band accepts any reading inside the band.
 *
 * IT CUTS BOTH WAYS, which is the half that is easy to miss. `--write` must also
 * not RECORD a fall smaller than the noise: inside the band a "fall" is not a
 * measurement, and writing it would walk the baseline down to the bottom of the
 * noise floor, after which the next ordinary build reds. One field, two rules,
 * one derivation each — `exceeds()` for the verdict, and the caller's write path
 * for the record.
 *
 * WHAT IT COSTS, STATED: on a row that declares `noise: N`, real growth of N
 * units or less is invisible, and a real reduction of N units or less is not
 * recorded. That is the price of not firing on the measurement's own spread, and
 * it is bounded by a number written down in the baseline and printed on every
 * run beside the row it applies to. A spread LARGER than the declared noise still
 * reds — which is the right failure: a louder measurement problem, not a quiet one.
 *
 * NO `--write` MAY SET OR CHANGE `noise`. It is a property of the measurement,
 * declared by a human in a reviewable diff next to the reason, and carried
 * forward verbatim. A `--write` that could widen its own tolerance is the gate
 * printing its own bypass, which this module's header is about.
 *
 * @param {Record<string, unknown>} record  the parsed baseline
 * @param {readonly string[]} keys          the keys a noise entry may name
 * @returns {{ noise: Record<string, number>, problems: string[] }}
 */
export function noiseFrom(record, keys) {
  /** @type {Record<string, number>} */
  const noise = {};
  /** @type {string[]} */
  const problems = [];
  const declared = record.noise;
  if (declared === undefined) return { noise, problems };
  if (typeof declared !== 'object' || declared === null || Array.isArray(declared)) {
    problems.push('    noise: want an object of key -> non-negative integer, or no key at all');
    return { noise, problems };
  }
  for (const [key, value] of Object.entries(declared)) {
    if (!keys.includes(key)) {
      problems.push(`    noise.${key}: names no budgeted quantity — want one of ${keys.join(', ')}`);
      continue;
    }
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
      problems.push(`    noise.${key}: ${JSON.stringify(value)} — want a non-negative integer, measured`);
      continue;
    }
    noise[key] = value;
  }
  return { noise, problems };
}

/**
 * The keys this run would ADD or RAISE, as report lines plus the bare key list.
 *
 * @param {object} args
 * @param {Record<string, number>} args.previous
 * @param {Map<string, number>|Record<string, number>} args.current
 * @param {string} args.unit
 * @param {Record<string, number>} [args.noise]  per-key upward tolerance
 * @returns {{ keys: string[], lines: string[] }}
 */
export function raisedEntries({ previous, current, unit, noise = {} }) {
  const now = current instanceof Map ? Object.fromEntries(current) : current;
  /** @type {string[]} */
  const keys = [];
  /** @type {string[]} */
  const lines = [];
  for (const [key, n] of Object.entries(now)) {
    const was = previous[key];
    if (was === undefined) {
      keys.push(key);
      lines.push(`  ADDED   ${key}  (${unit}: ${n})`);
    } else if (exceeds(n, was, noise[key] ?? 0)) {
      keys.push(key);
      const tol = noise[key] ? ` (tolerance ±${noise[key]})` : '';
      lines.push(`  RAISED  ${key}  ${was} -> ${n}${tol}`);
    }
  }
  return { keys, lines };
}

/**
 * Print every unmet precondition, in fix order, and exit 1. No-op if there are
 * none.
 *
 * @param {(Blocker | null | undefined)[]} blockers
 */
export function refuseAll(blockers) {
  const unmet = /** @type {Blocker[]} */ (blockers.filter(Boolean));
  if (unmet.length === 0) return;
  unmet.sort((a, b) => PHASE_ORDER[a.phase] - PHASE_ORDER[b.phase]);

  console.error(`REFUSED — ${unmet.length} precondition(s) for \`--write\` are unmet. ALL of them are`);
  console.error('listed below, in the order they have to be fixed in, so that ONE more run');
  console.error('clears them. Every one of these was knowable before the first attempt;');
  console.error('reporting them one at a time is what cost four re-runs, and a re-run of a');
  console.error('budget gate costs a full build.');
  for (const [i, blocker] of unmet.entries()) {
    console.error('');
    console.error(`── ${i + 1}/${unmet.length} ${'─'.repeat(60)}`);
    for (const line of blocker.lines) console.error(line);
  }
  process.exit(1);
}

/**
 * Decide what `--write` is allowed to do, and say so — ALL OF IT, IN ONE PASS.
 *
 * Returns the stamp alongside the verdict, because the dirty-tree check and the
 * stamp are the same question and a caller that asked them separately produced
 * the second round trip this function exists to remove.
 *
 * @param {object} args
 * @param {string[]} args.argv                 process.argv
 * @param {Record<string, number>} args.previous  counts as the allowlist records them
 * @param {Map<string, number>|Record<string, number>} args.current  counts measured now
 * @param {string} args.allowlistPath          for the messages
 * @param {string} args.unit                   e.g. 'excess copies', 'laundering sites'
 * @param {string} args.command                the gate's own invocation, for the messages
 * @param {Record<string, number>} [args.noise] per-key upward tolerance, see `exceeds`
 * @param {(Blocker | null | undefined)[]} [args.extra]  the CALLER's own preconditions,
 *   already evaluated. They are collected with this function's two and reported
 *   together; a caller that exits on its own instead is back to one-at-a-time.
 * @returns {{ write: boolean, stamp: string, raised: string[] }} `write` is true when
 *   the caller should write the file. Exits the process on refusal.
 */
export function writeDecision({ argv, previous, current, allowlistPath, unit, command, noise = {}, extra = [] }) {
  if (!argv.includes('--write')) {
    if (argv.includes(RAISE)) {
      console.error(`${RAISE} does nothing on its own — it qualifies \`--write\`.`);
      process.exit(1);
    }
    return { write: false, stamp: '', raised: [] };
  }

  const { keys, lines } = raisedEntries({ previous, current, unit, noise });

  /** @type {Blocker | null} */
  let raiseBlocker = null;
  if (keys.length > 0 && !argv.includes(RAISE)) {
    raiseBlocker = {
      phase: 'declare',
      lines: [
        'REFUSED — `--write` may only ratchet DOWN, and this run would go UP:',
        '',
        ...lines,
        '',
        `Regenerating ${allowlistPath} here would absorb those into the baseline and`,
        'the gate would go green over them — which is why the remediation lines in',
        'this gate can safely tell you to run `--write` after a COLLAPSE.',
        '',
        'Fix them, or — if the increase is real and intended (a re-measurement, a',
        'copy that genuinely has to land) — say so out loud:',
        `    ${command} --write ${RAISE}`,
        'and write the reason into the allowlist, because the diff is the review.',
      ],
    };
  }

  // EVERY precondition, collected, then ONE report. `dirtyTreeBlocker()` is
  // evaluated here rather than after the raise check for exactly the reason the
  // old ordering comment in each gate gave in reverse: the point is no longer
  // that one refusal must be reachable past another, it is that neither hides
  // the other.
  refuseAll([dirtyTreeBlocker(), ...extra, raiseBlocker]);

  if (keys.length > 0) {
    console.log(`${RAISE}: raising the baseline on ${keys.length} entr(y|ies), deliberately.`);
    for (const line of lines) console.log(line);
    console.log('Write the reason into the allowlist — the diff is the review.');
  }
  return { write: true, stamp: gitLine(['rev-parse', '--short', 'HEAD']), raised: keys };
}
