/**
 * THE CONDITION EVALUATOR — the one place a `docs/PARKED.md` condition is
 * judged against a tree.
 *
 * A module of its own so a second gate can ask the same question without a
 * second copy of the answer: `scripts/board-sync.mjs` refuses, on the main
 * branch, a row bd dropped while its condition is still pending (a close with
 * no fix behind it). Two evaluators would be the duplicate-derivation defect
 * — two derivations of one fact, free to disagree unseen; the two gates must
 * never disagree about whether a row is ripe.
 *
 * `parseCondition` (the grammar) and `classifyBoard` (which cell is a row's
 * condition, and whether it parses) live here for the same reason:
 * `board-sync` must read a row's condition exactly as `check-parked-items`
 * does. `classifyBoard`'s NO-condition offender label is lane-neutral; the
 * `bd update` remedy prints only on the main branch, in `check-parked-items`.
 *
 * `makeEvaluator` binds the functions to one work tree: `root`, and its
 * `trackedSet`.
 *
 * THE TOOL-BACKED FORMS FAIL CLOSED. `oxlint-quiet`, `biome-quiet` and
 * `biome-formatted` ask a linter, and run the copy this repo installed (its
 * own bin under node_modules), never one a package runner would fetch. A repo
 * without that tool, or a tool that cannot answer, gets `broken` with the
 * reason: a condition nothing here can evaluate can never come true and can
 * never be seen not to, which is the defect this gate exists for.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BOARD_SNAPSHOT } from './board.mjs';
import { git } from './git-env.mjs';

const DOC = 'docs/PARKED.md';
const BOARD = BOARD_SNAPSHOT;

/**
 * @param {{ root: string, trackedSet?: Set<string> }} opts  `trackedSet` is
 *   `git ls-files` of `root`; computed here when the caller has not already.
 * @returns {{ evaluate: (condition: string) => { state: 'satisfied'|'pending'|'human'|'unknowable'|'broken', checked: string }, shallow: boolean }}
 */
export function makeEvaluator({ root, trackedSet: given }) {
  const ROOT = root;
  const trackedSet =
    given ??
    new Set(
      git(['ls-files'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
        .split('\n')
        .filter(Boolean),
    );

  /**
   * A condition is SATISFIED (the item is ripe, retire it), PENDING (still real),
   * or UNCHECKABLE (`human`). There is no fourth answer: a condition this parser
   * cannot read is refused before it gets here, which is the whole design.
   *
   * @param {string} condition
   * @returns {{state:'satisfied'|'pending'|'human', checked:string}}
   */
  /**
   * Has this repo EVER tracked `path`? One `git log` over a single pathspec, run
   * only when a condition's path misses the current tree — so it costs nothing on
   * the normal path and is the difference between "deleted" and "misspelt".
   *
   * Fails CLOSED: if git itself cannot answer, the path is treated as unknown
   * rather than as deleted. The whole point here is not to let an unanswerable
   * question read as "retire it".
   *
   * `--full-history` IS LOAD-BEARING, and the first version of this function did
   * not have it. Plain `git log -- <path>` applies history simplification and
   * prints NOTHING for a path whose whole life happened on a branch that was
   * merged — which, where work is done on lanes, is most of them. Measured in
   * the repo this came from, on a really deleted file: `git log -1 -- <path>`
   * was empty, `git log -1 --full-history -- <path>` found the deleting commit.
   * Without the flag this guard called every legitimately deleted file "a path
   * that never existed" and would have switched OFF the ripening it was written
   * to protect — a fix that breaks the feature it guards. Caught by running the
   * satisfied case, not by reading the code; `scripts/lib/parked-selfcheck.mjs`
   * pins it.
   */
  /**
   * Is this a SHALLOW clone — a repo whose history has been cut off, so
   * "was this path ever tracked" cannot be answered here at all?
   *
   * The installed CI workflow checks out with `fetch-depth: 0`, so
   * `parked-items` — which is not in `CI_SKIP_NAMES` and does run there — gets
   * a FULL clone and this branch is not the CI path. A workflow that drops that
   * line makes it the CI path. The workflow file is the authority for the clone
   * shape; no comment should restate it without naming it.
   *
   * The guard is not merely defensive: in a shallow clone
   * `git log --full-history` finds nothing for ANY path, so without it every
   * legitimately deleted file would come back `broken` and the reader would be
   * accused of a typo for a file that really was deleted — the same verdict
   * differing between two checkouts of one tree. Fail-closed rather than silent,
   * but a misaimed instrument all the same.
   *
   * So a shallow clone reports UNKNOWABLE HERE instead: printed, counted, and
   * NOT failed, because the honest answer is that this checkout cannot decide it.
   * The deciding run is the full-clone one — `bun run gates` before a local
   * merge.
   */
  function isShallowClone() {
    try {
      return (
        git(['rev-parse', '--is-shallow-repository'], {
          cwd: ROOT,
          encoding: 'utf8',
        }).trim() === 'true'
      );
    } catch {
      // Cannot tell -> assume the history IS there, so a genuinely missing path
      // still reports `broken` rather than being excused. The excuse is the
      // thing that needs proof, not the refusal.
      return false;
    }
  }

  const SHALLOW = isShallowClone();

  function everTracked(path) {
    try {
      return (
        git(['log', '--full-history', '--oneline', '-1', '--', path], {
          cwd: ROOT,
          encoding: 'utf8',
        }).trim() !== ''
      );
    } catch {
      return false;
    }
  }

  function evaluate(condition) {
    if (condition === 'human') {
      return { state: 'human', checked: 'a person decides; never ripens on its own' };
    }

    const sep = condition.indexOf(':');
    const kind = condition.slice(0, sep);
    const arg = condition.slice(sep + 1);
    const parts = arg.split('|');

    if (kind === 'absent') {
      if (trackedSet.has(parts[0])) {
        return { state: 'pending', checked: `${parts[0]} still exists` };
      }
      // Same distinction as `gone:` below, for the same reason: "the file was
      // deleted" is the condition coming true, "this repo has never had that
      // path" is a condition that cannot be evaluated at all.
      if (everTracked(parts[0])) {
        return { state: 'satisfied', checked: `${parts[0]} is no longer tracked` };
      }
      return SHALLOW
        ? {
            state: 'unknowable',
            checked: `${parts[0]} is not tracked, and this is a SHALLOW clone — whether it was ever tracked cannot be answered here`,
          }
        : {
            state: 'broken',
            checked: `${parts[0]} is not tracked and git has no history for it — the path is wrong, not the file gone`,
          };
    }

    if (kind === 'gone' || kind === 'atmost') {
      const [path, pattern, limitRaw] = parts;
      const limit = kind === 'gone' ? 0 : Number(limitRaw);
      if (!trackedSet.has(path)) {
        // A path this repo has never carried is a condition that cannot be
        // EVALUATED, and it must not read as one that came TRUE.
        //
        // This branch used to return `satisfied` for every untracked path, on
        // the reasoning that a deleted file counts zero. That reasoning is right
        // for a file that was deleted and wrong for every other way a path can
        // fail to resolve — a typo, a rename the condition did not follow, or a
        // stray `\` from a Markdown escape. Measured twice in the repo this came from: a
        // condition written into a board cell as `gone:path\|regex` arrived here
        // with the path ending in a backslash, missed `trackedSet`, and this
        // gate announced the parked item was ripe and told a reader to retire
        // it. A gate that says "you may delete this suppression now" about a
        // suppression still doing work is worse than no gate, because it is
        // believed.
        //
        // Git can tell the two apart, which makes this an identity and not a
        // proxy: a path that was EVER tracked and is not now was really deleted,
        // and its count really is zero. A path git has never heard of is broken
        // paperwork, and the gate says so instead of guessing which.
        if (everTracked(path)) {
          return { state: 'satisfied', checked: `${path} is no longer tracked, so the count is 0` };
        }
        return SHALLOW
          ? {
              state: 'unknowable',
              checked: `${path} is not tracked, and this is a SHALLOW clone — whether it was ever tracked cannot be answered here`,
            }
          : {
              state: 'broken',
              checked: `${path} is not tracked and git has no history for it — the path is wrong, not the file gone`,
            };
      }
      const body = readFileSync(join(ROOT, path), 'utf8');
      const n = (body.match(new RegExp(pattern, 'g')) ?? []).length;
      return {
        state: n <= limit ? 'satisfied' : 'pending',
        checked: `/${pattern}/ matches ${n}x in ${path} (condition: <= ${limit})`,
      };
    }

    if (kind === 'after') {
      const today = new Date().toISOString().slice(0, 10);
      return {
        state: today >= parts[0] ? 'satisfied' : 'pending',
        checked: `today is ${today}, condition date ${parts[0]}`,
      };
    }

    if (kind === 'oxlint-quiet') {
      const [rule, glob] = parts;
      return viaTool('oxlint', kind, (bin) => {
        const n = oxlintHits(bin, rule, glob);
        return {
          state: n === 0 ? 'satisfied' : 'pending',
          checked: `rule ${rule} fires ${n}x under ${glob} with the rule forced on`,
        };
      });
    }

    if (kind === 'biome-quiet') {
      const [rule, glob] = parts;
      return viaTool('biome', kind, (bin) => {
        const s = biomeSummary(bin, ['lint', `--only=${rule}`], glob);
        const n = s.errors + s.warnings;
        return {
          state: n === 0 ? 'satisfied' : 'pending',
          checked: `biome rule ${rule} reports ${n} diagnostic(s) under ${glob}`,
        };
      });
    }

    if (kind === 'biome-formatted') {
      return viaTool('biome', kind, (bin) => {
        const s = biomeSummary(bin, ['format'], parts[0]);
        return {
          state: s.changed === 0 ? 'satisfied' : 'pending',
          checked: `biome format would rewrite ${s.changed} of ${s.changed + s.unchanged} file(s) under ${parts[0]}`,
        };
      });
    }

    // Unreachable: parseCondition refuses anything not handled above.
    throw new Error(`unhandled condition kind ${kind}`);
  }

  /**
   * A tool-backed condition, asked of the copy of `tool` this repo installed.
   * Every way it cannot answer — no such tool here, a config it cannot
   * rewrite, a crash, output it cannot parse — is `broken` with the reason,
   * never a thrown stack and never a verdict.
   *
   * @param {string} tool
   * @param {string} kind
   * @param {(bin: string) => { state: 'satisfied'|'pending', checked: string }} ask
   */
  function viaTool(tool, kind, ask) {
    const bin = join(ROOT, 'node_modules', '.bin', tool);
    if (!existsSync(bin)) {
      return {
        state: 'broken',
        checked: `${kind} asks ${tool}, and this repo has none installed (no node_modules/.bin/${tool}) — install it, or restate the condition in a form this repo can evaluate`,
      };
    }
    try {
      return ask(bin);
    } catch (err) {
      const why = String(err instanceof Error ? err.message : err)
        .trim()
        .split('\n')[0]
        .slice(0, 200);
      return { state: 'broken', checked: `${tool} could not answer: ${why}` };
    }
  }

  /**
   * biome's `--reporter=json` summary. Its EXIT CODE cannot be used: measured, a
   * run reporting 136 noExplicitAny warnings exits 0, because biome fails only
   * on errors. A gate that read the exit code here would print `ok` over every
   * deferral it was pointed at — this set's own "green that is not a measurement".
   */
  function biomeSummary(bin, args, glob) {
    let stdout;
    try {
      stdout = execFileSync(bin, [...args, '--reporter=json', glob], {
        cwd: ROOT,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      if (typeof err.stdout !== 'string' || !err.stdout) throw err;
      stdout = err.stdout;
    }
    return JSON.parse(stdout).summary;
  }

  /**
   * Does `rule` still fire under `glob`, with every suppression of it removed?
   *
   * WHY IT REWRITES THE CONFIG rather than passing `-D rule`. Measured: `oxlint -D
   * anti-slop/no-runtime-typeof` reports ZERO diagnostics on a file an `overrides`
   * entry sets that rule to `off` for — the CLI flag loses to the override. Since
   * the override IS the parked item, asking "would this rule fire if the override
   * were gone" is the only question worth asking, and the only way to ask it is to
   * lint against a config that does not contain it.
   */
  function oxlintHits(bin, rule, glob) {
    if (!existsSync(join(ROOT, '.oxlintrc.json'))) {
      throw new Error('oxlint-quiet lints against a rewritten copy of .oxlintrc.json, and this repo has none');
    }
    const cfg = JSON.parse(readFileSync(join(ROOT, '.oxlintrc.json'), 'utf8'));
    cfg.rules = { ...cfg.rules, [rule]: 'error' };
    cfg.overrides = (cfg.overrides ?? [])
      .map((o) => {
        if (!o.rules || !(rule in o.rules)) return o;
        const { [rule]: _dropped, ...rest } = o.rules;
        return { ...o, rules: rest };
      })
      .filter((o) => Object.keys(o.rules ?? {}).length > 0);

    // At the repo root so the config's relative js-plugin specifier and its
    // ignore patterns resolve exactly as the real one's do.
    const tmp = join(ROOT, '.oxlintrc.parked-check.json');
    try {
      writeFileSync(tmp, JSON.stringify(cfg, null, '\t'));
      const out = execFileSync(bin, ['--config', '.oxlintrc.parked-check.json', '-f', 'json', glob], {
        cwd: ROOT,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        env: {
          ...process.env,
          NODE_OPTIONS: '--experimental-strip-types --no-warnings',
        },
      });
      return countRule(out, rule);
    } catch (err) {
      // oxlint exits non-zero when it reports errors, which is the interesting
      // case, not a failure. Its stdout still carries the JSON.
      const stdout = typeof err.stdout === 'string' ? err.stdout : '';
      if (!stdout) throw err;
      return countRule(stdout, rule);
    } finally {
      rmSync(tmp, { force: true });
    }
  }

  function countRule(stdout, rule) {
    const bare = rule.includes('/') ? rule.slice(rule.indexOf('/') + 1) : rule;
    const parsed = JSON.parse(stdout);
    return parsed.diagnostics.filter((d) => String(d.code).includes(`(${bare})`)).length;
  }

  return { evaluate, shallow: SHALLOW };
}

// ---------------------------------------------------------------- parsing ---

const PLAN_SHAPED = /\b(?:branch|PR|pull request|lands?|ships?|merge[ds]?|wave|arc|someday|later|soon|owns? it)\b/i;

/**
 * @returns {string|null} null when the condition is well-formed; otherwise the
 *   reason it is refused, written for the person who just typed it.
 */
export function parseCondition(condition) {
  if (condition === 'human') return null;

  const sep = condition.indexOf(':');
  if (sep < 0) {
    return PLAN_SHAPED.test(condition)
      ? `"${condition}" names a plan, not a condition. A plan can evaporate — this one did, and the override outlived it by weeks. State what will be TRUE instead.`
      : `"${condition}" is not a condition. See ${DOC} for the grammar.`;
  }
  const kind = condition.slice(0, sep);
  const parts = condition.slice(sep + 1).split('|');

  const arity = {
    absent: 1,
    gone: 2,
    atmost: 3,
    after: 1,
    'oxlint-quiet': 2,
    'biome-quiet': 2,
    'biome-formatted': 1,
  };
  if (!(kind in arity)) return `unknown condition kind "${kind}". See ${DOC}.`;
  if (parts.length !== arity[kind] || parts.some((p) => p === '')) {
    return `${kind} takes ${arity[kind]} argument(s) separated by "|", got ${parts.length}: "${condition}"`;
  }
  if (kind === 'after' && !/^\d{4}-\d{2}-\d{2}$/.test(parts[0])) {
    return `after: needs an ISO date (YYYY-MM-DD), got "${parts[0]}"`;
  }
  if (kind === 'atmost' && !Number.isInteger(Number(parts[2]))) {
    return `atmost: needs an integer limit, got "${parts[2]}"`;
  }
  if ((kind === 'gone' || kind === 'atmost') && parts[1]) {
    try {
      new RegExp(parts[1]);
    } catch (e) {
      return `atmost/gone pattern is not a valid regex: ${e.message}`;
    }
  }
  return null;
}

/**
 * The board walk, PURE over the snapshot's records — so the self-check can hand
 * it rows and assert what happens, which is the one thing a canary must never be
 * taken on trust.
 *
 * @param {import('./board.mjs').BoardRecord[]} records
 */
export function classifyBoard(records) {
  let withoutCondition = 0;
  /** @type {string[]} */
  const offenders = [];
  /** @type {string[]} */
  const missingCells = [];
  /** @type {{id:string, condition:string, what:string}[]} */
  const conditioned = [];
  /** @type {{id:string, what:string}[]} */
  const humanRows = [];
  for (const r of records) {
    const what = r.what ?? '';
    for (const [name, value] of /** @type {const} */ ([
      ['what', r.what],
      ['default', r.default],
      ['cost', r.cost],
    ])) {
      if (value === null || value.trim() === '') {
        missingCells.push(`${BOARD} ${r.id}  MISSING CELL board.${name} — ${what.slice(0, 90)}`);
      }
    }
    // `rawLast` is the cell as written; `condition` has ONE leading and ONE
    // trailing backtick taken off.
    const rawLast = (r.condition ?? '').trim();
    const condition = rawLast.replace(/^`|`$/g, '');
    // A LAST CELL THAT OPENS A CODE SPAN MUST CLOSE IT AND HOLD NOTHING ELSE.
    // In the repo this came from, a commit wrote a condition and then its
    // justification in one cell; one backtick came off and the evaluator got a
    // `gone:` regex trailing into prose, which matches nothing, so the row read
    // RIPE while its referent was alive. Malformed counts as NO condition: the
    // fail-closed direction, refused loudly instead of retiring itself.
    const malformed = rawLast.includes('`') && !/^`[^`]*`$/.test(rawLast);
    const escaped = !malformed && condition.includes('\\|');
    const ok = condition !== '' && !malformed && !escaped && parseCondition(condition) === null;
    if (!ok) {
      withoutCondition++;
      const why = malformed
        ? 'MALFORMED CONDITION CELL (prose outside the backticks — it would fail OPEN): '
        : escaped
          ? 'ESCAPED PIPE IN CONDITION (`\\|` is Markdown; board.condition takes a bare `|`): '
          : rawLast === ''
            ? 'NO board.condition: '
            : '';
      offenders.push(`${BOARD} ${r.id}  ${why}${what.slice(0, 90)}`);
      continue;
    }
    // A row whose condition PARSES is a row this gate can now EVALUATE, and it
    // must, or the parser is the same lie one level in: the board would accept
    // a real condition and never tell anyone it came true.
    if (condition === 'human') {
      // LISTED, like every other `human`: a bypass that leaves no trace is a
      // forgery (`docs/PARKED.md`).
      humanRows.push({ id: r.id, what });
    } else {
      conditioned.push({ id: r.id, condition, what });
    }
  }
  return {
    openRows: records.length,
    withoutCondition,
    offenders,
    missingCells,
    conditioned,
    humanRows,
  };
}
