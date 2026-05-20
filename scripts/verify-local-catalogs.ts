#!/usr/bin/env bun
/**
 * Drift detector for local-engine catalog ids. HuggingFace silently
 * renames ONNX mirrors (e.g. `Llama-3.2-1B-Instruct` → `-ONNX` suffix);
 * transformers.js follows 307 redirects at runtime but the cache probe
 * + benchmark mapping break first. This script HEADs every local
 * catalog entry's canonical repo and fails loud on non-200.
 *
 * Cloud catalogs have their own drift detector (verify-catalogs.ts)
 * keyed off provider listing endpoints. Local catalogs aren't covered
 * by that script because there's no "/models" listing endpoint for
 * onnx-community or MLC; we use HF's /api/models/<repo> HEAD as the
 * per-entry health check.
 *
 * Usage:
 *   bun run scripts/verify-local-catalogs.ts
 *
 * Exit codes:
 *   0  every local catalog id resolves with HTTP 200
 *   1  one or more entries redirect or 404 (rerun refresh-local-catalogs)
 *   2  network error
 */
import { resolve } from 'node:path';
import * as v from 'valibot';
import { CatalogJsonSchema } from '../src/adapters/catalog';

const REPO_ROOT = resolve(import.meta.dir, '..');

interface CatalogSource {
  readonly path: string;
  readonly providerPrefix: string;
}

const SOURCES: readonly CatalogSource[] = [
  { path: 'src/adapters/transformers-js-catalog.json', providerPrefix: 'transformers-js/' },
  // webllm IDs are MLC-only repos under mlc-ai/; their drift detection
  // is upstream (the refresh script re-derives them from
  // prebuiltAppConfig). We could HEAD them too, but MLC's repo naming
  // is stable across versions — not the same decay pattern.
];

interface CheckResult {
  readonly id: string;
  readonly repoPath: string;
  readonly status: number;
  readonly location?: string;
}

async function headRepo(repoPath: string): Promise<CheckResult> {
  const url = `https://huggingface.co/api/models/${repoPath}`;
  const res = await fetch(url, { method: 'HEAD', redirect: 'manual' });
  const location = res.headers.get('location') ?? undefined;
  return {
    id: repoPath,
    repoPath,
    status: res.status,
    ...(location !== undefined && { location }),
  };
}

async function verifySource(src: CatalogSource): Promise<readonly CheckResult[]> {
  const jsonPath = resolve(REPO_ROOT, src.path);
  const raw = await Bun.file(jsonPath).json();
  const entries = v.parse(CatalogJsonSchema, raw);
  const out: CheckResult[] = [];
  for (const entry of entries) {
    if (!entry.id.startsWith(src.providerPrefix)) continue;
    const repoPath = entry.id.slice(src.providerPrefix.length);
    const r = await headRepo(repoPath);
    out.push({ ...r, id: entry.id });
  }
  return out;
}

async function main(): Promise<void> {
  let failures = 0;
  for (const src of SOURCES) {
    console.log(`Checking ${src.path}…`);
    let results: readonly CheckResult[];
    try {
      results = await verifySource(src);
    } catch (err) {
      console.error(`ERROR reading ${src.path}: ${err instanceof Error ? err.message : String(err)}`);
      process.exit(2);
    }
    for (const r of results) {
      if (r.status === 200) {
        console.log(`  OK    ${r.id}`);
        continue;
      }
      failures++;
      if (r.status === 301 || r.status === 302 || r.status === 307 || r.status === 308) {
        console.error(`  DRIFT ${r.id} → ${r.status} → ${r.location ?? '(no location)'}`);
      } else {
        console.error(`  FAIL  ${r.id} → HTTP ${r.status}`);
      }
    }
  }
  if (failures > 0) {
    console.error(`\n${failures} local catalog entr${failures === 1 ? 'y' : 'ies'} drifted from upstream.`);
    console.error('Rerun: bun run scripts/refresh-local-catalogs.ts');
    process.exit(1);
  }
  console.log('\nAll local catalog ids resolve cleanly.');
}

await main();
