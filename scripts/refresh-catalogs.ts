#!/usr/bin/env bun
/**
 * Generate `src/adapters/<provider>-catalog.json` from the provider's
 * own `/models` listing endpoint, joined with editorial inclusion +
 * quality from `src/adapters/<provider>-include.json`.
 *
 * Deterministic pipeline — eliminates hand-written catalog facts that
 * go stale.
 *
 * Pipeline per provider:
 *   1. Read editorial include.json:
 *        [{ id, baseModelId?, quality?, ...fact-overrides }, ...]
 *   2. Fetch provider listing via shared probe.
 *   3. Pure assembly via assembleCatalog (catalog-resolve.ts) —
 *      merges include facts with provider facts (provider wins),
 *      resolves quality via baseModelId → benchmarks.json.
 *   4. Write src/adapters/<provider>-catalog.json.
 *
 * Usage:
 *   bun run refresh-catalogs                     # all providers w/ probe
 *   bun run refresh-catalogs --provider openrouter
 *   bun run refresh-catalogs --dry-run           # prints, doesn't write
 *
 * Exit codes:
 *   0  generation completed (possibly with warnings)
 *   1  one or more includes not found at provider — needs operator review
 *   2  network or schema error
 */
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import * as v from 'valibot';
import { aaFactsFor, qualityFor } from '../src/registry/quality';
import { type AssembleResult, assembleCatalog, IncludeListSchema } from './catalog-resolve';
import { fetchProbeFacts, PROVIDER_PROBES } from './provider-probes';

const REPO_ROOT = resolve(import.meta.dir, '..');
const ADAPTERS_DIR = resolve(REPO_ROOT, 'src/adapters');

async function readIncludes(providerId: string): Promise<v.InferOutput<typeof IncludeListSchema> | null> {
  const path = resolve(ADAPTERS_DIR, `${providerId}-include.json`);
  try {
    const raw = await readFile(path, 'utf-8');
    return v.parse(IncludeListSchema, JSON.parse(raw));
  } catch (err) {
    if (err instanceof Error && 'code' in err && err.code === 'ENOENT') return null;
    throw err;
  }
}

interface GenResult extends AssembleResult {
  providerId: string;
}

async function generateOne(providerId: string): Promise<GenResult | null> {
  const includes = await readIncludes(providerId);
  if (includes === null) return null; // no include.json → not yet pivoted
  const probe = PROVIDER_PROBES.find((p) => p.id === providerId);
  if (probe === undefined) {
    console.log(`SKIP  ${providerId}: no probe defined`);
    return { providerId, entries: [], missing: [], skipped: [] };
  }
  const fetched = await fetchProbeFacts(probe);
  if (!fetched.ok) {
    if (fetched.skipReason !== undefined) console.log(`SKIP  ${providerId}: ${fetched.skipReason}`);
    else if (fetched.error !== undefined) {
      console.log(`ERROR ${providerId}: ${fetched.error}`);
      process.exitCode = 2;
    }
    return { providerId, entries: [], missing: [], skipped: [] };
  }
  if (fetched.facts === undefined) return { providerId, entries: [], missing: [], skipped: [] };

  const result = assembleCatalog(providerId, includes, fetched.facts, qualityFor, aaFactsFor);
  for (const s of result.skipped) {
    console.log(`WARN  ${providerId}: '${s.id}' skipped — ${s.reason}`);
  }
  return { providerId, ...result };
}

const filterArg = (() => {
  const i = process.argv.indexOf('--provider');
  return i === -1 ? null : process.argv[i + 1];
})();
const dryRun = process.argv.includes('--dry-run');

async function main(): Promise<void> {
  let totalMissing = 0;
  for (const probe of PROVIDER_PROBES) {
    if (filterArg !== null && filterArg !== probe.id) continue;
    const result = await generateOne(probe.id);
    if (result === null) {
      // No include.json — provider not yet on the deterministic path.
      continue;
    }
    if (result.missing.length > 0) {
      console.log(
        `MISSING ${result.providerId}: ${result.missing.length} include id${result.missing.length === 1 ? '' : 's'} not found at provider:`,
      );
      for (const id of result.missing) console.log(`        - ${id}`);
      totalMissing += result.missing.length;
    }
    if (result.entries.length === 0) continue;
    const outPath = resolve(ADAPTERS_DIR, `${probe.id}-catalog.json`);
    const json = `${JSON.stringify(result.entries, null, 2)}\n`;
    if (dryRun) {
      console.log(`DRY   ${probe.id}: would write ${result.entries.length} entries to ${outPath}`);
      console.log(json);
    } else {
      await writeFile(outPath, json, 'utf-8');
      console.log(`WROTE ${probe.id}: ${result.entries.length} entries → ${outPath}`);
    }
  }
  if (totalMissing > 0) {
    console.log(`\n${totalMissing} missing include id${totalMissing === 1 ? '' : 's'} — update include.json files.`);
    process.exitCode = 1;
  }
}

await main();
