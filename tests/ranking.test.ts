import { describe, expect, it } from 'bun:test';
import * as fc from 'fast-check';
import { type AvailabilitySnapshot, NO_AVAILABILITY } from '../src/availability';
import { rank, rankByTier } from '../src/pipeline/ranking';
import type { RegistryEntry } from '../src/registry';
import { modelIdOrThrow } from '../src/types/branded';

const entry = (id: string, quality: number, overrides: Partial<RegistryEntry> = {}): RegistryEntry => ({
  id: modelIdOrThrow(id),
  provider: 'anthropic',
  local: false,
  quality,
  capabilities: { tools: true, vision: true, audio: false, json: true, contextWindow: 200_000 },
  costTier: 'medium',
  frontier: false,
  typicalFirstTokenMs: 700,
  sizeMB: null,
  vramMB: null,
  builtIn: false,
  qualitySource: 'editorial',
  capabilitySource: 'provider',
  ...overrides,
});

const localEntry = (id: string, quality: number) => entry(id, quality, { provider: 'webllm', local: true });

const snapshot = (cached: readonly string[] = []): AvailabilitySnapshot => ({
  device: { hasGPU: true, gpuMaxBuffer: 8e9 },
  cachedModels: new Set(cached.map((c) => modelIdOrThrow(c))),
});

describe('rank', () => {
  it('returns empty array for empty input', () => {
    expect(rank([])).toEqual([]);
  });

  it('returns single-entry array unchanged', () => {
    const e = entry('a/x', 0.5);
    expect(rank([e])).toEqual([e]);
  });

  it('orders two entries by quality descending', () => {
    const lo = entry('a/lo', 0.3);
    const hi = entry('a/hi', 0.9);
    expect(rank([lo, hi]).map((e) => e.id)).toEqual([hi.id, lo.id]);
  });

  it('preserves input order for ties (stable sort)', () => {
    const a = entry('a/a', 0.5);
    const b = entry('a/b', 0.5);
    const c = entry('a/c', 0.5);
    expect(rank([a, b, c]).map((e) => e.id)).toEqual([a.id, b.id, c.id]);
  });

  it('does not mutate input array', () => {
    const lo = entry('a/lo', 0.3);
    const hi = entry('a/hi', 0.9);
    const input = [lo, hi];
    rank(input);
    expect(input.map((e) => e.id)).toEqual([lo.id, hi.id]);
  });

  it('rankByTier with NO_AVAILABILITY: cloud beats uncached-local regardless of quality', () => {
    const cloud = entry('anthropic/cloud', 0.5);
    const local = localEntry('webllm/local', 0.99);
    const result = rankByTier([local, cloud], NO_AVAILABILITY);
    expect(result.map((e) => e.id)).toEqual([cloud.id, local.id]);
  });

  it('rankByTier: cached-local beats cloud regardless of quality', () => {
    const cloud = entry('anthropic/cloud', 0.99);
    const cachedLocal = localEntry('webllm/cached', 0.3);
    const result = rankByTier([cloud, cachedLocal], snapshot([cachedLocal.id]));
    expect(result.map((e) => e.id)).toEqual([cachedLocal.id, cloud.id]);
  });

  it('rankByTier: tier order cached-local > cloud > uncached-local; quality desc within tiers', () => {
    const cachedHi = localEntry('webllm/cached-hi', 0.7);
    const cachedLo = localEntry('webllm/cached-lo', 0.4);
    const cloudHi = entry('anthropic/cloud-hi', 0.9);
    const cloudLo = entry('anthropic/cloud-lo', 0.6);
    const uncached = localEntry('webllm/uncached', 0.95);
    const result = rankByTier([cloudLo, uncached, cachedLo, cloudHi, cachedHi], snapshot([cachedHi.id, cachedLo.id]));
    expect(result.map((e) => e.id)).toEqual([cachedHi.id, cachedLo.id, cloudHi.id, cloudLo.id, uncached.id]);
  });

  it('rankByTier: empty input returns empty', () => {
    expect(rankByTier([], NO_AVAILABILITY)).toEqual([]);
  });

  it('rankByTier: auto default — built-in beats cached webllm when built-in quality wins', () => {
    const promptApi = entry('prompt-api/text', 0.4, { provider: 'prompt-api', local: true, builtIn: true });
    const cachedLo = entry('webllm/SmolLM2', 0.14, { provider: 'webllm', local: true });
    const av: AvailabilitySnapshot = {
      device: { hasGPU: true, gpuMaxBuffer: 8e9 },
      cachedModels: new Set([cachedLo.id]),
      promptApi: true,
    };
    const result = rankByTier([cachedLo, promptApi], av);
    expect(result.map((e) => e.id)).toEqual([promptApi.id, cachedLo.id]);
  });

  it('rankByTier: auto default — cached webllm wins when its quality beats built-in (sunk-cost respect)', () => {
    const promptApi = entry('prompt-api/text', 0.4, { provider: 'prompt-api', local: true, builtIn: true });
    const cachedHi = entry('webllm/big', 0.95, { provider: 'webllm', local: true });
    const av: AvailabilitySnapshot = {
      device: { hasGPU: true, gpuMaxBuffer: 8e9 },
      cachedModels: new Set([cachedHi.id]),
      promptApi: true,
    };
    const result = rankByTier([cachedHi, promptApi], av);
    expect(result.map((e) => e.id)).toEqual([cachedHi.id, promptApi.id]);
  });

  it("rankByTier: explicit 'latency' keeps built-in on top even when cached webllm outranks", () => {
    const promptApi = entry('prompt-api/text', 0.4, { provider: 'prompt-api', local: true, builtIn: true });
    const cachedHi = entry('webllm/big', 0.95, { provider: 'webllm', local: true });
    const av: AvailabilitySnapshot = {
      device: { hasGPU: true, gpuMaxBuffer: 8e9 },
      cachedModels: new Set([cachedHi.id]),
      promptApi: true,
    };
    const result = rankByTier([cachedHi, promptApi], av, undefined, undefined, 'latency');
    expect(result.map((e) => e.id)).toEqual([promptApi.id, cachedHi.id]);
  });

  it('rankByTier: built-in engine drops to last tier when promptApi flag is false', () => {
    const promptApi = entry('prompt-api/text', 0.4, { provider: 'prompt-api', local: true, builtIn: true });
    const cloud = entry('anthropic/cloud', 0.5);
    const result = rankByTier([promptApi, cloud], { ...NO_AVAILABILITY, promptApi: false });
    expect(result.map((e) => e.id)).toEqual([cloud.id, promptApi.id]);
  });

  it("rankByTier: localPreference 'quality' lets higher-quality cached webllm beat built-in", () => {
    const promptApi = entry('prompt-api/text', 0.4, { provider: 'prompt-api', local: true, builtIn: true });
    const cachedHi = entry('webllm/Phi-4-mini', 0.5, { provider: 'webllm', local: true });
    const av: AvailabilitySnapshot = {
      device: { hasGPU: true, gpuMaxBuffer: 8e9 },
      cachedModels: new Set([cachedHi.id]),
      promptApi: true,
    };
    const result = rankByTier([promptApi, cachedHi], av, undefined, undefined, 'quality');
    expect(result.map((e) => e.id)).toEqual([cachedHi.id, promptApi.id]);
  });

  it("rankByTier: localPreference 'quality' keeps built-in above lower-quality cached", () => {
    const promptApi = entry('prompt-api/text', 0.4, { provider: 'prompt-api', local: true, builtIn: true });
    const cachedLo = entry('webllm/SmolLM2', 0.14, { provider: 'webllm', local: true });
    const av: AvailabilitySnapshot = {
      device: { hasGPU: true, gpuMaxBuffer: 8e9 },
      cachedModels: new Set([cachedLo.id]),
      promptApi: true,
    };
    const result = rankByTier([promptApi, cachedLo], av, undefined, undefined, 'quality');
    expect(result.map((e) => e.id)).toEqual([promptApi.id, cachedLo.id]);
  });

  it("rankByTier: localPreference 'quality' doesn't affect cloud-vs-local tier separation", () => {
    const promptApi = entry('prompt-api/text', 0.4, { provider: 'prompt-api', local: true, builtIn: true });
    const cloudHi = entry('anthropic/cloud', 0.9);
    const av: AvailabilitySnapshot = {
      device: { hasGPU: true, gpuMaxBuffer: 8e9 },
      cachedModels: new Set(),
      promptApi: true,
    };
    // built-in still tier 0/1; cloud is tier 2. Built-in wins regardless of quality.
    const result = rankByTier([cloudHi, promptApi], av, undefined, undefined, 'quality');
    expect(result.map((e) => e.id)).toEqual([promptApi.id, cloudHi.id]);
  });

  it('rankByTier: cached slowOnCpu local drops below cloud on no-GPU device', () => {
    const cachedSlow = entry('transformers-js/onnx-community/Qwen3-0.6B-ONNX', 0.7, {
      provider: 'transformers-js',
      local: true,
      slowOnCpu: true,
    });
    const cloud = entry('anthropic/cloud', 0.5);
    const av: AvailabilitySnapshot = {
      device: { hasGPU: false, gpuMaxBuffer: 0 },
      cachedModels: new Set([cachedSlow.id]),
      transformersJs: true,
    };
    const result = rankByTier([cachedSlow, cloud], av);
    expect(result.map((e) => e.id)).toEqual([cloud.id, cachedSlow.id]);
  });

  it('rankByTier: cached slowOnCpu local still beats cloud when WebGPU present', () => {
    const cachedSlow = entry('transformers-js/onnx-community/Qwen3-0.6B-ONNX', 0.4, {
      provider: 'transformers-js',
      local: true,
      slowOnCpu: true,
    });
    const cloud = entry('anthropic/cloud', 0.99);
    const result = rankByTier([cloud, cachedSlow], snapshot([cachedSlow.id]));
    expect(result.map((e) => e.id)).toEqual([cachedSlow.id, cloud.id]);
  });

  it('rankByTier: cached slowOnCpu local on no-GPU still beats uncached local', () => {
    const cachedSlow = entry('transformers-js/onnx-community/Qwen3-0.6B-ONNX', 0.5, {
      provider: 'transformers-js',
      local: true,
      slowOnCpu: true,
    });
    const uncachedSlow = entry('transformers-js/onnx-community/Llama-3.2-1B-Instruct', 0.7, {
      provider: 'transformers-js',
      local: true,
      slowOnCpu: true,
    });
    const av: AvailabilitySnapshot = {
      device: { hasGPU: false, gpuMaxBuffer: 0 },
      cachedModels: new Set([cachedSlow.id]),
      transformersJs: true,
    };
    const result = rankByTier([uncachedSlow, cachedSlow], av);
    expect(result.map((e) => e.id)).toEqual([cachedSlow.id, uncachedSlow.id]);
  });

  it('rankByTier: cached local without slowOnCpu stays at tier 1 even on no-GPU device', () => {
    // Catalog change resilience: webllm entries don't set slowOnCpu (they
    // need GPU to run at all; canLoad gates them), so the no-GPU rule is
    // scoped to entries that opt in. Future engines that work both ways
    // (e.g. mediapipe-genai) opt in via slowOnCpu: true on their CPU-only
    // entries.
    const cachedFast = entry('webllm/Qwen2.5-1.5B-Instruct-q4f16_1-MLC', 0.6, {
      provider: 'webllm',
      local: true,
    });
    const cloud = entry('anthropic/cloud', 0.99);
    const av: AvailabilitySnapshot = {
      device: { hasGPU: false, gpuMaxBuffer: 0 },
      cachedModels: new Set([cachedFast.id]),
    };
    const result = rankByTier([cloud, cachedFast], av);
    expect(result.map((e) => e.id)).toEqual([cachedFast.id, cloud.id]);
  });

  it('rankByTier: stable within ties', () => {
    const a = entry('anthropic/a', 0.5);
    const b = entry('anthropic/b', 0.5);
    expect(rankByTier([a, b], NO_AVAILABILITY).map((e) => e.id)).toEqual([a.id, b.id]);
  });

  it('is monotonic non-increasing on quality (property)', () => {
    fc.assert(
      fc.property(
        fc.array(fc.double({ min: 0, max: 1, noNaN: true }), { minLength: 0, maxLength: 30 }),
        (qualities) => {
          const entries = qualities.map((q, i) => entry(`a/m${i}`, q));
          const ranked = rank(entries);
          for (let i = 1; i < ranked.length; i++) {
            const prev = ranked[i - 1];
            const cur = ranked[i];
            if (prev !== undefined && cur !== undefined && prev.quality < cur.quality) return false;
          }
          return ranked.length === entries.length;
        },
      ),
    );
  });
});
