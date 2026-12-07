#!/usr/bin/env node
/**
 * THE CORE ENTRIES OF THE BUILT PACKAGE REACH NO ENGINE PACKAGE.
 *
 * Usage: node scripts/check-engine-reach.mjs [packageRoot]   (default: the current directory)
 *
 * The engine packages are optional peers. An application that does not install
 * them must still bundle `ai-router`, `ai-router/registry` and `ai-router/svelte`.
 * A bundler resolves every import it can reach, a dynamic `import()` included,
 * so one import of an engine package anywhere in the closure of a core entry
 * breaks that build (docs/ENGINES.md, section 1).
 *
 * For each key of `exports` in package.json, the script walks the JS closure
 * (from `import`) and the .d.ts closure (from `types`) over relative specifiers:
 * static `from`, bare `import '…'`, `export … from` and dynamic `import('…')`.
 * It prints each entry and the bare specifiers it reaches. It exits 1 when:
 *
 *   - an entry of `.`, `./registry` or `./svelte` reaches an engine package;
 *   - the JS of an engine entry does not reach its own packages. This is the positive
 *     control: without it, a change in how the build writes an import passes
 *     with nothing matched;
 *   - a module-level value that must be one per page (the record of loaded
 *     models, the maps of serial-model.ts, the class an application tests with
 *     `instanceof`) is defined in more than one JS file of the package, or in
 *     none. Two definitions mean two instances on one page;
 *   - no export was read, or a walked file is missing.
 *
 * Comments are removed from a .d.ts before the match, because a doc comment
 * shows import lines as examples. A JS file is matched as it is: a comment
 * there can only add a match, which fails loudly, and a removal that misread a
 * regular expression literal could hide a real import.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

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
];
const SPEC = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"])([^'"]+)\1/g;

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

function closure(root, entry) {
  const seen = new Set();
  const bare = new Map();
  const missing = [];
  const stack = [entry];
  while (stack.length > 0) {
    const file = stack.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    if (!existsSync(file)) {
      missing.push(relative(root, file));
      continue;
    }
    const raw = readFileSync(file, 'utf8');
    const text = file.endsWith('.d.ts') ? withoutComments(raw) : raw;
    for (const m of text.matchAll(SPEC)) {
      const spec = m[2];
      if (spec.startsWith('.')) {
        const next = resolve(dirname(file), spec);
        // A .d.ts names a sibling chunk with the extension .js, and the file on disk ends in .d.ts.
        stack.push(file.endsWith('.d.ts') && !existsSync(next) ? next.replace(/\.js$/, '.d.ts') : next);
      } else {
        bare.set(spec, [...(bare.get(spec) ?? []), relative(root, file)]);
      }
    }
  }
  return { files: seen, bare, missing };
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
  const targets = Object.entries(pkg.exports ?? {}).flatMap(([key, t]) => [
    [key, t?.import],
    [`${key} (types)`, t?.types],
  ]);
  let read = 0;
  const jsRoots = new Set();
  for (const [key, target] of targets) {
    if (typeof target !== 'string') continue;
    const entry = resolve(root, target);
    if (!key.endsWith('(types)')) jsRoots.add(dirname(entry));
    const { files, bare, missing } = closure(root, entry);
    read += 1;
    for (const m of missing) errors.push(`${key}: the walked file ${m} is missing`);
    out.push(`${key}: ${files.size} files; bare: ${[...bare.keys()].sort().join(', ') || '(none)'}`);
    const name = key.replace(' (types)', '');
    // The positive control reads the JS entry. The types of an engine entry name no engine package.
    for (const own of key === name ? (OWN[name] ?? []) : []) {
      if (!bare.has(own)) errors.push(`${key} does not reach its own package ${own}`);
    }
    if (CORE.has(name)) {
      for (const [spec, where] of bare) {
        if (ENGINE.test(spec)) errors.push(`${key} reaches ${spec} in ${[...new Set(where)].join(', ')}`);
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
  return { out, errors };
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = resolve(process.argv[2] ?? '.');
  const { out, errors } = checkEngineReach(root);
  for (const line of out) console.log(line);
  for (const line of errors) console.error(`FAIL ${line}`);
  process.exit(errors.length > 0 ? 1 : 0);
}
