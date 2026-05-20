#!/usr/bin/env bun
/**
 * Guard: ensure the published bundle does not contain raw benchmark
 * payload. Catalog entries bake `quality` + `qualitySource` per row at
 * refresh time; nothing in the runtime path should need the full
 * benchmarks dataset.
 *
 * Triggered after `bun run build` produces `dist/`. Scans the emitted
 * JS for benchmark field markers that would only appear if
 * `data/benchmarks.json` got accidentally bundled. Bench fields are
 * specific enough that an exact substring match is reliable.
 *
 * Wired into `ci` so a regression bloats no consumer bundle.
 *
 * Exit codes:
 *   0  bundle clean
 *   1  benchmark payload detected in bundle
 *   2  bundle missing (run `bun run build` first)
 */
import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';

const REPO_ROOT = resolve(import.meta.dir, '..');
const BUNDLE_GLOBS = ['dist/index.js', 'dist/registry/index.js', 'dist/svelte/index.js'];
const FIELD_MARKERS = ['aaIntelligence', 'aaPricePerMTok', 'aaTimeToFirstTokenSeconds', 'hfAverage', 'hfBenchmarks'];

async function fileExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  const hits: { file: string; marker: string }[] = [];
  for (const rel of BUNDLE_GLOBS) {
    const path = resolve(REPO_ROOT, rel);
    if (!(await fileExists(path))) {
      console.error(`[check-bundle] missing: ${rel} (run 'bun run build' first)`);
      process.exit(2);
    }
    const src = await readFile(path, 'utf8');
    for (const marker of FIELD_MARKERS) {
      if (src.includes(marker)) hits.push({ file: rel, marker });
    }
  }
  if (hits.length > 0) {
    console.error(`[check-bundle] benchmark payload detected in ${hits.length} location(s):`);
    for (const h of hits) console.error(`  ${h.file} contains '${h.marker}'`);
    console.error('\nThis means a runtime import path now reaches data/benchmarks.json.');
    console.error('Catalogs already bake quality + qualitySource per row — find the new import and remove it.');
    process.exit(1);
  }
  console.log('[check-bundle] clean: no benchmark payload in dist/');
}

await main();
