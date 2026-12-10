import { describe, expect, it } from 'bun:test';
import * as fc from 'fast-check';
import { NO_AVAILABILITY } from '../src/availability';
import { resolveConfig } from '../src/config';
import { createRouter } from '../src/index';
import { rankByTier } from '../src/pipeline/ranking';
import { buildRegistry } from '../src/registry';
import type { Config } from '../src/schemas';
import { ALL_LOCAL } from './helpers/local-engines';
import { entryWithQuality as entry } from './helpers/registry-entry';

/**
 * When two providers hold entries of equal rank, the order of the providers in
 * the caller's configuration decides. Three things carry that order: the
 * resolver reads the caller's key order, the registry follows it, and ranking
 * is a stable sort.
 *
 * The scores tie through the public `quality` override: every entry scores the
 * same, so nothing but the order of the providers can order the candidates.
 */

const KEYS = { anthropic: 'sk-ant-test', openai: 'sk-test', google: 'g-test', mistral: 'm-test' } as const;
type CloudKey = keyof typeof KEYS;

/** A configuration whose `providers` object has its keys in exactly this order. */
function configOf(order: readonly CloudKey[], extra: Partial<Config> = {}): Config {
  const providers: Config['providers'] = {};
  for (const name of order) providers[name] = KEYS[name];
  return { providers, costCeiling: 'high', quality: () => 0.5, ...extra };
}

const providerOf = (id: string): string => id.slice(0, id.indexOf('/'));

/** The providers of a candidate list, each named once, in order of first appearance. */
function providerRuns(ids: readonly string[]): readonly string[] {
  const runs: string[] = [];
  for (const id of ids) {
    const provider = providerOf(id);
    if (runs[runs.length - 1] !== provider) runs.push(provider);
  }
  return runs;
}

const arbitraryOrder = (): fc.Arbitrary<readonly CloudKey[]> =>
  fc.shuffledSubarray<CloudKey>(['anthropic', 'openai', 'google', 'mistral'], { minLength: 1 });

describe('buildRegistry follows the order it is given', () => {
  it('lists the entries of the first provider first, both ways round', () => {
    const forward = [...buildRegistry(['anthropic', 'openai']).byId.values()].map((e) => e.provider);
    const reverse = [...buildRegistry(['openai', 'anthropic']).byId.values()].map((e) => e.provider);
    expect(providerRuns(forward.map((p) => `${p}/x`))).toEqual(['anthropic', 'openai']);
    expect(providerRuns(reverse.map((p) => `${p}/x`))).toEqual(['openai', 'anthropic']);
    expect([...buildRegistry(['openai', 'anthropic']).byProvider.keys()]).toEqual(['openai', 'anthropic']);
  });

  it('holds the same entries whatever the order', () => {
    const ids = (order: readonly string[]): readonly string[] => [...buildRegistry(order).byId.keys()].sort();
    expect(ids(['openai', 'anthropic'])).toEqual(ids(['anthropic', 'openai']));
  });

  it('counts a provider named twice once, at its first place', () => {
    const twice = buildRegistry(['openai', 'anthropic', 'openai']);
    const once = buildRegistry(['openai', 'anthropic']);
    expect([...twice.byId.keys()]).toEqual([...once.byId.keys()]);
    expect(twice.byProvider.get('openai')?.length).toBe(once.byProvider.get('openai')?.length);
  });

  it('skips a name that is no adapter', () => {
    expect(buildRegistry(['not-a-provider']).byId.size).toBe(0);
    expect([...buildRegistry(['not-a-provider', 'openai']).byProvider.keys()]).toEqual(['openai']);
  });
});

describe('resolveConfig keeps the order of the providers as the caller wrote them', () => {
  it('the registry lists the providers in the written order, for any order', () => {
    fc.assert(
      fc.property(arbitraryOrder(), (order) => {
        const resolved = resolveConfig(configOf(order));
        expect([...resolved.registry.byProvider.keys()]).toEqual([...order]);
        expect(Object.keys(resolved.providers).filter((k) => k !== 'local')).toEqual([...order]);
      }),
    );
  });

  it('the local engines come after the cloud providers, wherever the caller wrote `local`', () => {
    const first = resolveConfig({ providers: { local: ALL_LOCAL, openai: 'sk-test', anthropic: 'sk-ant-test' } });
    const last = resolveConfig({ providers: { openai: 'sk-test', anthropic: 'sk-ant-test', local: ALL_LOCAL } });
    const expected: readonly string[] = ['openai', 'anthropic', 'webllm', 'transformers-js', 'prompt-api'];
    expect([...first.registry.byProvider.keys()].map(String)).toEqual([...expected]);
    expect([...last.registry.byProvider.keys()].map(String)).toEqual([...expected]);
  });
});

describe('ranking is stable: entries of equal rank keep their order', () => {
  it('cloud entries with one score stay in input order, both ways round', () => {
    const a = entry('anthropic/a', 0.7);
    const b = entry('openai/b', 0.7, { provider: 'openai' });
    const c = entry('google/c', 0.7, { provider: 'google' });
    expect(rankByTier([a, b, c], NO_AVAILABILITY).map((e) => e.id)).toEqual([a.id, b.id, c.id]);
    expect(rankByTier([c, b, a], NO_AVAILABILITY).map((e) => e.id)).toEqual([c.id, b.id, a.id]);
  });

  it('a higher score still wins over an earlier place', () => {
    const early = entry('anthropic/a', 0.5);
    const late = entry('openai/b', 0.7, { provider: 'openai' });
    expect(rankByTier([early, late], NO_AVAILABILITY).map((e) => e.id)).toEqual([late.id, early.id]);
  });

  it('with costPreference free, the free band keeps input order inside itself', () => {
    const paid = entry('anthropic/a', 0.7, { costTier: 'medium' });
    const free1 = entry('groq/b', 0.7, { provider: 'groq', costTier: 'free' });
    const free2 = entry('cerebras/c', 0.7, { provider: 'cerebras', costTier: 'free' });
    const ranked = rankByTier([paid, free1, free2], NO_AVAILABILITY, undefined, undefined, undefined, 'free');
    expect(ranked.map((e) => e.id)).toEqual([free1.id, free2.id, paid.id]);
    const reversed = rankByTier([free2, paid, free1], NO_AVAILABILITY, undefined, undefined, undefined, 'free');
    expect(reversed.map((e) => e.id)).toEqual([free2.id, free1.id, paid.id]);
  });
});

describe('two providers on one step rank in the order of the configuration', () => {
  const candidateIds = (config: Config): readonly string[] =>
    createRouter(config)
      .control.candidates.get()
      .map((c) => c.id);

  it('anthropic then openai: every anthropic candidate is ahead of every openai one', () => {
    const ids = candidateIds(configOf(['anthropic', 'openai']));
    expect(providerRuns(ids)).toEqual(['anthropic', 'openai']);
    expect(ids.length).toBe(8);
  });

  it('the reverse configuration gives the reverse order', () => {
    const ids = candidateIds(configOf(['openai', 'anthropic']));
    expect(providerRuns(ids)).toEqual(['openai', 'anthropic']);
    expect(ids.length).toBe(8);
  });

  it('holds for any order of four providers', () => {
    fc.assert(
      fc.property(arbitraryOrder(), (order) => {
        expect(providerRuns(candidateIds(configOf(order)))).toEqual([...order]);
      }),
      { numRuns: 30 },
    );
  });

  it('the scores do tie in these cases: every candidate has the one score', () => {
    const scores = createRouter(configOf(['openai', 'anthropic']))
      .control.candidates.get()
      .map((c) => c.score);
    expect(new Set(scores)).toEqual(new Set([0.5]));
  });

  it('without a tie the score decides, not the order of the providers', () => {
    // The best step of every provider holds one number, so the catalogs alone
    // tie. One override breaks the tie.
    const top = 'openai/gpt-6.2-astra';
    const best = (order: readonly CloudKey[]): string | undefined =>
      createRouter({
        providers: configOf(order).providers,
        costCeiling: 'high',
        quality: { [top]: 0.95 },
      }).control.candidates.get()[0]?.id;
    expect(best(['openai', 'anthropic'])).toBe(top);
    expect(best(['anthropic', 'openai'])).toBe(top);
  });

  it('a child router keeps the order of its root', () => {
    for (const order of [['openai', 'anthropic'] as const, ['anthropic', 'openai'] as const]) {
      const root = createRouter(configOf(order));
      const child = root.control.with({ costCeiling: 'standard' });
      const grandchild = child.control.with({ costPreference: 'free' });
      expect(providerRuns(child.control.candidates.get().map((c) => c.id))).toEqual([...order]);
      const free = grandchild.control.candidates.get().map((c) => c.id);
      expect(providerRuns(free)).toEqual([...order]);
    }
  });

  it('the current model belongs to the first provider of the configuration', () => {
    const served: string[] = [];
    for (const order of [['openai', 'anthropic'] as const, ['anthropic', 'openai'] as const]) {
      const { control } = createRouter(configOf(order));
      served.push(control.current.get().provider);
    }
    expect(served).toEqual(['openai', 'anthropic']);
  });
});
