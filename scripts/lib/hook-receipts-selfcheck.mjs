/**
 * The hook-receipts gate, checked against itself. Plain `assert`, no framework.
 *
 * WHY IT EXISTS, and why it is not optional for THIS gate specifically.
 * `scripts/check-hook-receipts.mjs` carries an EXEMPTION LIST on a gate whose
 * stated design is that it has no bypass. The only reason that is an exception
 * rather than a laundering hole is one predicate — an entry is honoured only
 * for a commit that is already an ancestor of the published ref — and a
 * predicate that silently inverts turns the whole gate off while still printing
 * `ok`. Nothing else in the repo would notice: the gate's own green is the only
 * thing anybody reads.
 *
 * A verdict from a gate whose own parser is wrong measures nothing. That is
 * also why it runs INLINE at the top of the gate rather than as its own row — a
 * check wired into a list is a check that can fall out of the list; in the
 * origin repo a check sat red for weeks because it was a script nobody had
 * registered.
 *
 * It asserts BEHAVIOUR of the two pure functions the gate's verdict is built
 * from, with no git and no filesystem, so it costs microseconds. It pins the
 * decision only: the wiring — the real script, as a subprocess, against a
 * repository with a real `origin` — is not asserted here.
 */
import assert from 'node:assert/strict';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);

/** A row as the gate's `git log` walk produces it. */
const row = (sha, receipt, subject) => ({ sha, receipt, subject });

/** A well-formed entry, used as the base for the refusal cases below. */
const entry = (sha, subject, reason) => ({ sha, subject, reason });

const GOOD_LIST = {
  maxEntries: 1,
  entries: [entry(A, 'a published bypass', 'published, expensive to rewrite, declared here')],
};

/**
 * @param {object} fns
 * @param {(text: string, path: string) => { entries: unknown[], maxEntries: number|null, offenders: string[] }} fns.parseExceptions
 * @param {(args: object) => { honoured: object[], unreceipted: object[], offenders: string[] }} fns.decide
 */
export function selfCheck({ parseExceptions, decide }) {
  // ── decide: THE LOAD-BEARING INVERSION ────────────────────────────────────
  // An unreceipted commit that is not on the list must still fail. If this ever
  // passes, the gate has been replaced by a gate-shaped thing that prints ok.
  const unlisted = decide({
    rows: [row(B, '', 'a bare commit nobody declared')],
    entries: GOOD_LIST.entries,
    published: () => true, // deliberately the MOST permissive answer
  });
  assert.equal(
    unlisted.unreceipted.length,
    1,
    'an UNLISTED unreceipted commit must still be refused — even when every ' +
      'reachability question answers yes, the list is what excuses, not publication',
  );
  assert.equal(unlisted.honoured.length, 0, 'and nothing is reported as excused');

  // ── decide: THE ANCESTOR RULE, in all four not-true answers ───────────────
  // This is the rule that makes the list an exception rather than a bypass: you
  // cannot pre-approve a bypass for a commit you have not published. Each
  // answer below is a DIFFERENT not-yes, and `unknowable` must never read as
  // `yes` — the defect `scripts/lib/git-reachable.mjs` was written to fix.
  for (const [label, answer] of [
    ['not an ancestor (git said no)', () => false],
    ['the sha names no object', () => ({ absent: true })],
    ['the question is unanswerable here', () => ({ unknown: 'shallow clone' })],
    ['the published ref is not fetched', () => ({ noref: 'origin/main' })],
  ]) {
    const d = decide({
      rows: [row(A, '', 'a published bypass')],
      entries: GOOD_LIST.entries,
      published: answer,
    });
    assert.equal(d.honoured.length, 0, `a LISTED commit must NOT be excused when ${label} — unknowable is not yes`);
    assert.equal(d.unreceipted.length, 1, `and it stays in the refusal set when ${label}`);
    assert.ok(
      d.unreceipted[0].listedButNot,
      `the refusal must SAY the entry was found and declined when ${label}, ` +
        'or the author reads "add it to the list" and it is already there',
    );
  }

  // The yes case, so the four above are not merely a ban on honouring anything.
  const honoured = decide({
    rows: [row(A, '', 'a published bypass')],
    entries: GOOD_LIST.entries,
    published: () => true,
  });
  assert.equal(honoured.honoured.length, 1, 'a listed, published commit IS excused');
  assert.equal(honoured.unreceipted.length, 0, 'and leaves the refusal set empty');
  assert.equal(
    honoured.honoured[0].reason,
    GOOD_LIST.entries[0].reason,
    'the excused row carries its reason, because the gate must print it',
  );

  // ── decide: an entry whose SUBJECT disagrees with the commit ───────────────
  // The subject is in the file for human recognition, which makes it a fact
  // stated twice with nothing linking it to the commit. The link is this
  // check. It is also the only thing that
  // catches a wrong-sha paste: the list would then excuse a commit the author
  // never looked at.
  const mismatched = decide({
    rows: [row(A, '', 'actually a completely different commit')],
    entries: GOOD_LIST.entries,
    published: () => true,
  });
  assert.equal(mismatched.honoured.length, 0, 'a subject mismatch does NOT excuse the commit');
  assert.equal(mismatched.unreceipted.length, 1, 'it stays refused');
  assert.ok(
    mismatched.offenders.some((o) => /SUBJECT/.test(o)),
    'and the list itself is reported as wrong, naming the mismatch',
  );

  // ── decide: receipted commits are never consulted ─────────────────────────
  const receipted = decide({
    rows: [row(A, 'lefthook', 'a published bypass')],
    entries: GOOD_LIST.entries,
    published: () => true,
  });
  assert.equal(receipted.unreceipted.length, 0, 'a receipted commit is not refused');
  assert.equal(
    receipted.honoured.length,
    0,
    'and is NOT reported as excused — an entry that excused nothing must stay silent, ' +
      'or the gate claims to have forgiven a commit that earned its receipt',
  );

  // An entry naming a commit outside this walk prints nothing. A branch that
  // forked before the declared commit landed has no row for it, and "honoured"
  // there would be a claim about nothing.
  const notReached = decide({
    rows: [row(C, 'lefthook', 'unrelated')],
    entries: GOOD_LIST.entries,
    published: () => {
      throw new Error('published() must not be asked about a sha outside the walk');
    },
  });
  assert.equal(notReached.honoured.length, 0, 'an entry outside the walk is silent');
  assert.equal(notReached.unreceipted.length, 0, 'and changes no verdict');

  // ── parseExceptions: the refusals, one per way an entry can be meaningless ─
  const ok = parseExceptions(JSON.stringify(GOOD_LIST), 'x.json');
  assert.deepEqual(ok.offenders, [], 'the seeded shape is accepted');
  assert.equal(ok.entries.length, 1, 'and its entry is handed on');

  /** @param {object} mutate @param {RegExp} says */
  const refuses = (mutate, says, why) => {
    const list = { maxEntries: 1, entries: [{ ...GOOD_LIST.entries[0], ...mutate }] };
    const r = parseExceptions(JSON.stringify(list), 'x.json');
    assert.ok(r.offenders.length > 0, `REFUSED: ${why}`);
    assert.ok(
      r.offenders.some((o) => says.test(o)),
      `...and the offender line says why (${says}): got ${JSON.stringify(r.offenders)}`,
    );
    assert.equal(r.entries.length, 0, `...and the entry is NOT honoured: ${why}`);
  };

  // The named case, and the reason it is named: an exception with no reason is
  // an allowlist entry, with nothing a reviewer can weigh.
  refuses({ reason: '' }, /REASON/, 'an entry with an empty reason');
  refuses({ reason: '   \n  ' }, /REASON/, 'an entry whose reason is only whitespace');
  refuses({ reason: undefined }, /REASON/, 'an entry with no reason field at all');
  refuses({ subject: '' }, /SUBJECT/, 'an entry with no subject to recognise it by');
  refuses({ sha: 'aaaaaaaa' }, /FULL 40/, 'an abbreviated sha — a prefix is a wildcard');
  refuses({ sha: `${A}*` }, /FULL 40/, 'a glob');
  refuses({ sha: A.toUpperCase() }, /FULL 40/, 'an upper-case sha, which git never prints');
  refuses({ sha: 'refs/heads/main' }, /FULL 40/, 'a ref name, which moves');

  // ── parseExceptions: the RATCHET, in both directions ──────────────────────
  // Down-only in the strict sense: the count is a deterministic function of the
  // file, so a mismatch either way is refused. Adding an entry therefore takes
  // two deliberate edits in one reviewable diff; removing one takes a lowered
  // number. Neither can happen quietly, and there is no `--write` path that
  // could absorb an addition: a gate printing its own bypass is worse than no
  // gate.
  const grew = parseExceptions(
    JSON.stringify({
      maxEntries: 1,
      entries: [GOOD_LIST.entries[0], entry(B, 'another one', 'another reason')],
    }),
    'x.json',
  );
  assert.ok(
    grew.offenders.some((o) => /GREW/.test(o)),
    'two entries under a maxEntries of 1 is refused as GROWTH',
  );
  assert.equal(grew.entries.length, 0, 'and NOTHING on the list is honoured while it is wrong');

  const slack = parseExceptions(JSON.stringify({ maxEntries: 3, entries: [] }), 'x.json');
  assert.ok(
    slack.offenders.some((o) => /SLACK/.test(o)),
    'a maxEntries above the real count is refused as SLACK — unused headroom is ' +
      'a pre-approved future bypass, which is the one thing the ratchet forbids',
  );

  const dup = parseExceptions(
    JSON.stringify({ maxEntries: 2, entries: [GOOD_LIST.entries[0], GOOD_LIST.entries[0]] }),
    'x.json',
  );
  assert.ok(
    dup.offenders.some((o) => /DUPLICATE/.test(o)),
    'the same sha twice is refused — it would inflate the ratchet by one per copy',
  );

  for (const [bad, why] of [
    ['not json at all', 'a file that is not JSON'],
    [JSON.stringify([]), 'a top-level array'],
    [JSON.stringify({ entries: [] }), 'no maxEntries'],
    [JSON.stringify({ maxEntries: -1, entries: [] }), 'a negative maxEntries'],
    [JSON.stringify({ maxEntries: 1.5, entries: [] }), 'a fractional maxEntries'],
    [JSON.stringify({ maxEntries: 0 }), 'no entries array'],
  ]) {
    const r = parseExceptions(bad, 'x.json');
    assert.ok(r.offenders.length > 0, `REFUSED: ${why}`);
    assert.equal(r.entries.length, 0, `...and honours nothing: ${why}`);
  }

  // An empty, well-formed list is legal and honours nothing. It is what the file
  // looks like once the declared history has aged out, and the gate must not
  // need the file to be non-empty to work.
  const none = parseExceptions(JSON.stringify({ maxEntries: 0, entries: [] }), 'x.json');
  assert.deepEqual(none.offenders, [], 'an empty list is well-formed');
  assert.equal(none.entries.length, 0, 'and honours nothing');
}
