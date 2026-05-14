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
 *        [{ id, quality, typicalFirstTokenMs? }, ...]
 *      `id` is the suffix the provider's listing uses (e.g.
 *      'deepseek/deepseek-v4-flash:free'). `quality` is editorial-
 *      from-public-benchmarks per the adapter file header.
 *
 *   2. Fetch provider listing via shared probe.
 *
 *   3. For each include entry, find the listing record; emit a
 *      catalog entry combining:
 *        - editorial: id, quality, typicalFirstTokenMs (default 1000)
 *        - generated facts: contextWindow, tools, vision, costTier
 *
 *   4. Write src/adapters/<provider>-catalog.json.
 *
 *   5. Reports models in include.json that the provider's listing
 *      doesn't carry — the operator removes them from include.json
 *      or picks a current replacement.
 *
 * What stays editorial:
 *   - Which model ids to expose (include.json's id list)
 *   - Quality scores (provider doesn't publish leaderboards)
 *   - typicalFirstTokenMs (no provider publishes this)
 *
 * What becomes derived:
 *   - contextWindow, capabilities.tools, capabilities.vision, costTier
 *
 * Usage:
 *   bun run refresh-catalogs                     # all providers w/ probe
 *   bun run refresh-catalogs --provider openrouter
 *   bun run refresh-catalogs --dry-run           # prints, doesn't write
 *
 * Exit codes:
 *   0  generation completed (possibly with warnings)
 *   1  one or more includes not found at provider — needs operator
 *      review
 *   2  network or schema error
 */
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import * as v from 'valibot';
import { fetchProbeFacts, PROVIDER_PROBES } from './provider-probes';

const REPO_ROOT = resolve(import.meta.dir, '..');
const ADAPTERS_DIR = resolve(REPO_ROOT, 'src/adapters');

/** Editorial inclusion entry — small, hand-curated config per provider. */
const IncludeEntrySchema = v.object({
  id: v.string(),
  quality: v.pipe(v.number(), v.minValue(0), v.maxValue(1)),
  typicalFirstTokenMs: v.optional(v.number()),
});
const IncludeListSchema = v.array(IncludeEntrySchema);

/**
 * Generated catalog entry — written to <provider>-catalog.json.
 * Adapter file imports this + mints ModelIds + supplies the
 * non-derived RegistryEntry defaults.
 */
const CatalogEntrySchema = v.object({
  id: v.string(),
  quality: v.pipe(v.number(), v.minValue(0), v.maxValue(1)),
  contextWindow: v.number(),
  tools: v.boolean(),
  vision: v.boolean(),
  costTier: v.picklist(['free', 'low', 'medium', 'high']),
  typicalFirstTokenMs: v.number(),
});
type CatalogEntry = v.InferOutput<typeof CatalogEntrySchema>;

const DEFAULT_TYPICAL_FIRST_TOKEN_MS = 1000;
const DEFAULT_COST_TIER: 'free' | 'low' | 'medium' | 'high' = 'free';

interface GenResult {
  providerId: string;
  entries: readonly CatalogEntry[];
  missing: readonly string[];
}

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

async function generateOne(providerId: string): Promise<GenResult | null> {
  const includes = await readIncludes(providerId);
  if (includes === null) return null; // no include.json → not yet pivoted
  const probe = PROVIDER_PROBES.find((p) => p.id === providerId);
  if (probe === undefined) {
    console.log(`SKIP  ${providerId}: no probe defined`);
    return { providerId, entries: [], missing: [] };
  }
  const fetched = await fetchProbeFacts(probe);
  if (!fetched.ok) {
    if (fetched.skipReason !== undefined) console.log(`SKIP  ${providerId}: ${fetched.skipReason}`);
    else if (fetched.error !== undefined) {
      console.log(`ERROR ${providerId}: ${fetched.error}`);
      process.exitCode = 2;
    }
    return { providerId, entries: [], missing: [] };
  }
  if (fetched.facts === undefined) return { providerId, entries: [], missing: [] };

  const entries: CatalogEntry[] = [];
  const missing: string[] = [];
  for (const inc of includes) {
    const remote = fetched.facts.get(inc.id);
    if (remote === undefined) {
      missing.push(inc.id);
      continue;
    }
    if (remote.contextWindow === undefined) {
      console.log(`WARN  ${providerId}: '${inc.id}' provider listing lacks context_length; skipping`);
      continue;
    }
    if (remote.tools === undefined) {
      console.log(`WARN  ${providerId}: '${inc.id}' provider listing lacks tool-capability; skipping`);
      continue;
    }
    const entry: CatalogEntry = {
      id: `${providerId}/${inc.id}`,
      quality: inc.quality,
      contextWindow: remote.contextWindow,
      tools: remote.tools,
      vision: remote.vision ?? false,
      costTier: remote.costTier ?? DEFAULT_COST_TIER,
      typicalFirstTokenMs: inc.typicalFirstTokenMs ?? DEFAULT_TYPICAL_FIRST_TOKEN_MS,
    };
    entries.push(entry);
  }
  return { providerId, entries, missing };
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
