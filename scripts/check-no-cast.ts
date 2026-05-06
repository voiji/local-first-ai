#!/usr/bin/env bun
/**
 * Bans `as Foo` and `<Foo>foo` type assertions outside an allowlist.
 *
 * Allowlist:
 *   - src/dom-glue/**     (DOM-narrowing zone, by design)
 *   - src/types/branded.ts (smart-constructor brand mint, exactly one cast)
 *
 * Usage:
 *   bun run scripts/check-no-cast.ts                       # walks src/ + scripts/
 *   bun run scripts/check-no-cast.ts <file>...             # checks specific files
 */
import { readdir, readFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import * as ts from 'typescript';

const REPO_ROOT = resolve(import.meta.dir, '..');
const ALLOWLIST: readonly string[] = ['src/dom-glue/', 'src/types/branded.ts'];

interface Hit {
  file: string;
  line: number;
  col: number;
  text: string;
}

function isAllowed(repoRelPath: string): boolean {
  return ALLOWLIST.some((prefix) => repoRelPath.startsWith(prefix));
}

async function walkDir(dir: string): Promise<string[]> {
  const out: string[] = [];
  const entries = await readdir(dir, { withFileTypes: true });
  for (const e of entries) {
    if (e.name === 'node_modules' || e.name === 'dist' || e.name.startsWith('.')) continue;
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      out.push(...(await walkDir(full)));
    } else if (e.isFile() && (full.endsWith('.ts') || full.endsWith('.tsx'))) {
      out.push(full);
    }
  }
  return out;
}

function scanFile(absPath: string, source: string, repoRelPath: string): Hit[] {
  const sf = ts.createSourceFile(absPath, source, ts.ScriptTarget.ESNext, true);
  const hits: Hit[] = [];

  function visit(node: ts.Node): void {
    if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) {
      const start = sf.getLineAndCharacterOfPosition(node.getStart(sf));
      hits.push({
        file: repoRelPath,
        line: start.line + 1,
        col: start.character + 1,
        text: node.getText(sf).slice(0, 80),
      });
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);
  return hits;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  let files: string[];
  if (argv.length > 0) {
    files = argv.map((a) => resolve(a));
  } else {
    const srcDir = join(REPO_ROOT, 'src');
    const scriptsDir = join(REPO_ROOT, 'scripts');
    files = [...(await walkDir(srcDir)), ...(await walkDir(scriptsDir))];
  }

  const allHits: Hit[] = [];
  for (const f of files) {
    const repoRel = relative(REPO_ROOT, f);
    if (isAllowed(repoRel)) continue;
    const src = await readFile(f, 'utf8');
    allHits.push(...scanFile(f, src, repoRel));
  }

  if (allHits.length === 0) {
    process.exit(0);
  }

  for (const h of allHits) {
    console.error(`${h.file}:${h.line}:${h.col}  type assertion not allowed — ${h.text}`);
  }
  console.error(`\n${allHits.length} type assertion(s) outside allowlist (${ALLOWLIST.join(', ')}).`);
  console.error('Either parse via Valibot, narrow via type guard, or move to src/dom-glue/.');
  process.exit(1);
}

await main();
