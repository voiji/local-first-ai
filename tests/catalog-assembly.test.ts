import { describe, expect, it } from 'bun:test';
import * as v from 'valibot';
import { assembleCatalog, IncludeListSchema } from '../scripts/catalog-resolve';
import { extractGitHub, extractOpenRouter } from '../scripts/provider-probes';
import githubInclude from '../src/adapters/github-include.json';
import openrouterInclude from '../src/adapters/openrouter-include.json';
import githubFixture from './fixtures/github-models.json';
import openrouterFixture from './fixtures/openrouter-models.json';

/**
 * End-to-end test of the generator pipeline against committed
 * fixtures: extract → assemble → verify against expected output.
 *
 * Pure-function-only — no I/O, no HTTP. Fixtures are committed
 * snapshots of real provider responses (trimmed to the entries in
 * include.json). If a probe schema or assembly merge logic
 * regresses, this test breaks loudly without needing API keys.
 *
 * Quality lookup is mocked with a small table to keep the test
 * deterministic (no dependency on benchmarks.json content).
 */

const mockQualityLookup = (table: Record<string, number>) => (id: string) => table[id] ?? null;

describe('assembleCatalog end-to-end via openrouter fixture + include', () => {
  const includes = v.parse(IncludeListSchema, openrouterInclude);
  const facts = extractOpenRouter(openrouterFixture);
  const lookup = mockQualityLookup({
    'meta-llama/Llama-3.3-70B-Instruct': 0.81,
  });
  const result = assembleCatalog('openrouter', includes, facts, lookup);

  it('produces one catalog entry per include id with no missing/skipped', () => {
    expect(result.missing).toEqual([]);
    expect(result.skipped).toEqual([]);
    expect(result.entries.length).toBe(includes.length);
  });

  it('catalog id is prefixed with providerId', () => {
    expect(result.entries[0]?.id).toBe('openrouter/deepseek/deepseek-v4-flash:free');
    expect(result.entries[1]?.id).toBe('openrouter/nvidia/nemotron-3-super-120b-a12b:free');
    expect(result.entries[2]?.id).toBe('openrouter/meta-llama/llama-3.3-70b-instruct:free');
  });

  it('derives contextWindow / tools / vision / costTier from provider listing', () => {
    const deepseek = result.entries.find((e) => e.id.endsWith('deepseek-v4-flash:free'));
    expect(deepseek?.contextWindow).toBe(256_000);
    expect(deepseek?.tools).toBe(true);
    expect(deepseek?.vision).toBe(false);
    expect(deepseek?.costTier).toBe('free');
  });

  it('resolves quality via baseModelId when benchmarks cover it', () => {
    // Llama-3.3-70B has baseModelId in include.json and the lookup
    // returns 0.81 for it. Benchmark wins over include.quality literal (0.76).
    const llama = result.entries.find((e) => e.id.endsWith('llama-3.3-70b-instruct:free'));
    expect(llama?.quality).toBe(0.81);
  });

  it("falls through to qualitySource: 'unknown' when no benchmark resolves and no literal is set", () => {
    // DeepSeek V4 has no baseModelId match in the mock lookup, and the
    // include.json no longer carries a literal quality fallback after
    // the Phase G editorial sweep. The entry lands as 'unknown'.
    const deepseek = result.entries.find((e) => e.id.endsWith('deepseek-v4-flash:free'));
    expect(deepseek?.quality).toBe(0);
    expect(deepseek?.qualitySource).toBe('unknown');
  });

  it('uses include.typicalFirstTokenMs when supplied', () => {
    const llama = result.entries.find((e) => e.id.endsWith('llama-3.3-70b-instruct:free'));
    expect(llama?.typicalFirstTokenMs).toBe(1000);
  });

  it('frontier defaults to false when include omits the field', () => {
    for (const e of result.entries) expect(e.frontier).toBe(false);
  });
});

describe('assembleCatalog end-to-end via github fixture + include', () => {
  const includes = v.parse(IncludeListSchema, githubInclude);
  const facts = extractGitHub(githubFixture);
  const lookup = mockQualityLookup({
    'meta-llama/Llama-3.3-70B-Instruct': 0.81,
    'microsoft/phi-4': 0.74,
  });
  const result = assembleCatalog('github', includes, facts, lookup);

  it('correctly extracts the silent-bug fix: Llama on GitHub has tools=false', () => {
    // GitHub Models capabilities[] for Llama-3.3-70B does NOT include
    // 'tool-calling'. Generator surfaces this via extractGitHub which
    // assembleCatalog merges. The previously hand-coded tools=true
    // silently wrong-routed tool requests; this end-to-end test
    // guards against any regression that re-introduces that bug.
    const llama = result.entries.find((e) => e.id.endsWith('llama-3.3-70b-instruct'));
    expect(llama?.tools).toBe(false);
  });

  it('phi-4 has empty capabilities[] → tools=false', () => {
    const phi = result.entries.find((e) => e.id.endsWith('phi-4'));
    expect(phi?.tools).toBe(false);
  });

  it('gpt-4o-mini has tool-calling + image input → tools+vision both true', () => {
    const gpt = result.entries.find((e) => e.id.endsWith('gpt-4o-mini'));
    expect(gpt?.tools).toBe(true);
    expect(gpt?.vision).toBe(true);
  });

  it('all GitHub catalog entries are costTier free (standard tier)', () => {
    for (const e of result.entries) expect(e.costTier).toBe('free');
  });

  it('quality resolves via lookup for entries with baseModelId', () => {
    const llama = result.entries.find((e) => e.id.endsWith('llama-3.3-70b-instruct'));
    expect(llama?.quality).toBe(0.81);
    const phi = result.entries.find((e) => e.id.endsWith('phi-4'));
    expect(phi?.quality).toBe(0.74);
  });
});

describe('assembleCatalog edge cases', () => {
  const lookup = () => null;

  it('reports missing[] when include has ids not in provider facts', () => {
    const includes = v.parse(IncludeListSchema, [
      { id: 'no-such-model', quality: 0.5, contextWindow: 1000, tools: false, costTier: 'free' },
    ]);
    const result = assembleCatalog('test', includes, new Map(), lookup);
    expect(result.entries).toEqual([]);
    expect(result.missing).toEqual(['no-such-model']);
    expect(result.skipped).toEqual([]);
  });

  it('reports skipped[] with reason when required fact has no source', () => {
    // facts has the id but no contextWindow; include also has no contextWindow.
    const includes = v.parse(IncludeListSchema, [{ id: 'partial', quality: 0.5, tools: false, costTier: 'free' }]);
    const facts = new Map([['partial', {}]]);
    const result = assembleCatalog('test', includes, facts, lookup);
    expect(result.entries).toEqual([]);
    expect(result.missing).toEqual([]);
    expect(result.skipped).toEqual([
      { id: 'partial', reason: 'no contextWindow (listing + include + openrouter all unset)' },
    ]);
  });
});
