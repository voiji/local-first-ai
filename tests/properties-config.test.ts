import { describe, expect, it } from 'bun:test';
import * as fc from 'fast-check';
import * as v from 'valibot';
import type { LocalEngine, LocalEngineId } from '../src/adapters/types';
import { resolveConfig } from '../src/config';
import { InvalidConfigError, InvalidProviderConfigError } from '../src/errors';
import { type Config, ConfigSchema } from '../src/schemas';
import { ALL_LOCAL } from './helpers/local-engines';

/**
 * Mutation-killing properties for src/config.ts and src/schemas.ts. Each
 * property states an invariant of the resolver or the schema, not the
 * implementation text.
 */

const CLOUD = ['anthropic', 'openai'] as const;

/** A list of engines as an application can pass it: any subset, in any order, with repeats. */
const arbitraryLocalInput = (): fc.Arbitrary<readonly LocalEngine[] | undefined> =>
  fc.option(fc.array(fc.constantFrom(...ALL_LOCAL), { maxLength: 5 }), { nil: undefined });

function configWithLocal(local: readonly LocalEngine[] | undefined): Config {
  return local === undefined ? { providers: { anthropic: 'sk-test' } } : { providers: { anthropic: 'sk-test', local } };
}

const FIXED_ORDER: readonly LocalEngineId[] = ['webllm', 'transformers-js', 'prompt-api'];

describe('properties: resolveConfig local normalization', () => {
  it('the resolved engine map holds each passed engine once, under its id, in the fixed order', () => {
    fc.assert(
      fc.property(arbitraryLocalInput(), (local) => {
        const resolved = resolveConfig(configWithLocal(local)).localEngines;
        const passed = new Set(local ?? []);
        expect([...resolved.keys()]).toEqual(FIXED_ORDER.filter((id) => [...passed].some((e) => e.id === id)));
        for (const [id, engine] of resolved) {
          expect(engine.id).toBe(id);
          expect(passed.has(engine)).toBe(true);
        }
      }),
      { numRuns: 100 },
    );
  });

  it('an omitted local key resolves the same as an empty list', () => {
    expect([...resolveConfig({ providers: { anthropic: 'sk-test' } }).localEngines]).toEqual([
      ...resolveConfig({ providers: { anthropic: 'sk-test', local: [] } }).localEngines,
    ]);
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

  it('a value that is not an object is refused as an InvalidConfigError at <root>', () => {
    fc.assert(
      fc.property(
        fc.oneof(fc.constant(null), fc.constant(undefined), fc.string(), fc.integer(), fc.boolean()),
        (bad) => {
          expect(() => resolveConfig(bad)).toThrow(InvalidConfigError);
          expect(() => resolveConfig(bad)).toThrow("invalid config at '<root>'");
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
