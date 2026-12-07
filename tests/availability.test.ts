import { describe, expect, it } from 'bun:test';
import {
  type AvailabilitySnapshot,
  canLoad,
  fitsMemoryBudgetAtCtx,
  isAvailable,
  NO_AVAILABILITY,
} from '../src/availability';
import { BASELINE_CTX_TOKENS } from '../src/memory-budget';
import { NO_DEVICE } from '../src/probes/device';
import type { RegistryEntry } from '../src/registry';
import { modelIdOrThrow } from '../src/types/branded';
import { ALL_ENGINES } from './helpers/local-engines';

const cloudEntry: RegistryEntry = {
  id: modelIdOrThrow('anthropic/claude-sonnet-5-5'),
  provider: 'anthropic',
  local: false,
  quality: 0.78,
  qualitySource: 'estimated',
  capabilitySource: 'provider',
  capabilities: { tools: true, vision: true, audio: false, json: true, contextWindow: 200_000 },
  costTier: 'low',
  frontier: false,
  typicalFirstTokenMs: 600,
  sizeMB: null,
  vramMB: null,
  builtIn: false,
};

const webllmEntry: RegistryEntry = {
  id: modelIdOrThrow('webllm/Qwen3.5-0.8B-q4f16_1-MLC'),
  provider: 'webllm',
  local: true,
  quality: 0.45,
  qualitySource: 'estimated',
  capabilitySource: 'provider',
  capabilities: { tools: true, vision: false, audio: false, json: true, contextWindow: 8_192 },
  costTier: 'free',
  frontier: false,
  typicalFirstTokenMs: 250,
  sizeMB: 800,
  vramMB: 879,
  builtIn: false,
};

const snapshot = (over: Partial<AvailabilitySnapshot> = {}): AvailabilitySnapshot => ({
  device: NO_DEVICE,
  cachedModels: new Set(),
  ...over,
});

describe('isAvailable', () => {
  it('cloud entries are always available regardless of probe state', () => {
    expect(isAvailable(cloudEntry, NO_AVAILABILITY, ALL_ENGINES)).toBe(true);
    expect(isAvailable(cloudEntry, snapshot({ device: { hasGPU: true, gpuMaxBuffer: 0 } }), ALL_ENGINES)).toBe(true);
  });

  it('webllm unavailable when device lacks GPU', () => {
    const av = snapshot({ cachedModels: new Set([webllmEntry.id]) });
    expect(isAvailable(webllmEntry, av, ALL_ENGINES)).toBe(false);
  });

  it('webllm unavailable when not cached', () => {
    const av = snapshot({ device: { hasGPU: true, gpuMaxBuffer: 4_000_000_000 } });
    expect(isAvailable(webllmEntry, av, ALL_ENGINES)).toBe(false);
  });

  it('webllm unavailable when vramMB exceeds gpuMaxBuffer', () => {
    const av = snapshot({
      device: { hasGPU: true, gpuMaxBuffer: 100_000_000 }, // 100 MB — too small for 879 MB model
      cachedModels: new Set([webllmEntry.id]),
    });
    expect(isAvailable(webllmEntry, av, ALL_ENGINES)).toBe(false);
  });

  it('webllm available when GPU+vram suffices and model is cached', () => {
    const av = snapshot({
      device: { hasGPU: true, gpuMaxBuffer: 4_000_000_000 },
      cachedModels: new Set([webllmEntry.id]),
    });
    expect(isAvailable(webllmEntry, av, ALL_ENGINES)).toBe(true);
  });

  it('webllm available with vramMB null treated as unrestricted', () => {
    const noVram: RegistryEntry = { ...webllmEntry, vramMB: null };
    const av = snapshot({
      device: { hasGPU: true, gpuMaxBuffer: 1 }, // tiny buffer, but no constraint
      cachedModels: new Set([noVram.id]),
    });
    expect(isAvailable(noVram, av, ALL_ENGINES)).toBe(true);
  });

  describe('transformers-js memory gate', () => {
    const tjsEntry = (peakMemoryMB: number | undefined): RegistryEntry => ({
      id: modelIdOrThrow('transformers-js/onnx-community/Qwen2.5-1.5B-Instruct'),
      provider: 'transformers-js',
      local: true,
      quality: 0.475,
      qualitySource: 'estimated',
      capabilitySource: 'provider',
      capabilities: { tools: false, vision: false, audio: false, json: true, contextWindow: 8_192 },
      costTier: 'free',
      frontier: false,
      typicalFirstTokenMs: 350,
      sizeMB: 1200,
      vramMB: 1300,
      ...(peakMemoryMB !== undefined && { peakMemoryMB }),
      builtIn: false,
    });

    it('available when peakMemoryMB is undefined (no gate)', () => {
      const av = snapshot({
        transformersJs: true,
        device: { hasGPU: false, gpuMaxBuffer: 0, memoryGB: 1 },
      });
      expect(isAvailable(tjsEntry(undefined), av, ALL_ENGINES)).toBe(true);
    });

    it('unavailable when peakMemoryMB exceeds 50% of memoryGB', () => {
      const av = snapshot({
        transformersJs: true,
        device: { hasGPU: false, gpuMaxBuffer: 0, memoryGB: 4 }, // budget = 2048 MB
      });
      expect(isAvailable(tjsEntry(3000), av, ALL_ENGINES)).toBe(false);
    });

    it('available when peakMemoryMB fits 50% of memoryGB', () => {
      const av = snapshot({
        transformersJs: true,
        device: { hasGPU: false, gpuMaxBuffer: 0, memoryGB: 8 }, // budget = 4096 MB
      });
      expect(isAvailable(tjsEntry(3000), av, ALL_ENGINES)).toBe(true);
    });

    it('falls back to 4GB conservative default when memoryGB undefined (Safari)', () => {
      const av = snapshot({
        transformersJs: true,
        device: { hasGPU: false, gpuMaxBuffer: 0 }, // no memoryGB — Safari/Firefox shape
      });
      // 4GB fallback × 0.5 headroom = 2048 MB budget
      expect(isAvailable(tjsEntry(3000), av, ALL_ENGINES)).toBe(false);
      expect(isAvailable(tjsEntry(1500), av, ALL_ENGINES)).toBe(true);
    });

    it('still unavailable when transformersJs flag is false even if memory fits', () => {
      const av = snapshot({
        transformersJs: false,
        device: { hasGPU: false, gpuMaxBuffer: 0, memoryGB: 16 },
      });
      expect(isAvailable(tjsEntry(1000), av, ALL_ENGINES)).toBe(false);
    });

    it('honors tabBudgetMB over the memoryGB heuristic when set (Safari cap)', () => {
      // Mac Safari with 16GB RAM but tabBudgetMB = 1500 (per Safari reaper)
      const av = snapshot({
        transformersJs: true,
        device: { hasGPU: false, gpuMaxBuffer: 0, memoryGB: 16, tabBudgetMB: 1500 },
      });
      // memoryGB×0.5 would say 8192MB budget → 3000MB peak fits.
      // tabBudgetMB=1500 says no.
      expect(isAvailable(tjsEntry(3000), av, ALL_ENGINES)).toBe(false);
      expect(isAvailable(tjsEntry(1200), av, ALL_ENGINES)).toBe(true);
    });
  });

  describe('context-aware memory gate', () => {
    // ~32 KB/token, similar to Llama-3.2-1B (2 × 16 layers × 8 KV heads × 64 head_dim × 2 fp16 bytes).
    const baseEntry: RegistryEntry = {
      id: modelIdOrThrow('transformers-js/onnx-community/Qwen2.5-1.5B-Instruct'),
      provider: 'transformers-js',
      local: true,
      quality: 0.26,
      qualitySource: 'published',
      capabilitySource: 'provider',
      capabilities: { tools: false, vision: false, audio: false, json: true, contextWindow: 131_072 },
      costTier: 'free',
      frontier: false,
      typicalFirstTokenMs: 300,
      sizeMB: 1039,
      vramMB: 1143,
      peakMemoryMB: 3237,
      kvBytesPerCtxToken: 32_768,
      builtIn: false,
    };
    // 8 GB system budget (16 GB × 0.5).
    const av: AvailabilitySnapshot = {
      device: { hasGPU: true, gpuMaxBuffer: 8_000_000_000, memoryGB: 16 },
      cachedModels: new Set(),
      transformersJs: true,
    };

    it('matches baseline fitsMemoryBudget at exactly 4096 tokens', () => {
      expect(fitsMemoryBudgetAtCtx(baseEntry, av, 4096)).toBe(true);
      expect(fitsMemoryBudgetAtCtx(baseEntry, av, 0)).toBe(true);
    });

    it('tightens as requested context grows; rejects when KV delta pushes peak over budget', () => {
      // Δ at 200k tokens: 32768 × (200000 − 4096) bytes ≈ 6121 MB extra
      // peak ≈ 3237 + 6121 = 9358 MB > 8192 MB budget
      expect(fitsMemoryBudgetAtCtx(baseEntry, av, 200_000)).toBe(false);
      // Δ at 50k tokens: 32768 × (50000 − 4096) ≈ 1435 MB extra → ~4672 MB total, still fits
      expect(fitsMemoryBudgetAtCtx(baseEntry, av, 50_000)).toBe(true);
    });

    it('falls back to baseline behavior when kvBytesPerCtxToken is absent and ctx ≤ 2× baseline', () => {
      const { kvBytesPerCtxToken, ...rest } = baseEntry;
      void kvBytesPerCtxToken;
      // Within 2× baseline, missing kv data still passes (baseline-only gate).
      expect(fitsMemoryBudgetAtCtx(rest, av, BASELINE_CTX_TOKENS)).toBe(true);
      expect(fitsMemoryBudgetAtCtx(rest, av, BASELINE_CTX_TOKENS * 2)).toBe(true);
    });

    it('conservatively drops entries with peakMemoryMB but no kvBytesPerCtxToken for ctx > 2× baseline', () => {
      const { kvBytesPerCtxToken, ...rest } = baseEntry;
      void kvBytesPerCtxToken;
      // OOM risk uncomputable → drop and let the router fall back to cloud.
      expect(fitsMemoryBudgetAtCtx(rest, av, BASELINE_CTX_TOKENS * 2 + 1)).toBe(false);
      expect(fitsMemoryBudgetAtCtx(rest, av, 200_000)).toBe(false);
    });

    it('passes when entry has no peakMemoryMB declared', () => {
      const { peakMemoryMB, ...rest } = baseEntry;
      void peakMemoryMB;
      expect(fitsMemoryBudgetAtCtx(rest, av, 1_000_000)).toBe(true);
    });
  });
});

describe('canLoad', () => {
  it('uncached webllm that fits VRAM canLoad even though isAvailable is false', () => {
    const av = snapshot({
      device: { hasGPU: true, gpuMaxBuffer: 4_000_000_000 },
      cachedModels: new Set(),
    });
    expect(canLoad(webllmEntry, av, ALL_ENGINES)).toBe(true);
    expect(isAvailable(webllmEntry, av, ALL_ENGINES)).toBe(false);
  });

  it('webllm exceeding VRAM cap cannot be loaded', () => {
    const av = snapshot({
      device: { hasGPU: true, gpuMaxBuffer: 100_000_000 }, // 100 MB
      cachedModels: new Set(),
    });
    expect(canLoad(webllmEntry, av, ALL_ENGINES)).toBe(false);
  });

  it('cloud entries always canLoad', () => {
    expect(canLoad(cloudEntry, NO_AVAILABILITY, ALL_ENGINES)).toBe(true);
  });
});
