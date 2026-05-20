import { describe, expect, it } from 'bun:test';
import { readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import * as v from 'valibot';
import { assembleCatalog, IncludeListSchema } from '../scripts/catalog-resolve';
import type { RemoteFacts } from '../scripts/provider-probes';
import { CatalogJsonSchema } from '../src/adapters/catalog';
import { aaFactsFor, qualityFor } from '../src/registry/quality';

const REPO_ROOT = resolve(import.meta.dir, '..');
const ADAPTERS_DIR = resolve(REPO_ROOT, 'src/adapters');

// Discover which providers have BOTH an include.json and a catalog.json.
// Mirrors refresh-catalogs.ts's scope so the test moves with the codebase.
async function discoverProviders(): Promise<readonly string[]> {
  const files = await readdir(ADAPTERS_DIR);
  const ids = files
    .filter((f) => f.endsWith('-include.json'))
    .map((f) => f.replace(/-include\.json$/, ''))
    .filter((id) => files.includes(`${id}-catalog.json`));
  return ids.sort();
}

interface CommittedCatalogEntry {
  id: string;
  contextWindow: number;
  tools: boolean;
  vision: boolean;
  costTier: 'free' | 'low' | 'medium' | 'high';
}

async function loadIncludes(providerId: string) {
  const raw = await readFile(resolve(ADAPTERS_DIR, `${providerId}-include.json`), 'utf-8');
  return v.parse(IncludeListSchema, JSON.parse(raw));
}

async function loadCatalog(providerId: string): Promise<readonly CommittedCatalogEntry[]> {
  const raw = await readFile(resolve(ADAPTERS_DIR, `${providerId}-catalog.json`), 'utf-8');
  return v.parse(CatalogJsonSchema, JSON.parse(raw));
}

/**
 * Derive a `RemoteFacts` map from the committed catalog — models a
 * "rich provider" whose /models listing exposes every capability
 * field. Lets us run assembleCatalog without hitting the network.
 */
function deriveFactsFromCatalog(
  providerId: string,
  includes: ReadonlyArray<{ id: string }>,
  catalog: readonly CommittedCatalogEntry[],
): Map<string, RemoteFacts> {
  const facts = new Map<string, RemoteFacts>();
  for (const inc of includes) {
    const committed = catalog.find((c) => c.id === `${providerId}/${inc.id}`);
    if (committed === undefined) continue;
    facts.set(inc.id, {
      contextWindow: committed.contextWindow,
      tools: committed.tools,
      vision: committed.vision,
      costTier: committed.costTier,
    });
  }
  return facts;
}

describe('refresh-catalogs mock-mode (guards include.json strip without live API keys)', () => {
  describe('rich-provider scenario: stripped include + complete /models data → committed catalog', () => {
    it('every adapter with include.json + catalog.json reproduces its committed catalog', async () => {
      const providers = await discoverProviders();
      expect(providers.length).toBeGreaterThan(0);
      for (const providerId of providers) {
        const includes = await loadIncludes(providerId);
        const catalog = await loadCatalog(providerId);
        const facts = deriveFactsFromCatalog(providerId, includes, catalog);
        const result = assembleCatalog(providerId, includes, facts, qualityFor, aaFactsFor);

        // No include id is missing from facts (we built facts to match).
        expect(result.missing).toEqual([]);
        // No entry is skipped — every include has resolvable caps.
        expect(result.skipped).toEqual([]);
        // Each assembled entry's structural fields match the committed catalog.
        // Quality / qualitySource / typicalFirstTokenMs derive from benchmarks.json
        // which may have shifted since the catalog was generated; compare only
        // the deterministic-via-listing-or-derivation fields.
        for (const inc of includes) {
          const committed = catalog.find((c) => c.id === `${providerId}/${inc.id}`);
          const assembled = result.entries.find((e) => e.id === `${providerId}/${inc.id}`);
          expect(assembled).toBeDefined();
          if (assembled === undefined || committed === undefined) continue;
          expect(assembled.contextWindow).toBe(committed.contextWindow);
          expect(assembled.tools).toBe(committed.tools);
          expect(assembled.vision).toBe(committed.vision);
          expect(assembled.costTier).toBe(committed.costTier);
          // frontier derives from costTier === 'high' deterministically
          expect(assembled.frontier).toBe(committed.costTier === 'high');
        }
      }
    });
  });

  describe('sparse-provider scenario: stripped include + empty /models data → entries skipped with reason', () => {
    it("a provider listing that doesn't expose contextWindow drops every entry", async () => {
      const providers = await discoverProviders();
      const providerId = providers[0];
      if (providerId === undefined) throw new Error('no providers discovered');
      const includes = await loadIncludes(providerId);

      // Mock a sparse listing: every include id is present in facts
      // (so not 'missing'), but RemoteFacts carry no fields. With
      // include.json stripped, no fallback exists → assembleCatalog
      // skips every entry.
      const facts = new Map<string, RemoteFacts>();
      for (const inc of includes) facts.set(inc.id, {});

      const result = assembleCatalog(providerId, includes, facts, qualityFor, aaFactsFor);
      expect(result.entries).toEqual([]);
      expect(result.skipped.length).toBe(includes.length);
      // Skip reasons surface the gap clearly — refresh-catalogs prints them
      // so the operator knows which capability extractor needs patching.
      for (const s of result.skipped) {
        expect(s.reason).toContain('listing');
      }
    });
  });
});
