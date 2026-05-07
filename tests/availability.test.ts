import { describe, expect, it } from 'bun:test';
import { type AvailabilitySnapshot, isAvailable, NO_AVAILABILITY } from '../src/availability';
import { NO_DEVICE } from '../src/probes/device';
import type { RegistryEntry } from '../src/registry';
import { modelIdOrThrow } from '../src/types/branded';

const cloudEntry: RegistryEntry = {
  id: modelIdOrThrow('anthropic/claude-haiku-4-5'),
  provider: 'anthropic',
  local: false,
  quality: 0.78,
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
});
