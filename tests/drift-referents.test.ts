/**
 * DESCRIPTION-DRIFT GUARD — every referent named in a comment must resolve.
 * Installed by `repo-gates`. Adjust the CONFIG block below for this repo.
 *
 * A *description* is any place a fact about this system is stated a second time
 * with no mechanical link back to the first. Code is enforced; descriptions are
 * not, and that asymmetry is the disease. You cannot mechanically verify prose —
 * so this file does not try. It checks the one part of prose that has an
 * ADDRESS: a comment naming a file path or a backticked identifier is making a
 * claim that something exists, and that claim is checkable.
 *
 * WHAT THIS CATCHES
 *   1. A path token inside a comment (or a present-tense `.md`) that resolves
 *      to no tracked file.
 *   2. A backticked CamelCase identifier in a code comment that appears nowhere
 *      in this repo's non-comment source.
 *   3. A claim that something NEVER existed, when git says it did.
 *
 * WHAT IT IS BLIND TO — state this; do not let the green tick imply more:
 *   - Any prose claim with no address. "Called on scroll settle" names nothing
 *     resolvable and sails through. So does every wrong *description* of a
 *     symbol that does exist.
 *   - Renames that keep the name alive somewhere else. If `foo` is deleted from
 *     module A but a local variable named `foo` exists in module B, the symbol
 *     check sees it and stays green. It proves EXISTENCE SOMEWHERE, never that
 *     the comment points at the right thing.
 *   - Anything under an absence marker (see ABSENCE_MARKERS): a comment saying
 *     "retired"/"no longer"/"replaced by" is exempted from checks 1-2, including
 *     the parts of it that are wrong — but it is routed into check 3. HOW FAR
 *     that reaches in markdown is `markdownUnits` and `pathClaimsInMarkdown`
 *     together — one SENTENCE in prose, a table ROW, a list ITEM, the whole
 *     unit inside a fence, never a whole table. In a CODE comment it still
 *     reaches the whole comment (see `considerPaths`).
 *   - A path that wraps across a line break ANYWHERE BUT ON A SLASH. The join
 *     (`joinWrappedPath`/`joinWrappedLines`) fires only where a line ENDS IN
 *     `/`, so a wrap that breaks mid-word or after a hyphen is still unread.
 *     The reason a wider rule is wrong is on `WRAPPED_PATH`.
 *   - Backticked identifiers in MARKDOWN — only paths are checked there (see
 *     `scanSymbols`).
 *   - `snake_case`, ALLCAPS and single-word identifiers — the CamelCase filter
 *     is what keeps English prose out, and it costs those.
 *   - Paths in generated or gitignored trees, and paths owned by dependencies.
 *
 * GENRE. Plans and specs are durable historical artifacts routinely misread as
 * descriptions of the present. Directory decides it for HISTORICAL_DIRS;
 * anything else historical must SAY SO with a `> **HISTORICAL RECORD.**`
 * banner in its first lines, and that banner is what exempts it. A doc with no
 * banner is asserting it describes the present, and is checked accordingly.
 *
 * THE ALLOWLISTS ARE SELF-CLEANING. An entry that no longer matches anything
 * fails, with an instruction to delete the line. An allowlist is itself a
 * description, and this one is not exempt from its own rule.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, normalize } from 'node:path';
import { describe, expect, it } from 'vitest';

// ------------------------------------------------------------------ CONFIG ---

/**
 * This file's own path. It MUST exclude itself, and the stale-entry check is
 * how that was discovered: every allowlisted symbol is written here as a string
 * in ordinary code, so once this file joined the tracked set the identifier
 * index learned all of them and every symbol finding vanished — the guard
 * measured itself into silence. That is the CIRCULAR species of broken
 * instrument, and it passes as green.
 */
const SELF = 'tests/drift-referents.test.ts';
/** Historical by directory: a plan or a spec describes the moment it was written. */
const HISTORICAL_DIRS = /(?:^|\/)(?:plans|specs|adr|docs\/adr|_spike)\//;
/** Not ours to police: vendored upstream copies, tool scratch output. A repo
 *  adds its own in `.drift-referents.json` (see HOST_CONFIG), not here.
 *  `vendor/` and `third_party/` count at any depth (a plugin that ships its own
 *  vendored notes); `src/vendors/` or `docs/vendor-list.md` are the repo's own and still count. */
const NOT_OURS_BASE = /^reference\/|(?:^|\/)(?:vendor|third_party)\//;
/** Generated or gitignored trees: a path here is real at runtime and absent
 *  from a clean checkout, so `git ls-files` can never resolve it. */
const GENERATED_PREFIXES = ['.git/', 'node_modules/', 'build/', 'dist/', 'out/', 'coverage/', '.next/', '.svelte-kit/'];
/** Suffixes tried when resolving, for repos written with `.js` specifiers. */
const SUFFIXES = ['', '.ts', '.tsx', '.js'];
/** The liveness floor: a scan of fewer files than this reads as "clean" when it
 *  measured nothing. Raise them to this repo's real size once it has one. */
const MIN_CODE_FILES = 1;
const MIN_PRESENT_TENSE_DOCS = 1;
/**
 * Paths a comment may legitimately name though no tracked file resolves.
 * Every entry needs a reason. An entry that stops matching FAILS — delete it.
 * `duplicateKeysIn` reads this literal as source text, and reads it the way a
 * formatter leaves it: an empty literal collapsed to `{}`, any indentation,
 * either quote style, a trailing comma or none.
 */
const ALLOWED_PATHS: Record<string, string> = {};
/** Backticked identifiers that resolve to nothing in this repo's source and are
 *  still correct to write (a library export, a browser API). Keyed by
 *  identifier; every entry needs a reason. Same self-cleaning rule. */
const ALLOWED_SYMBOLS: Record<string, string> = {};
/**
 * Symbols a never-claim may legitimately be made about, keyed by symbol. The
 * species this exists for: prose that QUOTES a false claim in order to explain
 * it — "the roadmap was corrected to say `Foo` had NEVER BEEN WRITTEN. It had."
 * That sentence is correct and useful, and the check cannot tell it from the
 * claim it describes. Same self-cleaning rule: an entry that stops matching
 * fails, so an escape hatch cannot quietly become a hole.
 */
const NEVER_CLAIM_ALLOWLIST: Record<string, string> = {};

// ------------------------------------------------------------------- setup ---

const REPO_ROOT = join(__dirname, '..');

/**
 * Optional `.drift-referents.json` at the repo root, for a repo whose tree
 * legitimately differs from the defaults above without editing this file:
 *   { "notOurs": ["payload/"],                     path prefixes to leave unscanned
 *     "allowedPaths": { "<path>": "<reason>" },    merged into ALLOWED_PATHS
 *     "allowedSymbols": { "<name>": "<reason>" } } merged into ALLOWED_SYMBOLS
 * Entries are held to the same rules as the literals: every one needs a
 * reason, and an allowlist entry that stops matching FAILS.
 */
const HOST_CONFIG = ((): {
  notOurs?: string[];
  allowedPaths?: Record<string, string>;
  allowedSymbols?: Record<string, string>;
} => {
  let raw: string;
  try {
    raw = readFileSync(join(REPO_ROOT, '.drift-referents.json'), 'utf8');
  } catch {
    return {};
  }
  return JSON.parse(raw);
})();
const reasoned = (what: string, m: Record<string, string> = {}): Record<string, string> => {
  for (const [k, v] of Object.entries(m)) {
    if (typeof v !== 'string' || !v.trim()) throw new Error(`.drift-referents.json ${what}: '${k}' needs a reason`);
  }
  return m;
};
Object.assign(ALLOWED_PATHS, reasoned('allowedPaths', HOST_CONFIG.allowedPaths));
Object.assign(ALLOWED_SYMBOLS, reasoned('allowedSymbols', HOST_CONFIG.allowedSymbols));
const NOT_OURS = new RegExp(
  [
    NOT_OURS_BASE.source,
    ...(HOST_CONFIG.notOurs ?? []).map((p) => `^${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`),
  ].join('|'),
);

/** Tracked files only: `git ls-files` is deterministic across checkouts, where
 *  `existsSync` would also see build output and stray files and quietly resolve
 *  a claim that a fresh clone cannot. */
const tracked = execFileSync('git', ['ls-files'], {
  cwd: REPO_ROOT,
  encoding: 'utf8',
  maxBuffer: 1024 * 1024 * 64,
})
  .split('\n')
  .filter(Boolean);
const trackedSet = new Set(tracked);

const CODE_FILE = /\.(?:ts|tsx|js|jsx|mjs|cjs|svelte|vue|css)$/;
const codeFiles = tracked.filter((f) => CODE_FILE.test(f) && !NOT_OURS.test(f) && f !== SELF);

// ---------------------------------------------------------------- genre ----

const HISTORICAL_BANNER = /^>\s*\*\*HISTORICAL RECORD\.?\*\*/m;

const markdownFiles = tracked.filter((f) => f.endsWith('.md') && !NOT_OURS.test(f));
const bannerOf = (f: string) => readFileSync(join(REPO_ROOT, f), 'utf8').split('\n').slice(0, 8).join('\n');
const isHistorical = (f: string) => HISTORICAL_DIRS.test(f) || HISTORICAL_BANNER.test(bannerOf(f));
/** Docs that claim, by saying nothing to the contrary, to describe the present. */
const presentTenseDocs = markdownFiles.filter((f) => !isHistorical(f));

// ------------------------------------------------------------ path claims ----

const KNOWN_EXT = /\.(?:ts|tsx|js|jsx|mjs|cjs|svelte|vue|css|md|json|html|sh|yml|yaml|wasm)$/;
const PATH_TOKEN = /(?:\.{1,2}\/)?(?:[\w@.$-]+\/)+[\w.$-]+/g;
/**
 * A LINE BREAK A PATH WRAPS ACROSS, and why the rule is this narrow.
 *
 * `PATH_TOKEN` cannot match a newline, so a path split over two lines is read
 * as two halves and neither is a path claim — the gate was GREEN on a wrapped
 * name that resolved to nothing, which is a guard failing open.
 *
 * THE OBVIOUS FIX IS WRONG, and that was measured in the origin repo, not
 * assumed. Collapsing every line break turns the previous line's last word into
 * the path's first segment — `See` + `src/main.ts` becomes `Seesrc/main.ts` —
 * which there was 86 violations, 85 of them that artefact, while DESTROYING
 * coverage: 170 tokens the gate read stopped being path claims because a
 * following word got glued to their extension.
 *
 * So: join only where the line ENDS IN `/`. A line ending in a slash has a
 * path that is demonstrably unfinished, and gluing the next line's first word
 * to it can only ever produce a longer path, never a new first segment.
 *
 * It runs AFTER the absence-marker test, deliberately. No marker word ends in
 * `/`, so joining cannot break one — but ordering it this way makes that a
 * property of the code rather than a claim about the marker list.
 *
 * The block-comment continuation (`\n * `) is consumed with the break, which
 * is what makes this work inside a `/** … *\/` header at all.
 */
const WRAPPED_PATH = /\/[^\S\r\n]*\r?\n[^\S\r\n]*\*?[^\S\r\n]*/g;
const joinWrappedPath = (s: string) => s.replace(WRAPPED_PATH, '/');

const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')) as {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};
const dependencyNames = new Set([...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})]);

function isPathClaim(raw: string): boolean {
  const segs = raw.split('/');
  const first = segs[0] ?? '';
  const last = segs.at(-1) ?? '';
  // Must name a file, and a bare extension is a mention, not a path.
  if (!KNOWN_EXT.test(last) || last.startsWith('.')) return false;
  // `Foo.tsx/Bar.tsx` is an "or", not a path: a directory segment never
  // carries a source extension.
  if (segs.slice(0, -1).some((s) => KNOWN_EXT.test(s))) return false;
  if (raw.startsWith('$') || raw.startsWith('@/')) return false; // build alias
  if (GENERATED_PREFIXES.some((p) => raw.replace(/^(?:\.\.?\/)+/, '').startsWith(p))) return false;
  if (dependencyNames.has(first) || dependencyNames.has(segs.slice(0, 2).join('/'))) return false;
  if (first.includes('@')) return false; // a package or a version-pinned path
  if (/\.(?:com|org|net|io|dev)$/.test(first)) return false; // a hostname
  return true;
}

function resolvesToTrackedFile(raw: string, fromDir: string): boolean {
  const bases = [normalize(join(fromDir, raw)), raw, join('src', raw)];
  for (const base of bases) {
    for (const suffix of SUFFIXES) {
      for (const candidate of [
        base + suffix,
        base.endsWith('.js') ? base.slice(0, -3) + (suffix || '.ts') : base + suffix,
      ]) {
        if (candidate.startsWith('..')) continue;
        if (trackedSet.has(candidate)) return true;
        // A partial path — "see content/font-extract.ts" — is a real idiom
        // and a real claim: some tracked file must end with it.
        if (tracked.some((t) => t.endsWith(`/${candidate}`))) return true;
      }
    }
  }
  return false;
}

// ---------------------------------------------------------- symbol claims ----

/** Only CamelCase shapes: a single English word in backticks is prose, and
 *  letting it in would flag half the codebase. */
const CAMEL = /^(?:[a-z][a-z0-9]*(?:[A-Z][a-z0-9]*)+|[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]*)+)$/;
const BACKTICKED = /`([^`\n]{2,60})`/g;

/** The escape hatch, and the convention it teaches: if you name something that
 *  is gone, SAY it is gone. A comment carrying one of these is describing the
 *  past (or a planned future) on purpose, and naming an absent symbol is the
 *  point of it. */
const ABSENCE_MARKERS =
  /\b(?:retired|ported from|deleted|removed|renamed|no longer|used to|formerly|superseded|replaced by|does not exist|never written|obsolete|planned|TODO)\b/i;

/**
 * THE REFERENT IS NOT A STATEMENT ABOUT THE REFERENT, which is the whole of
 * this. A backticked span is the thing being named; the marker has to be in the
 * prose AROUND it.
 *
 * Found by inversion: `src/zz-removed-probe.ts` excused its own sentence,
 * because the marker regex saw the word `removed` INSIDE the path it was
 * supposed to be vouching for. Naming a file `foo-removed.ts` or
 * `legacy-deleted.test.ts` therefore bought silence for everything beside it,
 * and nothing about it looks like an evasion in review.
 *
 * The legitimate idiom survives untouched for a reason rather than by luck —
 * "ported from `retired-tool/helper.ts`", "`src/foo.ts` was removed in X" and
 * `| \`src/foo.ts\` | removed in X |` all write the marker outside the ticks,
 * which is what the convention asks for and what a reader would write anyway.
 *
 * Blanking is NOT length-preserved here, and does not need to be: this text is
 * used for the marker question only. The path scan always reads the original.
 */
const BACKTICK_SPAN = /`[^`\n]*`/g;
const claimsAbsence = (text: string): boolean => ABSENCE_MARKERS.test(text.replace(BACKTICK_SPAN, ' '));

// A GLOB IS NOT A COMMENT, and this is the pass that says so.
//
// A glob puts a slash next to a star, which is the two bytes that open a block
// comment. Left alone, the block-comment regex below reads the glob in a lint
// config's ignore list as a comment opener and swallows everything up to the
// next close pair anywhere in the file — in the origin repo, 14209 bytes of
// real source across the tree, taking whole config blocks out of the
// identifier index. The first comment anywhere to backtick one of those names
// would have been reported as drift that is not drift.
//
// The FIRST fix there was a `(?<!\*)` lookbehind, and it was wrong in a way
// worth keeping on the record: it rejected the star-star-slash-star shape and
// nothing else. A directory-slash-star-star glob puts a LETTER before the
// slash, so it still opened a fake comment. That fix closed 17% of the bytes
// while its comment asserted "a glob always has a star before the slash" as
// the rule — a false premise, written in the file whose whole job is catching
// exactly that.
//
// This pass blanks the slash-star run itself, length-preserved so every line
// number downstream still holds, and only where the run is followed by one of
// the characters a glob ends or continues with — a quote, a slash, a dot, a
// comma, a bracket, a brace, or end of line. A real block comment opener is
// followed by prose or a newline, never by those. Both the stripper and the
// extractor run this pass, so the two cannot disagree about which bytes are
// code.
//
// Deliberately NOT a string-aware scanner, which is the other obvious fix.
// Blanking quoted spans first is worse: an apostrophe in ordinary comment prose
// opens a fake string literal that eats the following line of code — measured,
// 121 false violations against 0 for this.
//
// RESIDUE, stated rather than implied: a glob whose slash-star run is followed
// by a letter — a bare directory wildcard mid-path — would still open a fake
// comment, and so would a genuinely empty block comment. If one lands, the
// symptom is a drift violation naming an identifier that plainly exists.
const GLOB_SLASH_STARS = /\/\*{1,2}(?=[/'"`.,\]}]|$)/g;
const blankGlobs = (s: string) => s.replace(GLOB_SLASH_STARS, (m) => ' '.repeat(m.length));

const stripComments = (s: string) =>
  blankGlobs(s)
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:'"`\\])\/\/[^\n]*/gm, '$1 ');

/** Every identifier appearing in non-comment source anywhere in the repo. A
 *  symbol absent from this set is named by prose alone. */
const declaredWords = new Set<string>();
const sourceOf = new Map<string, string>();
for (const f of codeFiles) {
  const src = readFileSync(join(REPO_ROOT, f), 'utf8');
  sourceOf.set(f, src);
  for (const w of stripComments(src).match(/[A-Z_$][\w$]*/gi) ?? []) declaredWords.add(w);
}

interface Comment {
  text: string;
  line: number;
}
const COMMENT = /\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->|(?:^|[^:'"`\\])\/\/[^\n]*/gm;
function commentsOf(src: string): Comment[] {
  const out: Comment[] = [];
  // Same glob-blanking pass as the stripper, so the two agree about which bytes
  // are code. Length-preserved, so `line` below is still the real line.
  for (const m of blankGlobs(src).matchAll(COMMENT)) {
    out.push({ text: m[0], line: src.slice(0, m.index).split('\n').length });
  }
  return out;
}

// ------------------------------------------- negative existence claims ----

/**
 * A CORRECTION IS A DESCRIPTION, AND IT IS THE MOST DANGEROUS KIND.
 *
 * It is written with more confidence than what it replaces, dated later so it
 * reads as fresher, and it arrives wearing the badge of having just been
 * verified — which makes it the least likely line in the file to be checked
 * again. In the origin repo a roadmap was "corrected" to say a class had NEVER
 * BEEN WRITTEN. It had: added in one commit, deleted in another. The false
 * correction was then copied into three task briefs as confirmed fact. Drift
 * was not merely surviving correction — it was INTRODUCED by one.
 *
 * A claim that something NEVER existed is one of the few prose claims git can
 * settle outright. This is the dead-reference check with its sign flipped: the
 * absence marker that exempts a comment from checks 1 and 2 routes it into this
 * one instead. The escape hatch is not a hole.
 *
 * Deliberately narrow. Only NEVER-claims are checked, never "does not exist" —
 * that is true of anything deleted, and conflating the two is the exact
 * confusion that produced the bug. A time-qualified claim ("did not exist
 * before the release") is likewise none of this check's business.
 */
/**
 * ONLY forms where the referent is what is claimed not to exist. The bare active
 * forms — "never built", "never written" — are ambiguous in English and the
 * ambiguity produces false positives: in "re-keying a page `mapPage` never built
 * would materialise a mapping nothing verified", `mapPage` is the SUBJECT of the
 * verb, not the thing whose existence is denied. That sentence is true, `mapPage`
 * exists, and a guard that fails a gate over it is worse than one that stays
 * quiet. So this takes intransitive `existed` and the passive voice only.
 *
 * BLIND SPOT, stated rather than implied: "the class never written for this"
 * phrased without `was`/`been` sails through. Precision over recall, because the
 * cost here is a red gate on correct prose.
 */
const NEVER_CLAIM =
  /never existed|never (?:been|be) (?:written|built|created|shipped)|(?:was|were) never (?:written|built|created|shipped)/gi;
/** The subject is the nearest backticked referent before the claim. */
const NEARBY = 90;
/** Filled by `scanNeverClaims`, read by the stale-entry arm. */
const usedNeverAllow = new Set<string>();

/**
 * Whether this repo has a commit yet, decided ONCE. `rev-parse --verify -q`
 * exits 1, silently, for exactly that case — a repo with no commits has no
 * history that could contradict a claim. Any other exit is git failing, and
 * it throws: a guard that reads a broken git as "no history" goes green on
 * nothing.
 */
const HAS_HEAD = ((): boolean => {
  try {
    execFileSync('git', ['rev-parse', '--verify', '-q', 'HEAD'], { cwd: REPO_ROOT, stdio: 'ignore' });
    return true;
  } catch (e) {
    if (e instanceof Error && 'status' in e && e.status === 1) return false;
    throw e;
  }
})();

/** Empty only when there is no HEAD; every git failure past that throws. The
 *  buffer is the same as the `ls-files` read above, because an overflow is a
 *  failure too and must not read as an empty answer. */
const gitLines = (args: string[]): string[] =>
  HAS_HEAD
    ? execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 1024 * 1024 * 64 })
        .split('\n')
        .filter(Boolean)
    : [];

/** Where a DECLARATION counts as evidence. Test scaffolding does not: a
 *  `const mapPage = vi.fn()` in some deleted spec is not proof that a production
 *  symbol once existed, and counting it turned a correct sentence into a red
 *  gate. Defaults to `src` when it exists, else the whole tree. */
const SOURCE_PATHSPEC = tracked.some((f) => f.startsWith('src/')) ? ['src'] : [];

/** Commits that added or removed a DECLARATION of this name. Declaration-shaped
 *  rather than a bare pickaxe, so the very comment making the claim does not
 *  count as evidence against itself. */
const declarationHistory = (symbol: string): string[] =>
  // POSIX ERE, which is what git -E speaks: `\b` is NOT a word boundary there
  // and silently matches nothing — the first version of this returned zero for
  // every symbol and passed green. A character class is the portable form.
  gitLines([
    'log',
    '-E',
    '-G',
    `(class|const|function|interface|type|enum|let|var) ${symbol}([^A-Za-z0-9_]|$)`,
    '--oneline',
    ...(SOURCE_PATHSPEC.length > 0 ? ['--', ...SOURCE_PATHSPEC] : []),
  ]);

const additionHistory = (path: string): string[] => gitLines(['log', '--diff-filter=A', '--oneline', '--', path]);

function scanNeverClaims(): Finding[] {
  const found: Finding[] = [];
  const consider = (text: string, file: string, line: number) => {
    for (const m of text.matchAll(NEVER_CLAIM)) {
      const before = text.slice(Math.max(0, m.index - NEARBY), m.index);
      const refs = [...before.matchAll(/`([A-Z_$][\w$./-]*)`/gi)];
      const subject = refs.at(-1)?.[1];
      if (!subject) continue;
      if (subject in NEVER_CLAIM_ALLOWLIST) {
        usedNeverAllow.add(subject);
        continue;
      }
      const history = CAMEL.test(subject)
        ? declarationHistory(subject)
        : isPathClaim(subject)
          ? additionHistory(subject)
          : [];
      if (history.length > 0) {
        found.push({
          where: `${file}:${line}`,
          what: `"${m[0]}" about \`${subject}\` — git disagrees: ${history.slice(0, 2).join(' / ')}`,
        });
      }
    }
  };
  for (const f of codeFiles) {
    for (const c of commentsOf(sourceOf.get(f) ?? '')) consider(c.text, f, c.line);
  }
  for (const f of presentTenseDocs) {
    const lines = readFileSync(join(REPO_ROOT, f), 'utf8').split('\n');
    let start = 0;
    for (const para of lines.join('\n').split(/\n\s*\n/)) {
      consider(para, f, start + 1);
      start += para.split('\n').length + 1;
    }
  }
  return found;
}

// ---------------------------------------------------------------- checks ----

interface Finding {
  where: string;
  what: string;
}

/** One numbered source line of a markdown document. */
interface MarkdownLine {
  text: string;
  line: number;
}

/** A line that opens or closes a fence. Up to three leading spaces, per
 *  CommonMark; four would make it an indented code block instead. */
const FENCE_DELIMITER = /^ {0,3}(?:```|~~~)/;
/** A table row — the pipe is what makes it one; alignment rows match too. */
const TABLE_ROW = /^\s*\|/;
/** A list item's own first line. Bullet or ordered, nested or not. The
 *  trailing space is load-bearing: it is what separates `- item` from a `---`
 *  rule and `* item` from `**bold**` at the start of a line. */
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s/;

/**
 * WHICH LINES A FENCE ENCLOSES, computed ONCE and consulted twice.
 *
 * `markdownUnits` needs it to suspend structure detection, and
 * `pathClaimsInMarkdown` needs it to decide a unit's marker scope. It is
 * computed in one place because two copies of "is this line inside a fence"
 * that can disagree is a duplicate derivation, and the disagreement
 * would be invisible — one side would read a transcript as prose.
 *
 * The DELIMITER lines are members. They carry no path claims of their own, and
 * including them means a unit that is nothing but a fence is recognised as
 * quoted rather than as prose.
 */
function fenceLines(src: string): Set<number> {
  const lines = new Set<number>();
  let inside = false;
  for (const [i, text] of src.split('\n').entries()) {
    if (FENCE_DELIMITER.test(text)) {
      lines.add(i + 1);
      inside = !inside;
      continue;
    }
    if (inside) lines.add(i + 1);
  }
  return lines;
}

/**
 * THE SCOPE OF AN ABSENCE MARKER, which is the whole subtlety of this guard.
 *
 * A marker excuses every citation in its own scope and no citation outside it.
 * So what counts as a scope decides what the guard can still see, and getting
 * it wrong by one structural level inverts the check exactly where it is most
 * load-bearing.
 *
 * It WAS the blank-line paragraph, everywhere, and that was wrong: a markdown
 * table contains no blank lines, so the whole table is one paragraph and a
 * single cell saying "removed" excused every citation in every row beside it.
 * A board of tables is exactly where someone writes "deleted in X" in a row's
 * cell — so the densest collection of path citations in a repo is the one the
 * marker silenced wholesale. Measured in the origin repo with one blank line as
 * the only difference between a pass and a refusal.
 *
 * The units, and why each is the size it is:
 *
 *   PROSE   — consecutive non-blank lines. This is the UNIT, and it is NOT
 *             the marker's SCOPE: inside a prose
 *             unit the scope is one SENTENCE (`blankMarkedSentences`). Prose
 *             WRAPS, so "…a `foo.ts` that does not / exist" puts the claim and
 *             its marker on different lines and a per-line rule would refuse
 *             the sentence that is doing exactly what the convention asks — but
 *             a SENTENCE spans the wrap, so it satisfies that argument while
 *             being the smallest unit that does. A statement is where an
 *             author makes an absence claim, so a statement is the scope.
 *   TABLE   — one ROW. Not the table (that is the bug) and not the cell: the
 *   ROW       legitimate board idiom puts the path in one cell and its obituary
 *             in the next (`| \`src/foo.ts\` | removed in X |`), and cell scope
 *             would refuse it. The row is the record, so the row is the scope.
 *   LIST    — one ITEM, including its INDENTED continuation lines. A nested
 *   ITEM      item is a new item, since its own marker line starts one. A line
 *             that returns to column zero has left the item and starts prose.
 *   FENCE   — deliberately NOT narrowed to a sentence: inside a fence the
 *             blank-line rule still applies, pipes and dashes are not read as
 *             structure, and the marker's scope stays the whole enclosing
 *             unit. A fence is a verbatim artifact — quoted gate output, a
 *             sample table — and refusing a transcript for being a faithful
 *             copy would push people to edit the evidence. RESIDUE, stated
 *             rather than implied: a marker in the prose LEAD-IN still covers a
 *             fence in the same unit, which is the hole the sentence rule
 *             closes everywhere else. Left open because a fence is quoted, not
 *             asserted.
 */
function markdownUnits(src: string): MarkdownLine[][] {
  const units: MarkdownLine[][] = [];
  /** Index into `units` of the unit still accepting lines, or -1 for none. */
  let open = -1;
  let openIsListItem = false;
  const fenced = fenceLines(src);
  for (const [i, text] of src.split('\n').entries()) {
    const entry: MarkdownLine = { text, line: i + 1 };
    const inFence = fenced.has(i + 1);
    if (FENCE_DELIMITER.test(text)) {
      // The delimiter joins whatever block it sits in; only the structure
      // detection below is suspended for what it encloses.
    } else if (text.trim() === '') {
      open = -1;
      openIsListItem = false;
      continue;
    } else if (!inFence && TABLE_ROW.test(text)) {
      units.push([entry]);
      open = -1;
      openIsListItem = false;
      continue;
    } else if (!inFence && LIST_ITEM.test(text)) {
      open = units.push([entry]) - 1;
      openIsListItem = true;
      continue;
    } else if (openIsListItem && !/^\s/.test(text)) {
      open = -1;
      openIsListItem = false;
    }
    if (open < 0) {
      open = units.push([entry]) - 1;
      openIsListItem = false;
    } else units[open]?.push(entry);
  }
  return units;
}

// ------------------------------------------------------- lane citations ----

/**
 * THE LANE-ONLY PATH, and why a gate that is RIGHT every time still had to
 * change.
 *
 * This check refuses prose naming a path that does not resolve. In a multi-lane
 * session the interesting files are BY DEFINITION not on `main` yet, so writing
 * about lane work from `main` trips it every single time. Measured in the
 * origin repo: it refused the controller FIVE times in one session, twice in
 * files whose own prose warned about the trap. The gate was right each time.
 * The workflow guarantees the collision, and a note never prevented the repeat.
 * Lane branches are named `lane/<name>`, which is what `scripts/lane.sh`
 * creates when this repo has it.
 *
 * THE CONVENTION IS GIT'S OWN REVISION SYNTAX. `<ref>:<path>` is what `git
 * show` and `git cat-file` already speak, so a citation written this way is not
 * a new notation to learn and not a declaration — it is an EXPRESSION a reader
 * can paste into a shell. It is restricted to `lane/*` refs, which is what
 * makes it impossible to reach for by accident: an ordinary mistyped or deleted
 * path has no colon and is refused exactly as before.
 *
 * It is VERIFIED, not declared, and the verdict degrades in the right
 * direction as the lane's life runs out:
 *
 *   ref is a lane here      → `git cat-file -e <ref>:<path>` must SUCCEED. A
 *                             mistyped path, or a path that lane never had,
 *                             fails at the moment it is typed.
 *   ref is gone, path
 *     resolves here         → the lane merged and the file landed. PASS, and
 *                             no edit is demanded of a merged record.
 *   ref is gone, path does
 *     not resolve           → the lane was abandoned, or the file never landed.
 *                             A dead reference, and refused as one.
 *
 * WHAT IT CANNOT SEE, stated rather than implied. The third rule needs this
 * checkout to know that lanes exist at all. A CI runner is a fresh clone and
 * lane branches are never pushed, so it has none — and asking it would be a
 * question asked about the wrong world. So when a checkout carries ZERO
 * `lane/*` refs, an unresolvable citation is skipped rather than answered.
 *
 * THAT SKIP HAS A HOLE AND IT IS NOT ONLY CI: it also opens on a developer
 * machine at the end of a session, in the window after the controller deletes
 * every merged lane and before the next one is created. In that window a
 * citation to a file that never landed passes silently. It closes itself the
 * moment any lane exists again. The alternative was branching on a CI
 * environment variable, which would make the check an assertion about the
 * environment instead of about the repository.
 *
 * NOT AN ALLOWLIST, deliberately. `ALLOWED_PATHS` is the suppression this file
 * already carries for referents that cannot resolve by nature; a lane path is
 * not one of those — it resolves perfectly well, one branch over. An entry
 * there would also have to be deleted by hand once the lane merged, which is
 * the re-pointing waste this change exists to remove, moved to a new file.
 */
const LANE_CITATION = /\blane\/[\w.-]+:(?:[\w@.$-]+\/)*[\w.$-]+/g;

/**
 * What this checkout knows about lanes. Injected so the arms at the bottom of
 * this file can state the rule on three-line documents: CI has no lane refs, so
 * an arm built on the real `lane/*` set would assert nothing there — a test
 * that is green because it measured nothing is the species this file's "scans a
 * corpus that is actually there" arm exists to refuse.
 */
interface LaneWorld {
  /** Does this checkout know about lane branches at all? */
  knows: boolean;
  /** Is `ref` a lane branch here? */
  has: (ref: string) => boolean;
  /** Does `ref` carry `path`? Only asked when `has(ref)`. */
  carries: (ref: string, path: string) => boolean;
}

const laneRefs = new Set(
  execFileSync('git', ['for-each-ref', '--format=%(refname:short)', 'refs/heads/lane/'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  })
    .split('\n')
    .filter(Boolean),
);

const REAL_LANES: LaneWorld = {
  knows: laneRefs.size > 0,
  has: (ref) => laneRefs.has(ref),
  carries(ref, path) {
    try {
      execFileSync('git', ['cat-file', '-e', `${ref}:${path}`], {
        cwd: REPO_ROOT,
        stdio: 'ignore',
      });
      return true;
    } catch {
      return false;
    }
  },
};

/** `null` when the citation holds; otherwise why it does not. */
function laneCitationFailure(ref: string, path: string, lanes: LaneWorld): string | null {
  if (lanes.has(ref)) {
    return lanes.carries(ref, path) ? null : `\`${ref}\` is a branch here and does NOT carry that path`;
  }
  // The lane is gone. If it merged, the file is here; that is the citation
  // expiring on its own rather than needing an edit.
  if (resolvesToTrackedFile(path, '')) return null;
  if (!lanes.knows) return null; // no lane refs at all — unverifiable here
  return `\`${ref}\` is not a branch here and the path does not resolve either`;
}

/** One line of prose, checked for paths that name nothing. */
function considerPaths(
  text: string,
  file: string,
  line: number,
  found: Finding[],
  lanes: LaneWorld = REAL_LANES,
): void {
  // One convention covers both kinds of referent: a comment that says the
  // thing is gone is describing the past on purpose, and naming an absent
  // file is the point of it. This is what keeps "ported from the retired
  // <tool>/helper.ts" provenance headers green without an allowlist entry each.
  //
  // THE HOLE, stated rather than implied: `text` is the WHOLE block comment,
  // so ONE absence sentence anywhere in a long header exempts EVERY other path
  // claim in that same comment. A probe path in a clean three-line block IS
  // caught; the same probe in a block that also carries "was removed in X" is
  // NOT. The markdown half of the same shape is `pathClaimsInMarkdown`'s unit,
  // where a fenced block is ONE unit. Closing it means narrowing this scope to
  // the SENTENCE, as markdown prose already is.
  if (claimsAbsence(text)) return;
  // A block comment arrives here whole, so a path wrapping inside it is
  // rejoined here. Markdown arrives one line at a time and is rejoined by
  // `joinWrappedLines` before the call, where the unit boundaries are known;
  // this is a no-op on those. Line numbers are unaffected either way: a block
  // comment is already reported at the line it OPENS on.
  const joined = joinWrappedPath(text);
  // Lane citations are consumed FIRST and then BLANKED, length-preserving in
  // the `blankGlobs` manner, so the ordinary scan below cannot see the path
  // half of `lane/x:src/foo.ts` on its own and report it as a dead reference.
  // That is not a nicety: `PATH_TOKEN` carries no colon, so without this the
  // convention would refuse every citation written in it.
  const rest = joined.replace(LANE_CITATION, (m) => {
    const colon = m.indexOf(':');
    const path = m.slice(colon + 1);
    // Not a file path — `lane/gates:docs/` or a prose label. Leave the token
    // exactly as it was and let the ordinary rules have it.
    if (!isPathClaim(path)) return m;
    const why = laneCitationFailure(m.slice(0, colon), path, lanes);
    if (why) found.push({ where: `${file}:${line}`, what: `${m} — ${why}` });
    return ' '.repeat(m.length);
  });
  for (const raw of rest.match(PATH_TOKEN) ?? []) {
    if (!isPathClaim(raw)) continue;
    if (resolvesToTrackedFile(raw, file.includes('/') ? file.replace(/\/[^/]*$/, '') : '')) continue;
    found.push({ where: `${file}:${line}`, what: raw });
  }
}

/**
 * A SENTENCE BOUNDARY IN PROSE, and why the rule is this narrow.
 *
 * A terminator followed by WHITESPACE. The whitespace is what keeps the rule
 * off the thing it would otherwise destroy: `foo.ts` has a dot followed by a
 * LETTER, so an extension is never a boundary and a path is never cut in half.
 * Closing quotes and brackets ride along, so a sentence ending in `…gone.)` or
 * in a backticked referent ends where a reader says it does.
 *
 * ABBREVIATIONS ARE GUARDED, and in the direction that matters. A split inside
 * "e.g." would strand the referent after it in a sentence of its own and refuse
 * prose that is obeying the convention — a FALSE REFUSAL, which is the failure
 * that teaches authors to widen markers instead of writing them. So a dotted
 * abbreviation does not end a sentence.
 *
 * MEASURED, because the guard is machinery and machinery has to earn its place:
 * over the origin repo's 311 present-tense docs the abbreviation guard changed
 * the refusal count by ZERO. It is kept for the shape of the failure it prevents, and
 * pinned by its own arm so the claim is checkable rather than asserted.
 *
 * DELIBERATELY NOT a "next sentence must start with a capital" rule, which was
 * the other candidate and was also measured at zero difference. It widens scope
 * rather than narrowing it, and this change exists to narrow.
 */
const SENTENCE_END = /[.!?]["')\]`]*(?=\s)/g;
const ABBREVIATION_TAIL = /(?:\b[A-Z]\.)+[A-Z]$/i;

/**
 * Marker-carrying sentences blanked out, LENGTH-PRESERVED — the same trick
 * `blankGlobs` and the lane-citation pass already use, for the same reason:
 * every line number and every column downstream still holds, so a finding is
 * still reported at the line the path is on. Newlines survive, so the caller
 * can split the result back into the lines it came from.
 *
 * What remains is the text a marker does NOT excuse. `considerPaths` then
 * applies its own line-level marker test to it and finds nothing, because an
 * unmarked sentence has no marker in it by construction.
 */
function blankMarkedSentences(text: string): string {
  let out = text;
  let start = 0;
  for (const m of text.matchAll(SENTENCE_END)) {
    if (ABBREVIATION_TAIL.test(text.slice(0, m.index))) continue;
    const end = m.index + m[0].length;
    const sentence = text.slice(start, end);
    if (claimsAbsence(sentence)) out = out.slice(0, start) + sentence.replace(/[^\n]/g, ' ') + out.slice(end);
    start = end;
  }
  // The tail after the last terminator: a paragraph need not end in one.
  if (start < text.length) {
    const sentence = text.slice(start);
    if (claimsAbsence(sentence)) out = out.slice(0, start) + sentence.replace(/[^\n]/g, ' ');
  }
  return out;
}

/**
 * The markdown half of `scanPaths`, over TEXT rather than a tracked file, so
 * the arms at the bottom of this file can state the marker-scope rule against a
 * three-line document instead of against the whole repo.
 *
 * THREE SCOPES, and each is the size it is for a reason `markdownUnits` states:
 *
 *   a table ROW or a list ITEM  — the whole unit, which IS the row or the item.
 *   a unit holding FENCED lines — the whole unit. A transcript is quoted, not
 *                                 asserted, and must not have to be edited to
 *                                 satisfy a guard.
 *   ordinary PROSE              — one SENTENCE. It was the whole paragraph
 *                                 once, which in the origin repo excused 44
 *                                 absent-path citations.
 *
 * A UNIT IS SPLIT INTO RUNS FIRST, and the two runs that exist are the two
 * holes inversion found in the first version of this function:
 *
 *   A FENCED RUN ends the sentence before it. The first version asked "does
 *   this unit contain any fenced line?" and sent the WHOLE unit back to unit
 *   scope if so — which meant a rotted citation in a prose line, followed with
 *   no blank line by a transcript carrying the word "removed", was excused.
 *   Nothing about that reads as an evasion, and it is two keystrokes to
 *   produce. The fenced run itself keeps UNIT scope, byte-for-byte as before,
 *   because a lead-in sentence introducing a transcript is a legitimate place
 *   to write its obituary.
 *
 *   AN ATX HEADING IS ITS OWN RUN. A heading carries no terminator, so it was
 *   merging into the first sentence of the paragraph glued under it, and
 *   "## The removed helper" excused that sentence. A heading titles a section;
 *   it is not a claim about any one referent in it.
 *
 * Both were measured in the origin repo before being closed, and both cost
 * NOTHING there: zero new violations each. A third candidate was REJECTED on
 * its measurement — treating `;` as a sentence boundary cost 4 refusals, three of them
 * prose that is obeying the convention ("…`x.ts` was deleted; `y.ts` replaced
 * it" splits the claim from its subject). A sentence is the scope; a clause is
 * not.
 *
 * Line numbers still come from the line the path is on.
 */
const ATX_HEADING = /^ {0,3}#{1,6}\s/;

function pathClaimsInMarkdown(src: string, file: string, lanes: LaneWorld = REAL_LANES): Finding[] {
  const found: Finding[] = [];
  const fenced = fenceLines(src);
  const scan = (lines: MarkdownLine[]) => {
    for (const { text, line } of joinWrappedLines(lines)) considerPaths(text, file, line, found, lanes);
  };
  for (const unit of markdownUnits(src)) {
    const joined = unit.map((l) => l.text).join('\n');
    const head = unit[0]?.text ?? '';
    if (TABLE_ROW.test(head) || LIST_ITEM.test(head)) {
      if (claimsAbsence(joined)) continue;
      scan(unit);
      continue;
    }
    const unitClaimsAbsence = claimsAbsence(joined);
    for (const run of proseRuns(unit, fenced)) {
      const runStart = run[0];
      if (runStart && fenced.has(runStart.line)) {
        // A transcript. Unit scope, deliberately and unchanged.
        if (unitClaimsAbsence) continue;
        scan(run);
        continue;
      }
      // Prose. Blanking is length-preserved and newline-preserved, so the
      // result splits back into exactly the lines the run came from and each
      // keeps its own number.
      const blanked = blankMarkedSentences(run.map((l) => l.text).join('\n')).split('\n');
      scan(run.map((l, i) => ({ text: blanked[i] ?? '', line: l.line })));
    }
  }
  return found;
}

/**
 * A unit cut into runs at every fence edge and around every ATX heading, so a
 * sentence can never span one. A heading is always a run of its own — two
 * consecutive headings are two runs, not one.
 */
function proseRuns(unit: MarkdownLine[], fenced: Set<number>): MarkdownLine[][] {
  const runs: MarkdownLine[][] = [];
  /** The run still accepting lines, or `null` after a boundary. */
  let open: MarkdownLine[] | null = null;
  let openIsFence = false;
  for (const l of unit) {
    const isFence = fenced.has(l.line);
    if (ATX_HEADING.test(l.text) && !isFence) {
      runs.push([l]);
      open = null;
      continue;
    }
    if (open === null || isFence !== openIsFence) {
      open = [l];
      openIsFence = isFence;
      runs.push(open);
      continue;
    }
    open.push(l);
  }
  return runs;
}

/**
 * `joinWrappedPath` for markdown, where the scan is per LINE and the join has
 * to keep a line NUMBER. The rejoined path is reported at the line it STARTS
 * on, which is the line a reader has to edit; the absorbed line keeps nothing,
 * so a partial second half (`layout/Header.ts`) is replaced by the
 * whole path rather than reported beside it.
 *
 * Joining is confined to a UNIT, so it can never reach across a blank line, a
 * table row or a list item — the structure `markdownUnits` exists to respect.
 * It runs after that function's marker test for the reason given on
 * `WRAPPED_PATH`.
 */
function joinWrappedLines(unit: MarkdownLine[]): MarkdownLine[] {
  const out: MarkdownLine[] = [];
  for (const { text, line } of unit) {
    const prev = out.at(-1);
    if (prev && /\/[^\S\r\n]*$/.test(prev.text)) {
      prev.text = prev.text.replace(/[^\S\r\n]*$/, '') + text.replace(/^[^\S\r\n]*/, '');
      continue;
    }
    out.push({ text, line });
  }
  return out;
}

function scanPaths(): Finding[] {
  const found: Finding[] = [];
  for (const f of codeFiles) {
    for (const c of commentsOf(sourceOf.get(f) ?? '')) considerPaths(c.text, f, c.line, found);
  }
  for (const f of presentTenseDocs) {
    found.push(...pathClaimsInMarkdown(readFileSync(join(REPO_ROOT, f), 'utf8'), f));
  }
  return found;
}

function scanSymbols(): Finding[] {
  const found: Finding[] = [];
  const consider = (text: string, file: string, line: number) => {
    if (claimsAbsence(text)) return;
    for (const m of text.matchAll(BACKTICKED)) {
      const symbol = (m[1] ?? '').trim().replace(/\(\)$/, '');
      if (!CAMEL.test(symbol) || declaredWords.has(symbol)) continue;
      found.push({ where: `${file}:${line}`, what: symbol });
    }
  };
  for (const f of codeFiles) {
    for (const c of commentsOf(sourceOf.get(f) ?? '')) consider(c.text, f, c.line);
  }
  // Markdown is deliberately NOT scanned for symbols. The obstacle is the
  // identifier INDEX, not marker scope: `declaredWords` is built from this
  // repo's own non-comment source, so a backticked name that belongs to the
  // platform or to a dependency is absent from it by construction —
  // `ReferenceError`, `storageState`, `caretRangeFromPoint` are all perfectly
  // real. Long-form docs reason about browser and library APIs constantly;
  // measured in the origin repo, 406 violations across 119 files, 204 distinct
  // identifiers, every allowlist applied. Turning this on needs an index that
  // spans dependency type declarations and the DOM lib, which is a different
  // piece of machinery.
  //
  // Paths in those same docs ARE checked; identifiers are not.
  return found;
}

function report(findings: Finding[], allowed: Record<string, string>, keyOf: (f: Finding) => string) {
  const used = new Set<string>();
  const violations = findings.filter((f) => {
    const key = keyOf(f);
    if (key in allowed) {
      used.add(key);
      return false;
    }
    return true;
  });
  const stale = Object.keys(allowed).filter((k) => !used.has(k));
  return { violations, stale };
}

/**
 * The incident this exists for: two branches allowlisted the same referent, git
 * merged both into one object literal, and by the time the allowlists exist as
 * VALUES the JS runtime has already collapsed the duplicate — the last
 * key wins silently, and `Object.keys` can never see the shadowed one. A value
 * cannot see its own shadowed keys, so this reads the file's own SOURCE text and
 * counts key occurrences in the literal directly, before anything evaluates it.
 *
 * Keys sit at ONE indent (the first entry's, whatever the host's formatter made
 * it: a tab, two spaces, four); values — even ones that wrap across lines — sit
 * deeper, so matching only that indent only ever matches a key line, never a
 * wrapped string value. An empty literal (`{}`, which is how a formatter writes
 * the shipped one) has no keys. Covers every key SHAPE this file
 * actually uses, and a couple it doesn't yet: `'quoted'`, `"quoted"`, bare
 * `identifier`, and computed `['quoted']` / `["quoted"]`. Two shapes are
 * DELIBERATELY not covered, and biome (not this check) is what still catches
 * them because both sides of the duplicate stay inside ONE evaluated form,
 * which is exactly what biome's AST-level `noDuplicateObjectKeys` is aimed at:
 * a computed key with a non-string expression (`[SOME_CONST]:` — resolving it
 * needs evaluating the module, which defeats the entire point of reading
 * SOURCE TEXT before anything evaluates it) and a template-literal key
 * (`` [`quoted`]: `` — unrealistic for a plain reason-string allowlist like
 * this one, and no different from the identifier case: biome sees the AST,
 * this check only ever sees text).
 */
function duplicateKeysIn(source: string, constName: string): string[] {
  const declPrefix = `const ${constName}: Record<string, string> = {`;
  const start = source.indexOf(declPrefix);
  if (start < 0) return [`${constName}: declaration not found — was it renamed or moved?`];
  // A literal a formatter collapsed to `{}` has no body, and no `\n};` of its own:
  // searching for one would read on into whatever follows.
  if (/^\s*\}/.test(source.slice(start + declPrefix.length))) return [];
  const bodyStart = source.indexOf('\n', start) + 1;
  // Searched from the DECLARATION line, not from the body: an EMPTY literal's
  // close sits right at `bodyStart`, so searching from there skipped it and
  // read on into the NEXT allowlist — and a duplicate in that list was then
  // reported twice, once under the wrong name.
  const end = source.indexOf('\n};', start);
  if (end < 0) return [`${constName}: closing "};" not found on its own line`];
  const body = source.slice(bodyStart, end);
  const indent = /^([ \t]+)\S/m.exec(body)?.[1] ?? '\t';
  const counts = new Map<string, number>();
  const KEY_LINE = new RegExp(
    `^${indent}(?:'((?:[^'\\\\]|\\\\.)*)'|"((?:[^"\\\\]|\\\\.)*)"|\\[\\s*'((?:[^'\\\\]|\\\\.)*)'\\s*\\]|\\[\\s*"((?:[^"\\\\]|\\\\.)*)"\\s*\\]|([A-Z_$][\\w$]*)):`,
    'gim',
  );
  for (const m of body.matchAll(KEY_LINE)) {
    // Exactly one of the five alternation groups always matched (the regex
    // has no further branch) — the `''` fallback is unreachable, not a
    // real default.
    const key = m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? '';
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()]
    .filter(([, count]) => count > 1)
    .map(([key, count]) => `${constName}: '${key}' appears ${count} times`);
}

/**
 * THE SCANS RUN AT MODULE SCOPE, not inside the tests. The never-claim
 * allowlist's used-set is populated BY scanning, and the self-cleaning check
 * reads it — so with the scan inside an `it` block that check silently depends
 * on the other test having run first. Under `-t`, `.only`, or a shard that
 * splits this file, every hatch entry then reports as stale and the guard
 * accuses correct allowlists. A test whose result depends on which other tests
 * ran is not a measurement.
 *
 * The cost moves with it: the git-history scan (`scanNeverClaims`) is paid at
 * collection, where no per-test timeout applies. In the origin repo it ran
 * ~25 s; if it ever dominates a run here, the scan is the thing to fix.
 */
const pathFindings = report(scanPaths(), ALLOWED_PATHS, (f) => f.what);
const symbolFindings = report(scanSymbols(), ALLOWED_SYMBOLS, (f) => f.what);
const neverFindings = scanNeverClaims();

describe('drift guard: every referent named in a comment resolves', () => {
  it('names no file path that no tracked file resolves', () => {
    expect(
      pathFindings.violations.map((v) => `${v.where}  ->  ${v.what}`),
      'comment names a path that does not resolve — fix the path; or, if it is gone, say so IN THE SAME SENTENCE (see ABSENCE_MARKERS — in prose a marker reaches one sentence, not the paragraph); if it exists only on a lane, write it as git does, `lane/<name>:<path>`, which is VERIFIED against that branch; only then ALLOWED_PATHS, with a reason',
    ).toEqual([]);
  });

  it('names no identifier that appears nowhere in this repo, unless the comment says it is gone', () => {
    expect(
      symbolFindings.violations.map((v) => `${v.where}  ->  ${v.what}`),
      'comment names a symbol that exists nowhere — fix the name, say it is gone (see ABSENCE_MARKERS), or add it to ALLOWED_SYMBOLS with a reason',
    ).toEqual([]);
  });

  it('makes no NEVER-existed claim that git history contradicts', () => {
    expect(
      neverFindings.map((v) => `${v.where}  ${v.what}`),
      'a doc or comment says something never existed and git shows it did — the ' +
        'correction is the drift; check `git log --diff-filter=A/D` before writing one, ' +
        'or, if the sentence QUOTES the false claim, add it to NEVER_CLAIM_ALLOWLIST with a reason',
    ).toEqual([]);
  });

  it('carries no stale allowlist entry', () => {
    expect(
      [
        ...pathFindings.stale.map((s) => `ALLOWED_PATHS: ${s}`),
        ...symbolFindings.stale.map((s) => `ALLOWED_SYMBOLS: ${s}`),
        ...Object.keys(NEVER_CLAIM_ALLOWLIST)
          .filter((s) => !usedNeverAllow.has(s))
          .map((s) => `NEVER_CLAIM_ALLOWLIST: ${s}`),
      ],
      'an allowlist entry that matches nothing is itself a stale description — delete these lines',
    ).toEqual([]);
  });

  it('carries no duplicate key in its own allowlists', () => {
    // With two entries covering one referent, deleting either leaves the
    // other covering it, so "carries no stale allowlist entry" above stops
    // being able to catch it — the allowlist stops being able to expire. The
    // object-literal VALUE has already collapsed the duplicate by the time
    // the allowlists exist above, so this reads the file's own source text
    // instead (see `duplicateKeysIn`).
    const source = readFileSync(join(REPO_ROOT, SELF), 'utf8');
    expect(
      [
        ...duplicateKeysIn(source, 'ALLOWED_PATHS'),
        ...duplicateKeysIn(source, 'ALLOWED_SYMBOLS'),
        ...duplicateKeysIn(source, 'NEVER_CLAIM_ALLOWLIST'),
      ],
      'a duplicate key was merged into an allowlist — the LAST one silently wins ' +
        'and neither can ever be found stale; delete all but one',
    ).toEqual([]);
  });

  it('scans a corpus that is actually there', () => {
    // The instrument's own liveness: a refactor that moves the tree, or a
    // regex that stops matching, must not read as "clean".
    expect(codeFiles.length).toBeGreaterThanOrEqual(MIN_CODE_FILES);
    // If this file is ever renamed, the self-exclusion above stops matching and
    // the guard silently goes circular again. Pin the path — against this
    // file's own location rather than the tracked set, so a fresh install
    // that is not yet staged is not red for that alone.
    expect(normalize(join(REPO_ROOT, SELF)), `this file is not at ${SELF} — update SELF`).toBe(normalize(__filename));
    expect(codeFiles).not.toContain(SELF);
    expect(presentTenseDocs.length).toBeGreaterThanOrEqual(MIN_PRESENT_TENSE_DOCS);
  });
});

/**
 * MARKER SCOPE. These arms state, on three-line documents, how far one absence
 * marker reaches — the property the whole-repo checks above cannot show you,
 * because a gate that passes is never examined.
 *
 * The hole they were written against: the marker was scoped to a blank-line PARAGRAPH, and a markdown
 * table contains no blank lines. One cell saying "removed" therefore excused
 * every citation in every row beside it — on a board that is a file of tables,
 * which is the densest collection of path citations in the repo.
 */
describe('drift guard: an absence marker is scoped to its block', () => {
  const PROBE = 'docs/probe.md';
  /** Two paths chosen to resolve to nothing: no tracked file ends with either. */
  const GONE = 'src/zz-nonexistent-probe.ts';
  const OTHER = 'src/zz-other-nonexistent-probe.ts';
  const refusals = (...lines: string[]) =>
    pathClaimsInMarkdown(lines.join('\n'), PROBE).map((f) => `${f.where}  ->  ${f.what}`);

  it('still excuses a citation its marker reaches across a prose line break', () => {
    // The convention this guard teaches, and the reason the scope is a block
    // rather than a line: prose wraps, and the marker lands on the next line.
    expect(refusals('# Probe', '', `The helper at \`${GONE}\` was`, 'removed in the 2026-09 wave.')).toEqual([]);
  });

  it('does not let a marker in one SENTENCE excuse the next sentence', () => {
    // THE PROSE HALF OF THE SCOPE FIX. Prose once stayed at the whole
    // paragraph after tables and lists were narrowed, which is wider than any
    // claim an author makes: one obituary excused every citation beside it in
    // the same paragraph. Measured in the origin repo before the fix: 51
    // absent-path citations were excused by a marker elsewhere in their unit,
    // 44 of them in prose paragraphs.
    expect(
      refusals('# Probe', '', 'The old helper was removed in the 2026-09 wave.', `Separately, see \`${GONE}\` here.`),
    ).toEqual([`${PROBE}:4  ->  ${GONE}`]);
  });

  it('does not let a marker in one paragraph excuse the next', () => {
    expect(
      refusals('# Probe', '', 'The helper was removed in the 2026-09 wave.', '', `Separately, see \`${GONE}\`.`),
    ).toEqual([`${PROBE}:5  ->  ${GONE}`]);
  });

  // ── THE EVASIONS, WRITTEN AFTER THE FIX ───────────────────────────────────
  //
  // Written against the narrowing rather than before it, which is the only
  // order that finds anything: 18 were tried and 8 were excused. Three of
  // those eight are closed below and each cost ZERO refusals in the origin
  // repo; the rest are pinned as residue so no later pass can claim them shut
  // without reddening an arm. The one candidate that was NOT free is recorded
  // with its price in `pathClaimsInMarkdown`.

  it('does not let a marker INSIDE the path name excuse its own sentence', () => {
    // The cheapest evasion there is, and it reads as nothing: call the file
    // `…-removed.ts` and the sentence stops being checked. `claimsAbsence`
    // holds every backticked span out of the marker question, because a
    // referent is not a statement about the referent.
    expect(refusals('# Probe', '', 'The `src/zz-removed-probe.ts` helper is used today.')).toEqual([
      'docs/probe.md:3  ->  src/zz-removed-probe.ts',
    ]);
  });

  it('does not let a marker inside a FENCE excuse prose glued to it', () => {
    // The first version of the sentence rule asked only whether the unit held
    // any fenced line, and sent the whole unit — prose included — back to unit
    // scope if it did. Two keystrokes of transcript then bought silence for a
    // paragraph. A fence edge is a run boundary now.
    expect(
      refusals('# Probe', '', `See \`${GONE}\` for the rest.`, '```text', '# that file was removed', '```'),
    ).toEqual([`${PROBE}:3  ->  ${GONE}`]);
  });

  it('still lets a prose lead-in excuse the transcript it introduces', () => {
    // THE RESIDUE, PINNED. The fenced run keeps UNIT scope, so an obituary
    // written in the sentence that introduces a transcript still covers it, on
    // purpose. Narrowing this would mean editing quoted evidence to satisfy a
    // guard. If a later pass wants it closed, this arm is what it has to
    // change, deliberately.
    expect(
      refusals('# Probe', '', 'The fixture below was removed after the run.', '```text', `see ${GONE}`, '```'),
    ).toEqual([]);
  });

  it('does not let a marker in a HEADING excuse the paragraph glued under it', () => {
    // A heading carries no terminator, so it used to merge into the first
    // sentence beneath it and a section title reading "The removed helper"
    // excused that sentence. A heading titles a section; it is not a claim
    // about any one referent inside it.
    expect(refusals('# Probe', '', '## The removed helper', `See \`${GONE}\` for the rest.`)).toEqual([
      `${PROBE}:4  ->  ${GONE}`,
    ]);
  });

  it('treats a clause as part of its sentence, not as a scope of its own', () => {
    // RESIDUE, and it is priced rather than asserted. Making `;` a boundary
    // cost 4 refusals in the origin repo, three of them prose obeying the
    // convention — "`x.ts` was deleted; `y.ts` replaced it" splits the claim
    // from its subject, and "replaced it" is not a marker. An em-dash is the
    // same shape. A sentence is the scope; a clause is not.
    expect(refusals('# Probe', '', `The old one was removed; see \`${OTHER}\` now.`)).toEqual([]);
    expect(refusals('# Probe', '', `The old one was removed — see \`${OTHER}\` now.`)).toEqual([]);
  });

  it('does not end a sentence inside a dotted abbreviation', () => {
    // The guard in `SENTENCE_END`'s docblock, pinned. Splitting at "e.g."
    // would strand the referent in a sentence of its own and refuse prose that
    // is doing what the convention asks — a FALSE refusal, which is what
    // teaches authors to widen markers instead of writing them.
    expect(refusals('# Probe', '', `The file was removed, e.g. \`${GONE}\` is affected.`)).toEqual([]);
  });

  it('reads a paragraph with no terminator as one sentence', () => {
    // RESIDUE, stated rather than implied: a block with no `.` is a single
    // sentence, so a marker anywhere in it reaches all of it. There is no
    // narrower honest reading of text that never ends a statement.
    expect(refusals('# Probe', '', 'the old helper was removed', `and \`${GONE}\` is cited`)).toEqual([]);
  });

  it('stops a marker at the sentence end even mid-LINE', () => {
    // Blanking is sub-line precise, which is the whole reason it is done by
    // character span rather than by line. Both of these sit on one line.
    expect(refusals('# Probe', '', `The old helper was removed. But \`${GONE}\` is cited here.`)).toEqual([
      `${PROBE}:3  ->  ${GONE}`,
    ]);
    // …and the reverse order, where the citation comes first.
    expect(refusals('# Probe', '', `See \`${GONE}\` here. The other was removed.`)).toEqual([
      `${PROBE}:3  ->  ${GONE}`,
    ]);
  });

  it('does not let a marker in one blockquoted bullet excuse the next', () => {
    // A `>`-prefixed bullet is not a LIST_ITEM to `markdownUnits`, so a
    // blockquoted list is one prose unit, and a marker in one bullet must not
    // reach its neighbour.
    expect(refusals('# Probe', '', '> - alpha was removed in the wave.', `> - beta cites \`${GONE}\` today.`)).toEqual([
      `${PROBE}:4  ->  ${GONE}`,
    ]);
  });

  it('ends a sentence on a question mark too', () => {
    expect(refusals('# Probe', '', `Was it removed? See \`${GONE}\` anyway.`)).toEqual([`${PROBE}:3  ->  ${GONE}`]);
  });

  it('does not let a marker in one table row excuse another row', () => {
    expect(
      refusals(
        '# Probe',
        '',
        '| row | note |',
        '|---|---|',
        '| alpha | the old helper was removed in the 2026-09 wave |',
        `| beta | see \`${GONE}\` |`,
      ),
    ).toEqual([`${PROBE}:6  ->  ${GONE}`]);
  });

  it('keeps a marker working inside the row it is written in', () => {
    // The legitimate board idiom: the path in one cell, its obituary in the
    // next. Row scope is what keeps this green; cell scope would refuse it.
    expect(
      refusals('# Probe', '', '| path | state |', '|---|---|', `| \`${GONE}\` | removed in the 2026-09 wave |`),
    ).toEqual([]);
  });

  it('does not let a marker in one list item excuse another item', () => {
    expect(
      refusals('# Probe', '', '- alpha — the old helper was removed in the 2026-09 wave', `- beta — see \`${GONE}\``),
    ).toEqual([`${PROBE}:4  ->  ${GONE}`]);
  });

  it('reads an indented continuation line as part of the item above it', () => {
    // Both halves matter: item one is excused by the marker on its own
    // continuation line, and item two is still checked.
    expect(
      refusals(
        '# Probe',
        '',
        `- alpha — the helper at \`${GONE}\` was`,
        '  removed in the 2026-09 wave',
        `- beta — see \`${OTHER}\``,
      ),
    ).toEqual([`${PROBE}:5  ->  ${OTHER}`]);
  });

  it('leaves a fenced block to the prose rule, so quoted output is not read as a table', () => {
    // A fence is a verbatim artifact — quoted gate output, a sample table —
    // and splitting it by its pipes would refuse the transcript for being a
    // faithful copy. Scope inside a fence stays exactly what it was: the
    // blank-line block. Drop the fence-awareness and this arm goes red.
    expect(
      refusals(
        '# Probe',
        '',
        '```text',
        '| row | note |',
        '| alpha | the fixture was removed |',
        `| beta | see \`${GONE}\` |`,
        '```',
      ),
    ).toEqual([]);
  });

  it('reports the line the path is on, across a run of blank lines', () => {
    // The old accounting advanced a running total per paragraph, and the
    // separator it split on (`\n\s*\n`) eats every blank line in a run — so
    // every line number after one drifted. A violation that names the wrong
    // line sends the next reader to the wrong place.
    expect(refusals('# Probe', '', '', '', `See \`${GONE}\`.`)).toEqual([`${PROBE}:5  ->  ${GONE}`]);
  });
});

/**
 * LANE CITATIONS. These arms state, on three-line documents, what `lane/<name>:
 * <path>` means at each stage of a lane's life — the property the whole-repo
 * check above cannot show you, because its green says only that today's tree
 * happens to be consistent.
 *
 * The lane world is INJECTED rather than read from this checkout. CI is a fresh
 * clone and lane branches are never pushed here, so arms built on the real
 * `lane/*` set would assert nothing there — green for the reason this file's
 * "scans a corpus that is actually there" arm exists to refuse. The real
 * plumbing gets its own arm at the bottom, written so it answers the same way
 * in every checkout.
 */
/**
 * A tracked file with a directory in its path that the path scan treats as a
 * claim — for the arms that need a citation which RESOLVES. This file is the
 * obvious one, but it is untracked until a fresh install is staged, so any
 * tracked file serves. A repo whose every tracked file sits at the root has
 * none, and those arms say so rather than pass on nothing.
 */
function resolvingProbe(): string {
  const found = trackedSet.has(SELF) ? SELF : tracked.find((f) => f.includes('/') && isPathClaim(f));
  expect(found, 'no tracked file under a directory to probe with — commit one').toBeDefined();
  return found ?? '';
}

describe('drift guard: a lane-only path is cited as git spells it', () => {
  const PROBE = 'docs/probe.md';
  /** Chosen so no tracked file resolves either, in any checkout. */
  const LANE_ONLY = 'src/zz-lane-only-probe.ts';
  const MISTYPED = 'src/zz-lane-only-prob.ts';

  /** A checkout that knows lanes, where `lane/x` carries exactly LANE_ONLY. */
  const world: LaneWorld = {
    knows: true,
    has: (ref) => ref === 'lane/x',
    carries: (ref, path) => ref === 'lane/x' && path === LANE_ONLY,
  };
  /** A checkout with no lane refs at all — a fresh clone, or CI. */
  const noLanes: LaneWorld = { knows: false, has: () => false, carries: () => false };

  const refusals = (lanes: LaneWorld, ...lines: string[]) =>
    pathClaimsInMarkdown(lines.join('\n'), PROBE, lanes).map((f) => `${f.where}  ->  ${f.what}`);

  it('accepts a path the named lane really carries', () => {
    expect(refusals(world, '# Probe', '', `The fix is at \`lane/x:${LANE_ONLY}\`.`)).toEqual([]);
  });

  it('refuses a path the named lane does NOT carry, which is the mistyped case', () => {
    // This is what makes the convention impossible to reach for by accident:
    // it is not a declaration, and a lane that exists cannot excuse a path
    // that lane never had.
    const out = refusals(world, '# Probe', '', `The fix is at \`lane/x:${MISTYPED}\`.`);
    expect(out).toHaveLength(1);
    expect(out[0]).toContain('is a branch here and does NOT carry that path');
  });

  it('refuses a lane that is not a branch here when the path does not resolve either', () => {
    // An abandoned lane, or a typo in the lane NAME. Either way the citation
    // is dead and says so.
    const out = refusals(world, '# Probe', '', `See \`lane/gone:${LANE_ONLY}\`.`);
    expect(out).toHaveLength(1);
    expect(out[0]).toContain('is not a branch here and the path does not resolve either');
  });

  it('accepts a citation whose lane is gone but whose path has LANDED', () => {
    // The expiry, and the reason it costs no edit: once the lane merges, the
    // file is here, and a merged record does not have to be rewritten to
    // stay green.
    const landed = resolvingProbe();
    expect(refusals(world, '# Probe', '', `See \`lane/gone:${landed}\`.`)).toEqual([]);
  });

  it('still refuses a BARE unresolvable path sitting beside a good citation', () => {
    // The blanking is length-preserving and scoped to the citation, so the
    // ordinary check keeps working on the rest of the line — including on
    // the same line, which is where a false green would hide.
    const out = refusals(world, '# Probe', '', `\`lane/x:${LANE_ONLY}\` and \`${MISTYPED}\`.`);
    expect(out).toEqual([`${PROBE}:3  ->  ${MISTYPED}`]);
  });

  /**
   * THE HOLE, pinned so it cannot be quietly claimed shut. A checkout with no
   * lane refs cannot tell an open lane from a deleted one, so it skips rather
   * than answers. That is CI — and also a developer machine in the window
   * after the last merged lane is deleted and before the next is created.
   */
  it('skips, rather than answering, in a checkout that knows no lanes', () => {
    expect(refusals(noLanes, '# Probe', '', `See \`lane/gone:${LANE_ONLY}\`.`)).toEqual([]);
    // What it does NOT skip: a bare path is judged exactly as before.
    expect(refusals(noLanes, '# Probe', '', `See \`${LANE_ONLY}\`.`)).toEqual([`${PROBE}:3  ->  ${LANE_ONLY}`]);
  });

  /**
   * The real plumbing: the probe path is in no commit, and some file HEAD
   * really carries is. Without this, every arm above could pass against a
   * `carries` that was never wired to git at all.
   *
   * The pre-commit hook runs this suite on the very commit that INSTALLS this
   * file, when it is staged but not in HEAD, so the known file is one taken
   * from HEAD's own tree rather than this one. A repo with no commits has no HEAD
   * to ask, and only the negative half is checkable there.
   */
  it('asks git, and git discriminates', () => {
    if (HAS_HEAD) {
      // A file HEAD really carries, taken from HEAD's own tree: `tracked` also
      // holds staged files that are not committed yet, and in a large repo
      // the first N of them can all be staged. A git that cannot answer
      // returns false, and this is red.
      const known = gitLines(['ls-tree', '-r', '--name-only', 'HEAD'])[0];
      // An empty root commit has no file to ask about; only the negative half is checkable.
      if (known !== undefined) {
        expect(REAL_LANES.carries('HEAD', known), `git says HEAD lacks ${known}`).toBe(true);
      }
    }
    expect(REAL_LANES.carries('HEAD', LANE_ONLY)).toBe(false);
    expect(REAL_LANES.has('lane/zz-nonexistent-probe')).toBe(false);
  });
});

/**
 * WRAPPED PATHS. These arms state, on three-line documents, exactly how far
 * the slash join reaches — including where it deliberately does NOT,
 * which is the half a green tick would otherwise be read as covering.
 *
 * The hole they were written against: `PATH_TOKEN` cannot match a newline, so
 * a path split across a line break was two halves and neither was a path
 * claim. The gate was GREEN on a wrapped name that resolved to nothing, which
 * is a guard failing open — the species where the tick is worth less than no
 * tick at all. The measurement that chose this rule over the obvious one is on
 * `WRAPPED_PATH`.
 */
describe('drift guard: a path that wraps on a slash is still read', () => {
  const PROBE = 'docs/probe.md';
  /** Chosen so no tracked file resolves it, in any checkout. */
  const GONE_DIR = 'src/zz-wrapped-probe';
  const refusals = (...lines: string[]) =>
    pathClaimsInMarkdown(lines.join('\n'), PROBE).map((f) => `${f.where}  ->  ${f.what}`);

  it('refuses a dead path that wraps, at the line the path STARTS on', () => {
    // Unjoined this is `src/zz-wrapped-probe` (no extension, not a claim)
    // and `gone.ts` (no slash, not a token) — two halves, zero findings.
    // That silence is the hole; this arm is what makes it audible.
    expect(refusals('# Probe', '', `See \`${GONE_DIR}/`, 'gone.ts` for the rest.')).toEqual([
      `${PROBE}:3  ->  ${GONE_DIR}/gone.ts`,
    ]);
  });

  it('accepts a path that wraps and resolves', () => {
    // The other direction: the join must not invent a refusal. A tracked
    // path, split on its last slash.
    const real = resolvingProbe();
    const dir = real.slice(0, real.lastIndexOf('/'));
    const base = real.slice(real.lastIndexOf('/') + 1);
    expect(refusals('# Probe', '', `See \`${dir}/`, `${base}\` for the rest.`)).toEqual([]);
  });

  it('joins a wrapped path inside a block comment too', () => {
    // The code path is the regex, not the line joiner, and a block comment
    // carries a ` * ` continuation the join has to eat. Reported at the
    // line the COMMENT opens on, which is all code findings ever carry.
    const found: Finding[] = [];
    considerPaths(`/**\n * See ${GONE_DIR}/\n * gone.ts for the rest.\n */`, 'src/probe.ts', 10, found);
    expect(found.map((f) => `${f.where}  ->  ${f.what}`)).toEqual([`src/probe.ts:10  ->  ${GONE_DIR}/gone.ts`]);
  });

  it('does NOT join a wrap that breaks mid-word, which is the hole left open', () => {
    // Pinned so it cannot be quietly claimed shut. A rule that joined here
    // would also glue `See` + `src/foo.ts` into `Seesrc/foo.ts`: measured
    // in the origin repo at 86 violations, 85 of them that artefact, and 170
    // tokens of coverage LOST.
    expect(refusals('# Probe', '', `See \`${GONE_DIR}/gone-`, 'wrapped.ts` for the rest.')).toEqual([]);
  });

  it('invents nothing when a line simply ends in a slash', () => {
    // The common shape by far: a prose slash, or a directory named with no
    // file after it. Gluing the next word on can only lengthen a path, so
    // the result has no known extension and is not a claim.
    expect(refusals('# Probe', '', 'The files live under `src/', 'and nowhere else.')).toEqual([]);
  });

  it('still lets an absence marker excuse a wrapped path', () => {
    // The join runs AFTER the marker test, so a unit the marker exempts is
    // never joined at all — the ordering is what keeps marker scope
    // byte-identical to what it was before this change.
    expect(
      refusals('# Probe', '', `The helper at \`${GONE_DIR}/`, 'gone.ts` was removed in the 2026-09 wave.'),
    ).toEqual([]);
  });

  it('does not join across a blank line, a table row or a list item', () => {
    // Joining is confined to a unit, so it cannot reach across the
    // structure `markdownUnits` exists to respect. Each of these would
    // refuse if the join escaped its unit.
    expect(refusals('# Probe', '', `See \`${GONE_DIR}/`, '', 'gone.ts` for the rest.')).toEqual([]);
    expect(refusals('# Probe', '', '| a | b |', '|---|---|', `| \`${GONE_DIR}/\` | x |`, '| gone.ts | y |')).toEqual(
      [],
    );
    expect(refusals('# Probe', '', `- alpha \`${GONE_DIR}/\``, '- gone.ts` beta')).toEqual([]);
  });
});
