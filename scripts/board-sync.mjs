#!/usr/bin/env node
/**
 * BOARD SYNC — `node scripts/board-sync.mjs` (gate row `board-sync`), and
 * `node scripts/board-sync.mjs --write`.
 *
 * WHY THIS EXISTS. Open work lives in `bd`
 * (`scripts/lib/board.mjs` has the why). Every gate that judges the board reads
 * the tracked snapshot `docs/board.jsonl`, because CI and the `pre-merge-commit`
 * hook can read a tracked file and cannot read `bd`'s Dolt database. That makes
 * the snapshot a SECOND description of the board, and a second description
 * nothing compares with the first is the duplicate-derivation defect: two
 * derivations of one fact, free to disagree unseen. This gate is the
 * comparison. It is the only reader of `bd`
 * in the gate set, so "can this machine see `bd`" is asked in exactly one place.
 *
 *   --write   project `bd export` onto the snapshot and write it. On the main
 *             branch only (`MAIN_BRANCH` in `scripts/lib/board.mjs`) —
 *             refused on any other branch, see `ON_MAIN` below.
 *   (none)    project `bd export` and compare with the committed snapshot.
 *
 * ── THREE ANSWERS, AND NONE OF THEM IS A SILENT PASS ───────────────────────
 *
 *   1. `bd` is on the PATH and the projection equals the snapshot: `ok`.
 *   2. They differ. On the main branch — where merges are made, locally, and
 *      where `bun run gates` is the deciding run — that is a FAILURE, with
 *      the ids that differ. On any other branch it is a `BYPASS:` line, which
 *      `scripts/gates.sh` renders as a BYPASS row and records in its stamp:
 *      every worktree shares ONE `bd` database (beads' own worktree model), and
 *      board writes are made on the main branch (see `ON_MAIN` below), so a lane's
 *      snapshot goes stale the moment main's board moves after the lane
 *      branched — a change that is not this lane's to commit. Failing the lane
 *      would make every lane's gates hostage to main's board edits; passing it
 *      as `ok` would print a verdict nobody measured. `BOARD_SYNC_STRICT=1`
 *      makes a lane strict too.
 *   3. `bd` cannot answer — not installed, no database (`bd bootstrap`), or it
 *      exits non-zero: a FAILURE. `BOARD_SYNC_BYPASS=1` turns it into a
 *      `BYPASS:` line that says the snapshot was not compared. Never `ok`.
 *
 * CI does not run this gate: `scripts/gates.sh` names it in `CI_SKIP_NAMES`
 * with the reason (the installer writes that entry with this gate). The
 * snapshot's CONTENT is still judged there, by the `parked-items` and
 * `review-undone` gates; only its agreement with `bd` is not.
 *
 * WHAT IT IS BLIND TO, stated:
 *   - a `bd` database that is behind its own remote. This compares the snapshot
 *     with the LOCAL database; `bd dolt pull` is what brings the local one up.
 *   - the description, title and priority of a board issue. Only the label,
 *     status and `board.*` metadata are the board; the rest is for humans.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  BOARD_SNAPSHOT,
  MAIN_BRANCH,
  parseSnapshot,
  projectExport,
  serializeSnapshot,
  snapshotRemedy,
} from './lib/board.mjs';
import { gitEnv, headBranch, repoRoot } from './lib/git-env.mjs';
import { classifyBoard, makeEvaluator } from './lib/parked-evaluate.mjs';

const ROOT = repoRoot();
const WRITE = process.argv.includes('--write');
const BYPASS = Boolean(process.env.BOARD_SYNC_BYPASS);

/** Full-ref main detection, shared with `check-parked-items` (see `headBranch`
 *  and `MAIN_BRANCH`). */
const { branch } = headBranch(ROOT);
const ON_MAIN = branch === MAIN_BRANCH;

/** @param {string[]} lines */
function die(...lines) {
  for (const l of lines) console.error(l);
  process.exit(1);
}

/**
 * Ask `bd` for the whole store. `gitEnv` scrubs the repository-redirecting
 * variables first: `bd` locates its workspace through git, and a `GIT_DIR`
 * leaked from a hook would make it answer about another checkout's database —
 * the wrong-world defect `scripts/lib/git-env.mjs` exists for.
 *
 * @returns {{ ok: true, text: string } | { ok: false, why: string }}
 */
function bdExport() {
  try {
    const text = execFileSync('bd', ['export'], {
      cwd: ROOT,
      encoding: 'utf8',
      env: gitEnv(ROOT),
      maxBuffer: 256 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { ok: true, text };
  } catch (e) {
    const err = /** @type {{ code?: string, status?: number, stderr?: string }} */ (e);
    if (err.code === 'ENOENT') return { ok: false, why: '`bd` is not on the PATH' };
    const stderr = String(err.stderr ?? '')
      .trim()
      .split('\n')
      .slice(-3)
      .join(' | ');
    return {
      ok: false,
      why: `\`bd export\` exited ${err.status ?? '?'}${stderr ? `: ${stderr}` : ''}`,
    };
  }
}

/**
 * BOARD WRITES HAPPEN ON THE MAIN BRANCH ONLY. Every worktree shares ONE
 * `bd` database, so a `bd create` or `bd close` made on a lane is live in
 * every tree at once, and a close no longer travels with the fix that earned
 * it. So a lane never writes the board: it records each new row and each close
 * in its lane report under `## Board changes owed`, and whoever merges applies
 * them with `bd` on the main branch right after the merge. This refusal is the
 * half of that rule a script can hold. There is no override: an exception is a
 * `git checkout` of the main branch away. `docs/PARKED.md` states the rule; this is
 * its mechanism.
 */
if (WRITE && !ON_MAIN) {
  die(
    `board-sync --write: refused on \`${branch || '(detached HEAD)'}\` — the board is written on ${MAIN_BRANCH} only.`,
    '',
    'Every worktree shares one bd database, so a board write here would be live in every',
    'tree at once. A lane records each new row (four cells + condition) and each close',
    '(reason + fixing commit) in its lane report under `## Board changes owed`;',
    `they are applied with bd on ${MAIN_BRANCH} after the merge (docs/PARKED.md). Nothing was written.`,
  );
}

const exported = bdExport();
if (!exported.ok) {
  if (BYPASS && !WRITE) {
    console.log(`  ⚠  BOARD SYNC BYPASSED (BOARD_SYNC_BYPASS is set): ${exported.why}.`);
    console.log(`     ${BOARD_SNAPSHOT} was NOT compared with bd; this tree carries no claim that it matches.`);
    console.log(`BYPASS: BOARD_SYNC_BYPASS set — ${BOARD_SNAPSHOT} not compared with bd (${exported.why})`);
    process.exit(0);
  }
  die(
    `board-sync: cannot read the board from bd — ${exported.why}.`,
    '',
    `This is NOT a pass. ${BOARD_SNAPSHOT} is the board every other gate judges, and`,
    'this gate is the only thing that checks it against bd. Install bd (>= 1.3.0, the',
    'version whose `bd export` this reads), run `bd bootstrap` in a fresh clone, or say',
    'out loud that you are not checking:',
    '    BOARD_SYNC_BYPASS=1 bun run gates',
  );
}

const { records, problems } = projectExport(exported.text);
if (problems.length > 0) {
  die(
    `board-sync: bd holds ${problems.length} thing(s) the snapshot cannot represent honestly:`,
    ...problems.map((p) => `  ${p}`),
    '',
    'Fix them in bd; nothing was written.',
  );
}
const projected = serializeSnapshot(records);

/**
 * THE CLOSE-WITH-NO-FIX GUARD.
 *
 * The refusal above stops `--write` on a lane. It cannot stop a raw `bd close`
 * or `bd update --claim` on a lane, and beads itself asks for those: `bd ready`
 * lists every board row as ready work, and `bd prime` tells every session to
 * close what it finished. Such a write lands in the ONE shared database, and
 * the next sync on the main branch would carry it into the snapshot as if it
 * were a close. So there this asks, of every row the committed snapshot has and
 * bd has dropped (closed or gone): is its condition SATISFIED in this tree?
 *
 *   - SATISFIED: the fix is here. The drop passes.
 *   - `human`: a person decides, and the close is that decision. Passes.
 *   - pending, unknowable, broken, or no valid condition: a close with no fix
 *     behind it — the signature of a lane closing a row in bd. Refused.
 *
 * And a row still present whose `status` changed (`bd update --claim` sets
 * `in_progress`) is refused too: board rows are not claimed.
 *
 * The condition is read and judged by `scripts/lib/parked-evaluate.mjs` —
 * `classifyBoard` and the evaluator `check-parked-items` uses — never by a copy,
 * so the two gates cannot disagree about whether a row is ripe.
 *
 * THE DELIBERATE ROUTE is `BOARD_SYNC_ACCEPT_DROPS=<id,id>`, naming EXACTLY the
 * refused ids — a subset or a superset is refused, so it cannot be left set and
 * forgotten. Accepted ids are printed loudly, as a bypass is.
 *
 * @param {import('./lib/board.mjs').BoardRecord[]} oldRecords
 * @param {import('./lib/board.mjs').BoardRecord[]} newRecords
 * @returns {{ id: string, why: string, undo: string }[]}
 */
function unearnedChanges(oldRecords, newRecords) {
  const now = new Map(newRecords.map((r) => [r.id, r]));
  /** @type {ReturnType<typeof makeEvaluator>['evaluate'] | null} */
  let evaluate = null;
  const out = [];
  for (const r of oldRecords) {
    const n = now.get(r.id);
    if (n) {
      if (n.status !== r.status) {
        out.push({
          id: r.id,
          why: `status changed in bd, ${r.status} -> ${n.status} (board rows are not claimed)`,
          // Still open in bd, so `bd reopen` (closed issues only) is the wrong verb.
          undo: `bd update ${r.id} --status ${r.status}`,
        });
      }
      continue;
    }
    const c = classifyBoard([r]);
    if (c.humanRows.length > 0) continue;
    const row = c.conditioned[0];
    if (!row) {
      out.push({
        id: r.id,
        why: 'dropped from bd, and it carries no condition that can be evaluated',
        undo: `bd reopen ${r.id}`,
      });
      continue;
    }
    evaluate ??= makeEvaluator({ root: ROOT }).evaluate;
    const { state, checked } = evaluate(row.condition);
    if (state === 'satisfied') continue;
    out.push({
      id: r.id,
      why: `dropped from bd while its condition is ${state.toUpperCase()}: "${row.condition}" — ${checked}`,
      undo: `bd reopen ${r.id}`,
    });
  }
  return out;
}

const ACCEPT = (process.env.BOARD_SYNC_ACCEPT_DROPS ?? '')
  .split(',')
  .map((x) => x.trim())
  .filter(Boolean);

/**
 * `null` when nothing is refused (or the accepted ids are exactly the refused
 * ones, which it prints); otherwise the refusal lines.
 *
 * @param {{ id: string, why: string, undo: string }[]} unearned
 * @returns {string[] | null}
 */
function guardVerdict(unearned) {
  if (unearned.length === 0 && ACCEPT.length === 0) return null;
  const ids = unearned.map((u) => u.id).sort();
  const accepted = [...new Set(ACCEPT)].sort();
  if (ids.length > 0 && ids.join(',') === accepted.join(',')) {
    console.log(`  ⚠  BOARD_SYNC_ACCEPT_DROPS: ${ids.length} unearned change(s) ACCEPTED by name:`);
    for (const u of unearned) console.log(`     ${u.id}: ${u.why}`);
    return null;
  }
  const missing = ids.filter((id) => !accepted.includes(id));
  const extra = accepted.filter((id) => !ids.includes(id));
  return [
    `board-sync: bd changed ${ids.length} board row(s) with no fix behind the change, on ${MAIN_BRANCH}:`,
    ...unearned.map((u) => `  ${u.id}: ${u.why}\n      undo: ${u.undo}`),
    ...(accepted.length > 0
      ? [
          '',
          `  BOARD_SYNC_ACCEPT_DROPS must name EXACTLY these ids${missing.length ? `; missing: ${missing.join(', ')}` : ''}${extra.length ? `; not refused here: ${extra.join(', ')}` : ''}.`,
        ]
      : []),
    '',
    `  A board row is closed on ${MAIN_BRANCH} when its fix is in the tree (its condition is then`,
    '  SATISFIED), or by a person when its condition is `human`. A close or claim made in',
    '  bd from a lane is neither: undo it in bd with the `undo:` command printed under its id,',
    '  and let the lane list the close under `## Board changes owed` (docs/PARKED.md). If the',
    '  change is deliberate, name every id:  BOARD_SYNC_ACCEPT_DROPS=<id,id> node scripts/board-sync.mjs --write',
  ];
}

const path = join(ROOT, BOARD_SNAPSHOT);

if (WRITE) {
  // The guard needs the committed rows. None yet (a first write) is nothing
  // to guard; rows it cannot read are refused, never treated as none.
  let oldRecords = [];
  if (existsSync(path)) {
    const parsed = parseSnapshot(readFileSync(path, 'utf8'));
    if (parsed.errors.length > 0) {
      die(
        `board-sync --write: ${BOARD_SNAPSHOT} is malformed (${parsed.errors[0]}), so what bd`,
        'dropped cannot be checked. Restore it from git (`git checkout -- docs/board.jsonl`)',
        'and run again. Nothing was written.',
      );
    }
    oldRecords = parsed.records;
  }
  const refusal = guardVerdict(unearnedChanges(oldRecords, records));
  if (refusal) die(...refusal, '', 'Nothing was written.');
  writeFileSync(path, projected);
  console.log(`wrote ${BOARD_SNAPSHOT}: ${records.length} open board row(s) from bd.`);
  process.exit(0);
}

if (!existsSync(path)) {
  die(`board-sync: ${BOARD_SNAPSHOT} does not exist.`, ...snapshotRemedy(ON_MAIN));
}
const committed = readFileSync(path, 'utf8');
if (committed === projected) {
  console.log(`ok  ${BOARD_SNAPSHOT} matches bd: ${records.length} open board row(s).`);
  process.exit(0);
}

// ── They differ. Say exactly how, by id. ────────────────────────────────────
const { records: old, errors } = parseSnapshot(committed);
const before = new Map(old.map((r) => [r.id, JSON.stringify(r)]));
const after = new Map(records.map((r) => [r.id, JSON.stringify(r)]));
const added = [...after.keys()].filter((id) => !before.has(id));
const removed = [...before.keys()].filter((id) => !after.has(id));
const changed = [...after.keys()].filter((id) => before.has(id) && before.get(id) !== after.get(id));
const detail = [
  ...(errors.length ? [`  the committed snapshot is itself malformed (${errors.length} error(s)): ${errors[0]}`] : []),
  ...(added.length ? [`  in bd, not in the snapshot (${added.length}): ${added.join(', ')}`] : []),
  ...(removed.length ? [`  in the snapshot, closed or gone in bd (${removed.length}): ${removed.join(', ')}`] : []),
  ...(changed.length ? [`  changed in bd (${changed.length}): ${changed.join(', ')}`] : []),
];

const strict = ON_MAIN || Boolean(process.env.BOARD_SYNC_STRICT);

if (strict) {
  // On the main branch, say up front when the sync itself would be refused: the plain
  // remedy below is then the wrong instruction.
  const refusal = ON_MAIN && errors.length === 0 ? guardVerdict(unearnedChanges(old, records)) : null;
  die(
    `board-sync: ${BOARD_SNAPSHOT} is STALE against bd${ON_MAIN ? ` on ${MAIN_BRANCH}, where this is the deciding run` : ''}.`,
    ...detail,
    '',
    ...(refusal
      ? ['  → and `node scripts/board-sync.mjs --write` would refuse it:', ...refusal]
      : ON_MAIN
        ? [
            '  → node scripts/board-sync.mjs --write, then node scripts/check-parked-items.mjs',
            '    (raise with a written reason if the board grew), and commit the snapshot with',
            '    the baseline.',
          ]
        : [
            `  → a lane does not sync (--write refuses off ${MAIN_BRANCH}): merge or rebase onto`,
            `    ${MAIN_BRANCH} to pick up its snapshot, or run without BOARD_SYNC_STRICT.`,
          ]),
  );
}
console.log(
  `--  ${BOARD_SNAPSHOT} is STALE against bd on branch \`${branch || '(detached)'}\` — not the deciding run.`,
);
for (const d of detail) console.log(d);
console.log(`    Every worktree shares one bd database, so ${MAIN_BRANCH}'s board shows here. A lane does not`);
console.log(`    sync: board writes are made on ${MAIN_BRANCH} (docs/PARKED.md), whose gates refuse a stale snapshot.`);
console.log(
  `BYPASS: ${BOARD_SNAPSHOT} stale against bd on \`${branch || '(detached)'}\` (+${added.length} -${removed.length} ~${changed.length}); ${MAIN_BRANCH}'s gates decide`,
);
process.exit(0);
