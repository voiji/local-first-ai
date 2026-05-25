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
import {
  type AssembleResult,
  assembleCatalog,
  type CapabilityFallbackLookup,
  type IncludeEntry,
  IncludeListSchema,
} from './catalog-resolve';
import { fetchProbeFacts, PROVIDER_PROBES, type RemoteFacts } from './provider-probes';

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

/**
 * OpenRouter listing keyed for capability fallback. Multiple lookup
 * keys per entry — OR's canonical id format is `<creator>/<model>`,
 * and the entry's id at the home provider may not match exactly.
 *
 * We populate three index views:
 *   - Exact OR id (lowercase).
 *   - HF base model id (lowercase) — for hoster providers where
 *     groq/llama-3.3-... maps to meta-llama/llama-3.3-... on OR.
 *   - `<providerId>/<entryId>` (lowercase) — for native providers
 *     whose home id IS the OR id (anthropic, openai, mistral, google).
 *
 * `lookupCapability(entry)` tries each key in order; first hit wins.
 */
interface OpenRouterIndex {
  byKey: ReadonlyMap<string, RemoteFacts>;
}

async function buildOpenRouterIndex(): Promise<OpenRouterIndex | null> {
  const probe = PROVIDER_PROBES.find((p) => p.id === 'openrouter');
  if (probe === undefined) return null;
  const fetched = await fetchProbeFacts(probe);
  if (!fetched.ok || fetched.facts === undefined) {
    console.log(`SKIP  openrouter fallback unavailable: ${fetched.error ?? fetched.skipReason ?? 'no data'}`);
    return null;
  }
  const byKey = new Map<string, RemoteFacts>();
  for (const [id, facts] of fetched.facts) byKey.set(id.toLowerCase(), facts);
  return { byKey };
}

/**
 * Per-provider OpenRouter creator namespace. Most providers' OR ids
 * use the same string as their home `providerId` (`anthropic/...`,
 * `openai/...`, `google/...`). Mistral diverges: home is `mistral`,
 * OR is `mistralai`. Extend this map as providers are added; no
 * mapping needed when the strings match.
 */
const OR_CREATOR_BY_PROVIDER: Readonly<Record<string, string>> = {
  mistral: 'mistralai',
};

function makeCapabilityFallback(providerId: string, or: OpenRouterIndex | null): CapabilityFallbackLookup {
  if (or === null) return () => null;
  const orCreator = OR_CREATOR_BY_PROVIDER[providerId] ?? providerId;
  return (entry: IncludeEntry, remote: RemoteFacts): RemoteFacts | null => {
    const seeds: string[] = [];
    // Native-provider home id usually IS the OR id (anthropic/claude-...).
    seeds.push(`${providerId}/${entry.id}`.toLowerCase());
    // If the OR creator namespace differs from providerId, try that too
    // (mistral/codestral-latest → mistralai/codestral-latest).
    if (orCreator !== providerId) seeds.push(`${orCreator}/${entry.id}`.toLowerCase());
    // Provider-supplied aliases — Mistral exposes them in `/models`
    // (e.g. `aliases: ['codestral-2508']`). Try each alias both as a
    // bare key and under the OR creator namespace.
    if (remote.aliases !== undefined) {
      for (const alias of remote.aliases) {
        seeds.push(`${orCreator}/${alias}`.toLowerCase());
        seeds.push(alias.toLowerCase());
      }
    }
    // HF base model id often matches the OR canonical creator/model.
    if (entry.baseModelId !== undefined) seeds.push(entry.baseModelId.toLowerCase());
    // Bare entry id (already creator-prefixed in some include.json files).
    seeds.push(entry.id.toLowerCase());
    // Same seeds with the date-suffix stripped: Anthropic's /models
    // exposes `claude-sonnet-4-5-20250929`, OpenRouter exposes the
    // base form `claude-sonnet-4.5`. Strip `-YYYYMMDD` and re-emit so
    // the same model maps across the two registries.
    const dated = (s: string): string => s.replace(/-\d{8}$/, '');
    // OpenRouter uses dots in version numbers (`claude-opus-4.7`); our
    // include.json uses dashes (`claude-opus-4-7`). Try both punctuation
    // styles per seed — only the version-numeric segments differ in
    // practice, so a global swap suffices.
    const tries: string[] = [];
    for (const baseSeed of seeds) {
      for (const s of [baseSeed, dated(baseSeed)]) {
        tries.push(s);
        if (s.includes('-')) tries.push(s.replace(/(\d)-(\d)/g, '$1.$2'));
        if (s.includes('.')) tries.push(s.replace(/(\d)\.(\d)/g, '$1-$2'));
      }
    }
    for (const key of tries) {
      const hit = or.byKey.get(key);
      if (hit !== undefined) return hit;
    }
    return null;
  };
}

async function generateOne(providerId: string, or: OpenRouterIndex | null): Promise<GenResult | null> {
  const includes = await readIncludes(providerId);
  if (includes === null) return null; // no include.json → not yet pivoted
  const probe = PROVIDER_PROBES.find((p) => p.id === providerId);
  if (probe === undefined) {
    console.log(`SKIP  ${providerId}: no probe defined`);
    return null;
  }
  // Empty include is a valid "ship 0 entries" decision — assemble
  // skips the network call and returns an empty result that the
  // writer should commit (overwriting any stale entries).
  if (includes.length === 0) {
    return { providerId, entries: [], missing: [], skipped: [] };
  }
  const fetched = await fetchProbeFacts(probe);
  if (!fetched.ok) {
    if (fetched.skipReason !== undefined) console.log(`SKIP  ${providerId}: ${fetched.skipReason}`);
    else if (fetched.error !== undefined) {
      console.log(`ERROR ${providerId}: ${fetched.error}`);
      process.exitCode = 2;
    }
    return null;
  }
  if (fetched.facts === undefined) return null;

  const capabilityFallback = makeCapabilityFallback(providerId, or);
  const result = assembleCatalog(providerId, includes, fetched.facts, qualityFor, aaFactsFor, capabilityFallback);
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
  // Fetch OpenRouter once and reuse across every provider — capability
  // fallback consults it for fields the native /models doesn't expose
  // (Anthropic/OpenAI return id-only; OR aggregates the data).
  const or = await buildOpenRouterIndex();
  if (or !== null) console.log(`[openrouter] capability fallback index loaded (${or.byKey.size} entries)`);

  let totalMissing = 0;
  for (const probe of PROVIDER_PROBES) {
    if (filterArg !== null && filterArg !== probe.id) continue;
    const result = await generateOne(probe.id, or);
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
    // Write whenever generateOne returned a result (non-null) — even
    // when entries is empty. An empty include.json is an explicit
    // operator decision to ship 0 entries; the committed catalog must
    // match. (Fetch failures bail earlier via skipReason / error and
    // never reach this point.)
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
