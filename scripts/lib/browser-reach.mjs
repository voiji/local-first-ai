/**
 * WHAT A CHANGE HAS TO TOUCH TO INVALIDATE A RECORDED BROWSER RUN — parsed
 * once, read by every gate that checks a browser claim.
 *
 * `scripts/check-e2e-freshness.mjs` reads it for the full sweep's stamp. The
 * next gate that records "a browser ran against this tree" (a cross-engine arm,
 * say) has to decide the same question, and imports this file to do it.
 *
 * TWO COPIES OF THIS SET WOULD BE THE MOST EXPENSIVE DUPLICATE DERIVATION IN THE
 * GATE SET: the copies would not crash, they would DISAGREE — one gate calling
 * a tree verified while the other calls the same tree stale, with each able to
 * cite its own list as the authority. So the set lives here and every gate
 * imports it.
 *
 * IT IS A PURE MODULE ON PURPOSE. `scripts/check-e2e-freshness.mjs` reads a
 * baseline, shells out to git and exits at module scope; importing it to reach
 * `WATCHED` would run the whole gate as a side effect of asking a question.
 */
import { gitLine } from './git-env.mjs';

/**
 * A watched path and the reason it is watched. The reason is part of the TYPE,
 * not a convention: an entry added without one is what turns this set from a
 * decision into a list in someone's head.
 *
 * @typedef {readonly [path: string, why: string]} Reach
 */

/**
 * Paths a change to which can reach the BROWSER, and therefore invalidate a
 * recorded run. Each entry says why it is here; anything not listed is, by
 * construction, a change the suite's result cannot depend on.
 *
 * A trailing `/` means "this directory and everything under it"; anything else
 * is an exact path.
 *
 * DERIVED AT INSTALL, FROM WHAT EXISTED THEN. The installer listed the source
 * and asset directories, the spec directory, and the Playwright, bundler and
 * framework configs it found, plus the manifest and the lockfile. A directory
 * or config this project adds LATER is not watched until it is added here,
 * with its reason. An over-broad set makes the gate noise and it gets
 * bypassed; an under-broad one makes it a lie. When in doubt, add the path:
 * the cost of the first is one extra run, the cost of the second is a claim
 * of verification that does not hold.
 *
 * @type {Reach[]}
 */
export const WATCHED = [
  ['src/', 'application source: what the browser runs. Every spec asserts against it.'],
  [
    'tests/fixtures/',
    'the input files the specs feed in. A different fixture is a different assertion, with the spec file unchanged.',
  ],
  ['tests/e2e/', 'the specs and their helpers, including the lease check and temp-dir helper a globalSetup imports.'],
  [
    'playwright.config.ts',
    'a Playwright config: discovery (testDir/testIgnore), timeouts, workers and webServer. It decides which tests exist and what serves them.',
  ],
  ['playwright/tests/', 'the specs (testDir in playwright.config.ts).'],
  [
    'playwright/bundle-entry.ts',
    'the entry of the page bundle (webServer.command in playwright.config.ts): it decides which engines the page can pass.',
  ],
  [
    'package.json',
    'the dependency set (what the browser executes) and the scripts around the run. A dependency bump with no source change still changes the page.',
  ],
  [
    'bun.lock',
    'the resolution package.json only describes. An install against a changed lock serves different code with an unchanged package.json.',
  ],
  ['scripts/app-identity.mjs', 'DEFAULT_PORT and the identity markers that the sweep and its server check read.'],
];
// Deliberately NOT watched, so the absence is a decision rather than an
// oversight: the type-checker and unit-test configs (they never reach the
// served page), docs and other markdown, and the rest of scripts/ (the gate
// set itself). If one of those does reach the browser here, it belongs above.

/**
 * The backstop, so a long series of individually-safe commits cannot drift
 * forever.
 *
 * MEASURED in the origin repo, not guessed: over 300 commits of its main
 * branch, the longest run of consecutive commits touching NOTHING in its
 * watched set was 9. 25 is ~3x that, so it should never fire on ordinary work;
 * when it does, the stamp is genuinely old. Re-measure on this project's own
 * history if the number matters to you.
 *
 * SHARED BY EVERY BROWSER GATE, deliberately. Stamps invalidated by the same
 * path set should go stale in LOCKSTEP: "the browser claims on this tree are
 * old" stays one fact with one answer, instead of two gates disagreeing about
 * the age of the same history.
 */
export const MAX_COMMITS = 25;

// A `.md` under `src/` is a SPEC, not the application, so a docs-only commit
// there does not invalidate the stamp. The exclusion is deliberately NARROW: a
// served-asset directory is handed to the browser verbatim, so a `.md` there
// really could be fetched and stays watched.
/** @param {string} file */
const isSrcMarkdown = (file) => file.startsWith('src/') && file.endsWith('.md');

/**
 * @param {string} file
 * @param {readonly Reach[]} entries
 */
const matches = (file, entries) => entries.some(([p]) => (p.endsWith('/') ? file.startsWith(p) : file === p));

/**
 * Can a change to `file` reach the browser, for the shared set alone?
 * @param {string} file
 */
export const isWatched = (file) => !isSrcMarkdown(file) && matches(file, WATCHED);

/**
 * The same question for a gate with inputs of its own: `WATCHED` plus `extra`,
 * which takes the identical `[path, why]` shape so an added entry carries its
 * reason the way every shared one does.
 *
 * @param {string} file
 * @param {readonly Reach[]} [extra]
 */
export const isWatchedBy = (file, extra = []) =>
  !isSrcMarkdown(file) && (matches(file, WATCHED) || matches(file, extra));

/**
 * `git`, resolved the way every gate here resolves it (scripts/lib/git-env.mjs).
 * @param {...string} args
 */
const git = (...args) => gitLine(args);

/**
 * Committed changes between two commits that can reach the browser, plus the
 * total so a caller can say "N of M changed files".
 *
 * @param {string} from
 * @param {string} to
 * @param {readonly Reach[]} [extra]
 * @returns {{ changed: string[], touched: string[] }}
 */
export function changedWatched(from, to, extra = []) {
  if (from === to) return { changed: [], touched: [] };
  const changed = git('diff', '--name-only', `${from}..${to}`).split('\n').filter(Boolean);
  return { changed, touched: changed.filter((f) => isWatchedBy(f, extra)) };
}

/**
 * Uncommitted changes that can reach the browser. A dirty tree is the same
 * staleness one step earlier: edit src/, do not commit, run gates, and a
 * commit-only check would call the stamp fresh for content the browser has
 * never seen.
 *
 * TWO PLUMBING COMMANDS, NOT `status --porcelain`, and this cost a real defect
 * during the freshness gate's own falsification in the origin repo: an
 * appended line in a stylesheet was NOT caught, and the gate reported OK.
 * `gitLine` trims its output, which strips the leading space off porcelain's
 * FIRST line only, so ` M <path>` became `M <path>` and the
 * `slice(3)` that correctly cuts the status column off every other line ate
 * four characters of the PATH on this one instead, leaving a string that
 * matches nothing in WATCHED. A parse that is right for n-1 lines and silently
 * wrong for the first is exactly the shape of bug these gates exist to catch,
 * so it does not get to live inside one. `--name-only` emits paths and nothing
 * else, from the repo root, with no column to miscount: the diff covers
 * modified/staged/deleted, `ls-files --others` covers untracked.
 *
 * @param {readonly Reach[]} [extra]
 * @returns {string[]}
 */
export function dirtyWatched(extra = []) {
  return [
    ...git('diff', '--name-only', 'HEAD').split('\n'),
    ...git('ls-files', '--others', '--exclude-standard').split('\n'),
  ]
    .filter(Boolean)
    .filter((f) => isWatchedBy(f, extra));
}
