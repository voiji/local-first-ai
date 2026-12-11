#!/usr/bin/env node
/**
 * THE CORE ENTRIES OF THE BUILT PACKAGE REACH NO ENGINE PACKAGE.
 *
 * Usage: node scripts/check-engine-reach.mjs [packageRoot]   (default: the current directory)
 *
 * The engine packages are optional peers. An application that does not install
 * them must still bundle `local-first-ai`, `local-first-ai/registry` and `local-first-ai/svelte`.
 * A bundler resolves every import it can reach, a dynamic `import()` included,
 * so one import of an engine package anywhere in the closure of a core entry
 * breaks that build (docs/ENGINES.md, section 1).
 *
 * For each key of `exports` in package.json, in the object form or the short
 * string form, the script walks the JS closure (from `import`, or the string)
 * and the .d.ts closure (from `types`). It parses each file with the TypeScript
 * compiler API and reads every import and export-from declaration, `import()`,
 * `require()` (also as `__require()`, as esbuild writes it), `import x = require()` and import type, with a string literal or
 * a template with no substitution. A parse reads no comment and no string, so a
 * message that holds the text of an import is not an import. The walk follows a
 * relative specifier, and a self-reference (`local-first-ai`, `local-first-ai/*`, from
 * `name` in package.json) through the exports: the types target from a .d.ts,
 * the JS target from a JS file. It prints each entry and the bare specifiers it
 * reaches. It exits 1 when:
 *
 *   - an entry of `.`, `./registry` or `./svelte` reaches an engine package.
 *     This verdict also reads the raw text of each walked file with the pattern
 *     of the first version of this script (the comments of a .d.ts removed), so
 *     the parse never passes what the pattern failed;
 *   - the JS of an engine entry does not import its own packages. This is the
 *     positive control: without it, a change in how the build writes an import
 *     passes with nothing matched. It reads the parse only, so a message that
 *     names a package does not stand in for an import of it;
 *   - one of the six keys (`.`, `./registry`, `./svelte` and the three engine
 *     entries) is absent from the exports, or has no JS target;
 *   - a module-level value that must be one per page (the record of loaded
 *     models, the maps of serial-model.ts, the class an application tests with
 *     `instanceof`) is defined in more than one JS file of the package, or in
 *     none. Two definitions mean two instances on one page;
 *   - a walked file is missing or does not parse, an import has a specifier
 *     that is not a literal (the walk cannot follow it), a self-reference names
 *     a subpath the exports do not name, or no export was read.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

const ENGINE = /^(@browser-ai\/(core|transformers-js|web-llm)|@huggingface\/transformers|@mlc-ai\/web-llm)(\/|$)/;
const CORE = new Set(['.', './registry', './svelte']);
/** The packages each engine entry must reach. */
const OWN = {
  './webllm': ['@browser-ai/web-llm', '@mlc-ai/web-llm'],
  './transformers-js': ['@browser-ai/transformers-js'],
  './prompt-api': ['@browser-ai/core'],
};
/**
 * The module-level values that must be defined once in the package. esbuild
 * writes a top-level `const` as `var NAME =`, and adds a number to a name that
 * collides in one file, so `NAME2` counts too.
 */
const ONE_INSTANCE = [
  'PAGE_LOADED_MODELS',
  'loadWatchers',
  'engineQueues',
  'opaqueRuns',
  'callPhases',
  'holdWaiters',
  'engineCalls',
  'LocalEnginePackageError',
  'LocalEngineRuntimeError',
];
/**
 * The pattern of the first version of this script. It reads the raw text, strings
 * included, and only adds to the verdict on a core entry (see the header).
 */
const TEXT_SPEC = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"])([^'"]+)\1/g;

/** The text of a .d.ts without its comments. A .d.ts holds no regular expression literal. */
function withoutComments(text) {
  let out = '';
  let i = 0;
  let quote = null;
  while (i < text.length) {
    const c = text[i];
    if (quote !== null) {
      out += c;
      if (c === '\\') {
        out += text[i + 1] ?? '';
        i += 2;
        continue;
      }
      if (c === quote) quote = null;
      i += 1;
    } else if (c === '"' || c === "'" || c === '`') {
      quote = c;
      out += c;
      i += 1;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i += 1;
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end === -1 ? text.length : end + 2;
      out += ' ';
    } else {
      out += c;
      i += 1;
    }
  }
  return out;
}

/** The text of a string literal or a template with no substitution, or `null`. */
function literalText(node) {
  return node !== undefined && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
    ? node.text
    : null;
}

/**
 * The module specifiers of a file, read from its parse. `opaque` holds the line
 * of each import whose specifier is not a literal. `broken` holds the first
 * parse error, or `null`.
 */
function specifiersOf(file, text) {
  const kind = file.endsWith('.d.ts') ? ts.ScriptKind.TS : ts.ScriptKind.JS;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  // `parseDiagnostics` is not in the public types of the compiler API. Without
  // it a partial parse could hide an import, so its absence is a failure.
  const diagnostics = source.parseDiagnostics;
  if (!Array.isArray(diagnostics)) {
    return { specs: [], opaque: [], broken: 'the compiler API gave no parse diagnostics' };
  }
  if (diagnostics.length > 0) {
    const first = diagnostics[0];
    const at =
      first.start === undefined ? '' : ` at line ${source.getLineAndCharacterOfPosition(first.start).line + 1}`;
    return { specs: [], opaque: [], broken: `${ts.flattenDiagnosticMessageText(first.messageText, ' ')}${at}` };
  }
  const specs = [];
  const opaque = [];
  const take = (node, at) => {
    const spec = literalText(node);
    if (spec !== null) specs.push(spec);
    else opaque.push(source.getLineAndCharacterOfPosition(at.getStart(source)).line + 1);
  };
  // `__require` is the name esbuild gives `require` in ESM output, so a chunk
  // that tsup writes names a package through it.
  const REQUIRE_NAMES = new Set(['require', '__require']);
  const visit = (node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier !== undefined) {
      take(node.moduleSpecifier, node);
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      take(node.moduleReference.expression, node);
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && REQUIRE_NAMES.has(node.expression.text)))
    ) {
      take(node.arguments[0], node);
    } else if (ts.isImportTypeNode(node)) {
      take(ts.isLiteralTypeNode(node.argument) ? node.argument.literal : undefined, node);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  for (const ref of source.typeReferenceDirectives) specs.push(ref.fileName);
  return { specs, opaque, broken: null };
}

/** The JS and types targets of one value of `exports`: the object form or the short string form. */
function targetsOf(value) {
  if (typeof value === 'string') return { js: value, types: undefined };
  const js = value?.import;
  const types = value?.types;
  return { js: typeof js === 'string' ? js : undefined, types: typeof types === 'string' ? types : undefined };
}

/**
 * The closure of one entry. `bare` maps each bare specifier the parse read to
 * the files that hold it. `text` does the same for the pattern over the raw
 * text. `self` lists the self-references the walk followed.
 */
function closure(root, pkg, exportsMap, entry) {
  const seen = new Set();
  const bare = new Map();
  const text = new Map();
  const self = new Set();
  const errors = [];
  const stack = [entry];
  const add = (map, spec, where) => map.set(spec, new Set([...(map.get(spec) ?? []), where]));
  while (stack.length > 0) {
    const file = stack.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    const rel = relative(root, file);
    if (!existsSync(file)) {
      errors.push(`the walked file ${rel} is missing`);
      continue;
    }
    const isTypes = file.endsWith('.d.ts');
    const raw = readFileSync(file, 'utf8');
    for (const m of (isTypes ? withoutComments(raw) : raw).matchAll(TEXT_SPEC)) {
      if (!m[2].startsWith('.')) add(text, m[2], rel);
    }
    const { specs, opaque, broken } = specifiersOf(file, raw);
    if (broken !== null) errors.push(`${rel} does not parse: ${broken}`);
    for (const line of opaque) errors.push(`${rel} has an import whose specifier is not a literal, at line ${line}`);
    for (const spec of specs) {
      if (spec.startsWith('.')) {
        const next = resolve(dirname(file), spec);
        // A .d.ts names a sibling chunk with the extension .js, and the file on disk ends in .d.ts.
        stack.push(isTypes && !existsSync(next) ? next.replace(/\.js$/, '.d.ts') : next);
      } else if (typeof pkg.name === 'string' && (spec === pkg.name || spec.startsWith(`${pkg.name}/`))) {
        const subpath = spec === pkg.name ? '.' : `./${spec.slice(pkg.name.length + 1)}`;
        if (!Object.hasOwn(exportsMap, subpath)) {
          errors.push(`${spec} in ${rel} names the subpath '${subpath}', which the exports do not name`);
          continue;
        }
        const targets = targetsOf(exportsMap[subpath]);
        const target = isTypes ? targets.types : targets.js;
        if (target === undefined) {
          errors.push(`${spec} in ${rel} names '${subpath}', which has no ${isTypes ? 'types' : 'JS'} target`);
          continue;
        }
        self.add(spec);
        stack.push(resolve(root, target));
      } else {
        add(bare, spec, rel);
      }
    }
  }
  return { files: seen, bare, text, self, errors };
}

function jsFilesUnder(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.js'))
    .map((f) => join(dir, f));
}

/** Checks the built package at `root`. Returns the lines to print and whether it failed. */
export function checkEngineReach(root) {
  const out = [];
  const errors = [];
  const pkgPath = join(root, 'package.json');
  if (!existsSync(pkgPath)) return { out, errors: [`no package.json in ${root}`] };
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  // `"exports": "./dist/index.js"` is the short form of `{ ".": "./dist/index.js" }`.
  const exportsMap = typeof pkg.exports === 'string' ? { '.': pkg.exports } : (pkg.exports ?? {});
  for (const key of [...CORE, ...Object.keys(OWN)]) {
    if (!Object.hasOwn(exportsMap, key)) errors.push(`${key} is not in the exports of package.json`);
    else if (targetsOf(exportsMap[key]).js === undefined) errors.push(`${key} has no JS target in the exports`);
  }
  const targets = Object.entries(exportsMap).flatMap(([key, value]) => {
    const { js, types } = targetsOf(value);
    return [
      [key, js],
      [`${key} (types)`, types],
    ];
  });
  let read = 0;
  const jsRoots = new Set();
  for (const [key, target] of targets) {
    if (target === undefined) continue;
    const entry = resolve(root, target);
    if (!key.endsWith('(types)')) jsRoots.add(dirname(entry));
    const walked = closure(root, pkg, exportsMap, entry);
    read += 1;
    for (const e of walked.errors) errors.push(`${key}: ${e}`);
    out.push(`${key}: ${walked.files.size} files; bare: ${[...walked.bare.keys()].sort().join(', ') || '(none)'}`);
    if (walked.self.size > 0) out.push(`${key}: followed ${[...walked.self].sort().join(', ')}`);
    const name = key.replace(' (types)', '');
    // The positive control reads the JS entry. The types of an engine entry name no engine package.
    for (const own of key === name ? (OWN[name] ?? []) : []) {
      if (!walked.bare.has(own)) errors.push(`${key} does not reach its own package ${own}`);
    }
    if (CORE.has(name)) {
      const reached = new Map(walked.bare);
      for (const [spec, where] of walked.text) reached.set(spec, new Set([...(reached.get(spec) ?? []), ...where]));
      for (const [spec, where] of reached) {
        if (ENGINE.test(spec)) errors.push(`${key} reaches ${spec} in ${[...where].sort().join(', ')}`);
      }
    }
  }
  if (read === 0) errors.push('no export was read from package.json');

  // One module instance. Every JS file of the package counts, not only the walked ones.
  const distRoots = [...jsRoots].filter((d) => ![...jsRoots].some((o) => o !== d && d.startsWith(`${o}/`)));
  const jsFiles = [...new Set(distRoots.flatMap(jsFilesUnder))];
  for (const value of ONE_INSTANCE) {
    const definition = new RegExp(`\\bvar ${value}\\d* =`);
    const where = jsFiles.filter((f) => definition.test(readFileSync(f, 'utf8'))).map((f) => relative(root, f));
    out.push(`one instance: ${value} in ${where.join(', ') || '(none)'}`);
    if (where.length !== 1) {
      errors.push(`${value} is defined in ${where.length} JS files, and must be defined in exactly one`);
    }
  }
  return { out, errors: [...new Set(errors)] };
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = resolve(process.argv[2] ?? '.');
  const { out, errors } = checkEngineReach(root);
  for (const line of out) console.log(line);
  for (const line of errors) console.error(`FAIL ${line}`);
  process.exit(errors.length > 0 ? 1 : 0);
}
