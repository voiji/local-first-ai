/**
 * Shared TypeScript-AST machinery for the derivation gates (`check-mirrors.mjs`,
 * `check-test-clones.mjs`). Both need the same thing: the git-tracked source of
 * this repo, parsed, with each named declaration reduced to a NORMALISED body
 * string that two copies can be compared by. Copying that into a second gate
 * would make the anti-duplication machinery itself a duplicate derivation —
 * exactly the defect this whole gate family exists to catch.
 *
 * Ported from a production app's drift-gate set (repo-gates' own origin —
 * see this package's README), generalised: the origin repo's `NOT_OURS` and
 * file-tracking helpers now live in `repo-root.mjs`, with no `typescript`
 * import, so a CSS-only consumer need not require it as a dependency.
 */
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { NOT_OURS, ROOT, trackedFiles as trackedAny, trackedFilesByContent } from './repo-root.mjs';

export { NOT_OURS, ROOT };

/**
 * THE list of what the derivation gates parse, declared once. `SCANNED`, the
 * TypeScript-only subset, the prose naming them and the script kind per file all
 * derive from it; no gate keeps its own copy.
 */
const TS_EXTS = ['ts', 'tsx', 'mts', 'cts'];
const JS_EXTS = ['js', 'jsx', 'mjs', 'cjs'];
const JS_FAMILY = new RegExp(`\\.(?:${JS_EXTS.join('|')})$`);
export const SCANNED = new RegExp(`\\.(?:${[...TS_EXTS, ...JS_EXTS].join('|')}|svelte)$`);
/** Files that can hold a type assertion (the `.js` family cannot). */
export const TS_SOURCE = new RegExp(`\\.(?:${TS_EXTS.join('|')})$`);
/** The scanned extensions as prose, for gate messages. */
export const SCANNED_NAMES = [...TS_EXTS, ...JS_EXTS, 'svelte'].map((e) => `.${e}`).join('/');
/**
 * `<T>x` is a cast in `.ts` and an element in `.tsx`, so `.tsx` leaves TS. The `.js` family
 * is read as JSX: React hosts keep JSX in `.js`, and `ScriptKind.TS` stops those as BROKEN.
 * JSX reports no parse error for a type annotation (measured), only for an angle-bracket cast.
 */
export function scriptKindOf(rel) {
  if (rel.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (JS_FAMILY.test(rel)) return ts.ScriptKind.JSX;
  return ts.ScriptKind.TS;
}

// TypeScript 7 is the native compiler and exports no JS compiler API; a host can
// upgrade `typescript` after this file was installed. Say so, instead of a
// TypeError from the first call below.
if (typeof ts?.createPrinter !== 'function') {
  console.error(
    `BROKEN  the installed \`typescript\` (${ts?.version ?? 'unknown version'}) exposes no JS compiler API (ts.createPrinter is not a function):\n` +
      '  TypeScript 7 is the native compiler and has none. mirrors, test-clones and type-laundering need a\n' +
      '  `typescript` below 7. Install one, or remove those three gates and their scripts.',
  );
  process.exit(1);
}

const printer = ts.createPrinter({ removeComments: true, omitTrailingSemicolon: false });

/** Git-tracked, parser-SCANNED files, optionally narrowed further. */
export function trackedFiles(keep = () => true) {
  return trackedAny((f) => SCANNED.test(f) && keep(f));
}

/** Every tracked file of ANY type whose text contains `needle` — so a gate can
 *  tell "no annotation here" apart from "not a file I can parse" instead of
 *  collapsing both into silence. */
export const trackedFilesContaining = trackedFilesByContent;

/**
 * `.svelte` is not TypeScript, but its `<script>` block is. Everything outside
 * the script blocks is blanked to spaces rather than removed, so every offset
 * and line number in the parsed text still names the real position in the real
 * file — which is what the failure messages print.
 */
export function sourceTextOf(rel) {
  const raw = readFileSync(`${ROOT}/${rel}`, 'utf8');
  if (!rel.endsWith('.svelte')) return raw;
  const blanked = raw.replace(/[^\n]/g, ' ').split('');
  for (const m of raw.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)) {
    const start = m.index + m[0].indexOf(m[1]);
    for (let i = 0; i < m[1].length; i++) blanked[start + i] = raw[start + i];
  }
  return blanked.join('');
}

const parsed = new Map();

/**
 * Parse, and REFUSE a file the parser could not read.
 *
 * WHY THIS IS FATAL AND NOT A SKIP. `ts.createSourceFile` never throws: given
 * syntax it cannot parse it returns a SourceFile anyway, with the damage
 * recorded in `parseDiagnostics` and the tree truncated at the break. Every
 * consumer then walks that truncated tree and finds fewer declarations than
 * are really there — a clone count of zero, a mirror reported as broken that
 * is really just unseen. A gate that scores an unreadable file as clean is the
 * vacuous pass this whole gate family exists to prevent, so the unreadable
 * file stops the run instead.
 *
 * Measured in the origin repo: 0 of 1330 tracked files carried a parse
 * diagnostic, so this costs nothing in the common case and fires only on a
 * real break — new syntax the pinned `typescript` does not know, or a
 * `.svelte` file whose script block the blanker in `sourceTextOf` cut through.
 */
export function parse(rel) {
  if (!parsed.has(rel)) {
    const sf = ts.createSourceFile(rel, sourceTextOf(rel), ts.ScriptTarget.Latest, true, scriptKindOf(rel));
    // `parseDiagnostics` is not on the public SourceFile type; it is on the
    // object, and it is the only per-file syntax verdict available without
    // building a whole Program (which would need a tsconfig, a module
    // resolver, and seconds rather than milliseconds).
    const diagnostics =
      /** @type {{ parseDiagnostics?: readonly ts.Diagnostic[] }} */ (/** @type {unknown} */ (sf)).parseDiagnostics ??
      [];
    if (diagnostics.length > 0) {
      console.error(`ts-decls is BROKEN on ${rel} — the TypeScript parser reported`);
      console.error(`${diagnostics.length} syntax error(s), so its declaration list is TRUNCATED.`);
      for (const d of diagnostics.slice(0, 5)) {
        const at = d.start === undefined ? '?' : sf.getLineAndCharacterOfPosition(d.start).line + 1;
        console.error(`  ${rel}:${at}  ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
      }
      console.error('');
      console.error('A file the parser cannot read contributes ZERO declarations to every gate');
      console.error('that reads it, and zero reads as clean. Fix the syntax, or — if this is');
      console.error('valid code the pinned `typescript` does not know — teach the parser, do');
      console.error('not let the file be skipped.');
      process.exit(1);
    }
    parsed.set(rel, sf);
  }
  return parsed.get(rel);
}

/** A node re-printed from the AST: comments gone, whitespace collapsed. */
export const print = (node, sf) => printer.printNode(ts.EmitHint.Unspecified, node, sf).replace(/\s+/g, ' ').trim();

/** The name a declaration is addressable by, or null if it has none. */
export function nameOf(node) {
  if (ts.isVariableDeclaration(node) || ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) {
    return node.name && ts.isIdentifier(node.name) ? node.name.text : null;
  }
  if (ts.isMethodDeclaration(node) || ts.isPropertyDeclaration(node)) {
    return ts.isIdentifier(node.name) ? node.name.text : null;
  }
  return null;
}

/**
 * One parameter, reduced to the parts that are BEHAVIOUR: the name, `...rest`,
 * `?`, and the DEFAULT VALUE. A default is executable code that runs on every
 * call that omits the argument, so `(x, tol = 0.5)` and `(x, tol = 1.5)` are
 * two different functions; printing only the name would make them compare
 * EQUAL. The type annotation stays out, for the reason `check-mirrors.mjs`'s
 * header gives: two modules legitimately spell one shape two different ways.
 */
const paramOf = (p, sf) =>
  (p.dotDotDotToken ? '...' : '') +
  print(p.name, sf) +
  (p.questionToken ? '?' : '') +
  (p.initializer ? `=${print(p.initializer, sf)}` : '');

/**
 * The comparable part of a declaration: what it DOES, never what it is called
 * or how its arguments are typed. Parameter NAMES, DEFAULTS, `...rest` and `?`
 * are in; parameter and return TYPES are out — see `check-mirrors.mjs`'s
 * header for why, and why the comparison is deliberately identifier-sensitive.
 *
 * `async` and `function*` are part of the body for the same reason a default
 * is: they change what a call returns (a Promise, a generator) at every call
 * site. A class's EXTENDS and IMPLEMENTS clauses are in too — a class is its
 * members plus what it inherits, and comparing members alone would make a
 * re-parented copy (`class Foo extends Other` against `class Foo`) compare
 * equal, which is precisely the kind of silent contract change this gate
 * family exists to catch.
 */
export function bodyOf(node, sf) {
  const fn = ts.isVariableDeclaration(node) ? node.initializer : node;
  if (!fn) return null;
  if (ts.isFunctionLike(fn) && fn.body) {
    const isAsync = ts
      .getModifiers?.(/** @type {ts.HasModifiers} */ (fn))
      ?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword);
    const params = fn.parameters.map((p) => paramOf(p, sf)).join(',');
    return `${isAsync ? 'async ' : ''}${fn.asteriskToken ? '*' : ''}(${params})=>${print(fn.body, sf)}`;
  }
  if (ts.isVariableDeclaration(node) && node.initializer) return print(node.initializer, sf);
  if (ts.isClassDeclaration(node)) {
    // Emitted only when there IS heritage, so a class with no heritage prints
    // exactly what it printed before — the MIN_BODY threshold in
    // `check-test-clones.mjs` measures body length, and a marker on every
    // class would shift bodies across it and report threshold noise as new
    // clone families.
    const heritage = (node.heritageClauses ?? []).map((h) => print(h, sf));
    return [...heritage, ...node.members.map((m) => print(m, sf))].join('\n');
  }
  return print(fn, sf);
}

/** Every named declaration in a file, including ones nested in a block. */
export function declarationsOf(sf) {
  const out = [];
  const visit = (node) => {
    const name = nameOf(node);
    if (name) out.push({ name, node });
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(sf, visit);
  return out;
}
