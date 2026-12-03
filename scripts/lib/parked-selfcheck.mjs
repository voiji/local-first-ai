/**
 * The parked-items gate, checked against itself. Plain `assert`, no framework.
 *
 * WHY IT EXISTS. In the repo this came from, three defects shipped into this
 * gate in one session and all three are cases a dozen asserts would have
 * caught before a reviewer did:
 *
 *   - the board walk had no canary, so breaking the board reader printed
 *     `ok 0 open board rows, was 65` and exited GREEN;
 *   - a path git had never seen read as `satisfied`, so the gate told a reader
 *     to retire a live parked item;
 *   - `everTracked` used `git log` without `--full-history`, which answers
 *     "never tracked" for any path whose life happened on a merged branch —
 *     i.e. it switched OFF the ripening this gate exists to perform. That one
 *     was found by MEASUREMENT and was pinned by nothing, so the next refactor
 *     would have switched it off again in silence.
 *
 * WHY IT RUNS INLINE, at the top of every gate run, rather than as its own gate
 * row. In the repo this came from, a test type check sat RED for weeks because
 * it was a script nobody had registered, and three lint commands where
 * believing one covered the others cost 36 commits. A check wired into a list
 * is a check that can fall out of the list. This one runs
 * wherever the gate runs, costs a few milliseconds, and cannot be forgotten —
 * and if it ever gets slow enough to notice, that is the moment to move it.
 *
 * It asserts BEHAVIOUR, not implementation: every case here is one the gate got
 * wrong, or one a reviewer had to re-measure by hand. The board is read from
 * `bd` through `docs/board.jsonl`, so the row arms are expressed over the
 * snapshot's records.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseSnapshot, projectExport, serializeSnapshot } from './board.mjs';
import { git } from './git-env.mjs';

/**
 * A board row as `docs/board.jsonl` carries it. Every fixture below is built
 * with this so the shape under test is the snapshot's real shape — the thing
 * under test is the row classification, and its input is records
 * (`scripts/lib/board.mjs`).
 *
 * @param {string} id
 * @param {Partial<import('./board.mjs').BoardRecord>} cells
 * @returns {import('./board.mjs').BoardRecord}
 */
const row = (id, cells) => ({
  id,
  status: 'open',
  labels: ['board'],
  key: null,
  what: 'a thing',
  default: 'leave it',
  cost: 'some cost',
  condition: null,
  section: null,
  source: null,
  ...cells,
});

/** The four buckets in one board. */
const BOARD_WITH_ROWS = [
  row('t-1', { condition: '`human`' }),
  row('t-2', { what: 'a pipe in prose `File | Uint8Array`', condition: '`absent:src/gone.ts`' }),
  row('t-3', { what: 'a bare pipe in a condition', condition: '`gone:docs/PARKED.md|some-regex`' }),
  row('t-4', { what: 'no condition at all' }),
];

/**
 * A path really deleted, whose whole life happened on a branch that was
 * merged — which is the ONLY shape that distinguishes `git log --full-history`
 * from plain `git log`. Built in a throwaway repository, because a host repo
 * cannot be relied on to carry one: trunk commits, a side branch adds the file
 * and deletes it, trunk moves on, and the side branch is merged with `--no-ff`.
 * Plain `git log -- gone.txt` at the merge prints nothing (the merge is
 * TREESAME to its first parent, so the side branch is simplified away);
 * `--full-history` finds the deletion.
 *
 * The claim it pins is about git's answer, so it asks git a question with a
 * known answer, in a repository whose history is known.
 *
 * @param {(opts: { root: string }) => { evaluate: (c: string) => { state: string } }} makeEvaluator
 * @returns {string} the state `absent:gone.txt` evaluates to there
 */
function deletedOnAMergedBranch(makeEvaluator) {
  const dir = mkdtempSync(join(tmpdir(), 'parked-selfcheck-'));
  try {
    const run = (...args) =>
      git(
        [
          '-c',
          'user.name=parked-selfcheck',
          '-c',
          'user.email=parked-selfcheck@invalid',
          '-c',
          'commit.gpgsign=false',
          '-c',
          'core.hooksPath=/dev/null',
          ...args,
        ],
        { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] },
      );
    run('init', '-q', '-b', 'trunk');
    writeFileSync(join(dir, 'keep.txt'), 'a\n');
    run('add', 'keep.txt');
    run('commit', '-q', '-m', 'trunk');
    run('checkout', '-q', '-b', 'side');
    writeFileSync(join(dir, 'gone.txt'), 'g\n');
    run('add', 'gone.txt');
    run('commit', '-q', '-m', 'add');
    run('rm', '-q', 'gone.txt');
    run('commit', '-q', '-m', 'delete');
    run('checkout', '-q', 'trunk');
    writeFileSync(join(dir, 'keep.txt'), 'b\n');
    run('commit', '-q', '-a', '-m', 'trunk moves on');
    run('merge', '-q', '--no-ff', '--no-edit', 'side');
    return makeEvaluator({ root: dir }).evaluate('absent:gone.txt').state;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The exact shape of a shipped defect: a condition, its closing backtick, and
 *  then prose — all in the condition cell. */
const MALFORMED_CONDITION = "`gone:src/a.ts|never calibrated` — that sentence is the branch's own admission";

export function selfCheck({
  classifyBoard,
  evaluate,
  parseCondition,
  shallow,
  makeEvaluator,
  withoutPaths,
  DEFERRAL_WORDS,
}) {
  // ── withoutPaths: a tracked path is dropped, nothing else is ──────────────
  const files = new Set(['src/deferred-queue.ts', 'src/delete this when.ts', 'docs/PARKED.md']);
  const seen = (line) => DEFERRAL_WORDS.test(withoutPaths(line, files));
  assert.equal(seen('"src/deferred-queue.ts",'), false, 'a tracked path is not a deferral');
  assert.equal(seen('"src/delete this when.ts",'), false, 'a tracked path with spaces in it is not a deferral');
  assert.equal(seen('"src/gone-deferred.ts",'), true, 'a path-shaped string that names no tracked file is still read');
  assert.equal(seen('"src/deferred-queue.ts", // TODO later'), true, 'prose on the same line as a path is still read');
  assert.equal(seen('// parked until Q3'), true, 'untagged prose is still read');

  // ── classifyBoard: the buckets, and the C1 canary ─────────────────────────
  const b = classifyBoard(BOARD_WITH_ROWS);
  assert.equal(b.openRows, 4, 'four open rows');
  assert.equal(b.humanRows.length, 1, 'the `human` row is bucketed as human');
  assert.equal(b.conditioned.length, 2, 'the two checkable rows are handed on for evaluation');
  assert.equal(b.withoutCondition, 1, 'the row with no condition is counted');
  assert.equal(
    b.openRows,
    b.humanRows.length + b.conditioned.length + b.withoutCondition,
    'the buckets must ACCOUNT for every row — a short tally is how a whole category went missing',
  );
  assert.ok(
    b.conditioned.some((r) => r.condition === 'gone:docs/PARKED.md|some-regex'),
    'a backticked condition reaches the evaluator unwrapped, with its pipe intact',
  );
  assert.match(b.offenders[0], /NO board\.condition/, 'a missing condition is named as missing');

  // ── the fail-OPEN a board curation caught, pinned by INVERSION ─────────────
  // A commit wrote a condition and then its justification in the same cell.
  // One backtick came off the front, none off the back, and the evaluator got a
  // `gone:` regex trailing into prose — which matches nothing, so the row read
  // RIPE while its referent was alive. A malformed cell must count as NO
  // condition, never as a satisfied one.
  const malformed = classifyBoard([row('m-1', { condition: MALFORMED_CONDITION })]);
  assert.equal(
    malformed.withoutCondition,
    1,
    'a condition cell with prose after the closing backtick counts as NO condition',
  );
  assert.equal(
    malformed.conditioned.length,
    0,
    'and it is NEVER handed to the evaluator, which would report it ripe and retire a live row',
  );
  assert.match(
    malformed.offenders[0],
    /MALFORMED CONDITION CELL/,
    'the offender line says WHY, so the author fixes the cell instead of the board',
  );
  // The well-formed sibling must still pass, or the guard above is just a ban on
  // backticks.
  const wellFormed = classifyBoard([row('w-1', { condition: '`gone:src/a.ts|re`' })]);
  assert.equal(wellFormed.withoutCondition, 0, 'a condition alone in its cell is still accepted');
  assert.equal(wellFormed.conditioned.length, 1, 'and is still handed on for evaluation');
  const bare = classifyBoard([row('w-2', { condition: 'gone:src/a.ts|re' })]);
  assert.equal(bare.conditioned.length, 1, 'a condition needs no backticks in bd metadata');

  // ── THE MARKDOWN ESCAPE IS REFUSED IN A HOME THAT IS NOT MARKDOWN ─────────
  // Measured once: `gone:path\|regex` reached the evaluator with the path
  // ending in a backslash, missed the tracked set, and the row was reported
  // RIPE. Metadata has no parser to unescape it, so a condition still carrying
  // `\|` is refused before it can be evaluated at all.
  const escaped = classifyBoard([row('e-1', { condition: '`gone:src/a.ts\\|re`' })]);
  assert.equal(escaped.withoutCondition, 1, 'an escaped pipe in board.condition counts as NO condition');
  assert.equal(escaped.conditioned.length, 0, '...and never reaches the evaluator');
  assert.match(escaped.offenders[0], /ESCAPED PIPE/, '...and the offender line says why');

  // ── FOUR CELLS, NOT ONE ───────────────────────────────────────────────────
  // A Markdown board row once parsed as SIX cells for its whole life — a `||`
  // inside code — with its `default` cell empty, and nothing could see it.
  const missing = classifyBoard([
    row('c-1', { default: '', condition: '`human`' }),
    row('c-2', { cost: null, condition: '`human`' }),
  ]);
  assert.equal(missing.missingCells.length, 2, 'an empty and an absent cell are both reported');
  assert.equal(missing.humanRows.length, 2, '...without changing how the condition is bucketed');

  const empty = classifyBoard([]);
  assert.equal(empty.openRows, 0, 'C1: an empty board reports ZERO rows, which the caller MUST refuse');

  // ── THE SNAPSHOT FORMAT: one writer, one strict reader ────────────────────
  // Membership is the `board` label. An open issue with `board.*` metadata and no
  // label is HALF A ROW — invisible to the ratchet while looking like a row in
  // `bd show` — and must be refused, not dropped.
  const exported = [
    {
      _type: 'issue',
      id: 'x-2',
      status: 'open',
      labels: ['board'],
      metadata: {
        'board.what': 'w',
        'board.default': 'd',
        'board.cost': 'c',
        'board.condition': 'human',
      },
    },
    {
      _type: 'issue',
      id: 'x-1',
      status: 'in_progress',
      labels: ['board', 'needs-human'],
      metadata: {
        'board.what': 'w',
        'board.default': 'd',
        'board.cost': 'c',
        'board.condition': 'human',
      },
    },
    {
      _type: 'issue',
      id: 'x-3',
      status: 'closed',
      labels: ['board'],
      metadata: { 'board.what': 'w' },
    },
    { _type: 'memory', key: 'k', value: 'v' },
    // An ordinary tracked task is NOT a board row. Counting it would inflate a
    // down-only ratchet.
    { _type: 'issue', id: 'x-0', status: 'open', labels: ['bug'], metadata: { team: 'x' } },
  ]
    .map((r) => JSON.stringify(r))
    .join('\n');
  const projected = projectExport(exported);
  assert.deepEqual(projected.problems, [], 'a clean export projects without problems');
  assert.deepEqual(
    projected.records.map((r) => r.id),
    ['x-1', 'x-2'],
    'open board issues only, sorted by id; closed rows, other issues and memories are not the board',
  );
  const text = serializeSnapshot(projected.records);
  assert.deepEqual(parseSnapshot(text).errors, [], 'what the writer writes, the reader accepts');
  assert.equal(serializeSnapshot(parseSnapshot(text).records), text, '...and round-trips byte for byte');
  const halfRow = projectExport(
    JSON.stringify({
      _type: 'issue',
      id: 'h-1',
      status: 'open',
      labels: [],
      metadata: { 'board.condition': 'human' },
    }),
  );
  assert.equal(halfRow.problems.length, 1, 'HALF A ROW (board.* metadata, no label) is a problem');
  assert.match(halfRow.problems[0], /HALF A ROW/);
  const typed = projectExport(
    JSON.stringify({
      _type: 'issue',
      id: 'n-1',
      status: 'open',
      labels: ['board'],
      metadata: { 'board.what': 123 },
    }),
  );
  assert.equal(typed.problems.length, 1, 'a cell bd stored as a NUMBER is refused, never stringified');
  const reordered = text.split('\n')[0].replace(/^\{"id":("[^"]*"),"status":("[^"]*"),/, '{"status":$2,"id":$1,');
  assert.ok(parseSnapshot(`${reordered}\n`).errors.length > 0, 'a hand-reordered line is refused');
  assert.ok(
    parseSnapshot(`${text.split('\n')[1]}\n${text.split('\n')[0]}\n`).errors.length > 0,
    'out-of-order ids are refused — the writer sorts',
  );

  // ── parseCondition: the grammar's own refusals ────────────────────────────
  assert.equal(parseCondition('human'), null, '`human` is legal');
  assert.equal(parseCondition('gone:a.ts|re'), null, 'gone takes two arguments');
  assert.ok(parseCondition('when branch fix/x lands'), 'a PLAN is refused — the whole reason this grammar exists');
  assert.ok(parseCondition('gone:a.ts'), 'gone with one argument is refused');

  // ── evaluate: all four outcomes, against the REAL repo ────────────────────
  // No mocks: the states differ by what git and the tree actually say, and a
  // mock would be a second derivation of exactly that.
  assert.equal(evaluate('human').state, 'human');
  // Anchored on a long-tracked file, deliberately. Pointing these at THIS file
  // made the first run fail with `broken` because it was not yet `git add`ed —
  // correct behaviour, and a self-check whose own trackedness is a variable is
  // an instrument that moves while you read it.
  assert.equal(
    evaluate('gone:docs/PARKED.md|machine-checkable').state,
    'pending',
    'a pattern that still matches is NOT ripe — the load-bearing quiet direction',
  );
  assert.equal(evaluate('gone:docs/PARKED.md|zzz-no-such-text').state, 'satisfied', 'a pattern that is gone IS ripe');
  assert.equal(evaluate('atmost:docs/PARKED.md|PARKED|0').state, 'pending', 'atmost counts matches against its limit');
  // THE `--full-history` PIN, and it is the reason this file exists at all.
  // Plain `git log -- <path>` simplifies history away and answers "never
  // tracked" for this path; only `--full-history` finds it. Without this
  // assertion, deleting that flag passes every other check here while
  // switching the gate's ripening OFF for every deleted file — measured: it
  // did pass, before this line was added.
  // Asked in a throwaway repository with known history, so it runs in every
  // checkout, shallow or not.
  assert.equal(
    deletedOnAMergedBranch(makeEvaluator),
    'satisfied',
    'a file deleted on a merged branch MUST still ripen; ' +
      'if this fails, everTracked has lost --full-history and no deletion will ever ripen again',
  );

  // The LOAD-BEARING half, asserted in BOTH modes and never relaxed: a path git
  // has never had must never read as SATISFIED. Reading it as satisfied is the
  // original defect — it told a reader to retire live work.
  const neverHad = evaluate('absent:no-such-dir/no-such-file-ever.ts').state;
  assert.notEqual(
    neverHad,
    'satisfied',
    'a path git has never had must NEVER read as satisfied, in any checkout — ' +
      'that is what told a reader to retire live work',
  );
  // WHICH not-satisfied state is correct depends on whether this checkout can
  // answer the question at all. A full clone CAN, so an unanswerable path is
  // broken paperwork. A shallow clone CANNOT tell "never tracked" from "history
  // truncated", so it must say so rather than accuse the author of a typo.
  // Asserting the exact state in each mode, rather than only `notEqual` above,
  // keeps this from degrading into a check that would pass on either behaviour.
  assert.equal(
    neverHad,
    shallow ? 'unknowable' : 'broken',
    shallow
      ? 'on a SHALLOW clone a never-tracked path is NOT EVALUABLE HERE, not broken paperwork'
      : 'a path git has never had is NOT EVALUABLE — broken paperwork, not a satisfied condition',
  );
}
