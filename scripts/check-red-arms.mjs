/**
 * RED-ARM REGISTRY GATE — gate `red-arms` in `scripts/gates.sh`. Installed by
 * `repo-gates` with the Playwright layer.
 *
 * WHY THIS EXISTS. An assertion that has never been observed to FAIL is not an
 * oracle. It is a sentence. A branch can stamp a multi-engine verdict while some
 * of its named gestures have no oracle at all: a click that asserts a state the
 * page was already in passes with the feature entirely dead, and a drag that
 * engaged and moved by zero satisfies every assertion in a file that never
 * measured the movement. This gate is the mechanism that says so: an e2e spec
 * is either named by a registry entry carrying a recorded red arm, or it is
 * named in `scripts/red-arm-allowlist.json` as one that pre-dates the gate.
 * There is no third state, and the allowlist can only get shorter.
 *
 * ── WHEN IT MEASURES NOTHING ──────────────────────────────────────────────
 *
 * This install ships an EMPTY registry and an EMPTY allowlist, because
 * repo-gates does not know this repo's specs. With neither an entry nor an
 * allowlist line, nothing claims a red arm and there is nothing to hold: the
 * gate ends with a `SKIP:` line and `scripts/gates.sh` renders the row as
 * `skip`, never `ok`. The first registry entry (or allowlist line) switches it
 * on, and from then on EVERY tracked spec must be covered or allowlisted.
 *
 * ── THE REGISTRY ──────────────────────────────────────────────────────────
 *
 * `docs/oracles/<id>.json`, one file per oracle, id === filename stem. Written
 * by `scripts/record-red-arm.mjs` from a run, not by hand.
 *
 * Read through `git ls-files`, not `readdirSync`: a `.gitignore` may cover
 * `docs/`, and off the index an untracked scratch `.json` left in
 * `docs/oracles/` would redden one worktree while `git status` read clean and
 * no commit could fix it. The spec list is read the same way, so this gate sees
 * exactly what CI sees.
 *
 * ── WHAT IT REFUSES, and the one that actually arms the oracle ────────────
 *
 * A registry entry that names a failure text no mutation ever produced would
 * satisfy every structural check and prove nothing. The mechanical link that
 * closes it is that the entry carries the run's OWN OUTPUT, and
 * `expected_failure_text` must be:
 *
 *   (a) non-empty,
 *   (b) a substring of `red.output`,   — you cannot name a text the run did not print
 *   (c) NOT a substring of `green.output`. — and it must DISCRIMINATE
 *
 * (c) is the half that matters. A mutant that went red through a DIFFERENT,
 * pre-existing check proves nothing about the new one, and that is only
 * knowable by reading the refusal string. "It went red" is exactly as vacuous
 * as "it went green" until the reason is pinned to the arm that was supposed to
 * catch it.
 *
 * STATED HONESTLY: this makes the text unnameable-by-invention, not
 * unfakeable. Someone can paste a red output they never ran. What it buys is
 * that the two strings must be CONSISTENT with each other and must differ in
 * the one place the assertion lives — which is not something you produce by
 * accident, and is visible in review as a transcript rather than a claim.
 *
 * The rest:
 *
 *   - `assertion` must still appear in `spec`, whitespace-normalised: the
 *     STALENESS refusal, a registry entry older than the guard it describes.
 *     Compared with ALL whitespace stripped, because a formatter reflows these
 *     files and a re-indent is not a change of guard; see `norm` for the one
 *     reflow that still reads as stale, and why that is the safe direction.
 *   - `mutation.restore` may not name `git checkout` / `restore` / `stash`.
 *     Those commands have eaten uncommitted work; restore a mutated file from a
 *     byte copy. One regex makes that a rule rather than a habit. The field
 *     answers HOW the file was put back; a negative claim about what was
 *     avoided belongs in a note, where no scanner reads it as an instruction.
 *   - `red.output` and `green.output` must differ, and where BOTH arms recorded
 *     a numeric `value`, those must differ too. An entry whose two arms are the
 *     same measurement has recorded one run twice.
 *   - `threshold` is a number, or `null` WITH a `threshold_note`. The null path
 *     exists because a pass/fail oracle genuinely has no threshold and forcing
 *     a number would invite an invented one.
 *   - `covers.observed` must be non-empty. An entry that observed nothing is a
 *     design note.
 *   - `source.ref` must name a file git tracks: the note the arm is recorded in.
 *   - `source.kind` must be `run`, except for ids in BACKFILL_IDS, which ships
 *     EMPTY: every entry must come from a run the recorder drove.
 *
 * ── WHAT IT STRUCTURALLY CANNOT SEE ───────────────────────────────────────
 *
 * IT IS PER-SPEC, NOT PER-ASSERTION. A spec with one recorded arm covers its
 * file for this gate even when it holds twenty other assertions that were never
 * falsified — an entry's `covers.not_falsified` says so. Per-assertion would
 * need a diff against the merge base, which is a different mechanism; this one
 * is a tree read that runs anywhere, including CI.
 *
 * It cannot tell whether a run happened. It checks that a transcript exists,
 * that it is internally consistent, and that the assertion it describes is
 * still in the file. `covers.not_falsified` is prose and is not validated
 * beyond being present.
 *
 * It scans the host's e2e specs only, as `scripts/lib/spec-set.mjs` derives
 * them from the Playwright config (`testDir`, `testMatch`; default
 * `tests/e2e/**\/*.spec.ts`), the same derivation the installer's browser-reach
 * rows use. A unit test that fails for a new reason is a smaller and
 * differently-shaped problem. Widening this later is a decision with its own
 * baseline, not a default. A config the reader cannot parse fails the gate
 * closed; `RED_ARMS_SPECS` names the set by hand.
 */

import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { git, repoRoot } from './lib/git-env.mjs';
import { refuseAll, writeDecision } from './lib/ratchet.mjs';
import { OVERRIDE_ENV, specSet } from './lib/spec-set.mjs';

const ROOT = repoRoot();
const REGISTRY_DIR = 'docs/oracles';
const ALLOWLIST = 'scripts/red-arm-allowlist.json';

/**
 * The ONLY ids permitted to carry `source.kind: "backfill"` (a hand-written
 * entry, not a recorded run). Ships EMPTY, so every entry must come from a run
 * the recorder drove. Adding an id here is a diff a reviewer sees.
 */
const BACKFILL_IDS = new Set([]);

const REQUIRED_STRINGS = ['id', 'spec', 'assertion', 'expected_failure_text'];

const tracked = (dir, keep) =>
  git(['ls-files', '-z', ...(dir ? ['--', dir] : [])], { cwd: ROOT, encoding: 'utf8' })
    .split('\0')
    .filter((f) => f !== '' && keep(f))
    .sort();

/**
 * Indentation, line wrapping, quote style, semicolons and trailing commas are not
 * changes of guard; the tokens are. ALL whitespace is dropped rather than
 * collapsed, because collapsing is not enough: biome breaks a long call after the
 * open paren, and `expect(inkMoved` vs `expect(\n\tinkMoved` differ by a space
 * that was never there to collapse. Quote characters, commas and semicolons are
 * dropped for the same reason: a host formatter that prefers double quotes
 * rewrites `'x'` to `"x"`, and a wrapped call gains a trailing comma. Read as
 * STALE, either would send the reader to re-run an arm over a change that was not
 * one. The cost is that a change of ONLY a quote, comma or semicolon is invisible
 * here, and that is not a change of what the assertion guards.
 */
const norm = (s) => s.replace(/[\s'"`,;]+/g, '');

const fail = (lines) => {
  console.error('');
  for (const l of lines) console.error(l);
  console.error('');
  console.error('check-red-arms FAILED.');
  process.exit(1);
};

// Which files are the host's specs is `scripts/lib/spec-set.mjs`'s question, the one the
// installer also asks: a host whose Playwright `testDir` is not `tests/e2e` otherwise reads
// `skip` forever, because zero specs were counted and zero is what a skip reports.
const specSetOf = specSet(ROOT);
if (specSetOf.unreadable.length > 0) {
  // FAIL CLOSED. Falling back to `tests/e2e` here is the very defect this module ends, and
  // `skip` would hide it again behind a row that reads as nothing wrong.
  fail([
    "check-red-arms: cannot tell which files are this host's e2e specs; refusing to guess:",
    ...specSetOf.unreadable.map((u) => `    ${u}`),
    '    The playwright config is read as TEXT (never run). Write `testDir` and `testMatch` as',
    '    string literals, regexes or arrays of them, or name the spec set yourself:',
    `    ${OVERRIDE_ENV}='playwright/tests/**/*.pwtest.ts' node scripts/check-red-arms.mjs`,
  ]);
}
const specs = tracked(specSetOf.source === 'default' ? 'tests/e2e' : '', specSetOf.isSpec);
const entryFiles = tracked(REGISTRY_DIR, (f) => f.endsWith('.json'));

let allow;
try {
  allow = JSON.parse(readFileSync(join(ROOT, ALLOWLIST), 'utf8'));
} catch (err) {
  fail([`check-red-arms: cannot read ${ALLOWLIST} — ${err.message}`]);
}
const allowed = new Set(allow.specsWithoutRedArm ?? []);

const WRITE = process.argv.includes('--write');
const reasonAt = process.argv.indexOf('--reason');
const reason = reasonAt > 0 ? (process.argv[reasonAt + 1] ?? '').trim() : '';

if (entryFiles.length === 0 && allowed.size === 0) {
  if (WRITE) {
    fail([
      `check-red-arms --write: no ${REGISTRY_DIR}/*.json record exists, so there is nothing to seed around.`,
      '    Record the first red arm (scripts/record-red-arm.mjs), commit it, then run --write.',
    ]);
  }
  // Nothing claims a red arm and nothing is exempted: this gate measured nothing
  // and must not read as a pass.
  console.log(
    `red-arms: ${specs.length} tracked e2e spec(s) [${specSetOf.describe}], 0 registry entries under ${REGISTRY_DIR}/, empty allowlist.`,
  );
  console.log(`SKIP: no oracle claims a red arm (no ${REGISTRY_DIR}/*.json, empty ${ALLOWLIST}) — nothing held`);
  process.exit(0);
}

const problems = [];
/** spec path -> ids of the entries claiming it */
const covered = new Map();

for (const f of entryFiles) {
  const at = (msg) => problems.push(`${f}  ${msg}`);
  const stem = f.slice(f.lastIndexOf('/') + 1, -'.json'.length);

  let e;
  try {
    e = JSON.parse(readFileSync(join(ROOT, f), 'utf8'));
  } catch (err) {
    at(`is not valid JSON — ${err.message}`);
    continue;
  }

  for (const k of REQUIRED_STRINGS) {
    if (typeof e[k] !== 'string' || e[k].trim() === '') at(`field \`${k}\` must be a non-empty string`);
  }
  if (e.id !== stem) at(`field \`id\` is "${e.id}" but the filename says "${stem}"`);

  const arms = ['red', 'green'].map((k) => (e[k] && typeof e[k].output === 'string' ? e[k] : null));
  if (arms.some((a) => a === null || a.output.trim() === '')) {
    at('both `red.output` and `green.output` must be non-empty strings — the two arms ARE the evidence');
  }
  if (!e.mutation || typeof e.mutation.broke !== 'string' || typeof e.mutation.restore !== 'string') {
    at('field `mutation` must carry `broke` (what was broken) and `restore` (how it was put back)');
  }
  if (!Array.isArray(e.aiming_guards) || e.aiming_guards.length === 0) {
    at(
      'field `aiming_guards` must list what stops a PASS being vacuous — an oracle that responds is not an oracle that is aimed',
    );
  }
  if (!e.covers || !Array.isArray(e.covers.observed) || e.covers.observed.length === 0) {
    at('field `covers.observed` must name at least one site this arm actually measured');
  }
  if (e.covers && (!Array.isArray(e.covers.asserted_by_construction) || !Array.isArray(e.covers.not_falsified))) {
    at(
      'field `covers` must carry `asserted_by_construction` and `not_falsified` arrays, even when empty — an absent split reads as full coverage',
    );
  }
  if (!e.source || typeof e.source.ref !== 'string')
    at('field `source.ref` must name the tracked note the arm is recorded in');

  // Every check below is guarded by its own inputs rather than by a shared
  // bail-out: a malformed entry should report every way it is malformed, and
  // a cascade of derived complaints hides the one that matters.

  // ── The staleness refusal ──────────────────────────────────────────────
  if (typeof e.spec !== 'string' || typeof e.assertion !== 'string') {
    // Already reported as a missing required field.
  } else if (!specs.includes(e.spec)) {
    at(`field \`spec\` names "${e.spec}", which git does not track as a spec here (${specSetOf.describe})`);
  } else {
    if (!norm(readFileSync(join(ROOT, e.spec), 'utf8')).includes(norm(e.assertion))) {
      at(
        `STALE — the recorded assertion is no longer in ${e.spec}.\n` +
          '    The guard moved and the arm did not. Re-run the falsification against the\n' +
          '    assertion as it stands now, or delete the entry; do not edit the text to match.',
      );
    }
    if (!covered.has(e.spec)) covered.set(e.spec, []);
    covered.get(e.spec).push(e.id);
  }

  // ── T2: the failure text must be produced, and must discriminate ───────
  if (arms[0] && arms[1] && typeof e.expected_failure_text === 'string') {
    const t = e.expected_failure_text;
    if (t.trim() !== '' && !arms[0].output.includes(t)) {
      at(
        '`expected_failure_text` does not appear in `red.output`.\n' +
          '    An entry may only name a failure its own recorded run printed.',
      );
    }
    if (t.trim() !== '' && arms[1].output.includes(t)) {
      at(
        '`expected_failure_text` appears in `green.output` TOO, so it discriminates nothing.\n' +
          '    "It went red" is as vacuous as "it went green" until the reason is pinned to\n' +
          '    the arm that was supposed to catch it.',
      );
    }
    if (arms[0].output === arms[1].output) {
      at('`red.output` and `green.output` are identical — one run recorded twice is not two arms');
    }
    const [rv, gv] = arms.map((a) => a.value);
    if (typeof rv === 'number' && typeof gv === 'number' && rv === gv) {
      at(`\`red.value\` and \`green.value\` are both ${rv} — the mutation changed nothing measurable`);
    }
  }

  // ── The `cp, never git checkout` rule, mechanically ────────────────────
  if (e.mutation && typeof e.mutation.restore === 'string') {
    const m = /git\s+(checkout|restore|stash)/.exec(e.mutation.restore);
    if (m) {
      at(
        `\`mutation.restore\` names \`git ${m[1]}\`. Restore a mutated file from a BYTE COPY\n` +
          '    (`cp`). Those three commands can discard uncommitted work.',
      );
    }
  }

  // ── The threshold, or a stated reason there is none ────────────────────
  if (typeof e.threshold !== 'number') {
    if (e.threshold !== null) {
      at('field `threshold` must be a number, or `null` with a `threshold_note`');
    } else if (typeof e.threshold_note !== 'string' || e.threshold_note.trim() === '') {
      at(
        '`threshold: null` needs a `threshold_note` saying why this oracle has no threshold.\n' +
          '    A pass/fail arm legitimately has none; an unexplained null is an invented number\n' +
          '    waiting to happen.',
      );
    }
  }

  // ── The backfill exemption, closed by id ───────────────────────────────
  if (e.source && e.source.kind !== 'run') {
    if (e.source.kind !== 'backfill') {
      at(`field \`source.kind\` is "${e.source.kind}" — it must be "run" or "backfill"`);
    } else if (!BACKFILL_IDS.has(e.id)) {
      at(
        '`source.kind: "backfill"` is permitted only for the ids in\n' +
          '    BACKFILL_IDS in this script, which ships empty. A new entry records a run it\n' +
          '    actually drove — which is what makes the recorder exist.',
      );
    }
  }
  if (e.source && typeof e.source.ref === 'string' && e.source.ref !== '') {
    const refs = git(['ls-files', '--', e.source.ref], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    if (refs.trim() === '') at(`field \`source.ref\` names "${e.source.ref}", which git does not track`);
  }
}

// ── The seed: `--write --reason` ──────────────────────────────────────────
if (WRITE) {
  const bad = problems.length;
  const wasSeeded = allow.seed !== undefined || allowed.size > 0;
  const now = specs.filter((s) => !covered.has(s));
  const next = wasSeeded && !process.argv.includes('--raise-baseline') ? now.filter((s) => allowed.has(s)) : now;
  const adding = now.filter((s) => !allowed.has(s));
  const entryBlocker =
    bad > 0
      ? {
          phase: 'edit',
          lines: [
            `REFUSED — ${bad} registry problem(s) are unresolved; the seed is not the way past them:`,
            ...problems.map((p) => `    ${p.split('\n')[0]}`),
          ],
        }
      : null;
  const reasonBlocker =
    adding.length > 0 && reason === ''
      ? {
          phase: 'edit',
          lines: [
            `REFUSED — --write would list ${adding.length} spec(s) and records WHY; none was given.`,
            '    Run it again with --reason "<why these specs have no red arm yet>".',
          ],
        }
      : null;
  const decision = writeDecision({
    argv: process.argv,
    // A first seed absorbs every uncovered spec by design; a later run may not.
    previous: Object.fromEntries((wasSeeded ? [...allowed] : now).map((s) => [s, 1])),
    current: Object.fromEntries(now.map((s) => [s, 1])),
    allowlistPath: ALLOWLIST,
    command: 'node scripts/check-red-arms.mjs',
    unit: 'uncovered e2e spec',
    extra: [entryBlocker],
  });
  refuseAll([reasonBlocker]);
  const seed = adding.length > 0 ? { reason, commit: decision.stamp, listed: adding.length } : allow.seed;
  writeFileSync(
    join(ROOT, ALLOWLIST),
    `${JSON.stringify({ _: allow._, seed, specsWithoutRedArm: next }, null, '\t')}\n`,
  );
  console.log(
    `wrote ${ALLOWLIST}: ${next.length} spec(s) listed (was ${allowed.size}), ${covered.size} covered by a record, at ${decision.stamp}.`,
  );
  process.exit(0);
}

// ── Coverage, and the allowlist that may only get shorter ─────────────────
const uncovered = specs.filter((s) => !covered.has(s) && !allowed.has(s));
if (uncovered.length > 0) {
  problems.push(
    `${uncovered.length} e2e spec(s) have neither a registry entry nor an allowlist line:`,
    ...uncovered.map((s) => `    ${s}`),
    '',
    '    A spec that has never been observed to FAIL is not an oracle, it is a sentence.',
    `    Record its red arm as ${REGISTRY_DIR}/<id>.json (scripts/record-red-arm.mjs). The`,
    '    allowlist is for specs that pre-date this gate; it is not where new work goes.',
    allow.seed === undefined && allowed.size === 0
      ? '    To list every spec that pre-dates the first oracle in one step, on a clean tree:\n' +
          '      node scripts/check-red-arms.mjs --write --reason "<why they have no red arm yet>"'
      : '    The allowlist was already seeded; a later spec is not absorbed without --raise-baseline.',
  );
}

// Stale allowlist lines, in both directions. Without these the list rots into a
// second, wrong description of the spec set — the exact defect the gate is for.
const goneFromTree = [...allowed].filter((s) => !specs.includes(s));
if (goneFromTree.length > 0) {
  problems.push(
    `${ALLOWLIST} lists ${goneFromTree.length} spec(s) git no longer tracks:`,
    ...goneFromTree.map((s) => `    ${s}`),
    '    Delete those lines. A list naming files that are gone is not a baseline.',
  );
}
const nowCovered = [...allowed].filter((s) => covered.has(s));
if (nowCovered.length > 0) {
  problems.push(
    `${ALLOWLIST} lists ${nowCovered.length} spec(s) that NOW have a registry entry:`,
    ...nowCovered.map((s) => `    ${s}  (covered by ${covered.get(s).join(', ')})`),
    '    Delete those lines. This is the ratchet: the list may only get shorter.',
  );
}

// ── The anchored-mutation uniqueness check ───────────────────────────────
//
// WHY THIS EXISTS, and it is the same argument as everything above it. A red
// arm's broken copy is regenerated by a CONTENT-ANCHORED `sed` stated in the
// manifest's own `mutate.broken_copy_note`, and every one of those notes
// asserts, in prose, that its anchor "occurs exactly once".
//
// A regenerated copy whose anchor matches a second line is a worse failure:
// `sed 's/A/B/'` without `g` substitutes the first match ON EVERY LINE, so the
// regenerated copy would break MORE than the one site the note records, and the
// arm would go red for a mutation wider than the one it claims. An arm reading
// red for the wrong reason reads exactly like one that works. The rule was
// enforced by prose, and prose is enforced by nobody. This is the rule, executed.
//
// IT COUNTS WITH `sed` ITSELF, not with a translated `RegExp`. sed's BRE and
// JavaScript disagree about `?`, `(`, `)` and `{` — `parts\.join(' ') : null;`
// means different things to the two engines — so a JS probe would be a SECOND
// derivation of "what does this anchor match", free to disagree with the one
// that actually regenerates the copy. The anchor is re-wrapped as a print
// address (`sed -n '/A/p'`) and the matching LINES are counted, because a
// substitution without `g` acts once per line, which makes "lines matched" and
// "lines changed" the same number.
//
// ZERO IS A FAILURE TOO, and it is the more likely one: an anchor that has
// stopped matching regenerates a copy IDENTICAL to the live file, so the "red"
// arm silently re-runs the green one.
//
// A `sed` is read as a COMMAND only when a quote or `-e` follows it, and it is
// CHECKED only when its token list names the manifest's `mutate.path`. Both
// discriminators are load-bearing against real notes: one may say "named by a
// git ref rather than by a sed command" — prose, no expression — and another may
// quote a line-numbered `sed` it STOPPED using, a mention with no file to run
// against.
// A manifest that states a command and yields none that names its own target
// fails, so this parser going blind to a new note shape is loud, not silent.
const MANIFEST_DIR = 'scripts/red-arms';

/**
 * Shell-tokenise from `at` until a redirect, newline or backtick ends the
 * command. Handles both quote styles and the `-e expr -e expr` form.
 * @returns {{ tokens: string[], quotedFirst: boolean }}
 */
function sedTokens(text, at) {
  const tokens = [];
  let quotedFirst = false;
  let i = at;
  while (i < text.length) {
    while (text[i] === ' ' || text[i] === '\t') i++;
    const c = text[i];
    if (c === undefined || c === '>' || c === '\n' || c === '`') break;
    if (c === "'" || c === '"') {
      const end = text.indexOf(c, i + 1);
      if (end < 0) break;
      if (tokens.length === 0) quotedFirst = true;
      tokens.push(text.slice(i + 1, end));
      i = end + 1;
    } else {
      let end = i;
      while (end < text.length && !' \t\n>`'.includes(text[end])) end++;
      if (end === i) break;
      tokens.push(text.slice(i, end));
      i = end;
    }
  }
  return { tokens, quotedFirst };
}

/**
 * The ADDRESS half of a sed expression: the pattern of `s<d>PAT<d>REPL<d>` or
 * of `/PAT/d`, with its delimiter, so it can be re-wrapped as a print address.
 * Returns `null` for a form this check does not understand, which is reported
 * rather than skipped.
 * @returns {{ pat: string, delim: string } | null}
 */
function anchorOf(expr) {
  const e = expr.trim();
  let delim;
  let i;
  if (e.startsWith('s') && e.length > 1) {
    delim = e[1];
    i = 2;
  } else if (e.startsWith('\\')) {
    delim = e[1];
    i = 2;
  } else if (e.length > 0 && !/[A-Za-z0-9]/.test(e[0])) {
    delim = e[0];
    i = 1;
  } else return null;
  let pat = '';
  for (; i < e.length; i++) {
    if (e[i] === '\\' && i + 1 < e.length) {
      pat += e[i] + e[i + 1];
      i++;
      continue;
    }
    if (e[i] === delim) return { pat, delim };
    pat += e[i];
  }
  return null;
}

const manifests = tracked(MANIFEST_DIR, (f) => f.endsWith('.manifest.json'));
let anchorsChecked = 0;
const anchorManifests = [];

for (const f of manifests) {
  const at = (msg) => problems.push(`${f}  ${msg}`);
  let m;
  try {
    m = JSON.parse(readFileSync(join(ROOT, f), 'utf8'));
  } catch (err) {
    at(`is not readable JSON — ${err.message}`);
    continue;
  }
  const target = m.mutate?.path;
  const blob = [m.mutate?.broken_copy_note, m.mutate?.note, typeof m.mutation === 'string' ? m.mutation : null]
    .filter((s) => typeof s === 'string')
    .join('\n');

  let stated = 0; // `sed` written as a command (quote or -e follows it)
  let runnable = 0; // …and naming this manifest's own mutate.path
  const re = /(^|[^A-Za-z])sed[ \t]/g;
  for (let hit = re.exec(blob); hit; hit = re.exec(blob)) {
    const { tokens, quotedFirst } = sedTokens(blob, hit.index + hit[0].length);
    if (!quotedFirst && tokens[0] !== '-e') continue; // prose, not a command
    stated++;
    if (!target || !tokens.includes(target)) continue; // a mention, no file to run
    const exprs = [];
    for (const t of tokens) {
      if (t === '-e') continue;
      if (t === target) break;
      exprs.push(t);
    }
    if (exprs.length === 0) continue;
    runnable++;

    for (const expr of exprs) {
      const a = anchorOf(expr);
      if (a === null) {
        at(`has a \`sed\` expression this check cannot read an anchor out of: ${expr}`);
        continue;
      }
      anchorsChecked++;
      // `\%PAT%p` is sed's own form for an address with a non-slash delimiter.
      const address = a.delim === '/' ? `/${a.pat}/p` : `\\${a.delim}${a.pat}${a.delim}p`;
      const r = spawnSync('sed', ['-n', address, target], {
        cwd: ROOT,
        encoding: 'utf8',
        maxBuffer: 256 * 1024 * 1024,
      });
      if (r.status !== 0) {
        at(`its anchor is not a pattern \`sed\` accepts: ${a.pat}\n` + `    ${(r.stderr || '').trim()}`);
        continue;
      }
      const matched = r.stdout === '' ? 0 : r.stdout.replace(/\n$/, '').split('\n').length;
      if (matched === 1) continue;
      at(
        matched === 0
          ? `its anchor matches NOTHING in ${target}, so the regenerated broken copy\n` +
              '    would be IDENTICAL to the live file and the "red" arm would re-run the\n' +
              `    green one. Anchor: ${a.pat}`
          : `its anchor matches ${matched} lines of ${target}, where the note's own rule\n` +
              '    is exactly one. A substitution without `g` acts on EVERY matching line, so\n' +
              '    this arm would go red for a mutation wider than the one it records.\n' +
              `    Anchor: ${a.pat}`,
      );
    }
  }
  if (stated > 0 && runnable === 0) {
    at(
      'states a `sed` command but none of them names `mutate.path`\n' +
        `    (${target ?? 'no mutate.path'}). Either the note's form changed and this parser\n` +
        '    went blind to it, or the command stopped naming its own target.',
    );
  } else if (runnable > 0) {
    anchorManifests.push(f.slice(f.lastIndexOf('/') + 1, -'.manifest.json'.length));
  }
}

if (problems.length > 0) fail(problems);

console.log(
  `ok  ${entryFiles.length} red-arm entr(y/ies) over ${covered.size} of ${specs.length} tracked e2e spec(s); ` +
    `${allowed.size} allowlisted without one (down-only).`,
);
if (manifests.length > 0) {
  console.log(
    `ok  ${anchorsChecked} anchored mutation(s) in ${anchorManifests.length} of ${manifests.length} manifest(s) ` +
      'each match exactly one line of their target: ' +
      anchorManifests.join(', '),
  );
}
