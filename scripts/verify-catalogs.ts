#!/usr/bin/env bun
/**
 * Verify each cloud adapter's catalog against the provider's own
 * `/models` listing endpoint. Drift detector — fails if the catalog
 * disagrees with current upstream state. The catalogs are kept by
 * hand: a person reads the mismatches and edits the catalog file.
 *
 * Quality is NOT checked here — providers don't publish leaderboard
 * rankings via their listing endpoint. `qualitySource` and `qualityRef`
 * of each row say where its quality number comes from.
 *
 * Usage:
 *   bun run verify-catalogs
 *   bun run verify-catalogs -- --provider openrouter
 *
 * Exit codes:
 *   0  every fact verified or unverifiable
 *   1  one or more mismatches found
 *   2  network or schema error
 */
import { CLOUD_ADAPTERS } from '../src/adapters';
import type { RegistryEntry } from '../src/registry';
import { fetchProbeFacts, PROVIDER_PROBES, type ProviderProbe, type RemoteFacts } from './provider-probes';

type DiffField = 'missing' | 'contextWindow' | 'tools' | 'vision';
interface Diff {
  entry: string;
  field: DiffField;
  expected?: unknown;
  actual?: unknown;
}

function suffix(fullId: string): string {
  const slash = fullId.indexOf('/');
  return slash === -1 ? fullId : fullId.slice(slash + 1);
}

function diffEntry(entry: RegistryEntry, remote: RemoteFacts): readonly Diff[] {
  const out: Diff[] = [];
  if (remote.contextWindow !== undefined && remote.contextWindow !== entry.capabilities.contextWindow) {
    out.push({
      entry: entry.id,
      field: 'contextWindow',
      expected: entry.capabilities.contextWindow,
      actual: remote.contextWindow,
    });
  }
  if (remote.tools !== undefined && remote.tools !== entry.capabilities.tools) {
    out.push({ entry: entry.id, field: 'tools', expected: entry.capabilities.tools, actual: remote.tools });
  }
  if (remote.vision !== undefined && remote.vision !== entry.capabilities.vision) {
    out.push({ entry: entry.id, field: 'vision', expected: entry.capabilities.vision, actual: remote.vision });
  }
  return out;
}

async function verifyOne(probe: ProviderProbe, catalog: readonly RegistryEntry[]): Promise<readonly Diff[]> {
  const r = await fetchProbeFacts(probe);
  if (!r.ok) {
    if (r.skipReason !== undefined) {
      console.log(`SKIP  ${probe.id}: ${r.skipReason}`);
    } else if (r.error !== undefined) {
      console.log(`ERROR ${probe.id}: ${r.error}`);
      process.exitCode = 2;
    }
    return [];
  }
  if (r.facts === undefined) return [];
  const diffs: Diff[] = [];
  for (const entry of catalog) {
    const remoteFacts = r.facts.get(suffix(entry.id));
    if (remoteFacts === undefined) {
      diffs.push({ entry: entry.id, field: 'missing' });
      continue;
    }
    diffs.push(...diffEntry(entry, remoteFacts));
  }
  if (diffs.length === 0) {
    console.log(`OK    ${probe.id}: ${catalog.length} entries verified`);
  } else {
    console.log(`DIFF  ${probe.id}: ${diffs.length} mismatch${diffs.length === 1 ? '' : 'es'}`);
    for (const d of diffs) {
      if (d.field === 'missing') {
        console.log(`        ${d.entry}: NOT FOUND at provider (renamed or deprecated?)`);
      } else {
        console.log(`        ${d.entry}: ${d.field} catalog=${String(d.expected)} remote=${String(d.actual)}`);
      }
    }
  }
  return diffs;
}

const filterArg = (() => {
  const i = process.argv.indexOf('--provider');
  return i === -1 ? null : process.argv[i + 1];
})();

async function main(): Promise<void> {
  let total = 0;
  for (const probe of PROVIDER_PROBES) {
    if (filterArg !== null && filterArg !== probe.id) continue;
    const adapter = CLOUD_ADAPTERS.find((a) => a.id === probe.id);
    if (adapter === undefined || adapter.kind !== 'cloud') {
      console.log(`SKIP  ${probe.id}: adapter not registered or not a cloud adapter`);
      continue;
    }
    const diffs = await verifyOne(probe, adapter.catalog);
    total += diffs.length;
  }
  if (total === 0 && process.exitCode !== 2) {
    console.log('\nAll catalogs match upstream (or verification deferred to env-keyed providers).');
  } else if (total > 0) {
    console.log(
      `\n${total} mismatch${total === 1 ? '' : 'es'} across catalogs — edit the catalog files by hand to match.`,
    );
    process.exitCode = 1;
  }
}

await main();
