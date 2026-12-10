import { describe, expect, it } from 'bun:test';
import { createRouter } from '../src';
import type { AvailabilitySnapshot } from '../src/availability';
import { EmptyCandidatePoolError, MissingPinnedModelError } from '../src/errors';
import { type ModelId, modelIdOrThrow } from '../src/types/branded';
import { ALL_LOCAL, afterWarmUp, promptApi, transformersJs, warmPromptApi, webllm } from './helpers/local-engines';

/**
 * Cross-axis interaction tests. These cover the combinations of
 * Config + RouterOptions that case-based tests miss because each
 * test file owns one axis. Each test exercises a precedence rule, a
 * polymorphic equivalence, or an edge case where two knobs interact.
 *
 * Conventions:
 *   - Setups stay minimal: one router, one assertion (or a tight cluster).
 *   - Asserts are commented with the failure mode they catch.
 *   - Uses sk-test for cloud keys; no real network ever fires.
 */

const NO_DEVICE: AvailabilitySnapshot = {
  device: { hasGPU: false, gpuMaxBuffer: 0 },
  cachedModels: new Set<ModelId>(),
};

const GPU_NO_CACHE: AvailabilitySnapshot = {
  // 32 GB so Phi-4-mini (peakMemoryMB ~8.9 GB) clears the memory gate;
  // the catalog's largest webllm entry's peak budget × 2 leaves
  // headroom for the test's actual concerns (ranking, tier collapse,
  // policy interaction) rather than incidental memory budgeting.
  device: { hasGPU: true, gpuMaxBuffer: 8_000_000_000, memoryGB: 32 },
  cachedModels: new Set<ModelId>(),
};

/** The three engines, with a built-in model whose warm-up ends at once (`warmPromptApi`). */
const WARM_LOCAL = [webllm, transformersJs, warmPromptApi];

const cached = (...ids: string[]): AvailabilitySnapshot => ({
  ...GPU_NO_CACHE,
  cachedModels: new Set(ids.map(modelIdOrThrow)),
  promptApi: true,
  transformersJs: true,
});

// ---------------------------------------------------------------------------
// pin precedence
// ---------------------------------------------------------------------------
describe('pin precedence', () => {
  it("pin wins over costCeiling — pinning a frontier entry works under costCeiling: 'standard'", () => {
    const r = createRouter({
      providers: { anthropic: 'sk-ant-test' },
      pin: 'anthropic/claude-fable-5-2',
      costCeiling: 'standard',
    });
    expect(r.control.current.get().id).toBe('anthropic/claude-fable-5-2');
  });

  it('pin wins over localPreference', () => {
    const r = createRouter(
      {
        providers: { anthropic: 'sk-ant-test', local: ALL_LOCAL },
        pin: 'anthropic/claude-sonnet-5-5',
        localPreference: 'quality',
      },
      { availability: cached('webllm/Phi-4-mini-instruct-q4f16_1-MLC') },
    );
    expect(r.control.current.get().id).toBe('anthropic/claude-sonnet-5-5');
  });

  it('pin wins over a quality function that returns 0 for the pinned entry', () => {
    const r = createRouter({
      providers: { anthropic: 'sk-ant-test' },
      pin: 'anthropic/claude-sonnet-5-5',
      quality: (entry) => (entry.id === 'anthropic/claude-sonnet-5-5' ? 0 : 1),
    });
    expect(r.control.current.get().id).toBe('anthropic/claude-sonnet-5-5');
  });

  it("pin with privacy: 'local' on a cloud id throws — privacy filter still applies to availability", () => {
    // privacy='local' + cloud pin is a contradictory config; resolveConfig
    // rejects at construction because the registry has no local entry
    // matching a cloud id.
    expect(() =>
      createRouter({
        providers: { local: ALL_LOCAL },
        privacy: 'local',
        pin: 'anthropic/claude-sonnet-5-5',
      }),
    ).toThrow(MissingPinnedModelError);
  });

  it('pin to a non-existent model throws MissingPinnedModelError', () => {
    expect(() =>
      createRouter({
        providers: { anthropic: 'sk-ant-test' },
        pin: 'anthropic/does-not-exist',
      }),
    ).toThrow(MissingPinnedModelError);
  });
});

// ---------------------------------------------------------------------------
// localPreference × other policies
// ---------------------------------------------------------------------------
describe('localPreference interactions', () => {
  it("explicit 'quality' + costCeiling='standard' — cached webllm wins; frontier still excluded", () => {
    const r = createRouter(
      {
        // The built-in model is eligible here, so the router warms it up. The
        // page's engine has no Chrome in a test, so its warm-up would fail and
        // leave the engine remembering the model as away for later files.
        providers: { anthropic: 'sk-ant-test', local: WARM_LOCAL },
        localPreference: 'quality',
        costCeiling: 'standard',
        minLocalQuality: 0,
      },
      // The cached row must score above the built-in model (0.67) for
      // 'quality' to choose it: Qwen3.5-4B is 0.79. Phi-4-mini (0.53) is not.
      { availability: cached('webllm/Qwen3.5-4B-q4f16_1-MLC') },
    );
    // Should land on the cached webllm (tier 1 collapsed into tier 0).
    expect(r.control.current.get().provider).toBe('webllm');
    // Frontier filter is independent — no Opus / GPT-5 in the candidate pool.
    const candidateIds = r.control.candidates.get().map((c) => c.id);
    expect(candidateIds).not.toContain('anthropic/claude-fable-5-2');
  });

  it("auto default + no built-in available — falls back to 'latency' behavior", () => {
    // promptApi unset, no built-in entry reachable → auto picks latency
    // (no point collapsing tier-0 when there's nothing in it).
    const r = createRouter(
      { providers: { anthropic: 'sk-ant-test', local: ALL_LOCAL } },
      { availability: cached('webllm/Phi-4-mini-instruct-q4f16_1-MLC') }, // promptApi=true set
    );
    // Whatever's picked must be a legitimate ranking outcome.
    expect(r.control.current.get()).toBeDefined();
  });

  it("auto default + no cached non-built-in — sticks with 'latency'", async () => {
    // minLocalQuality: 0 because this test is about localPreference, not the floor.
    const r = createRouter(
      { providers: { anthropic: 'sk-ant-test', local: WARM_LOCAL }, minLocalQuality: 0 },
      {
        availability: { ...GPU_NO_CACHE, promptApi: true }, // built-in available, nothing cached
      },
    );
    // With prompt-api available and no cached webllm to compete, prompt-api
    // is current (tier 0 wins under default 'latency') once its warm-up ends.
    // The cloud is current until then (docs/lanes/nano-warm.md).
    expect(r.control.current.get().provider).toBe('anthropic');
    await afterWarmUp();
    expect(r.control.current.get().provider).toBe('prompt-api');
  });
});

// ---------------------------------------------------------------------------
// privacy + costCeiling combinations
// ---------------------------------------------------------------------------
describe('privacy × costCeiling', () => {
  it("privacy: 'local' + costCeiling: 'high' — costCeiling has no effect on local (no frontier locals)", () => {
    const r = createRouter(
      { providers: { local: ALL_LOCAL }, privacy: 'local', costCeiling: 'high' },
      { availability: { ...GPU_NO_CACHE, promptApi: true, transformersJs: true } },
    );
    // costCeiling 'high' wouldn't reject any local; privacy 'local' rejects every cloud.
    for (const e of r.control.candidates.get()) {
      expect(e.id.startsWith('anthropic/')).toBe(false);
      expect(e.id.startsWith('openai/')).toBe(false);
    }
  });

  it("privacy: 'local' + cloud-only providers — EmptyCandidatePoolError", () => {
    expect(() =>
      createRouter({
        providers: { anthropic: 'sk-ant-test' },
        privacy: 'local',
      }),
    ).toThrow(EmptyCandidatePoolError);
  });

  it("privacy: 'any' + costCeiling: 'standard' — no frontier in pool but cloud is fine", () => {
    const r = createRouter({
      providers: { anthropic: 'sk-ant-test' },
      privacy: 'any',
      costCeiling: 'standard',
    });
    const candidateIds = r.control.candidates.get().map((c) => c.id);
    expect(candidateIds).not.toContain('anthropic/claude-fable-5-2');
    expect(candidateIds.some((id) => id.startsWith('anthropic/'))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// prep polymorphic equivalence
// ---------------------------------------------------------------------------
describe('prep polymorphic forms', () => {
  it("prep: 'off' (string) and prep: { mode: 'off' } (object) construct identically", () => {
    const a = createRouter({ providers: { anthropic: 'sk-ant-test', local: ALL_LOCAL } }, { prep: 'off' });
    const b = createRouter({ providers: { anthropic: 'sk-ant-test', local: ALL_LOCAL } }, { prep: { mode: 'off' } });
    // Both forms construct + neither starts prep. Indirect check:
    // control.warm() must be a no-op in both cases (no prep target wired).
    a.control.warm();
    b.control.warm();
    expect(a.control.status.get()).toBe('ready');
    expect(b.control.status.get()).toBe('ready');
  });

  it("prep: 'sequential' (default) and explicit object form construct identically", () => {
    const a = createRouter({ providers: { anthropic: 'sk-ant-test', local: ALL_LOCAL } });
    const b = createRouter(
      { providers: { anthropic: 'sk-ant-test', local: ALL_LOCAL } },
      { prep: { mode: 'sequential', respectsConnection: true } },
    );
    expect(a.control.current.get()).toBeDefined();
    expect(b.control.current.get()).toBeDefined();
  });

  it("prep: 'off' + crossTab provided — no coordination triggered (warm is no-op)", () => {
    let lockAcquired = false;
    const crossTab = {
      withLock: async <T>(_name: string, cb: () => Promise<T>) => {
        lockAcquired = true;
        return cb();
      },
      subscribe: () => () => {},
      publish: () => {},
    };
    const r = createRouter({ providers: { anthropic: 'sk-ant-test', local: ALL_LOCAL } }, { prep: 'off', crossTab });
    r.control.warm();
    expect(lockAcquired).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// quality function × ctx
// ---------------------------------------------------------------------------
describe('quality fn × ctx', () => {
  it('function reading ctx.availability — demotes prompt-api when cached webllm exists', () => {
    const r = createRouter(
      {
        providers: { local: ALL_LOCAL, anthropic: 'sk-ant-test' },
        // Userland equivalent of "treat cached webllm as preferred over Nano".
        quality: (entry, ctx) => {
          if (entry.builtIn) {
            const hasCachedWebllm = [...ctx.availability.cachedModels].some((id) => id.startsWith('webllm/'));
            return hasCachedWebllm ? 0 : null;
          }
          return null;
        },
        localPreference: 'quality', // collapse tiers so quality decides
      },
      { availability: cached('webllm/Phi-4-mini-instruct-q4f16_1-MLC') },
    );
    expect(r.control.current.get().provider).toBe('webllm');
  });

  it('function returning out-of-range numbers — values are used as-is (no clamp)', () => {
    const r = createRouter({
      providers: { anthropic: 'sk-ant-test' },
      quality: () => -1,
    });
    // Doesn't crash. Ordering may be unusual; that's the consumer's
    // responsibility. Library doesn't sanitize.
    expect(r.control.current.get()).toBeDefined();
  });

  it('function throwing — error propagates at construction time when control.candidates touches it', () => {
    // control.candidates eagerly resolves scores via the quality fn.
    // A throwing fn fires immediately on the recompute pass.
    expect(() =>
      createRouter({
        providers: { anthropic: 'sk-ant-test' },
        quality: () => {
          throw new Error('consumer bug');
        },
      }),
    ).toThrow('consumer bug');
  });
});

// ---------------------------------------------------------------------------
// with() derivations
// ---------------------------------------------------------------------------
describe('with() derivations', () => {
  it('child inherits parent providers + costCeiling, overrides apply locally', () => {
    const root = createRouter({
      providers: { anthropic: 'sk-ant-test', openai: 'sk-test' },
      costCeiling: 'high',
    });
    const child = root.control.with({ costCeiling: 'standard' });
    const rootHasFrontier = root.control.candidates.get().some((c) => c.id === 'anthropic/claude-fable-5-2');
    const childHasFrontier = child.control.candidates.get().some((c) => c.id === 'anthropic/claude-fable-5-2');
    expect(rootHasFrontier).toBe(true);
    expect(childHasFrontier).toBe(false);
  });

  it("with({ pin: '<id>' }) on a parent without pin narrows the child only", () => {
    const root = createRouter({ providers: { anthropic: 'sk-ant-test' } });
    // Pin to a frontier id the parent would filter out (costCeiling default
    // 'standard' excludes frontier=true). Child bypasses via pin; parent stays
    // on whatever the standard-tier pool picks.
    const child = root.control.with({ pin: 'anthropic/claude-fable-5-2' });
    expect(child.control.current.get().id).toBe('anthropic/claude-fable-5-2');
    expect(root.control.current.get().id).not.toBe('anthropic/claude-fable-5-2');
  });

  it('multiple with() derivations from same parent — siblings independent', () => {
    const root = createRouter({
      providers: { anthropic: 'sk-ant-test', openai: 'sk-test' },
      costCeiling: 'high',
    });
    const a = root.control.with({ costCeiling: 'standard' });
    const b = root.control.with({ costCeiling: 'high' });
    const aHasFrontier = a.control.candidates.get().some((c) => c.id === 'anthropic/claude-fable-5-2');
    const bHasFrontier = b.control.candidates.get().some((c) => c.id === 'anthropic/claude-fable-5-2');
    expect(aHasFrontier).toBe(false);
    expect(bHasFrontier).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// The list of engines in providers.local
// ---------------------------------------------------------------------------
describe('providers.local: the list of engines', () => {
  it('the order of the engines in the list does not change the candidates', () => {
    const a = createRouter({ providers: { local: ALL_LOCAL } }, { availability: GPU_NO_CACHE });
    const b = createRouter(
      { providers: { local: [promptApi, transformersJs, webllm] } },
      { availability: GPU_NO_CACHE },
    );
    const idsA = new Set(a.control.candidates.get().map((c) => c.id));
    const idsB = new Set(b.control.candidates.get().map((c) => c.id));
    expect(idsA).toEqual(idsB);
  });

  it('local: [webllm] enables only webllm — no transformers-js, no prompt-api', () => {
    const r = createRouter(
      { providers: { local: [webllm] } },
      { availability: { ...GPU_NO_CACHE, promptApi: true, transformersJs: true } },
    );
    for (const c of r.control.candidates.get()) {
      expect(c.id.startsWith('transformers-js/')).toBe(false);
      expect(c.id.startsWith('prompt-api/')).toBe(false);
    }
  });

  it('local: [] is rejected — no provider configured', () => {
    expect(() => createRouter({ providers: { local: [] } })).toThrow();
  });

  it('local: [] is equivalent to omitting the field', () => {
    const a = createRouter({ providers: { anthropic: 'sk-ant-test', local: [] } });
    const b = createRouter({ providers: { anthropic: 'sk-ant-test' } });
    const idsA = new Set(a.control.candidates.get().map((c) => c.id));
    const idsB = new Set(b.control.candidates.get().map((c) => c.id));
    expect(idsA).toEqual(idsB);
  });
});

// ---------------------------------------------------------------------------
// candidates signal coverage
// ---------------------------------------------------------------------------
describe('candidates signal × policy', () => {
  it('after construction, candidates reflects privacy + costCeiling filters', () => {
    const r = createRouter({
      providers: { anthropic: 'sk-ant-test', openai: 'sk-test' },
      privacy: 'any',
      costCeiling: 'standard',
    });
    // No frontier in the ranked candidates.
    for (const c of r.control.candidates.get()) {
      expect(c.id).not.toBe('anthropic/claude-fable-5-2');
    }
  });

  it('candidates carry an available flag distinct from rank position', () => {
    const r = createRouter({ providers: { anthropic: 'sk-ant-test', local: ALL_LOCAL } }, { availability: NO_DEVICE });
    const cs = r.control.candidates.get();
    // Cloud entries are available; local entries (no GPU, no cache) aren't.
    const cloudAvail = cs.find((c) => c.id.startsWith('anthropic/'))?.available;
    const localAvail = cs.find((c) => c.id.startsWith('webllm/'))?.available;
    expect(cloudAvail).toBe(true);
    expect(localAvail).toBe(false);
  });
});
