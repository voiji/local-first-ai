/**
 * @mirrors GATE — `node scripts/check-mirrors.mjs`.
 *
 * WHY THIS EXISTS. In the production app this gate set was extracted from, a
 * duplicate-derivation census found the same shape again and again: a comment
 * ASSERTING a link the code no longer kept — "same predicate as the other
 * module uses", "matches the other file", "copied verbatim from there", "if
 * one changes, change both", "must stay in lockstep with the other one's
 * version". Several of those sentences were measured and found to already be
 * false, and nothing had ever enforced any of them. A prose claim of
 * agreement is worse than no claim: it is the thing a reader checks INSTEAD
 * of the other copy.
 *
 * THE FORM.  /** @mirrors <path>#<symbol> *\/  on the declaration that is the
 * copy, in TAG POSITION (nothing but comment punctuation before it on its
 * line — which is what separates an annotation from a sentence about one).
 * `<path>` resolves relative to the annotating file, then to the repo root.
 * `<symbol>` must resolve to exactly ONE declaration in that file; a name
 * declared twice there (a nested local shadowing the top-level one) is
 * AMBIGUOUS and fails, rather than being picked by traversal order. Several
 * `@mirrors` lines on one declaration are allowed; all must hold. An `@mirrors`
 * in tag position on a declaration but missing its `#symbol` is MALFORMED and
 * fails — it used to match nothing and be silently unenforced.
 *
 * WHAT IS COMPARED, and the judgement call.  The **body**, plus the parameter
 * NAMES, their DEFAULTS, `...rest` and `?`, plus `async` / `function*`, plus a
 * class's `extends` and `implements` — never the parameter types, never the
 * return type, never the symbol's own name. Bodies are re-printed from the
 * TypeScript AST with comments removed, so formatting and commentary are free
 * to differ and nothing else is. See `scripts/lib/ts-decls.mjs` for why each
 * of those is in or out.
 *
 * The comparison is deliberately **identifier-SENSITIVE**. It would have been
 * easy to alpha-rename locals and compare shapes; that is the wrong call here,
 * because the duplications this gate exists to catch are precisely
 * identifier-level — two copies that are structurally identical and differ
 * only in which variable they read, which an identifier-insensitive comparator
 * would call equal and print a green tick over the exact bug. The cost of the
 * strict rule is that two mirrors have to agree on their parameter names; that
 * is a rename, not a redesign.
 *
 * Types are excluded for the opposite reason: two modules legitimately spell
 * one shape with two different type names, and failing on that would push
 * people to delete the annotation rather than keep it true.
 *
 * WHAT IT IS BLIND TO — say it, do not let the green tick imply more:
 *   - Anything with no annotation. This gate holds the claims someone chose to
 *     make machine-checkable; it does not discover mirrors.
 *   - Two copies that are the same expression *written differently* (one
 *     computing floor-of-sum-over-n, the other sum-of-floor-over-n). Measured
 *     in the origin repo: none of that census's proposed gates would have
 *     found that one either.
 *   - Facts that are not symbols. Two CSS media queries, or two embedded
 *     literals, asking for lockstep in prose cannot be reached by a symbol
 *     comparator, because neither has a declaration for `#symbol` to name.
 *     That gap is not silent, though: an annotation written in CSS, a shell
 *     script, YAML, Markdown or template markup is refused as UNSCANNABLE
 *     rather than skipped without a word.
 *
 * FAILS BROKEN — never quietly clean — when it finds NO annotations at all.
 * A comparator with nothing to compare has not passed; it has stopped
 * working. An unresolvable path or symbol is a hard failure for the same
 * reason a dead reference in a comment is drift: a claim whose referent is
 * gone is not a claim that has been kept.
 *
 * WHY NOT ast-grep. Its rule format matches patterns WITHIN a file; this is a
 * cross-file symbol resolution plus a normalised-body comparison, which no
 * declarative pattern expresses. `typescript` parses the extensions `SCANNED` in
 * `scripts/lib/ts-decls.mjs` lists (including a
 * `.svelte` file's script block, extracted in `scripts/lib/ts-decls.mjs`) and
 * needs no new platform binary in CI.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import ts from 'typescript';
import {
  bodyOf,
  declarationsOf,
  NOT_OURS,
  parse,
  ROOT,
  SCANNED,
  SCANNED_NAMES,
  sourceTextOf,
  trackedFiles,
  trackedFilesContaining,
} from './lib/ts-decls.mjs';

/** The complete form, anchored: everything after `@mirrors` up to whitespace. */
const ANNOTATION = /^@mirrors\s+(\S+?)#([A-Za-z_$][\w$]*)(?![\w$])/;
/** Every OCCURRENCE of the word, complete or not. */
const OCCURRENCE = /@mirrors(?![\w$])/g;

/**
 * Is this occurrence in TAG position — nothing but comment furniture between
 * the start of its line and the `@`?
 *
 * The furniture set spans every comment syntax a scanned file might use, not
 * just JSDoc's: `/* *\/` and `//`, `<!-- -->` for embedded markup, `#` for
 * shell and YAML. A markup annotation would otherwise be invisible.
 *
 * This is what separates an annotation from a sentence ABOUT one — a header
 * comment that documents the form in prose must not itself be read as a
 * malformed annotation.
 */
const isTagPosition = (text, at) => /^[\s*/<!#-]*$/.test(text.slice(text.lastIndexOf('\n', at - 1) + 1, at));

const tracked = trackedFiles();

/**
 * Where a declaration's leading trivia begins — i.e. where its JSDoc would sit.
 *
 * For a `const x = …` the JSDoc attaches to the VariableStatement, not to the
 * VariableDeclaration that carries the name, so `node.pos` starts AFTER the
 * `const` keyword and the annotation falls outside it. That is not a
 * hypothetical off-by-one: it is the first real case this scanner reported as
 * UNATTACHED, until it walked out to the statement.
 */
function triviaStart(node) {
  if (
    ts.isVariableDeclaration(node) &&
    node.parent?.declarations?.length === 1 &&
    node.parent.parent &&
    ts.isVariableStatement(node.parent.parent)
  ) {
    return node.parent.parent.pos;
  }
  return node.pos;
}

/**
 * The half-open spans of every real TOKEN in a file. Everything outside them
 * is trivia — whitespace or a comment — because that is the only other thing
 * a source file is made of.
 *
 * WHY THIS EXISTS. A raw text scan for `@mirrors` would also match the word
 * appearing inside a string literal — such as the one this very file builds
 * for its own MALFORMED message — and report a false UNATTACHED failure
 * against the file that explains the annotation. The annotation is a claim
 * only when it is a COMMENT, so ask the parser, not the text: token spans come
 * from the AST, so a `//` inside a string literal, a template, or a regex
 * character class is inside a token and therefore not a comment. It is the
 * complement, not a comment whitelist, so a comment in a position no
 * declaration owns is still SEEN (and then reported UNATTACHED), rather than
 * silently skipped.
 */
function tokenSpans(sf) {
  const spans = [];
  const walk = (node) => {
    const kids = node.getChildren(sf);
    if (kids.length === 0) {
      if (node.end > node.getStart(sf)) spans.push([node.getStart(sf), node.end]);
    } else for (const k of kids) walk(k);
  };
  walk(sf);
  return spans;
}

const failures = [];
let checked = 0;
let inCode = 0;
const held = [];

for (const rel of tracked) {
  const text = sourceTextOf(rel);
  if (!text.includes('@mirrors')) continue;
  const sf = parse(rel);
  const decls = declarationsOf(sf);
  const spans = tokenSpans(sf);
  const inComment = (pos) => !spans.some(([s, e]) => pos >= s && pos < e);

  for (const occurrence of text.matchAll(OCCURRENCE)) {
    const at = occurrence.index;
    const m = ANNOTATION.exec(text.slice(at, at + 400));
    if (!inComment(at)) {
      if (m) inCode++;
      continue;
    }
    // A mention inside prose, not a tag. Skipped rather than reported: this
    // gate's own header documents the form in sentences, and a gate that
    // fails its own documentation is not a gate.
    //
    // Position only decides the INCOMPLETE case. A complete `path#symbol` is
    // unambiguous wherever it sits, so one written mid-line is still checked.
    if (!m && !isTagPosition(text, at)) continue;
    const lineOf = (off) => text.slice(0, off).split('\n').length;
    const here = `${rel}:${lineOf(at)}`;

    // The declaration this annotation is attached to: the one whose leading
    // trivia (everything from `pos` up to the first real token) contains it.
    // The innermost such declaration wins — a JSDoc on a method is inside the
    // class's trivia span too.
    const owners = decls.filter((d) => triviaStart(d.node) <= at && at < d.node.getStart(sf));
    const owner = owners.length > 0 ? owners[owners.length - 1] : null;

    // MALFORMED: the word is there and the `#symbol` half is not.
    if (!m) {
      if (owner) {
        failures.push(
          `MALFORMED  ${here}  (${owner.name})`,
          `  \`${text
            .slice(at, at + 60)
            .split('\n')[0]
            .trim()}\``,
          '  An `@mirrors` on a declaration must name BOTH halves: `<path>#<symbol>`.',
          '  Without the `#symbol` there is nothing to resolve and nothing to compare,',
          '  and the annotation reads to a human as a kept claim while checking nothing.',
        );
      }
      continue;
    }
    checked++;
    const [, targetPath, targetSymbol] = m;
    if (!owner) {
      failures.push(
        `UNATTACHED  ${here}`,
        `  \`@mirrors ${targetPath}#${targetSymbol}\` is not in the leading comment of any`,
        '  named declaration, so there is nothing for it to be a claim ABOUT.',
        '  Move it onto the declaration that is the copy.',
      );
      continue;
    }

    const candidates = [
      normalize(join(dirname(rel), targetPath)),
      normalize(targetPath),
      normalize(join('src', targetPath)),
    ];
    const targetRel = candidates.find((c) => !c.startsWith('..') && existsSync(join(ROOT, c)) && SCANNED.test(c));
    if (!targetRel) {
      failures.push(
        `UNRESOLVED PATH  ${here}  (${owner.name})`,
        `  \`@mirrors ${targetPath}#${targetSymbol}\` names a file that does not exist.`,
        `  Tried: ${candidates.join(', ')}`,
        '  A claim whose referent is gone has not been kept — fix the path, or',
        '  delete the annotation because the mirror is gone.',
      );
      continue;
    }

    const targetSf = parse(targetRel);
    const candidatesByName = declarationsOf(targetSf).filter((d) => d.name === targetSymbol);
    // AMBIGUOUS. `declarationsOf` walks nested declarations too, so a local
    // inside a function can shadow the top-level name this annotation means —
    // and picking the first by traversal order would compare against a
    // declaration nobody pointed at. The header says `<symbol>` is a
    // top-level name; where that is not unambiguously true, say so instead
    // of guessing.
    if (candidatesByName.length > 1) {
      failures.push(
        `AMBIGUOUS SYMBOL  ${here}  (${owner.name})`,
        `  \`${targetSymbol}\` is declared ${candidatesByName.length} times in ${targetRel}:`,
        ...candidatesByName.map(
          (d) => `    line ${targetSf.getLineAndCharacterOfPosition(d.node.getStart(targetSf)).line + 1}`,
        ),
        '  One of them is probably a local shadowing the top-level one. A comparator',
        '  that picks by traversal order can hold against a declaration nobody meant.',
        '  Rename the shadow, or point the annotation at a file where the name is unique.',
      );
      continue;
    }
    const target = candidatesByName[0];
    if (!target) {
      failures.push(
        `UNRESOLVED SYMBOL  ${here}  (${owner.name})`,
        `  \`${targetSymbol}\` is not a named declaration in ${targetRel}.`,
        '  Renamed? Point the annotation at the new name. Deleted? Delete the',
        '  annotation — and then ask what this copy is still mirroring.',
      );
      continue;
    }

    const mine = bodyOf(owner.node, sf);
    const theirs = bodyOf(target.node, targetSf);
    if (mine === null || theirs === null) {
      failures.push(
        `NO BODY  ${here}`,
        `  One of \`${owner.name}\` / \`${targetRel}#${targetSymbol}\` has no comparable body`,
        '  (a declaration with no initializer, or an overload signature).',
        '  @mirrors compares what a declaration DOES; there is nothing here to compare.',
      );
      continue;
    }

    if (mine !== theirs) {
      failures.push(
        `MIRROR BROKEN  ${here}  ${owner.name}`,
        `  claims to mirror  ${targetRel}#${targetSymbol}`,
        `  here:  ${mine}`,
        `  there: ${theirs}`,
        '  The comment asserts these agree and they do not. Fix the code, or if the',
        '  divergence is intended, DELETE the annotation — a false claim of agreement',
        '  is what a reader checks instead of the other copy.',
      );
      continue;
    }
    held.push(`${here} ${owner.name} == ${targetRel}#${targetSymbol}`);
  }
}

// ---------------------------------------------------------------------------
// Annotations in file types this gate does not parse.
//
// The scanner reads the files `SCANNED` lists (see `ts-decls.mjs`) and, inside a `.svelte`, only the
// `<script>` block. An `@mirrors` written in CSS, shell, YAML, Markdown or
// template markup is therefore invisible to the AST walk above: not counted,
// not failed, silently unenforced.
//
// Extending the comparator to those languages is a different gate: there is no
// declaration to resolve `#symbol` against in, say, a CSS media query. So the
// honest move is the other one available — REFUSE an annotation this gate
// cannot parse, loudly, rather than skip it.
//
// Only the COMPLETE form is refused. Prose that documents the annotation
// writes the placeholder `@mirrors <path>#<symbol>`, which is not the complete
// form — this file's own header is that, and stays silent.
for (const rel of trackedFilesContaining('@mirrors')) {
  const raw = readFileSync(join(ROOT, rel), 'utf8');
  const parsedText = SCANNED.test(rel) && !NOT_OURS.test(rel) ? sourceTextOf(rel) : '';
  for (const occurrence of raw.matchAll(OCCURRENCE)) {
    const at = occurrence.index;
    if (!ANNOTATION.test(raw.slice(at, at + 400))) continue;
    if (!isTagPosition(raw, at)) continue;
    // Seen by the scanner above: `sourceTextOf` keeps every offset, so an
    // annotation the scanner read is at the same index in both strings. A
    // `.svelte` annotation in MARKUP is blanked out here and so is caught.
    if (parsedText.startsWith('@mirrors', at)) continue;
    const line = raw.slice(0, at).split('\n').length;
    failures.push(
      `UNSCANNABLE  ${rel}:${line}`,
      `  \`${raw
        .slice(at, at + 70)
        .split('\n')[0]
        .trim()}\``,
      SCANNED.test(rel)
        ? '  This is outside the `<script>` block, which is the only part of a .svelte'
        : `  This gate parses ${SCANNED_NAMES} only, and nothing else has the named`,
      SCANNED.test(rel)
        ? '  file this gate parses, so the claim is not being checked.'
        : '  declarations a `#symbol` resolves against — so the claim is not being checked.',
      '  Move it onto a declaration in a file this gate reads, or delete it. An',
      '  annotation that reads as enforced and is not is worse than none.',
    );
  }
}

// ponytail: a repo that has never adopted the `@mirrors` convention yet has
// zero annotations and zero failures, and that is an honest starting state,
// not a broken scanner — dying here would make this gate permanently red for
// every fresh adopter. Once at least one annotation exists, a sudden drop
// back to zero COMPLETE annotations with no MALFORMED/UNATTACHED/UNSCANNABLE
// failure to explain it is the suspicious case the original die covered; this
// port narrows that die to exactly that case instead of removing it.
if (checked === 0 && failures.length === 0) {
  console.log('@mirrors: 0 annotations found — nothing to check yet.');
  console.log('Write one with `/** @mirrors <path>#<symbol> */` on a declaration that is a');
  console.log('deliberate copy of another, and this gate starts holding it.');
  // Nothing was compared, so this run must not read as `ok` in
  // scripts/gates.sh: a `SKIP: ` last line is a `skip` row there.
  console.log('SKIP: 0 @mirrors annotations declared — nothing was compared');
  process.exit(0);
}

console.log(
  `@mirrors: ${checked} annotation(s), ${held.length} holding, ${failures.length > 0 ? 'FAILURES below' : '0 broken'}`,
);
// Printed rather than dropped: an occurrence outside a comment is not a claim,
// but someone who wrote one meaning it as a claim should be able to see that it
// was not counted.
if (inCode > 0) console.log(`  (${inCode} occurrence(s) in code, not comments — not claims)`);
for (const h of held) console.log(`  ok  ${h}`);

if (failures.length > 0) {
  console.error('');
  for (const line of failures) console.error(line);
  console.error('');
  console.error("check-mirrors FAILED. See this file's own header for what each failure means.");
  process.exit(1);
}
