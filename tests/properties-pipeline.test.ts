import { describe, expect, it } from 'bun:test';
import type { LanguageModelV4CallOptions } from '@ai-sdk/provider';
import * as fc from 'fast-check';
import type { AvailabilitySnapshot } from '../src/availability';
import { BASELINE_CTX_TOKENS, fitsMemoryBudget, fitsMemoryBudgetAtCtx } from '../src/memory-budget';
import { inferCapabilities, type RequiredCapabilities } from '../src/pipeline/capability';
import { CHARS_PER_TOKEN, LONG_CONTEXT_CHARS, LONG_CONTEXT_TOKENS } from '../src/pipeline/constants';
import { type DropReason, diagnoseEligibility, filterEligible, type PolicyConfig } from '../src/pipeline/policy';
import { rankByTier } from '../src/pipeline/ranking';
import type { RegistryEntry } from '../src/registry';
import { entry } from './helpers/registry-entry';

/**
 * Properties aimed at the mutants that survived the baseline Stryker run
 * over the pipeline files, availability.ts and memory-budget.ts. Boundary
 * inputs are built from the source constants, never left to chance.
 */

const MIB = 1024 * 1024;

describe('properties: constants', () => {
  it('LONG_CONTEXT_CHARS is LONG_CONTEXT_TOKENS * CHARS_PER_TOKEN', () => {
    expect(LONG_CONTEXT_CHARS).toBe(LONG_CONTEXT_TOKENS * CHARS_PER_TOKEN);
    expect(LONG_CONTEXT_CHARS).toBe(32_000);
  });
});

describe('properties: inferCapabilities', () => {
  const textOpts = (system: string): LanguageModelV4CallOptions => ({
    prompt: [{ role: 'system', content: system }],
  });

  it('longContext flips exactly when chars exceed LONG_CONTEXT_CHARS', () => {
    fc.assert(
      fc.property(fc.integer({ min: -3, max: 3 }), (delta) => {
        const caps = inferCapabilities(textOpts('x'.repeat(LONG_CONTEXT_CHARS + delta)));
        expect(caps.longContext).toBe(delta > 0);
      }),
    );
  });

  it('longContext depends on the total only, however the chars split between system, text and inline text file', () => {
    fc.assert(
      fc.property(fc.integer({ min: -3, max: 3 }), fc.nat(), fc.nat(), (delta, a, b) => {
        const total = LONG_CONTEXT_CHARS + delta;
        const inSystem = a % (total + 1);
        const inFile = b % (total - inSystem + 1);
        const opts: LanguageModelV4CallOptions = {
          prompt: [
            { role: 'system', content: 's'.repeat(inSystem) },
            {
              role: 'user',
              content: [
                { type: 'text', text: 'u'.repeat(total - inSystem - inFile) },
                { type: 'file', mediaType: 'text/plain', data: { type: 'text', text: 'f'.repeat(inFile) } },
              ],
            },
          ],
        };
        expect(inferCapabilities(opts).longContext).toBe(delta > 0);
      }),
    );
  });

  it('moving text from a text part into an inline text file part changes no capability', () => {
    fc.assert(
      fc.property(
        fc.string({ maxLength: 40 }),
        // Half the runs sit near the threshold, where a lost character flips the answer.
        fc.oneof(
          fc.integer({ min: 0, max: 50 }),
          fc.integer({ min: LONG_CONTEXT_CHARS - 45, max: LONG_CONTEXT_CHARS + 5 }),
        ),
        fc.nat(),
        fc.constantFrom('text/plain', 'text', 'application/json', 'image/svg+xml'),
        fc.constantFrom('user' as const, 'assistant' as const),
        (seed, pad, cut, mediaType, role) => {
          const text = seed + 'x'.repeat(pad);
          const at = cut % (text.length + 1);
          // The file part is in both prompts, so vision is the same on both sides.
          const prompt = (inText: string, inFile: string): LanguageModelV4CallOptions => ({
            prompt: [
              {
                role,
                content: [
                  { type: 'text', text: inText },
                  { type: 'file', mediaType, data: { type: 'text', text: inFile } },
                ],
              },
            ],
          });
          const before = inferCapabilities(prompt(text, ''));
          expect(before.longContext).toBe(text.length > LONG_CONTEXT_CHARS);
          expect(inferCapabilities(prompt(text.slice(0, at), text.slice(at)))).toEqual(before);
        },
      ),
    );
  });

  it('non-text, non-file parts never set vision', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 20 }), fc.integer({ min: 1, max: 4 }), (text, n) => {
        const opts: LanguageModelV4CallOptions = {
          prompt: [{ role: 'assistant', content: Array.from({ length: n }, () => ({ type: 'reasoning', text })) }],
        };
        expect(inferCapabilities(opts).vision).toBe(false);
      }),
    );
  });

  it('a file part sets vision iff its media type is image or image/*', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('image', 'image/png', 'image/jpeg', 'application/pdf', 'audio/wav', 'text/plain', 'imagery'),
        (mediaType) => {
          const opts: LanguageModelV4CallOptions = {
            prompt: [
              {
                role: 'user',
                content: [{ type: 'file', data: { type: 'data', data: new Uint8Array([1]) }, mediaType }],
              },
            ],
          };
          expect(inferCapabilities(opts).vision).toBe(mediaType === 'image' || mediaType.startsWith('image/'));
        },
      ),
    );
  });
});

describe('properties: policy eligibility', () => {
  const arbCaps: fc.Arbitrary<RequiredCapabilities> = fc.record({
    tools: fc.boolean(),
    json: fc.boolean(),
    vision: fc.boolean(),
    longContext: fc.boolean(),
  });
  const arbConfig: fc.Arbitrary<PolicyConfig> = fc.record({
    privacy: fc.constantFrom('local', 'any'),
    costCeiling: fc.constantFrom('standard', 'high'),
  });
  const arbPolicyEntries: fc.Arbitrary<readonly RegistryEntry[]> = fc
    .array(
      fc.record({
        local: fc.boolean(),
        frontier: fc.boolean(),
        tools: fc.boolean(),
        json: fc.boolean(),
        vision: fc.boolean(),
        contextWindow: fc.constantFrom(
          LONG_CONTEXT_TOKENS - 1,
          LONG_CONTEXT_TOKENS,
          LONG_CONTEXT_TOKENS + 1,
          1024,
          200_000,
        ),
      }),
      { maxLength: 10 },
    )
    .map((specs) =>
      specs.map((s, i) =>
        entry(`anthropic/m${i}`, {
          local: s.local,
          frontier: s.frontier,
          capabilities: {
            tools: s.tools,
            json: s.json,
            vision: s.vision,
            audio: false,
            contextWindow: s.contextWindow,
          },
        }),
      ),
    );

  // Independent model of the precedence list in policy.ts.
  const model = (caps: RequiredCapabilities, config: PolicyConfig, e: RegistryEntry): DropReason | null => {
    if (config.privacy === 'local' && !e.local) return 'privacy';
    if (config.costCeiling === 'standard' && e.frontier) return 'frontier';
    if (caps.tools && !e.capabilities.tools) return 'tools';
    if (caps.json && !e.capabilities.json) return 'json';
    if (caps.vision && !e.capabilities.vision) return 'vision';
    if (caps.longContext && e.capabilities.contextWindow < LONG_CONTEXT_TOKENS) return 'longContext';
    return null;
  };

  // The model above repeats the comparison in policy.ts, so it cannot catch a wrong
  // boundary. These two examples state the boundary in plain numbers instead.
  it('long context keeps a window of exactly 8000 tokens and drops 7999', () => {
    const caps: RequiredCapabilities = { tools: false, json: false, vision: false, longContext: true };
    const config: PolicyConfig = { privacy: 'any', costCeiling: 'high' };
    const window = (contextWindow: number): RegistryEntry =>
      entry(`anthropic/w${contextWindow}`, {
        capabilities: { tools: false, json: false, vision: false, audio: false, contextWindow },
      });
    const exact = window(8000);
    const below = window(7999);
    expect(filterEligible(caps, config, [exact, below])).toEqual([exact]);
    expect([...diagnoseEligibility(caps, config, [exact, below]).values()]).toEqual(['longContext']);
  });

  it('diagnoseEligibility maps exactly the dropped entries to the modelled reason', () => {
    fc.assert(
      fc.property(arbCaps, arbConfig, arbPolicyEntries, (caps, config, entries) => {
        const diagnosis = diagnoseEligibility(caps, config, entries);
        const expected = new Map<string, DropReason>();
        for (const e of entries) {
          const reason = model(caps, config, e);
          if (reason !== null) expected.set(e.id, reason);
        }
        expect(diagnosis).toEqual(expected);
      }),
    );
  });

  it('filterEligible keeps exactly the entries diagnoseEligibility does not report', () => {
    fc.assert(
      fc.property(arbCaps, arbConfig, arbPolicyEntries, (caps, config, entries) => {
        const dropped = diagnoseEligibility(caps, config, entries);
        const kept = filterEligible(caps, config, entries).map((e) => e.id);
        expect(kept).toEqual(entries.filter((e) => !dropped.has(e.id)).map((e) => e.id));
      }),
    );
  });
});

describe('properties: rankByTier cost band', () => {
  const arbCloud = fc
    .array(
      fc.record({
        costTier: fc.constantFrom('free', 'low', 'medium', 'high'),
        quality: fc.constantFrom(0.1, 0.4, 0.4, 0.7, 0.9),
      }),
      { minLength: 2, maxLength: 8 },
    )
    .map((specs) => specs.map((s, i) => entry(`anthropic/m${i}`, s)));
  const av: AvailabilitySnapshot = { device: { hasGPU: true, gpuMaxBuffer: 0 }, cachedModels: new Set() };

  it("costPreference 'free' orders free before paid, then quality desc, stably", () => {
    fc.assert(
      fc.property(arbCloud, (entries) => {
        const ranked = rankByTier(entries, av, undefined, undefined, undefined, 'free');
        const band = (e: RegistryEntry) => (e.costTier === 'free' ? 0 : 1);
        const expected = [...entries].sort((a, b) => band(a) - band(b) || b.quality - a.quality);
        expect(ranked.map((e) => e.id)).toEqual(expected.map((e) => e.id));
      }),
    );
  });

  it("costPreference 'quality' or omitted ignores cost and orders by quality desc", () => {
    fc.assert(
      fc.property(arbCloud, fc.constantFrom('quality' as const, undefined), (entries, pref) => {
        const ranked = rankByTier(entries, av, undefined, undefined, undefined, pref);
        const expected = [...entries].sort((a, b) => b.quality - a.quality);
        expect(ranked.map((e) => e.id)).toEqual(expected.map((e) => e.id));
      }),
    );
  });
});

describe('properties: rankByTier auto localPreference', () => {
  type Kind = 'builtin' | 'webllm' | 'cloud';
  const arbSpec = fc.record({
    kind: fc.constantFrom<Kind>('builtin', 'webllm', 'cloud'),
    quality: fc.constantFrom(-0.5, 0, 0.3, 0.5, 0.7),
    cached: fc.boolean(),
  });
  const build = (specs: readonly { kind: Kind; quality: number; cached: boolean }[]) => {
    const entries = specs.map((s, i) => {
      if (s.kind === 'builtin') {
        return entry(`prompt-api/m${i}`, { provider: 'prompt-api', local: true, builtIn: true, quality: s.quality });
      }
      if (s.kind === 'webllm') {
        return entry(`webllm/m${i}`, { provider: 'webllm', local: true, quality: s.quality });
      }
      return entry(`anthropic/m${i}`, { quality: s.quality });
    });
    const cachedModels = new Set(entries.filter((_, i) => specs[i]?.cached === true).map((e) => e.id));
    return { entries, cachedModels };
  };

  // Independent model of the documented auto rule.
  const modelPreference = (entries: readonly RegistryEntry[], av: AvailabilitySnapshot): 'latency' | 'quality' => {
    const builtIns = entries.filter((e) => e.builtIn && av.promptApi === true);
    if (builtIns.length === 0) return 'latency';
    const best = Math.max(...builtIns.map((e) => e.quality));
    if (best < 0) return 'latency';
    const beats = entries.some((e) => e.local && !e.builtIn && av.cachedModels.has(e.id) && e.quality > best);
    return beats ? 'quality' : 'latency';
  };

  it('omitted localPreference ranks exactly like the modelled explicit preference', () => {
    fc.assert(
      fc.property(
        fc.array(arbSpec, { minLength: 1, maxLength: 8 }),
        fc.constantFrom(true, false, undefined),
        fc.boolean(),
        (specs, promptApi, hasGPU) => {
          const { entries, cachedModels } = build(specs);
          const av: AvailabilitySnapshot =
            promptApi === undefined
              ? { device: { hasGPU, gpuMaxBuffer: 0 }, cachedModels }
              : { device: { hasGPU, gpuMaxBuffer: 0 }, cachedModels, promptApi };
          const auto = rankByTier(entries, av);
          const explicit = rankByTier(entries, av, undefined, undefined, modelPreference(entries, av));
          expect(auto.map((e) => e.id)).toEqual(explicit.map((e) => e.id));
        },
      ),
      { numRuns: 500 },
    );
  });

  it('ties between a built-in and a cached local, amid decoys, still match the modelled preference', () => {
    // Tier flips only show on ties (stable order), so build the tie on purpose
    // and surround it with decoys that a wrong "beats the built-in" test would count.
    const arbDecoy = fc.record({
      kind: fc.constantFrom<Kind>('builtin', 'webllm', 'cloud'),
      quality: fc.constantFrom(0.3, 0.5, 0.7),
      cached: fc.boolean(),
    });
    fc.assert(
      fc.property(
        fc.constantFrom(0, 0.5),
        fc.boolean(),
        fc.array(arbDecoy, { maxLength: 4 }),
        fc.array(arbDecoy, { maxLength: 4 }),
        (tie, localFirst, before, after) => {
          const pair = [
            { kind: 'webllm' as const, quality: tie, cached: true },
            { kind: 'builtin' as const, quality: tie, cached: false },
          ];
          const specs = [...before, ...(localFirst ? pair : [...pair].reverse()), ...after];
          const { entries, cachedModels } = build(specs);
          const av: AvailabilitySnapshot = { device: { hasGPU: true, gpuMaxBuffer: 0 }, cachedModels, promptApi: true };
          const auto = rankByTier(entries, av);
          const explicit = rankByTier(entries, av, undefined, undefined, modelPreference(entries, av));
          expect(auto.map((e) => e.id)).toEqual(explicit.map((e) => e.id));
        },
      ),
      { numRuns: 1000 },
    );
  });

  it('a built-in with negative quality keeps latency tiering over a cached local', () => {
    const builtin = entry('prompt-api/b', { provider: 'prompt-api', local: true, builtIn: true, quality: -0.5 });
    const local = entry('webllm/l', { provider: 'webllm', local: true, quality: 0.2 });
    const av: AvailabilitySnapshot = {
      device: { hasGPU: true, gpuMaxBuffer: 0 },
      cachedModels: new Set([local.id]),
      promptApi: true,
    };
    expect(rankByTier([local, builtin], av).map((e) => e.id)).toEqual([builtin.id, local.id]);
  });

  it('a cached local only equal in quality to the built-in does not flip to quality tiering', () => {
    const builtin = entry('prompt-api/b', { provider: 'prompt-api', local: true, builtIn: true, quality: 0.5 });
    const local = entry('webllm/l', { provider: 'webllm', local: true, quality: 0.5 });
    const av: AvailabilitySnapshot = {
      device: { hasGPU: true, gpuMaxBuffer: 0 },
      cachedModels: new Set([local.id]),
      promptApi: true,
    };
    expect(rankByTier([local, builtin], av).map((e) => e.id)).toEqual([builtin.id, local.id]);
  });
});

describe('properties: memory budget', () => {
  const memEntry = (peakMemoryMB: number, kvBytesPerCtxToken?: number): RegistryEntry => {
    const base = entry('webllm/m', { provider: 'webllm', local: true, peakMemoryMB });
    if (kvBytesPerCtxToken !== undefined) base.kvBytesPerCtxToken = kvBytesPerCtxToken;
    return base;
  };

  it('with tabBudgetMB, fits iff adjusted peak <= budget, exactly at the boundary (ctx above baseline)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 4000 }),
        fc.integer({ min: 1, max: 50 }),
        fc.integer({ min: 1, max: 4000 }),
        (peak, kvMiBPerToken, extraTokens) => {
          const ctx = BASELINE_CTX_TOKENS + extraTokens;
          const adjusted = peak + kvMiBPerToken * extraTokens;
          const e = memEntry(peak, kvMiBPerToken * MIB);
          const at = { device: { hasGPU: false, gpuMaxBuffer: 0, tabBudgetMB: adjusted } };
          const below = { device: { hasGPU: false, gpuMaxBuffer: 0, tabBudgetMB: adjusted - 1 } };
          expect(fitsMemoryBudgetAtCtx(e, at, ctx)).toBe(true);
          expect(fitsMemoryBudgetAtCtx(e, below, ctx)).toBe(false);
        },
      ),
    );
  });

  it('at or below baseline ctx the KV delta is never applied', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 4000 }),
        fc.integer({ min: 1, max: 50 }),
        fc.integer({ min: 0, max: BASELINE_CTX_TOKENS }),
        (peak, kvMiBPerToken, ctx) => {
          const e = memEntry(peak, kvMiBPerToken * MIB);
          const at = { device: { hasGPU: false, gpuMaxBuffer: 0, tabBudgetMB: peak } };
          const below = { device: { hasGPU: false, gpuMaxBuffer: 0, tabBudgetMB: peak - 1 } };
          expect(fitsMemoryBudgetAtCtx(e, at, ctx)).toBe(true);
          expect(fitsMemoryBudgetAtCtx(e, below, ctx)).toBe(false);
          expect(fitsMemoryBudget(e, below)).toBe(false);
        },
      ),
    );
  });

  it('without kvBytesPerCtxToken, ctx up to 2x baseline uses the baseline peak', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 4000 }),
        fc.integer({ min: BASELINE_CTX_TOKENS + 1, max: BASELINE_CTX_TOKENS * 2 }),
        (peak, ctx) => {
          const e = memEntry(peak);
          const at = { device: { hasGPU: false, gpuMaxBuffer: 0, tabBudgetMB: peak } };
          expect(fitsMemoryBudgetAtCtx(e, at, ctx)).toBe(true);
        },
      ),
    );
  });

  it('without tabBudgetMB the budget is memoryGB * 512 MB, inclusive; absent memoryGB means 4 GB', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 64 }), (gb) => {
        const budget = gb * 512;
        const device = { hasGPU: false, gpuMaxBuffer: 0, memoryGB: gb };
        expect(fitsMemoryBudget(memEntry(budget), { device })).toBe(true);
        expect(fitsMemoryBudget(memEntry(budget + 1), { device })).toBe(false);
      }),
    );
    const bare = { device: { hasGPU: false, gpuMaxBuffer: 0 } };
    expect(fitsMemoryBudget(memEntry(2048), bare)).toBe(true);
    expect(fitsMemoryBudget(memEntry(2049), bare)).toBe(false);
  });
});
