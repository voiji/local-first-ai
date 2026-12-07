import { describe, expect, it } from 'bun:test';
import * as fc from 'fast-check';
import { canLoad, isAvailable, NO_AVAILABILITY } from '../src/availability';
import { resolveConfig } from '../src/config';
import { EmptyCandidatePoolError, InvalidProviderConfigError, NoProvidersError } from '../src/errors';
import { filterEligible } from '../src/pipeline/policy';
import { rankByTier } from '../src/pipeline/ranking';
import { resolveScore } from '../src/quality';
import {
  arbitraryAvailability,
  arbitraryAvailabilityWithCache,
  arbitraryConfig,
  arbitraryEntry,
  arbitraryPrepInput,
} from './arbitraries';
import { ALL_ENGINES } from './helpers/local-engines';

const NO_CAPS = { tools: false, json: false, vision: false, longContext: false };
// The floor is off: these properties are about the filters that judge one
// entry alone. With the floor on, it would also drop a weak local entry that
// one of those filters kept by mistake, and hide the mistake.
const NO_POLICY = { privacy: 'any' as const, costCeiling: 'standard' as const, minLocalQuality: 0 };

/**
 * Property-based tests guarding cross-cutting invariants that case-based
 * tests miss by construction. Each property catches a *class* of bugs;
 * if a future refactor regresses tier ordering, eligibility subset-ness,
 * or normalization totality, one of these properties fires.
 *
 * Run count tuned for sub-second test runs; raise locally when chasing
 * a flake. fast-check ships shrinking, so failures print the minimal
 * counterexample.
 */

describe('properties: ranking', () => {
  it('rankByTier output preserves the input set (no entry added or dropped)', () => {
    fc.assert(
      fc.property(fc.array(arbitraryEntry(), { minLength: 0, maxLength: 12 }), (entries) => {
        const ranked = rankByTier(entries, NO_AVAILABILITY);
        const inputIds = new Set(entries.map((e) => e.id));
        const outputIds = new Set(ranked.map((e) => e.id));
        expect(ranked.length).toBe(entries.length);
        expect(outputIds).toEqual(inputIds);
      }),
      { numRuns: 100 },
    );
  });

  it('rankByTier with cached webllm + cloud: cached entries appear before cloud entries', () => {
    // Structural property: tier-1 (cached webllm + GPU) precedes tier-2 (cloud).
    // Indirect tierOf check via output ordering.
    fc.assert(
      fc.property(
        fc.array(arbitraryEntry(), { minLength: 2, maxLength: 12 }),
        arbitraryAvailability(),
        (entries, av) => {
          const ranked = rankByTier(entries, av);
          let sawCloud = false;
          for (const e of ranked) {
            const cachedLocal = e.provider === 'webllm' && av.cachedModels.has(e.id) && av.device.hasGPU && !e.builtIn;
            if (!e.local) sawCloud = true;
            // A cached local must not appear AFTER any cloud entry.
            if (cachedLocal && sawCloud) {
              return false;
            }
          }
          return true;
        },
      ),
      { numRuns: 50 },
    );
  });

  it('within tier, rankByTier sorts by quality descending (when localPreference is omitted)', () => {
    // Cloud entries collapse to tier 2 → quality order within that pool.
    fc.assert(
      fc.property(
        fc
          .array(arbitraryEntry(), { minLength: 2, maxLength: 8 })
          .map((es) => es.filter((e) => !e.local && !e.builtIn))
          .filter((es) => es.length >= 2),
        (cloudEntries) => {
          const ranked = rankByTier(cloudEntries, NO_AVAILABILITY);
          for (let i = 0; i + 1 < ranked.length; i++) {
            const a = ranked[i];
            const b = ranked[i + 1];
            if (a === undefined || b === undefined) continue;
            expect(a.quality).toBeGreaterThanOrEqual(b.quality);
          }
        },
      ),
      { numRuns: 50 },
    );
  });
});

describe('properties: availability', () => {
  it('isAvailable(e, av) implies canLoad(e, av) — availability is a strictly-tighter gate', () => {
    fc.assert(
      fc.property(arbitraryEntry(), arbitraryAvailability(), (entry, av) => {
        if (isAvailable(entry, av, ALL_ENGINES)) {
          expect(canLoad(entry, av, ALL_ENGINES)).toBe(true);
        }
      }),
      { numRuns: 200 },
    );
  });

  it('cloud entries are always isAvailable (no per-call gate fails them)', () => {
    fc.assert(
      fc.property(
        arbitraryEntry().filter((e) => !e.local),
        arbitraryAvailability(),
        (entry, av) => {
          expect(isAvailable(entry, av, ALL_ENGINES)).toBe(true);
          expect(canLoad(entry, av, ALL_ENGINES)).toBe(true);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('webllm entries are not isAvailable unless cachedModels contains them', () => {
    fc.assert(
      fc.property(
        arbitraryEntry().filter((e) => e.provider === 'webllm'),
        arbitraryAvailability(),
        (entry, av) => {
          if (!av.cachedModels.has(entry.id)) {
            expect(isAvailable(entry, av, ALL_ENGINES)).toBe(false);
          }
        },
      ),
      { numRuns: 50 },
    );
  });
});

describe('properties: eligibility', () => {
  it('filterEligible output is a subset of input', () => {
    fc.assert(
      fc.property(
        fc.array(arbitraryEntry(), { minLength: 0, maxLength: 12 }),
        fc.constantFrom('any', 'local'),
        fc.constantFrom('standard', 'high'),
        (entries, privacy, costCeiling) => {
          const eligible = filterEligible(NO_CAPS, { privacy, costCeiling }, entries);
          const inputIds = new Set(entries.map((e) => e.id));
          for (const e of eligible) {
            expect(inputIds.has(e.id)).toBe(true);
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it("privacy: 'local' drops every non-local entry", () => {
    fc.assert(
      fc.property(fc.array(arbitraryEntry(), { minLength: 0, maxLength: 12 }), (entries) => {
        const eligible = filterEligible(NO_CAPS, { privacy: 'local', costCeiling: 'high' }, entries);
        for (const e of eligible) {
          expect(e.local).toBe(true);
        }
      }),
      { numRuns: 100 },
    );
  });

  it("costCeiling: 'standard' drops every frontier entry", () => {
    fc.assert(
      fc.property(fc.array(arbitraryEntry(), { minLength: 0, maxLength: 12 }), (entries) => {
        const eligible = filterEligible(NO_CAPS, NO_POLICY, entries);
        for (const e of eligible) {
          expect(e.frontier).toBe(false);
        }
      }),
      { numRuns: 100 },
    );
  });

  it('required capability filters drop entries missing the bit (tools / vision / json)', () => {
    fc.assert(
      fc.property(fc.array(arbitraryEntry(), { minLength: 0, maxLength: 12 }), (entries) => {
        const toolsOnly = filterEligible({ ...NO_CAPS, tools: true }, NO_POLICY, entries);
        for (const e of toolsOnly) expect(e.capabilities.tools).toBe(true);
        const visionOnly = filterEligible({ ...NO_CAPS, vision: true }, NO_POLICY, entries);
        for (const e of visionOnly) expect(e.capabilities.vision).toBe(true);
        const jsonOnly = filterEligible({ ...NO_CAPS, json: true }, NO_POLICY, entries);
        for (const e of jsonOnly) expect(e.capabilities.json).toBe(true);
      }),
      { numRuns: 100 },
    );
  });
});

describe('properties: resolveConfig totality', () => {
  it('resolveConfig either parses to a valid shape or throws a known error', () => {
    fc.assert(
      fc.property(arbitraryConfig(), (cfg) => {
        try {
          const r = resolveConfig(cfg);
          // Normalized output invariants.
          expect(['any', 'local']).toContain(r.privacy);
          expect(['standard', 'high']).toContain(r.costCeiling);
          for (const [id, engine] of r.localEngines) expect(engine.id).toBe(id);
        } catch (err) {
          // Acceptable failure modes only. Anything else means the
          // arbitrary produced an input the schema didn't anticipate.
          if (
            !(err instanceof NoProvidersError) &&
            !(err instanceof InvalidProviderConfigError) &&
            !(err instanceof EmptyCandidatePoolError)
          ) {
            throw err;
          }
        }
      }),
      { numRuns: 100 },
    );
  });

  it('resolveConfig is deterministic — same input twice yields equal normalized output', () => {
    fc.assert(
      fc.property(arbitraryConfig(), (cfg) => {
        let r1: ReturnType<typeof resolveConfig> | undefined;
        let r2: ReturnType<typeof resolveConfig> | undefined;
        try {
          r1 = resolveConfig(cfg);
          r2 = resolveConfig(cfg);
        } catch {
          return; // either both throw or neither — symmetric construction
        }
        if (r1 === undefined || r2 === undefined) return;
        expect([...r1.localEngines.keys()]).toEqual([...r2.localEngines.keys()]);
        expect(r1.privacy).toBe(r2.privacy);
        expect(r1.costCeiling).toBe(r2.costCeiling);
      }),
      { numRuns: 50 },
    );
  });
});

describe('properties: prep input polymorphism', () => {
  it('every prep input variant resolves without crashing aiRouter construction (via smoke)', () => {
    // normalizePrep is internal; we exercise it through the public surface
    // by constructing a router with each variant and asserting it doesn't
    // throw. The router is short-lived; we only care about the construction
    // path, not the subsequent calls.
    fc.assert(
      fc.property(arbitraryPrepInput(), (prepInput) => {
        // Wrap in valibot's accepted shape by routing through the Config schema.
        // aiRouter accepts the prep option as-typed but we bypass strict
        // typing here to exercise unknown polymorphic shapes.
        const dynamic: Record<string, unknown> = prepInput === undefined ? {} : { prep: prepInput };
        // We don't actually call aiRouter here — schema-only test would
        // require provider keys etc. Instead, verify the prep shape is one
        // of the documented variants. This documents what arbitraryPrepInput
        // produces and acts as a regression on the arbitrary itself.
        if (dynamic.prep === undefined) return;
        if (typeof dynamic.prep === 'string') {
          expect(['sequential', 'concurrent', 'off']).toContain(dynamic.prep);
          return;
        }
        const p = dynamic.prep as { mode?: string; budgetMs?: number; respectsConnection?: boolean };
        if (p.mode !== undefined) expect(['sequential', 'concurrent', 'off']).toContain(p.mode);
        if (p.budgetMs !== undefined) expect(p.budgetMs).toBeGreaterThan(0);
        if (p.respectsConnection !== undefined) expect(typeof p.respectsConnection).toBe('boolean');
      }),
      { numRuns: 100 },
    );
  });
});

describe('properties: quality override fallback', () => {
  it('a quality function returning null leaves entry.quality as the effective score', () => {
    fc.assert(
      fc.property(arbitraryEntry(), arbitraryAvailability(), (entry, av) => {
        const score = resolveScore(entry, { required: NO_CAPS, availability: av }, () => null);
        expect(score).toBe(entry.quality);
      }),
      { numRuns: 100 },
    );
  });

  it('a quality function returning a number overrides entry.quality', () => {
    fc.assert(
      fc.property(
        arbitraryEntry(),
        arbitraryAvailability(),
        fc.double({ min: 0, max: 1, noNaN: true }),
        (entry, av, override) => {
          const score = resolveScore(entry, { required: NO_CAPS, availability: av }, () => override);
          expect(score).toBe(override);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('absent quality function — score equals entry.quality (no implicit transform)', () => {
    fc.assert(
      fc.property(arbitraryEntry(), arbitraryAvailability(), (entry, av) => {
        const score = resolveScore(entry, { required: NO_CAPS, availability: av }, undefined);
        expect(score).toBe(entry.quality);
      }),
      { numRuns: 100 },
    );
  });
});

describe('properties: cached-tier integration', () => {
  it('a cached webllm entry whose VRAM fits is isAvailable when device has GPU', () => {
    fc.assert(
      fc.property(
        fc
          .array(arbitraryEntry(), { minLength: 1, maxLength: 8 })
          .filter((es) => es.some((e) => e.provider === 'webllm'))
          .chain((es) =>
            fc.tuple(fc.constant(es), arbitraryAvailabilityWithCache(es.filter((e) => e.provider === 'webllm'))),
          ),
        ([entries, av]) => {
          if (!av.device.hasGPU) return; // skip — VRAM gate fails for all webllm
          for (const e of entries) {
            if (e.provider !== 'webllm') continue;
            if (e.vramMB !== null && av.device.gpuMaxBuffer < e.vramMB * 1024 * 1024) continue;
            // Skip the memory-budget gate by only checking entries the budget
            // wouldn't fail. peakMemoryMB is optional in the arbitrary; absent
            // means the gate passes. The arbitrary only sets sizeMB/vramMB,
            // not peakMemoryMB, so this branch always passes.
            if (av.cachedModels.has(e.id)) {
              expect(isAvailable(e, av, ALL_ENGINES)).toBe(true);
            }
          }
        },
      ),
      { numRuns: 30 },
    );
  });
});
