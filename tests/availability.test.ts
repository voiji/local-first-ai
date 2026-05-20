import { describe, expect, it } from 'bun:test';
import { type AvailabilitySnapshot, canLoad, isAvailable, NO_AVAILABILITY } from '../src/availability';
import { NO_DEVICE } from '../src/probes/device';
import type { RegistryEntry } from '../src/registry';
import { modelIdOrThrow } from '../src/types/branded';

const cloudEntry: RegistryEntry = {
  id: modelIdOrThrow('anthropic/claude-haiku-4-5'),
  provider: 'anthropic',
  local: false,
  quality: 0.78,
  qualitySource: 'editorial',
  capabilities: { tools: true, vision: true, audio: false, json: true, contextWindow: 200_000 },
  costTier: 'low',
  frontier: false,
  typicalFirstTokenMs: 600,
  sizeMB: null,
  vramMB: null,
  builtIn: false,
};

const webllmEntry: RegistryEntry = {
  id: modelIdOrThrow('webllm/Llama-3.2-1B-Instruct-q4f16_1-MLC'),
  provider: 'webllm',
  local: true,
  quality: 0.45,
  qualitySource: 'editorial',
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
    expect(isAvailable(cloudEntry, NO_AVAILABILITY)).toBe(true);
    expect(isAvailable(cloudEntry, snapshot({ device: { hasGPU: true, gpuMaxBuffer: 0 } }))).toBe(true);
  });

  it('webllm unavailable when device lacks GPU', () => {
    const av = snapshot({ cachedModels: new Set([webllmEntry.id]) });
    expect(isAvailable(webllmEntry, av)).toBe(false);
  });

  it('webllm unavailable when not cached', () => {
    const av = snapshot({ device: { hasGPU: true, gpuMaxBuffer: 4_000_000_000 } });
    expect(isAvailable(webllmEntry, av)).toBe(false);
  });

  it('webllm unavailable when vramMB exceeds gpuMaxBuffer', () => {
    const av = snapshot({
      device: { hasGPU: true, gpuMaxBuffer: 100_000_000 }, // 100 MB — too small for 879 MB model
      cachedModels: new Set([webllmEntry.id]),
    });
    expect(isAvailable(webllmEntry, av)).toBe(false);
  });

  it('webllm available when GPU+vram suffices and model is cached', () => {
    const av = snapshot({
      device: { hasGPU: true, gpuMaxBuffer: 4_000_000_000 },
      cachedModels: new Set([webllmEntry.id]),
    });
    expect(isAvailable(webllmEntry, av)).toBe(true);
  });

  it('webllm available with vramMB null treated as unrestricted', () => {
    const noVram: RegistryEntry = { ...webllmEntry, vramMB: null };
    const av = snapshot({
      device: { hasGPU: true, gpuMaxBuffer: 1 }, // tiny buffer, but no constraint
      cachedModels: new Set([noVram.id]),
    });
    expect(isAvailable(noVram, av)).toBe(true);
  });

  describe('transformers-js memory gate', () => {
    const tjsEntry = (peakMemoryMB: number | undefined): RegistryEntry => ({
      id: modelIdOrThrow('transformers-js/onnx-community/Llama-3.2-1B-Instruct-ONNX'),
      provider: 'transformers-js',
      local: true,
      quality: 0.475,
      qualitySource: 'editorial',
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
      expect(isAvailable(tjsEntry(undefined), av)).toBe(true);
    });

    it('unavailable when peakMemoryMB exceeds 50% of memoryGB', () => {
      const av = snapshot({
        transformersJs: true,
        device: { hasGPU: false, gpuMaxBuffer: 0, memoryGB: 4 }, // budget = 2048 MB
      });
      expect(isAvailable(tjsEntry(3000), av)).toBe(false);
    });

    it('available when peakMemoryMB fits 50% of memoryGB', () => {
      const av = snapshot({
        transformersJs: true,
        device: { hasGPU: false, gpuMaxBuffer: 0, memoryGB: 8 }, // budget = 4096 MB
      });
      expect(isAvailable(tjsEntry(3000), av)).toBe(true);
    });

    it('falls back to 4GB conservative default when memoryGB undefined (Safari)', () => {
      const av = snapshot({
        transformersJs: true,
        device: { hasGPU: false, gpuMaxBuffer: 0 }, // no memoryGB — Safari/Firefox shape
      });
      // 4GB fallback × 0.5 headroom = 2048 MB budget
      expect(isAvailable(tjsEntry(3000), av)).toBe(false);
      expect(isAvailable(tjsEntry(1500), av)).toBe(true);
    });

    it('still unavailable when transformersJs flag is false even if memory fits', () => {
      const av = snapshot({
        transformersJs: false,
        device: { hasGPU: false, gpuMaxBuffer: 0, memoryGB: 16 },
      });
      expect(isAvailable(tjsEntry(1000), av)).toBe(false);
    });

    it('honors tabBudgetMB over the memoryGB heuristic when set (Safari cap)', () => {
      // Mac Safari with 16GB RAM but tabBudgetMB = 1500 (per Safari reaper)
      const av = snapshot({
        transformersJs: true,
        device: { hasGPU: false, gpuMaxBuffer: 0, memoryGB: 16, tabBudgetMB: 1500 },
      });
      // memoryGB×0.5 would say 8192MB budget → 3000MB peak fits.
      // tabBudgetMB=1500 says no.
      expect(isAvailable(tjsEntry(3000), av)).toBe(false);
      expect(isAvailable(tjsEntry(1200), av)).toBe(true);
    });
  });
});

describe('canLoad', () => {
  it('uncached webllm that fits VRAM canLoad even though isAvailable is false', () => {
    const av = snapshot({
      device: { hasGPU: true, gpuMaxBuffer: 4_000_000_000 },
      cachedModels: new Set(),
    });
    expect(canLoad(webllmEntry, av)).toBe(true);
    expect(isAvailable(webllmEntry, av)).toBe(false);
  });

  it('webllm exceeding VRAM cap cannot be loaded', () => {
    const av = snapshot({
      device: { hasGPU: true, gpuMaxBuffer: 100_000_000 }, // 100 MB
      cachedModels: new Set(),
    });
    expect(canLoad(webllmEntry, av)).toBe(false);
  });

  it('cloud entries always canLoad', () => {
    expect(canLoad(cloudEntry, NO_AVAILABILITY)).toBe(true);
  });
});
