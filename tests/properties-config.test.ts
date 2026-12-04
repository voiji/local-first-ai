import { describe, expect, it } from 'bun:test';
import * as fc from 'fast-check';
import * as v from 'valibot';
import { LOCAL_ADAPTER_TO_KEY, resolveConfig } from '../src/config';
import { InvalidProviderConfigError } from '../src/errors';
import { aaFactsFor, benchmarkedBaseModelIds, benchmarkModels, qualityInfoFor } from '../src/registry/quality';
import { type Config, ConfigSchema, type LocalProviderConfig } from '../src/schemas';

/**
 * Mutation-killing properties for src/config.ts, src/schemas.ts and
 * src/registry/quality.ts. Each property states an invariant of the
 * resolver / schema / benchmark lookup, not the implementation text.
 */

const CLOUD = ['anthropic', 'openai'] as const;

const arbitraryLocalInput = (): fc.Arbitrary<boolean | LocalProviderConfig | undefined> =>
  fc.oneof(
    fc.constant(undefined),
    fc.boolean(),
    fc.record({ webllm: fc.boolean(), transformersJs: fc.boolean(), promptApi: fc.boolean() }, { requiredKeys: [] }),
  );

function configWithLocal(local: boolean | LocalProviderConfig | undefined): Config {
  return local === undefined ? { providers: { anthropic: 'sk-test' } } : { providers: { anthropic: 'sk-test', local } };
}

describe('properties: resolveConfig local normalization', () => {
  it('resolved local flags equal the model: undefined/false -> all off, true -> all on, object -> key ?? false', () => {
    fc.assert(
      fc.property(arbitraryLocalInput(), (local) => {
        const resolved = resolveConfig(configWithLocal(local)).providers.local;
        if (local === undefined || local === false) {
          expect(resolved).toEqual({ webllm: false, transformersJs: false, promptApi: false });
        } else if (local === true) {
          expect(resolved).toEqual({ webllm: true, transformersJs: true, promptApi: true });
        } else {
          expect(resolved).toEqual({
            webllm: local.webllm ?? false,
            transformersJs: local.transformersJs ?? false,
            promptApi: local.promptApi ?? false,
          });
        }
      }),
      { numRuns: 100 },
    );
  });

  it('an omitted local key resolves the same as local: false', () => {
    expect(resolveConfig({ providers: { anthropic: 'sk-test' } }).providers.local).toEqual(
      resolveConfig({ providers: { anthropic: 'sk-test', local: false } }).providers.local,
    );
  });

  it('LOCAL_ADAPTER_TO_KEY maps every dashed adapter id to its camelCase key', () => {
    expect(LOCAL_ADAPTER_TO_KEY).toEqual({
      webllm: 'webllm',
      'transformers-js': 'transformersJs',
      'prompt-api': 'promptApi',
    });
  });
});

describe('properties: resolveConfig defaults and optional keys', () => {
  const arbitraryDefaults = fc.record(
    {
      costPreference: fc.constantFrom('quality', 'free'),
      localPreference: fc.constantFrom('latency', 'quality'),
      costCeiling: fc.constantFrom('standard', 'high'),
    },
    { requiredKeys: [] },
  );

  it('each preference equals the supplied value, else its documented default', () => {
    fc.assert(
      fc.property(arbitraryDefaults, (prefs) => {
        const resolved = resolveConfig({ providers: { anthropic: 'sk-test' }, ...prefs });
        expect(resolved.costPreference).toBe(prefs.costPreference ?? 'quality');
        expect(resolved.localPreference).toBe(prefs.localPreference ?? 'latency');
        expect(resolved.costCeiling).toBe(prefs.costCeiling ?? 'standard');
        expect(resolved.privacy).toBe('any');
      }),
      { numRuns: 60 },
    );
  });

  it('the pin and quality keys are absent (not undefined-valued) when not configured', () => {
    const resolved = resolveConfig({ providers: { anthropic: 'sk-test' } });
    expect(Object.hasOwn(resolved, 'pin')).toBe(false);
    expect(Object.hasOwn(resolved, 'quality')).toBe(false);
  });

  it('pin and quality keys are present exactly when configured', () => {
    const base = resolveConfig({ providers: { anthropic: 'sk-test' } });
    const ids = [...base.registry.byId.keys()];
    fc.assert(
      fc.property(fc.constantFrom(...ids), fc.boolean(), fc.boolean(), (id, withPin, withQuality) => {
        const cfg: Config = {
          providers: { anthropic: 'sk-test' },
          ...(withPin && { pin: id }),
          ...(withQuality && { quality: { [id]: 0.5 } }),
        };
        const resolved = resolveConfig(cfg);
        expect(Object.hasOwn(resolved, 'pin')).toBe(withPin);
        expect(Object.hasOwn(resolved, 'quality')).toBe(withQuality);
        if (withPin) expect(resolved.pin).toBe(id);
        if (withQuality) expect(typeof resolved.quality).toBe('function');
      }),
      { numRuns: 60 },
    );
  });
});

describe('properties: resolveConfig placeholder keys and invalid input', () => {
  const PLACEHOLDERS = [
    'browser-direct',
    'placeholder',
    'your-api-key',
    'YOUR_API_KEY',
    'your-key',
    'YOUR_KEY',
    'YOUR_ANTHROPIC_KEY',
    'YOUR_OPENAI_KEY',
  ];

  it('every placeholder key is rejected for every cloud provider, in string and object form', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...PLACEHOLDERS),
        fc.constantFrom(...CLOUD),
        fc.boolean(),
        (key, name, objectForm) => {
          const value = objectForm ? { apiKey: key } : key;
          expect(() => resolveConfig({ providers: { [name]: value } })).toThrow(InvalidProviderConfigError);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('a non-placeholder key is accepted (placeholder match is exact, not substring)', () => {
    fc.assert(
      fc.property(fc.constantFrom(...PLACEHOLDERS), fc.constantFrom(...CLOUD), (key, name) => {
        expect(() => resolveConfig({ providers: { [name]: `${key}-x` } })).not.toThrow();
      }),
      { numRuns: 40 },
    );
  });

  it('a value that is not an object is refused as an InvalidProviderConfigError', () => {
    fc.assert(
      fc.property(
        fc.oneof(fc.constant(null), fc.constant(undefined), fc.string(), fc.integer(), fc.boolean()),
        (bad) => {
          expect(() => resolveConfig(bad)).toThrow(InvalidProviderConfigError);
        },
      ),
      { numRuns: 50 },
    );
  });
});

describe('properties: ConfigSchema picklists', () => {
  const accepted = (extra: Record<string, unknown>): boolean =>
    v.safeParse(ConfigSchema, { providers: { anthropic: 'sk-test' }, ...extra }).success;

  const PICKLISTS: ReadonlyArray<readonly [string, readonly string[]]> = [
    ['privacy', ['local', 'any']],
    ['costCeiling', ['standard', 'high']],
    ['localPreference', ['latency', 'quality']],
    ['costPreference', ['quality', 'free']],
  ];

  it('each picklist accepts exactly its members and rejects every other string', () => {
    fc.assert(
      fc.property(fc.constantFrom(...PICKLISTS), fc.string(), ([key, members], other) => {
        for (const m of members) expect(accepted({ [key]: m })).toBe(true);
        expect(accepted({ [key]: other })).toBe(members.includes(other));
      }),
      { numRuns: 200 },
    );
  });
});

describe('properties: benchmark lookups agree with data/benchmarks.json', () => {
  const entries = Object.entries(benchmarkModels);

  it('benchmarkedBaseModelIds is every key of the file, in file order', () => {
    expect(benchmarkedBaseModelIds).toEqual(entries.map(([id]) => id));
    expect(benchmarkedBaseModelIds.length).toBeGreaterThan(0);
  });

  it('qualityInfoFor returns the row quality and its source', () => {
    fc.assert(
      fc.property(fc.constantFrom(...entries), ([id, entry]) => {
        const info = qualityInfoFor(id);
        expect(info?.quality).toBe(entry.quality);
        expect(info?.qualitySource).toBe(entry.qualitySource);
      }),
      { numRuns: 300 },
    );
  });

  it('aaFactsFor is null iff the entry has neither AA price nor AA ttft, else carries exactly those facts', () => {
    fc.assert(
      fc.property(fc.constantFrom(...entries), ([id, entry]) => {
        const facts = aaFactsFor(id);
        const price = entry.aaPricePerMTok;
        const ttft = entry.aaTimeToFirstTokenSeconds;
        if (price === undefined && ttft === undefined) {
          expect(facts).toBeNull();
        } else {
          expect(facts).toStrictEqual({
            ...(price !== undefined && { pricePerMTok: price }),
            ...(ttft !== undefined && { timeToFirstTokenSeconds: ttft }),
          });
        }
      }),
      { numRuns: 300 },
    );
  });

  it('ids outside the table yield null from every lookup', () => {
    fc.assert(
      fc.property(
        fc.string().filter((s) => !Object.hasOwn(benchmarkModels, s)),
        (id) => {
          expect(aaFactsFor(id)).toBeNull();
          expect(qualityInfoFor(id)).toBeNull();
        },
      ),
      { numRuns: 100 },
    );
  });
});
